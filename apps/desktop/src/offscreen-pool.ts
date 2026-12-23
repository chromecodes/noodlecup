/**
 * Bounded concurrency pool for offscreen (hidden) scraping worker tabs.
 * Pure Node — Electron view creation lives in BrowserHost / callers.
 *
 * Zero-waste guarantees:
 * - at most `maxConcurrent` (default 4) workers run at once;
 * - queued tasks wait in FIFO order;
 * - every task receives an AbortSignal and is aborted on timeout (default
 *   60s) or pool shutdown so hidden windows are destroyed immediately;
 * - closing the pool rejects queued work and aborts active workers.
 */

export const OFFSCREEN_MAX_CONCURRENT = 4;
export const OFFSCREEN_TASK_TIMEOUT_MS = 60_000;

export interface OffscreenPoolOptions {
  maxConcurrent?: number;
  taskTimeoutMs?: number;
}

interface QueueItem<T> {
  task: (signal: AbortSignal) => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  timeoutMs: number;
}

export class OffscreenPool {
  private readonly max: number;
  private readonly defaultTimeoutMs: number;
  private readonly queue: Array<QueueItem<unknown>> = [];
  private readonly active = new Map<AbortController, ReturnType<typeof setTimeout>>();
  private closed = false;

  constructor(options: OffscreenPoolOptions = {}) {
    const max = options.maxConcurrent ?? OFFSCREEN_MAX_CONCURRENT;
    this.max = Number.isInteger(max) && max > 0 ? max : OFFSCREEN_MAX_CONCURRENT;
    const timeout = options.taskTimeoutMs ?? OFFSCREEN_TASK_TIMEOUT_MS;
    this.defaultTimeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : OFFSCREEN_TASK_TIMEOUT_MS;
  }

  get maxConcurrent(): number {
    return this.max;
  }

  get activeCount(): number {
    return this.active.size;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Run a task once a worker slot is free. Auto-releases the slot on settle. */
  run<T>(task: (signal: AbortSignal) => Promise<T>, opts: { timeoutMs?: number } = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error("offscreen pool is closed"));
    const timeoutMs =
      typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? Math.min(opts.timeoutMs, 300_000)
        : this.defaultTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        task,
        resolve: resolve as (value: unknown) => void,
        reject,
        timeoutMs,
      });
      this.pump();
    });
  }

  /** Abort active workers, reject queued tasks, and stop accepting work. */
  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    const items = this.queue.splice(0, this.queue.length);
    for (const item of items) item.reject(new Error("offscreen pool is closed"));
    for (const [controller, timer] of this.active) {
      clearTimeout(timer);
      controller.abort(new Error("offscreen pool is closed"));
    }
    return Promise.resolve();
  }

  private pump(): void {
    while (!this.closed && this.active.size < this.max && this.queue.length > 0) {
      const item = this.queue.shift()!;
      this.execute(item);
    }
  }

  private execute(item: QueueItem<unknown>): void {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error("offscreen task timed out"));
    }, item.timeoutMs);
    timer.unref?.();
    this.active.set(controller, timer);

    let settled = false;
    const finish = (deliver: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this.active.delete(controller);
      deliver();
      this.pump();
    };
    const abortPromise = new Promise<never>((_resolve, reject) => {
      const onAbort = () => {
        const reason = controller.signal.reason;
        reject(reason instanceof Error ? reason : new Error("offscreen task aborted"));
      };
      if (controller.signal.aborted) onAbort();
      else controller.signal.addEventListener("abort", onAbort, { once: true });
    });
    let taskPromise: Promise<unknown>;
    try {
      taskPromise = Promise.resolve(item.task(controller.signal));
    } catch (error) {
      taskPromise = Promise.reject(error);
    }
    // Avoid an unhandled rejection if the task rejects after abort won the race.
    taskPromise.catch(() => {});
    Promise.race([taskPromise, abortPromise]).then(
      (value) => finish(() => item.resolve(value)),
      (error) => finish(() => item.reject(error instanceof Error ? error : new Error(String(error)))),
    );
  }
}
