import { MemoryStorage, TelegramClient, type User } from '@mtcute/node';
import { CodeType, Err, State, type AuthRes, type ChatsRes, type FoldersRes, type HistoryRes, type PreviewPageRes, type PreviewRes } from '@telegarm/protocol';
import type { Config } from './config.ts';
import { ChatBrowser } from './content.ts';
import { ApiError, asRpc, fromTelegram, isRpc } from './errors.ts';
import { qrMatrix, type QrMatrix } from './qr.ts';

export interface TgDeps {
  config: Config;
  seal: (session: string) => string;
}

const FIRST_QR_TIMEOUT_MS = 10_000;

const codeType = (t: string): CodeType =>
  t === 'app' ? CodeType.App : t === 'sms' ? CodeType.Sms : t === 'call' ? CodeType.Call : CodeType.Other;

/** What the HTTP layer needs from a session (lets tests swap in a fake). */
export interface AuthSession {
  readonly state: State;
  readonly me: string | undefined;
  resume(session: string): Promise<void>;
  qr(known: number | undefined): Promise<AuthRes>;
  sendCode(phone: string): Promise<AuthRes>;
  signIn(code: string): Promise<AuthRes>;
  checkPassword(password: string): Promise<AuthRes>;
  status(): AuthRes;
  folders(): Promise<FoldersRes>;
  chats(f: number, o: number, n: number): Promise<ChatsRes>;
  history(chatId: string, older: number | undefined, n: number): Promise<HistoryRes>;
  preview(chatId: string, msgId: number, size: number): Promise<PreviewRes>;
  previewPage(key: string, o: number): PreviewPageRes;
  logOut(): Promise<void>;
  destroy(): Promise<void>;
}

/**
 * One Telegram client plus the auth state machine around it.
 *
 *   New ─┬─ startQr ──▶ QrWait ─┬────────────────────────▶ Ready
 *        │                      └─▶ PasswordWait ─ pwd ──▶ Ready
 *        └─ sendCode ─▶ CodeWait ─┬─ code ───────────────▶ Ready
 *                                 └─▶ PasswordWait ─ pwd ─▶ Ready
 *
 * The client uses MemoryStorage only: nothing about the account touches disk.
 */
export class TgSession implements AuthSession {
  readonly client: TelegramClient;
  readonly #deps: TgDeps;

  state: State = State.New;
  me: string | undefined;
  #token: string | undefined;

  // QR
  #qr: QrMatrix | undefined;
  #qrVersion = 0;
  #qrAbort: AbortController | undefined;
  #qrError: ApiError | undefined;
  #qrFirst: Promise<void> | undefined;

  // phone/code
  #phone: string | undefined;
  #codeHash: string | undefined;
  #codeType: CodeType = CodeType.Other;
  #codeLen = 0;

  // 2FA
  #hint: string | undefined;

  constructor(deps: TgDeps) {
    this.#deps = deps;
    const { config } = deps;
    this.client = new TelegramClient({
      apiId: config.TG_API_ID,
      apiHash: config.TG_API_HASH,
      storage: new MemoryStorage(),
      testMode: config.TG_TEST_MODE,
      logLevel: config.TG_LOG_LEVEL,
      initConnectionOptions: {
        deviceModel: config.TG_DEVICE_MODEL,
        systemVersion: 'Connect IQ',
        appVersion: '0.1.0',
      },
    });
  }

  // ------------------------------------------------------------- lifecycle

  /** Restores an authorized session from an (already unsealed) session string. */
  async resume(session: string): Promise<void> {
    try {
      await this.client.importSession(session);
      await this.client.connect();
      await this.#ready(await this.client.getMe());
    } catch (e) {
      // Only an authorization (401) rejection means the token is dead; transient
      // errors must not make the watch forget it.
      const err = fromTelegram(e);
      throw err.code === Err.Internal && asRpc(e)?.code === 401 ? new ApiError(Err.Token, 'Signed out') : err;
    }
  }

  async logOut(): Promise<void> {
    if (this.state === State.Ready) await this.client.logOut().catch(() => undefined);
  }

  async destroy(): Promise<void> {
    this.#qrAbort?.abort();
    await this.client.destroy().catch(() => undefined);
  }

  // -------------------------------------------------------------------- QR

