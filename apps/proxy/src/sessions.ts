import { Err } from '@telegarm/protocol';
import { newSessionId } from './crypto.ts';
import { ApiError } from './errors.ts';
import type { AuthSession } from './telegram.ts';

interface Entry {
  tg: AuthSession;
  lastSeen: number;
}

/**
 * In-memory proxy sessions. Nothing here is persisted: a restart drops every
 * session and watches simply resume from their stored token.
 */
export class SessionManager {
  readonly #sessions = new Map<string, Entry>();
  readonly #idleMs: number;
  readonly #max: number;
  readonly #sweeper: NodeJS.Timeout;

  constructor(opts: { idleSec: number; max: number }) {
    this.#idleMs = opts.idleSec * 1000;
    this.#max = opts.max;
    this.#sweeper = setInterval(() => void this.sweep(), 30_000).unref();
  }

  get size(): number {
    return this.#sessions.size;
  }

  /** Registers a session. Over capacity, the least recently used one is evicted. */
  async add(tg: AuthSession): Promise<string> {
    await this.sweep();
    if (this.#sessions.size >= this.#max) {
      let victim: string | undefined;
      let oldest = Infinity;
      for (const [sid, e] of this.#sessions) {
        if (e.lastSeen < oldest) [victim, oldest] = [sid, e.lastSeen];
      }
      if (victim) await this.drop(victim);
    }
    const sid = newSessionId();
    this.#sessions.set(sid, { tg, lastSeen: Date.now() });
    return sid;
  }

  get(sid: string | undefined): AuthSession {
    const e = sid ? this.#sessions.get(sid) : undefined;
    if (!e) throw new ApiError(Err.Session, 'Session expired');
    e.lastSeen = Date.now();
    return e.tg;
  }

  async drop(sid: string): Promise<void> {
    const e = this.#sessions.get(sid);
    if (!e) return;
    this.#sessions.delete(sid);
    await e.tg.destroy();
  }

  async sweep(now = Date.now()): Promise<void> {
    const stale = [...this.#sessions].filter(([, e]) => now - e.lastSeen > this.#idleMs).map(([sid]) => sid);
    await Promise.all(stale.map((sid) => this.drop(sid)));
  }

  async close(): Promise<void> {
    clearInterval(this.#sweeper);
    await Promise.all([...this.#sessions.keys()].map((sid) => this.drop(sid)));
  }
}
