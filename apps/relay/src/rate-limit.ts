/**
 * Pure sliding-window rate limiter for the relay.
 *
 * - Deterministic: `now()` is injectable so tests are exact.
 * - Bounded memory: keys with no events inside the window are pruned lazily;
 *   the map never grows without bound no matter how many keys are seen.
 */

export interface SlidingWindowRateLimiterOptions {
  /** Window length in milliseconds. */
  windowMs: number;
  /** Maximum events allowed per key within the window. */
  maxEvents: number;
  /** Injectable clock (defaults to `Date.now`). */
  now?: () => number;
  /** How often (in ms of virtual time) the stale-key sweep runs. Default 30_000. */
  pruneIntervalMs?: number;
}

export class SlidingWindowRateLimiter {
  private readonly windowMs: number;
  private readonly maxEvents: number;
  private readonly nowFn: () => number;
  private readonly pruneIntervalMs: number;
  private readonly events = new Map<string, number[]>();
  private lastPruneAt = 0;

  constructor(options: SlidingWindowRateLimiterOptions) {
    if (!Number.isFinite(options.windowMs) || options.windowMs <= 0) {
      throw new Error("windowMs must be a positive finite number");
    }
    if (!Number.isInteger(options.maxEvents) || options.maxEvents <= 0) {
      throw new Error("maxEvents must be a positive integer");
    }
    this.windowMs = options.windowMs;
    this.maxEvents = options.maxEvents;
    this.nowFn = options.now ?? Date.now;
    this.pruneIntervalMs = options.pruneIntervalMs ?? 30_000;
    this.lastPruneAt = this.nowFn();
  }

  /**
   * Record one event for `key`; return false (and record nothing) when the
   * key is already at its limit for the current window.
   */
  tryConsume(key: string, at: number = this.nowFn()): boolean {
    this.maybePrune(at);
    const timestamps = this.events.get(key);
    if (timestamps === undefined) {
      this.events.set(key, [at]);
      return true;
    }
    // Drop entries that fell out of the window (in-place, oldest first).
    let dropCount = 0;
    while (
      dropCount < timestamps.length &&
      timestamps[dropCount]! <= at - this.windowMs
    ) {
      dropCount++;
    }
    if (dropCount > 0) timestamps.splice(0, dropCount);
    if (timestamps.length >= this.maxEvents) {
      // Key is at its limit for the current window; keep the entry so
      // repeated floods do not re-create map churn until the window slides.
      return false;
    }
    timestamps.push(at);
    return true;
  }

  /** Forget all events for one key (or every key when omitted). */
  reset(key?: string): void {
    if (key === undefined) this.events.clear();
    else this.events.delete(key);
  }

  /** Number of keys currently tracked (post-prune; used by tests/ops). */
  size(): number {
    return this.events.size;
  }

  private maybePrune(at: number): void {
    if (at - this.lastPruneAt < this.pruneIntervalMs) return;
    this.lastPruneAt = at;
    for (const [key, timestamps] of this.events) {
      const newest = timestamps[timestamps.length - 1];
      if (newest === undefined || newest <= at - this.windowMs) {
        this.events.delete(key);
      }
    }
  }
}
