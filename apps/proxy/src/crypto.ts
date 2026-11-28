import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const VERSION = 1;
const AAD = Buffer.from('telegarm/token/v1');
const IV_LEN = 12;
const TAG_LEN = 16;

/**
 * Seals the mtcute session string before it leaves the proxy.
 *
 * The watch stores only the sealed blob: a dump of the watch's storage or of
 * the phone's HTTP traffic is useless without the proxy's TOKEN_KEY, and the
 * proxy itself never persists anything. Rotating TOKEN_KEY signs every
 * watch out of the proxy (their Telegram sessions stay alive until revoked).
 */
export class TokenSealer {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('token key must be 32 bytes');
    this.#key = key;
  }

  seal(plain: string): string {
    const iv = randomBytes(IV_LEN);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv).setAAD(AAD);
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.of(VERSION), iv, ct, cipher.getAuthTag()]).toString('base64url');
  }

  /** Returns null for anything that is not a token sealed with this key. */
  open(sealed: string): string | null {
    const buf = Buffer.from(sealed, 'base64url');
    if (buf.length < 1 + IV_LEN + TAG_LEN + 1 || buf[0] !== VERSION) return null;
    const iv = buf.subarray(1, 1 + IV_LEN);
    const tag = buf.subarray(buf.length - TAG_LEN);
    const ct = buf.subarray(1 + IV_LEN, buf.length - TAG_LEN);
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, iv).setAAD(AAD).setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}

const digest = (s: string) => createHash('sha256').update(s).digest();

/**
 * The pre-shared key every watch build carries. It only keeps foreign clients
 * from opening sessions; users are told apart by their Telegram tokens.
 */
export class ClientKey {
  readonly #digest: Buffer;

  constructor(key: string) {
    this.#digest = digest(key);
  }

  /** Constant-time comparison (hashing equalizes lengths). */
  matches(provided: string | undefined): boolean {
    return provided !== undefined && timingSafeEqual(this.#digest, digest(provided));
  }
}

/** 128-bit random id, URL-safe. */
export const newSessionId = () => randomBytes(16).toString('base64url');
