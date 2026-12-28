import { spawn } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PrWatchRecord, PrWatchUntilState } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";

export const GITHUB_WEBHOOK_SECRET_REF = "webhooks:github:secret";

export type PrChecksState = "passed" | "failed" | "pending" | "none";
export type PrMergeableState = "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
export type PrState = "OPEN" | "MERGED" | "CLOSED";

export interface PrSnapshot {
  checksState: PrChecksState;
  reviewCount: number;
  commentCount: number;
  mergeable: PrMergeableState | null;
  prState: PrState | "UNKNOWN";
  title: string;
  url: string;
}

export type PrWakeReason =
  | "checks_failed"
  | "checks_passed"
  | "new_comments"
  | "new_reviews"
  | "merge_conflict"
  | "mergeable_changed"
  | "merged"
  | "closed";

export interface PrWakeEvent {
  reason: PrWakeReason;
  previous: {
    checksState: string | null;
    reviewCount: number;
    commentCount: number;
    mergeable: string | null;
    prState: string | null;
  };
  current: PrSnapshot;
}

export interface PrChangeDiff {
  changed: boolean;
  wakes: PrWakeEvent[];
  completed: boolean;
}

export type GhRunner = (
  args: string[],
) => Promise<{ ok: true; stdout: string } | { ok: false; error: string }>;

export interface PrWatcherOptions {
  repos: Repositories;
  sessionManager?: { sendMessage(threadId: string, text: string): Promise<void> };
  home?: string;
  env?: NodeJS.ProcessEnv;
  runGh?: GhRunner;
  now?: () => number;
  onUpdate?: (watch: PrWatchRecord) => void;
  /** Fired when a PR transitions to `MERGED` or `CLOSED`. */
  onPrStateChange?: (watch: PrWatchRecord, prState: PrState) => void;
  /** Allow timers under NODE_ENV=test (defaults false). */
  forceInTest?: boolean;
}

export interface PrWatchCheckResult {
  ok: boolean;
  watch: PrWatchRecord | null;
  changed: boolean;
  woke: boolean;
  completed: boolean;
  skipped?: boolean;
  reasons?: PrWakeReason[];
  error?: string;
}

export const PR_WATCH_BASE_POLL_MS = 60_000;
export const PR_WATCH_MAX_POLL_MS = 180_000;

const GH_PR_FIELDS = "number,state,title,url,mergeable,statusCheckRollup,reviews,comments,mergedAt";

export function runGhDefault(
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): ReturnType<GhRunner> {
  return new Promise((resolveDone) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn("gh", args, {
      cwd: opts.cwd,
      ...(opts.env ? { env: opts.env } : {}),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* already gone */ }
    }, opts.timeoutMs ?? 20_000);
    timer.unref?.();
    const finish = (result: { ok: true; stdout: string } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveDone(result);
    };
    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < 500_000) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 100_000) stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      finish({ ok: false, error: /ENOENT/.test(err.message) ? "gh CLI not installed" : err.message });
    });
    child.on("close", (code) => {
      if (code === 0) finish({ ok: true, stdout });
      else {
        finish({
          ok: false,
          error: stderr.trim().slice(0, 500) || `gh exited with code ${code ?? -1}`,
        });
      }
    });
  });
}

function deriveChecksState(rollup: unknown): PrChecksState {
  if (!Array.isArray(rollup) || rollup.length === 0) return "none";
  let pending = false;
  for (const item of rollup) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    const conclusion =
      typeof entry.conclusion === "string" ? entry.conclusion.toUpperCase() : null;
    const state = typeof entry.state === "string" ? entry.state.toUpperCase() : null;
    const status = typeof entry.status === "string" ? entry.status.toUpperCase() : null;
    if (
      conclusion !== null &&
      ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"].includes(
        conclusion,
      )
    ) {
      return "failed";
    }
    if (state !== null && ["FAILURE", "ERROR"].includes(state)) return "failed";
    if (
      (conclusion === null || conclusion === "NEUTRAL" || conclusion === "SKIPPED") &&
      (state === "PENDING" || state === "EXPECTED")
    ) {
      pending = true;
    }
    if (status !== null && status !== "COMPLETED") {
      pending = true;
    } else if (conclusion === null && status === null) {
      pending = true;
    }
  }
  return pending ? "pending" : "passed";
}

