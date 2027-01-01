/**
 * Deterministic stream coalescer for 2G / Cloudflare free-tier budgets
 * (blueprint §2.5): batches streaming delta items over a short window and
 * flushes immediately on latency-sensitive kinds, so token streams cost
 * ~4–7 frames/s instead of hundreds.
 *
 * The clock/scheduler is fully injected (`now`, `setTimer`, `clearTimer`)
 * so tests run instantaneously with `createManualClock()` — zero real
 * sleeps, zero flakes.
 */

export interface CoalescerClock {
  now(): number;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface ManualClock extends CoalescerClock {
  /** Advance virtual time, running every due timer in schedule order. */
  advance(ms: number): number;
  readonly currentTime: number;
  pendingTimerCount(): number;
}

/**
 * Deterministic clock for tests: timers only run when `advance` is called,
 * so coalescer windows execute instantaneously and in exact order.
 */
export function createManualClock(startAt = 0): ManualClock {
  let now = startAt;
  let nextId = 1;
  interface TimerTask {
    id: number;
    at: number;
    callback: () => void;
  }
  const tasks: TimerTask[] = [];
  const clock: ManualClock = {
    get currentTime() {
      return now;
    },
    now() {
      return now;
    },
    setTimer(callback, ms) {
      const task: TimerTask = { id: nextId++, at: now + Math.max(0, ms), callback };
      // Insert keeping (at, id) order — stable, deterministic firing.
      let insertAt = 0;
      while (insertAt < tasks.length) {
        const t = tasks[insertAt];
        if (t === undefined || t.at > task.at) break;
        insertAt += 1;
      }
      tasks.splice(insertAt, 0, task);
      return task;
    },
    clearTimer(handle) {
      const index = tasks.findIndex((t) => t === handle);
      if (index >= 0) tasks.splice(index, 1);
    },
    advance(ms) {
      if (ms < 0) throw new RangeError("advance() requires a non-negative duration");
      const target = now + ms;
      for (;;) {
        const next = tasks[0];
        if (next === undefined || next.at > target) break;
        tasks.shift();
        now = Math.max(now, next.at);
        next.callback();
      }
      now = target;
      return now;
    },
    pendingTimerCount() {
      return tasks.length;
    },
  };
  return clock;
}

/** Real clock for production callers (Node, WebView, Workers all qualify). */
export function createDefaultClock(): CoalescerClock {
  return {
    now: () => Date.now(),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
}

export interface CoalescerItem {
  /** Logical stream the item belongs to; batches never mix streams. */
  streamId: string;
  /** Application kind; non-delta kinds flush immediately. */
  kind: string;
  payload: Uint8Array;
  /** Optional item timestamp (ms); defaults to `clock.now()` at flush. */
  ts?: number;
}

export interface CoalescedBatch {
  streamId: string;
  items: CoalescerItem[];
  bytes: number;
  startedAt: number;
  endedAt: number;
}

/** Latency-sensitive kinds that always flush immediately (§2.5). */
export const DEFAULT_IMMEDIATE_KINDS: readonly string[] = [
  "tool-call",
  "permission",
  "done",
  "error",
  "cancel",
];

export const DEFAULT_WINDOW_MS = 200;
export const WINDOW_MIN_MS = 150;
export const WINDOW_MAX_MS = 250;
export const DEFAULT_MAX_BYTES = 32 * 1024;
export const DEFAULT_MAX_ITEMS = 256;

export interface StreamCoalescerOptions {
  clock: CoalescerClock;
  /** Called synchronously with one batch per touched stream, in order. */
  onFlush: (batches: CoalescedBatch[]) => void;
  /** Coalescing window; clamped to [150, 250] ms. Default 200. */
  windowMs?: number;
  /** Flush when adding an item would exceed this buffer size. */
  maxBytes?: number;
  /** Flush when adding an item would exceed this buffer item count. */
  maxItems?: number;
  /** Kinds that trigger an immediate flush. Default DEFAULT_IMMEDIATE_KINDS. */
  immediateKinds?: ReadonlySet<string> | readonly string[];
}

/**
 * Batches items per stream. Flush triggers: window expiry, immediate-kind
 * arrival, byte/item caps, and `dispose()`. Items are never split; batches
 * split only at item boundaries.
 */
export class StreamCoalescer {
  private readonly clock: CoalescerClock;
  private readonly onFlush: (batches: CoalescedBatch[]) => void;
  private readonly windowMs: number;
  private readonly maxBytes: number;
  private readonly maxItems: number;
  private readonly immediate: ReadonlySet<string>;
  private buffer: CoalescerItem[] = [];
  private bufferBytes = 0;
  private timer: unknown = null;
  private disposed = false;

  constructor(options: StreamCoalescerOptions) {
    if (typeof options.onFlush !== "function") {
      throw new TypeError("StreamCoalescer requires an onFlush callback");
    }
    this.clock = options.clock;
    this.onFlush = options.onFlush;
    const requested = options.windowMs ?? DEFAULT_WINDOW_MS;
    if (!Number.isFinite(requested)) throw new RangeError("windowMs must be finite");
    this.windowMs = Math.round(
      Math.min(WINDOW_MAX_MS, Math.max(WINDOW_MIN_MS, requested)),
    );
    this.maxBytes = Math.max(1, Math.floor(options.maxBytes ?? DEFAULT_MAX_BYTES));
    this.maxItems = Math.max(1, Math.floor(options.maxItems ?? DEFAULT_MAX_ITEMS));
    this.immediate = new Set(options.immediateKinds ?? DEFAULT_IMMEDIATE_KINDS);
  }

  get pendingItemCount(): number {
    return this.buffer.length;
  }

  get pendingByteCount(): number {
    return this.bufferBytes;
  }

  get window(): number {
    return this.windowMs;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * Buffer one item. Oversized single items (> maxBytes) flush alone and
   * immediately; adding an item that would overflow the cap flushes the
   * buffer first; immediate kinds flush everything in arrival order.
   */
  push(item: CoalescerItem): void {
    if (this.disposed) throw new Error("StreamCoalescer is disposed");
    if (typeof item.streamId !== "string" || item.streamId.length === 0) {
      throw new TypeError("CoalescerItem.streamId must be a non-empty string");
    }
    if (!(item.payload instanceof Uint8Array)) {
      throw new TypeError("CoalescerItem.payload must be a Uint8Array");
    }
    const bytes = item.payload.byteLength;
    const overflows =
      this.buffer.length > 0 &&
      (this.bufferBytes + bytes > this.maxBytes || this.buffer.length + 1 > this.maxItems);
    if (overflows) this.flush();
    this.buffer.push(item);
    this.bufferBytes += bytes;
    if (this.buffer.length === 1) this.scheduleTimer();
    if (this.immediate.has(item.kind) || bytes > this.maxBytes) this.flush();
  }

  /** Flush all buffered items now (one batch per touched stream). */
  flush(): void {
    if (this.timer !== null) {
      this.clock.clearTimer(this.timer);
      this.timer = null;
    }
    if (this.buffer.length === 0) return;
    const now = this.clock.now();
    const order: string[] = [];
    const byStream = new Map<string, CoalescedBatch>();
    for (const item of this.buffer) {
      const ts = item.ts ?? now;
      let batch = byStream.get(item.streamId);
      if (batch === undefined) {
        batch = { streamId: item.streamId, items: [], bytes: 0, startedAt: ts, endedAt: ts };
        byStream.set(item.streamId, batch);
        order.push(item.streamId);
      }
      batch.items.push(item);
      batch.bytes += item.payload.byteLength;
      if (ts < batch.startedAt) batch.startedAt = ts;
      if (ts > batch.endedAt) batch.endedAt = ts;
    }
    this.buffer = [];
    this.bufferBytes = 0;
    this.onFlush(order.map((streamId) => byStream.get(streamId) as CoalescedBatch));
  }

  /** Final flush; the coalescer rejects further pushes. */
  dispose(): void {
    if (this.disposed) return;
    this.flush();
    this.disposed = true;
  }

  private scheduleTimer(): void {
    if (this.timer !== null) return;
    this.timer = this.clock.setTimer(() => {
      this.timer = null;
      this.flush();
    }, this.windowMs);
  }
}
