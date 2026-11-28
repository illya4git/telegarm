/** Tiny fixed-window limiter keyed by client IP. Good enough for a handful of watches. */
export class RateLimiter {
  readonly #hits = new Map<string, { n: number; reset: number }>();
  readonly #limit: number;
  readonly #windowMs: number;

  constructor(limit: number, windowMs: number) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  /** Returns true if the call is allowed. */
  take(key: string, now = Date.now()): boolean {
    let h = this.#hits.get(key);
    if (!h || now >= h.reset) {
      if (this.#hits.size > 10_000) this.#prune(now);
      h = { n: 0, reset: now + this.#windowMs };
      this.#hits.set(key, h);
    }
    return ++h.n <= this.#limit;
  }

  #prune(now: number): void {
    for (const [k, h] of this.#hits) if (now >= h.reset) this.#hits.delete(k);
  }
}