function normalizeMergeable(raw: unknown): PrMergeableState | null {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  if (upper === "MERGEABLE" || upper === "CONFLICTING" || upper === "UNKNOWN") return upper;
  return null;
}

function normalizePrState(raw: unknown): PrState | "UNKNOWN" {
  if (typeof raw !== "string") return "UNKNOWN";
  const upper = raw.trim().toUpperCase();
  if (upper === "OPEN" || upper === "MERGED" || upper === "CLOSED") return upper;
  return "UNKNOWN";
}

/** Parse `gh pr view --json ...` stdout into a normalized snapshot. */
export function parsePrSnapshotFromGh(stdout: string): PrSnapshot | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { error: "gh returned invalid JSON" };
  }
  if (typeof parsed !== "object" || parsed === null) return { error: "gh returned an empty PR payload" };
  const obj = parsed as Record<string, unknown>;
  const prState = normalizePrState(obj.state);
  const merged = typeof obj.mergedAt === "string" && obj.mergedAt.trim().length > 0;
  const effectiveState: PrState | "UNKNOWN" = merged ? "MERGED" : prState;
  return {
    checksState: deriveChecksState(obj.statusCheckRollup),
    reviewCount: Array.isArray(obj.reviews) ? obj.reviews.length : 0,
    commentCount: Array.isArray(obj.comments) ? obj.comments.length : 0,
    mergeable: normalizeMergeable(obj.mergeable),
    prState: effectiveState,
    title: typeof obj.title === "string" ? obj.title : "",
    url: typeof obj.url === "string" ? obj.url : "",
  };
}

/** True when the snapshot satisfies the watch's completion condition. */
export function isPrWatchTerminal(untilState: PrWatchUntilState, snapshot: Pick<PrSnapshot, "checksState" | "prState">): boolean {
  if (untilState === "merged") return snapshot.prState === "MERGED";
  return snapshot.checksState === "passed" || snapshot.checksState === "failed";
}

/**
 * Pure state-transition diff between the previously persisted snapshot and a
 * fresh snapshot. Only real transitions wake the thread; baseline snapshots
 * (lastCheckedAt === null) never wake.
 */
export function diffPrWatchSnapshot(
  watch: Pick<
    PrWatchRecord,
    | "untilState"
    | "lastCheckedAt"
    | "lastChecksState"
    | "lastReviewCount"
    | "lastCommentCount"
    | "lastMergeable"
    | "lastPrState"
  >,
  snapshot: PrSnapshot,
): PrChangeDiff {
  const completed = isPrWatchTerminal(watch.untilState, snapshot);
  if (watch.lastCheckedAt === null) {
    return { changed: false, wakes: [], completed };
  }
  const wakes: PrWakeEvent[] = [];
  const push = (reason: PrWakeReason) =>
    wakes.push({
      reason,
      previous: {
        checksState: watch.lastChecksState,
        reviewCount: watch.lastReviewCount,
        commentCount: watch.lastCommentCount,
        mergeable: watch.lastMergeable,
        prState: watch.lastPrState,
      },
      current: snapshot,
    });
  if (watch.lastChecksState !== snapshot.checksState) {
    if (snapshot.checksState === "failed") push("checks_failed");
    else if (snapshot.checksState === "passed") push("checks_passed");
  }
  if (snapshot.commentCount > watch.lastCommentCount) push("new_comments");
  if (snapshot.reviewCount > watch.lastReviewCount) push("new_reviews");
  if (watch.lastMergeable !== snapshot.mergeable && watch.lastMergeable !== null) {
    if (snapshot.mergeable === "CONFLICTING") push("merge_conflict");
    else if (watch.lastMergeable === "CONFLICTING") push("mergeable_changed");
  }
  if (watch.lastPrState !== snapshot.prState) {
    if (snapshot.prState === "MERGED") push("merged");
    else if (snapshot.prState === "CLOSED") push("closed");
  }
  return { changed: wakes.length > 0, wakes, completed };
}

