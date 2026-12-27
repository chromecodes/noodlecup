import { QuotaSnapshotSchema, type ThreadEventRecord, type ThreadRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";

const DAY_MS = 86_400_000;
const DEFAULT_SWEEP_INTERVAL_MS = 30_000;

export const AUTO_RESUME_PROMPT = "Continue where you left off after the usage limit reset.";

/** Parse an encoded `<profileId>::<modelId>` model preference safely. */
export function parseModelPreference(encoded: string | null | undefined): { profileId: string; modelId: string } | null {
  if (!encoded) return null;
  const idx = encoded.indexOf("::");
  if (idx <= 0 || idx + 2 >= encoded.length) return null;
  return { profileId: encoded.slice(0, idx), modelId: encoded.slice(idx + 2) };
}

/** Detect rate-limit / quota-exhausted failures from harness error text. */
export function isRateLimitError(message: string): boolean {
  if (!message) return false;
  return /\b(429|rate[ _-]?limit|too many requests|quota[ _-]?(?:exceeded|exhausted|limit)|usage[ _-]?limit|limit[ _-]?reached)\b/i.test(
    message,
  );
}

/**
 * Extract the earliest future `resetsAt` timestamp (ms) from a profile's real
 * `quotaSnapshotJson`. Returns `null` when unavailable or already in the past.
 */
export function extractFutureQuotaResetMs(quotaSnapshotJson: string | null | undefined, nowMs: number = Date.now()): number | null {
  if (!quotaSnapshotJson) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(quotaSnapshotJson);
  } catch {
    return null;
  }
  const snap = QuotaSnapshotSchema.safeParse(parsed);
  if (!snap.success) return null;

  const candidates: number[] = [];
  const pushIso = (iso: string | undefined) => {
    if (!iso) return;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > nowMs) candidates.push(ms);
  };
  pushIso(snap.data.resetsAt);
  for (const w of snap.data.windows ?? []) {
    pushIso(w.resetsAt);
  }
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

export interface ThreadLifecycleWorkerOptions {
  repos: Repositories;
  sendMessage?: (threadId: string, text: string) => Promise<void>;
  onThreadUpdated?: (thread: ThreadRecord) => void;
  onEventPersisted?: (event: ThreadEventRecord) => void;
  now?: () => number;
  intervalMs?: number;
  forceInTest?: boolean;
}

export interface ThreadLifecycleSweepResult {
  unsnoozed: string[];
  autoResumed: string[];
  autoResumeFailed: string[];
  autoSettled: string[];
}

/**
 * Background worker enforcing Settings → Threads policies:
 * - Timed snooze expiry
 * - Scheduled auto-resume after usage-limit reset
 * - Inactive thread auto-settle (respecting `keepThreadsWithPr`)
 * - PR merge / close auto-settle callback
 */
export class ThreadLifecycleWorker {
  private readonly repos: Repositories;
  private readonly sendMessage: ThreadLifecycleWorkerOptions["sendMessage"];
  private readonly onThreadUpdated: ThreadLifecycleWorkerOptions["onThreadUpdated"];
  private readonly onEventPersisted: ThreadLifecycleWorkerOptions["onEventPersisted"];
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly forceInTest: boolean;
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  constructor(opts: ThreadLifecycleWorkerOptions) {
    this.repos = opts.repos;
    this.sendMessage = opts.sendMessage;
    this.onThreadUpdated = opts.onThreadUpdated;
    this.onEventPersisted = opts.onEventPersisted;
    this.now = opts.now ?? (() => Date.now());
    this.intervalMs = opts.intervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
    this.forceInTest = opts.forceInTest === true;
  }

  private emitThread(thread: ThreadRecord | null): void {
    if (!thread) return;
    try { this.onThreadUpdated?.(thread); } catch { /* isolation */ }
  }

  private emitEvent(event: ThreadEventRecord): void {
    try { this.onEventPersisted?.(event); } catch { /* isolation */ }
  }

  start(): void {
    if (process.env.NODE_ENV === "test" && !this.forceInTest) return;
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, Math.max(1_000, this.intervalMs));
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Run one sweep across snoozes, auto-resumes, and inactive auto-settle. */
  async tick(nowOverride?: number): Promise<ThreadLifecycleSweepResult> {
    const result: ThreadLifecycleSweepResult = {
      unsnoozed: [],
      autoResumed: [],
      autoResumeFailed: [],
      autoSettled: [],
    };
    if (this.sweeping) return result;
    this.sweeping = true;
    try {
      const nowMs = nowOverride ?? this.now();
      const settings = this.repos.threadSettings.get();

      // 1. Timed snooze expiry
      for (const thread of this.repos.threads.listSnoozedDue(nowMs)) {
        const updated = this.repos.threads.patch(thread.id, { snoozedUntil: null });
        if (updated) {
          result.unsnoozed.push(thread.id);
          this.emitThread(updated);
        }
      }

      // 2. Scheduled auto-resume after usage-limit reset
      if (settings.resumeAfterUsageLimits) {
        for (const thread of this.repos.threads.listAutoResumeDue(nowMs)) {
          const cleared = this.repos.threads.patch(thread.id, { autoResumeAt: null });
          if (cleared) this.emitThread(cleared);

          const profile = this.repos.profiles.get(thread.profileId);
          if (!profile || profile.status === "needs_auth" || profile.status === "error") {
            const ev = this.repos.threadEvents.append(thread.id, "system", {
              type: "error",
              message: `Auto-resume skipped: profile "${profile?.name ?? thread.profileId}" is unavailable (${profile?.status ?? "missing"}).`,
            });
            this.emitEvent(ev);
            result.autoResumeFailed.push(thread.id);
            continue;
          }
          if (!this.sendMessage) {
            result.autoResumeFailed.push(thread.id);
            continue;
          }
          try {
            await this.sendMessage(thread.id, AUTO_RESUME_PROMPT);
            result.autoResumed.push(thread.id);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const ev = this.repos.threadEvents.append(thread.id, "system", {
              type: "error",
              message: `Auto-resume failed: ${msg}`,
            });
            this.emitEvent(ev);
            result.autoResumeFailed.push(thread.id);
          }
        }
      }

      // 3. Auto-settle inactive threads
      if (settings.autoSettleInactive) {
        const cutoffMs = nowMs - settings.autoSettleInactiveDays * DAY_MS;
        const due = this.repos.threads.listInactiveForAutoSettle(cutoffMs, settings.keepThreadsWithPr);
        for (const thread of due) {
          const updated = this.repos.threads.patch(thread.id, { settledAt: nowMs });
          if (updated) {
            result.autoSettled.push(thread.id);
            this.emitThread(updated);
          }
        }
      }
      return result;
    } finally {
      this.sweeping = false;
    }
  }

  /**
   * Handle a PR state transition observed by `PrWatcher`.
   * Closed PRs always settle; merged PRs settle when `settings.autoSettleMerged` is true.
   */
  handlePrStateChange(threadId: string, prState: string): ThreadRecord | null {
    const upper = prState.toUpperCase();
    if (upper !== "MERGED" && upper !== "CLOSED") return null;
    const settings = this.repos.threadSettings.get();
    if (upper === "MERGED" && !settings.autoSettleMerged) return null;
    const thread = this.repos.threads.get(threadId);
    if (!thread || thread.settledAt != null) return null;
    const updated = this.repos.threads.patch(threadId, { settledAt: this.now() });
    this.emitThread(updated);
    return updated;
  }
}