  /** Starts (once) and polls the QR flow. `known` is the client's QR version. */
  async qr(known: number | undefined): Promise<AuthRes> {
    if (this.state === State.New) this.#startQr();
    else if (this.state !== State.QrWait) return this.status();

    if (this.#qrFirst) await this.#qrFirst;
    if (this.#qrError) {
      const err = this.#qrError;
      this.#qrError = undefined;
      throw err;
    }
    if (this.state !== State.QrWait) return this.status();
    return this.status(known);
  }

  #startQr(): void {
    this.state = State.QrWait;
    this.#qrAbort = new AbortController();
    const signal = this.#qrAbort.signal;

    let resolveFirst!: () => void;
    this.#qrFirst = Promise.race([
      new Promise<void>((r) => (resolveFirst = r)),
      new Promise<void>((r) => setTimeout(r, FIRST_QR_TIMEOUT_MS).unref()),
    ]).then(() => {
      this.#qrFirst = undefined;
    });

    this.client
      .connect()
      .then(() =>
        this.client.signInQr({
          abortSignal: signal,
          onUrlUpdated: (url) => {
            this.#qr = qrMatrix(url);
            this.#qrVersion++;
            resolveFirst();
          },
        }),
      )
      .then((user) => this.#ready(user))
      .catch(async (e: unknown) => {
        if (signal.aborted) return;
        if (isRpc(e, 'SESSION_PASSWORD_NEEDED')) {
          await this.#needPassword();
        } else {
          this.#qrError = fromTelegram(e);
          this.state = State.New;
        }
      })
      .finally(() => {
        this.#qr = undefined;
        resolveFirst();
      });
  }

  #stopQr(): void {
    this.#qrAbort?.abort();
    this.#qrAbort = undefined;
    this.#qr = undefined;
  }

  // ---------------------------------------------------------------- phone

  async sendCode(phone: string): Promise<AuthRes> {
    this.#assert(State.New, State.QrWait, State.CodeWait);
    this.#stopQr();
    const normalized = phone.startsWith('+') ? phone : `+${phone}`;
    try {
      await this.client.connect();
      const res = await this.client.sendCode({ phone: normalized });
      if (!('phoneCodeHash' in res)) {
        await this.#ready(res);
        return this.status();
      }
      this.#phone = normalized;
      this.#codeHash = res.phoneCodeHash;
      this.#codeType = codeType(res.type);
      this.#codeLen = res.length;
      this.state = State.CodeWait;
      return this.status();
    } catch (e) {
      this.state = State.New;
      throw fromTelegram(e);
    }
  }

  async signIn(code: string): Promise<AuthRes> {
    this.#assert(State.CodeWait);
    try {
      await this.#ready(
        await this.client.signIn({ phone: this.#phone!, phoneCodeHash: this.#codeHash!, phoneCode: code }),
      );
    } catch (e) {
      if (isRpc(e, 'SESSION_PASSWORD_NEEDED')) {
        await this.#needPassword();
      } else {
        const err = fromTelegram(e);
        if (err.code === Err.CodeExpired) this.state = State.New;
        throw err;
      }
    }
    return this.status();
  }

  // ------------------------------------------------------------------ 2FA

  async checkPassword(password: string): Promise<AuthRes> {
    this.#assert(State.PasswordWait);
    try {
      await this.#ready(await this.client.checkPassword(password));
    } catch (e) {
      throw fromTelegram(e);
    }
    return this.status();
  }

  async #needPassword(): Promise<void> {
    this.state = State.PasswordWait;
    this.#hint = (await this.client.getPasswordHint().catch(() => null)) ?? undefined;
  }

  // --------------------------------------------------------------- common

  async #ready(user: User): Promise<void> {
    this.#stopQr();
    this.me = user.displayName;
    this.#token = this.#deps.seal(await this.client.exportSession());
    this.#phone = this.#codeHash = this.#hint = undefined;
    this.state = State.Ready;
  }

  // -------------------------------------------------------------- content

  #browser: ChatBrowser | undefined;

  async folders(): Promise<FoldersRes> {
    this.#assert(State.Ready);
    this.#browser ??= new ChatBrowser(this.client);
    try {
      return await this.#browser.folders();
    } catch (e) {
      throw fromTelegram(e);
    }
  }

  async chats(f: number, o: number, n: number): Promise<ChatsRes> {
    this.#assert(State.Ready);
    this.#browser ??= new ChatBrowser(this.client);
    try {
      return await this.#browser.chats(f, o, n);
    } catch (e) {
      throw fromTelegram(e);
    }
  }

  async history(chatId: string, older: number | undefined, n: number): Promise<HistoryRes> {
    this.#assert(State.Ready);
    this.#browser ??= new ChatBrowser(this.client);
    try {
      return await this.#browser.history(chatId, older, n);
    } catch (e) {
      throw fromTelegram(e);
    }
  }

  async preview(chatId: string, msgId: number, size: number): Promise<PreviewRes> {
    this.#assert(State.Ready);
    this.#browser ??= new ChatBrowser(this.client);
    try {
      return await this.#browser.preview(chatId, msgId, size);
    } catch (e) {
      throw fromTelegram(e);
    }
  }

  previewPage(key: string, o: number): PreviewPageRes {
    this.#assert(State.Ready);
    if (!this.#browser) throw new ApiError(Err.BadRequest, 'Preview expired');
    return this.#browser.previewPage(key, o);
  }

  #assert(...allowed: State[]): void {
    if (!allowed.includes(this.state)) throw new ApiError(Err.WrongState, 'Wrong step');
  }

  /** Current state as a response; QR rows only when `knownQr` is stale. */
  status(knownQr?: number): AuthRes {
    switch (this.state) {
      case State.QrWait: {
        const res: AuthRes = { st: this.state, v: this.#qrVersion };
        if (this.#qr && knownQr !== this.#qrVersion) Object.assign(res, this.#qr);
        return res;
      }
      case State.CodeWait:
        return { st: this.state, ty: this.#codeType, l: this.#codeLen };
      case State.PasswordWait:
        return this.#hint ? { st: this.state, h: this.#hint } : { st: this.state };
      case State.Ready:
        return { st: this.state, t: this.#token, me: this.me };
      default:
        return { st: this.state };
    }
  }
}