export function describePrWake(watch: Pick<PrWatchRecord, "repository" | "prNumber" | "url">, event: PrWakeEvent): string {
  const label = `${watch.repository}#${watch.prNumber}`;
  const link = watch.url || event.current.url;
  switch (event.reason) {
    case "checks_failed":
      return `PR ${label} checks failed (${link})`;
    case "checks_passed":
      return `PR ${label} checks passed (${link})`;
    case "new_comments":
      return `PR ${label} has ${event.current.commentCount - event.previous.commentCount} new comment(s) (${link})`;
    case "new_reviews":
      return `PR ${label} has ${event.current.reviewCount - event.previous.reviewCount} new review(s) (${link})`;
    case "merge_conflict":
      return `PR ${label} now has merge conflicts (${link})`;
    case "mergeable_changed":
      return `PR ${label} conflict state changed to ${event.current.mergeable ?? "unknown"} (${link})`;
    case "merged":
      return `PR ${label} was merged (${link})`;
    case "closed":
      return `PR ${label} was closed (${link})`;
  }
}

/** Verify GitHub's `X-Hub-Signature-256` header against the raw request bytes. */
export function verifyGithubWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined | null,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false;
  const match = /^sha256=([a-f0-9]{64})$/i.exec(signatureHeader.trim());
  if (!match) return false;
  const expected = createHmac("sha256", secret)
    .update(typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody)
    .digest("hex");
  const provided = match[1]!.toLowerCase();
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Extract `(repository, prNumber)` pairs addressed by a GitHub webhook event. */
export function extractWebhookPrTargets(
  event: string,
  payload: unknown,
): Array<{ repository: string; prNumber: number }> {
  if (typeof payload !== "object" || payload === null) return [];
  const obj = payload as Record<string, unknown>;
  const repoObj = obj.repository as Record<string, unknown> | undefined;
  const repository =
    repoObj && typeof repoObj.full_name === "string" ? repoObj.full_name.trim() : "";
  if (!repository) return [];
  const targets: Array<{ repository: string; prNumber: number }> = [];
  const add = (num: unknown) => {
    if (typeof num === "number" && Number.isInteger(num) && num > 0) {
      if (!targets.some((t) => t.prNumber === num)) targets.push({ repository, prNumber: num });
    }
  };
  if (event === "pull_request" || event === "pull_request_review" || event === "pull_request_review_comment" || event === "pull_request_synchronize") {
    const pr = obj.pull_request as Record<string, unknown> | undefined;
    add(pr?.number);
  } else if (event === "issue_comment") {
    const issue = obj.issue as Record<string, unknown> | undefined;
    if (issue && typeof issue === "object" && issue.pull_request) add(issue.number);
  } else if (event === "check_run") {
    const run = obj.check_run as Record<string, unknown> | undefined;
    const prs = run?.pull_requests;
    if (Array.isArray(prs)) for (const pr of prs) if (pr && typeof pr === "object") add((pr as Record<string, unknown>).number);
  } else if (event === "check_suite") {
    const suite = obj.check_suite as Record<string, unknown> | undefined;
    const prs = suite?.pull_requests;
    if (Array.isArray(prs)) for (const pr of prs) if (pr && typeof pr === "object") add((pr as Record<string, unknown>).number);
  }
  return targets;
}

/**
 * Adaptive PR watcher: polls `gh pr view` (or reacts to verified GitHub
 * webhooks), diffs against the persisted snapshot, wakes the owning thread
 * exactly once per real transition, and broadcasts watch updates.
 */
export class PrWatcher {
  private readonly repos: Repositories;
  private readonly sessionManager: PrWatcherOptions["sessionManager"];
  private readonly home: string;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly gh: GhRunner;
  private readonly now: () => number;
  private readonly onUpdate: ((watch: PrWatchRecord) => void) | undefined;
  private readonly onPrStateChange: ((watch: PrWatchRecord, prState: PrState) => void) | undefined;
  private readonly forceInTest: boolean;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly checking = new Set<string>();
  private started = false;

