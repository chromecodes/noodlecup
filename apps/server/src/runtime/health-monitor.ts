import type { HealthMonitorRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { executeSafeHttpRequest } from "./http-request.js";

/**
 * Safe periodic endpoint health checker (priority-dev-tools blueprint D3).
 *
 * - Reuses the `http-request.ts` SSRF/allowlist enforcement: every check runs
 *   through `executeSafeHttpRequest`, so non-loopback targets are rejected
 *   honestly unless `allowRemote` is explicitly enabled on the service.
 * - The scheduler is paused entirely when `NODE_ENV === "test"` or `VITEST`
 *   is set; `start()` is a no-op there and `stop()` is always clean.
 * - Every result is honest: `lastOk`/`lastStatus`/`lastLatencyMs` stay `null`
 *   until a real check ran, and failures persist `lastError` verbatim
 *   (bounded, secret-scrubbed by the http layer).
 * - Emits `onUpdate(monitor)` after every persisted check so the app can
 *   broadcast `{ type: "health_monitor_updated", monitor }` over WS.
 */

const TICK_INTERVAL_MS = 15_000;
const MAX_CONCURRENT_CHECKS = 3;
const MAX_ERROR_CHARS = 500;

export function healthSchedulerPaused(): boolean {
  return process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);
}

export interface HealthMonitorServiceOptions {
  repos: Repositories;
  /** Called after each persisted check (wire to the WS broadcastAll). */
  onUpdate?: (monitor: HealthMonitorRecord) => void;
  /** Explicitly allow non-loopback monitor URLs (default: loopback-only). */
  allowRemote?: boolean;
  /** Injectable timer interval for tests (default 15s). */
  tickIntervalMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
  /** Injectable single-check runner (tests); default performs a real HTTP check. */
  checkOnce?: (monitor: HealthMonitorRecord) => Promise<HealthMonitorCheckOutcome>;
}

export interface HealthMonitorCheckOutcome {
  ok: boolean;
  status: number | null;
  latencyMs: number | null;
  error: string | null;
}

export class HealthMonitorService {
  private readonly repos: Repositories;
  private readonly onUpdate: (monitor: HealthMonitorRecord) => void;
  private readonly allowRemote: boolean;
  private readonly tickIntervalMs: number;
  private readonly now: () => number;
  private readonly checkOnceFn: (monitor: HealthMonitorRecord) => Promise<HealthMonitorCheckOutcome>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking = false;
  private stopped = false;

  constructor(opts: HealthMonitorServiceOptions) {
    this.repos = opts.repos;
    this.onUpdate = opts.onUpdate ?? (() => {});
    this.allowRemote = opts.allowRemote === true;
    this.tickIntervalMs = opts.tickIntervalMs ?? TICK_INTERVAL_MS;
    this.now = opts.now ?? (() => Date.now());
    this.checkOnceFn = opts.checkOnce ?? ((monitor) => this.httpCheck(monitor));
  }

  /**
   * Start the periodic scheduler. No-op when paused (test environments) or
   * already running. Never throws.
   */
  start(): void {
    if (this.timer || this.stopped || healthSchedulerPaused()) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickIntervalMs);
    // Do not hold the process open just for health checks.
    this.timer.unref?.();
  }

  /** Stop the scheduler; in-flight checks finish but nothing new is scheduled. */
  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Whether the periodic scheduler currently holds a timer. */
  isRunning(): boolean {
    return this.timer !== null;
  }

  /** One scheduler pass: check every due monitor with bounded concurrency. */
  async tick(nowMs: number = this.now()): Promise<number> {
    if (this.checking) return 0;
    this.checking = true;
    try {
      const due = this.repos.healthMonitors.listDue(nowMs);
      let checked = 0;
      const queue = [...due];
      const workers = Array.from({ length: Math.min(MAX_CONCURRENT_CHECKS, queue.length) }, async () => {
        for (;;) {
          const monitor = queue.shift();
          if (!monitor || this.stopped) return;
          await this.checkMonitor(monitor);
          checked += 1;
        }
      });
      await Promise.all(workers);
      return checked;
    } finally {
      this.checking = false;
    }
  }

  /**
   * Run an immediate check for one monitor id (also used by
   * `POST /api/health-monitors/:id/check` and the `health_check_now` MCP
   * tool). Throws only when the monitor does not exist; check failures are
   * persisted honestly on the record.
   */
  async checkNow(id: string): Promise<HealthMonitorRecord> {
    const monitor = this.repos.healthMonitors.get(id);
    if (!monitor) throw new Error(`Health monitor not found: ${id}`);
    await this.checkMonitor(monitor);
    const updated = this.repos.healthMonitors.get(id);
    if (!updated) throw new Error(`Health monitor not found: ${id}`);
    return updated;
  }

  /** Execute one real HTTP check against the monitor URL (SSRF-guarded). */
  private async httpCheck(monitor: HealthMonitorRecord): Promise<HealthMonitorCheckOutcome> {
    const start = Date.now();
    try {
      const res = await executeSafeHttpRequest({
        url: monitor.url,
        method: "GET",
        timeoutMs: monitor.timeoutMs,
        allowRemote: this.allowRemote,
        maxOutputChars: 500,
      });
      return {
        ok: res.status === monitor.expectedStatus,
        status: res.status,
        latencyMs: res.latencyMs,
        error:
          res.status === monitor.expectedStatus
            ? null
            : `expected status ${monitor.expectedStatus}, got ${res.status}`,
      };
    } catch (err) {
      return {
        ok: false,
        status: null,
        latencyMs: Math.max(0, Date.now() - start),
        error: (err instanceof Error ? err.message : String(err)).slice(0, MAX_ERROR_CHARS),
      };
    }
  }

  private async checkMonitor(monitor: HealthMonitorRecord): Promise<HealthMonitorRecord | null> {
    let outcome: HealthMonitorCheckOutcome;
    try {
      outcome = await this.checkOnceFn(monitor);
    } catch (err) {
      outcome = {
        ok: false,
        status: null,
        latencyMs: null,
        error: (err instanceof Error ? err.message : String(err)).slice(0, MAX_ERROR_CHARS),
      };
    }
    const updated = this.repos.healthMonitors.recordCheckResult(monitor.id, {
      lastStatus: outcome.status,
      lastLatencyMs: outcome.latencyMs,
      lastOk: outcome.ok,
      lastError: outcome.error,
      lastCheckedAt: this.now(),
    });
    if (updated) this.onUpdate(updated);
    return updated;
  }
}