  constructor(opts: PrWatcherOptions) {
    this.repos = opts.repos;
    this.sessionManager = opts.sessionManager;
    this.home = opts.home ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
    this.env = opts.env;
    this.now = opts.now ?? (() => Date.now());
    this.onUpdate = opts.onUpdate;
    this.onPrStateChange = opts.onPrStateChange;
    this.forceInTest = opts.forceInTest === true;
    this.gh =
      opts.runGh ??
      ((args) => runGhDefault(args, { cwd: existsSync(this.home) ? this.home : process.cwd(), ...(this.env ? { env: this.env } : {}) }));
  }

  private emitUpdate(watch: PrWatchRecord): void {
    try { this.onUpdate?.(watch); } catch { /* isolation */ }
  }

  private clearTimer(id: string): void {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
  }

  private schedule(watch: PrWatchRecord): void {
    this.clearTimer(watch.id);
    if (!this.started || watch.status !== "watching") return;
    const delay = Math.max(15_000, Math.min(600_000, watch.pollIntervalMs || PR_WATCH_BASE_POLL_MS));
    const timer = setTimeout(() => {
      this.timers.delete(watch.id);
      void this.checkWatch(watch.id).finally(() => {
        const latest = this.repos.prWatches.get(watch.id);
        if (latest && latest.status === "watching") this.schedule(latest);
      });
    }, delay);
    timer.unref?.();
    this.timers.set(watch.id, timer);
  }

  /** Start adaptive polling (honest no-op under NODE_ENV=test unless forced). */
  start(): void {
    if (process.env.NODE_ENV === "test" && !this.forceInTest) return;
    if (this.started) return;
    this.started = true;
    for (const watch of this.repos.prWatches.listActive()) this.schedule(watch);
  }

  stop(): void {
    this.started = false;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  list(filter: { threadId?: string; status?: "watching" | "completed" | "paused"; limit?: number } = {}): PrWatchRecord[] {
    return this.repos.prWatches.list(filter);
  }

  addWatch(actorId: string, input: Parameters<Repositories["prWatches"]["create"]>[1]): PrWatchRecord {
    const existing = this.repos.prWatches.findByThreadPr(input.threadId, input.repository, input.prNumber);
    if (existing) {
      if (existing.status !== "watching" && existing.untilState === (input.untilState ?? "checks")) {
        // Re-arm a completed/paused watch for the same PR.
        const rearmed = this.repos.prWatches.patch(existing.id, {
          status: "watching",
          lastCheckedAt: null,
          pollIntervalMs: input.pollIntervalMs ?? existing.pollIntervalMs,
        });
        if (rearmed) {
          this.emitUpdate(rearmed);
          this.schedule(rearmed);
          return rearmed;
        }
      }
      return existing;
    }
    const watch = this.repos.prWatches.create(actorId, input);
    this.schedule(watch);
    return watch;
  }

  removeWatch(id: string): boolean {
    const existing = this.repos.prWatches.get(id);
    if (!existing) return false;
    this.clearTimer(id);
    return this.repos.prWatches.delete(id);
  }

  private async fetchSnapshot(watch: PrWatchRecord): Promise<PrSnapshot | { error: string }> {
    const res = await this.gh([
      "pr",
      "view",
      String(watch.prNumber),
      "--repo",
      watch.repository,
      "--json",
      GH_PR_FIELDS,
    ]);
    if (!res.ok) return { error: res.error };
    return parsePrSnapshotFromGh(res.stdout);
  }

  private async wake(threadId: string, text: string): Promise<boolean> {
    if (!this.sessionManager) return false;
    try {
      await this.sessionManager.sendMessage(threadId, text);
      return true;
    } catch {
      return false;
    }
  }

  async checkWatch(id: string, opts: { manual?: boolean } = {}): Promise<PrWatchCheckResult> {
    const watch = this.repos.prWatches.get(id);
    if (!watch) {
      return { ok: false, watch: null, changed: false, woke: false, completed: false, error: "watch not found" };
    }
    if (watch.status !== "watching") {
      return { ok: true, watch, changed: false, woke: false, completed: watch.status === "completed", skipped: true };
    }
    if (this.checking.has(id)) {
      return { ok: true, watch, changed: false, woke: false, completed: false, skipped: true };
    }
    this.checking.add(id);
    try {
      const snap = await this.fetchSnapshot(watch);
      if ("error" in snap) {
        const base = watch.pollIntervalMs || PR_WATCH_BASE_POLL_MS;
        const nextInterval = Math.min(PR_WATCH_MAX_POLL_MS, Math.max(base, Math.round(base * 1.5)));
        const patched = this.repos.prWatches.patch(id, { pollIntervalMs: nextInterval });
        if (patched) this.emitUpdate(patched);
        return {
          ok: false,
          watch: patched ?? watch,
          changed: false,
          woke: false,
          completed: false,
          error: snap.error,
        };
      }
      const diff = diffPrWatchSnapshot(watch, snap);
      const nowMs = this.now();
      const base = watch.pollIntervalMs > 0 ? watch.pollIntervalMs : PR_WATCH_BASE_POLL_MS;
      const status = diff.completed ? "completed" : "watching";
      const isBaseline = watch.lastCheckedAt === null;
      let nextInterval: number;
      if (diff.changed) nextInterval = base;
      else if (isBaseline) nextInterval = base;
      else nextInterval = Math.min(PR_WATCH_MAX_POLL_MS, Math.max(base, Math.round(watch.pollIntervalMs * 2)));
      const patched = this.repos.prWatches.patch(id, {
        status,
        lastChecksState: snap.checksState,
        lastReviewCount: snap.reviewCount,
        lastCommentCount: snap.commentCount,
        lastMergeable: snap.mergeable,
        lastPrState: snap.prState,
        lastCheckedAt: nowMs,
        pollIntervalMs: nextInterval,
      });
      const updated = patched ?? { ...watch, status, lastCheckedAt: nowMs };
      this.emitUpdate(updated);

      if (status !== "watching") this.clearTimer(id);

      if (!isBaseline && (snap.prState === "MERGED" || snap.prState === "CLOSED") && watch.lastPrState !== snap.prState) {
        try { this.onPrStateChange?.(updated, snap.prState); } catch { /* isolation */ }
      }

      let woke = false;
      const reasons: PrWakeReason[] = [];
      if (diff.wakes.length > 0 && !isBaseline) {
        // Deduplicate wake reasons per run (new comments + new reviews share a single message).
        const lines = diff.wakes.map((event) => describePrWake(updated, event));
        const unique = [...new Set(lines)];
        for (const event of diff.wakes) reasons.push(event.reason);
        woke = await this.wake(
          watch.threadId,
          `[Noodlecup PR watch] ${unique.join("; ")} (watch ${watch.id})`,
        );
      }
      if (status === "watching" && this.started) this.schedule(updated);
      return {
        ok: true,
        watch: updated,
        changed: diff.changed,
        woke,
        completed: diff.completed,
        reasons,
      };
    } finally {
      this.checking.delete(id);
    }
  }

  async checkAll(): Promise<PrWatchCheckResult[]> {
    const active = this.repos.prWatches.listActive();
    const results: PrWatchCheckResult[] = [];
    for (const watch of active) {
      results.push(await this.checkWatch(watch.id));
    }
    return results;
  }

  /** React to a verified GitHub webhook event by checking matching watches. */
  async handleWebhookEvent(event: string, payload: unknown): Promise<{ matched: number; checked: string[]; results: PrWatchCheckResult[] }> {
    const targets = extractWebhookPrTargets(event, payload);
    const checked: string[] = [];
    const results: PrWatchCheckResult[] = [];
    for (const target of targets) {
      const watches = this.repos.prWatches
        .list({ status: "watching", limit: 500 })
        .filter((w) => w.repository === target.repository && w.prNumber === target.prNumber);
      for (const watch of watches) {
        checked.push(watch.id);
        results.push(await this.checkWatch(watch.id, { manual: true }));
      }
    }
    return { matched: checked.length, checked, results };
  }
}
