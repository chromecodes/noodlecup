import { existsSync } from "node:fs";
import type {
  NormalizedEvent,
  PermissionMode,
  ThreadEventRecord,
  ThreadNotifyParent,
  ThreadRecord,
  ThreadVisibility,
  WorkspaceMode,
} from "@noodlecup/domain";
import type { Repositories, SubagentThreadSummary } from "@noodlecup/db";
import { redactSecrets } from "../security/redact.js";
import type { WorktreeHandoff } from "./orchestration/worktree-handoff.js";
import { resolveWorktreePath } from "./orchestration/worktree-handoff.js";
import { parseModelPreference } from "./thread-lifecycle.js";

export const DEFAULT_SUBAGENT_MAX_DEPTH = 4;
export const DEFAULT_SUBAGENT_WAIT_TIMEOUT_MS = 120_000;
export const MIN_SUBAGENT_WAIT_TIMEOUT_MS = 1_000;
export const MAX_SUBAGENT_WAIT_TIMEOUT_MS = 600_000;

export interface TurnSettledOutcome {
  status: "idle" | "error";
  error?: string | null;
  lastAssistantText?: string | null;
  cancelled?: boolean;
}

export interface SubagentSessionDriver {
  sendMessage: (
    threadId: string,
    text: string,
    opts?: { skipUserMessage?: boolean },
  ) => Promise<void>;
  cancel: (threadId: string) => Promise<void>;
  isRunning: (threadId: string) => boolean;
}

export interface SpawnSubagentInput {
  task: string;
  parentThreadId?: string | null;
  callerThreadId?: string | null;
  title?: string;
  projectId?: string | null;
  profileId?: string;
  model?: string | null;
  effort?: string | null;
  permissionMode?: PermissionMode;
  workspaceMode?: WorkspaceMode;
  branchName?: string;
  visibility?: ThreadVisibility;
  notifyParent?: ThreadNotifyParent;
  wait?: boolean;
  timeoutMs?: number;
  actorId?: string;
}

export interface SpawnSubagentResult {
  ok: boolean;
  status: string;
  thread: ThreadRecord;
  worktreePath: string | null;
  lastAssistantText: string | null;
  error: string | null;
  timedOut: boolean;
}

export interface SubagentStatusResult {
  thread: ThreadRecord;
  status: string;
  eventCount: number;
  lastAssistantText: string | null;
  lastError: string | null;
  childCount: number;
}

function summarizeText(raw: string | null | undefined, maxChars = 400): string {
  if (!raw) return "";
  const redacted = redactSecrets(raw).replace(/\s+/g, " ").trim();
  if (redacted.length <= maxChars) return redacted;
  return `${redacted.slice(0, maxChars - 1)}…`;
}

function extractLastAssistantText(events: readonly ThreadEventRecord[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!;
    if (ev.type === "assistant_message") {
      try {
        const parsed = JSON.parse(ev.payloadJson) as { text?: unknown };
        if (typeof parsed.text === "string" && parsed.text.trim()) return parsed.text;
      } catch {
        /* ignore malformed payload */
      }
    }
  }
  let deltaAccum = "";
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!;
    if (ev.type === "assistant_delta") {
      try {
        const parsed = JSON.parse(ev.payloadJson) as { text?: unknown };
        if (typeof parsed.text === "string") deltaAccum = parsed.text + deltaAccum;
      } catch {
        /* ignore malformed payload */
      }
    } else if (deltaAccum) {
      break;
    }
  }
  return deltaAccum.trim() ? deltaAccum : null;
}

function clampTimeoutMs(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_SUBAGENT_WAIT_TIMEOUT_MS;
  return Math.min(MAX_SUBAGENT_WAIT_TIMEOUT_MS, Math.max(MIN_SUBAGENT_WAIT_TIMEOUT_MS, Math.floor(raw)));
}

/**
 * First-class thread-native subagent lifecycle service.
 *
 * Fork-safety invariants:
 * - Uses `threads.parent_thread_id` as the sole parent→child link.
 * - Live spawns always write `originKind: "spawn"`, `importKey: null`,
 *   `forkSourceJson: null`.
 * - Completion wake-ups fire ONLY when `originKind === "spawn"`,
 *   `notifyParent === "auto"`, `parentThreadId != null`, and `!cancelled`.
 * - Inherits live Noodlecup parent fields (project, profile, model, effort,
 *   permissionMode) — never external IDs.
 * - Enforces parent existence, cycle rejection, and `maxDepth = 4`.
 */
export class SubagentService {
  private readonly maxDepth: number;
  private readonly waiters = new Map<string, Set<(outcome: TurnSettledOutcome) => void>>();

  constructor(
    private readonly repos: Repositories,
    private readonly sessionManager: SubagentSessionDriver,
    private readonly opts: {
      maxDepth?: number;
      worktreeHandoff?: WorktreeHandoff;
      broadcast?: (payload: unknown) => void;
      onEventPersisted?: (record: ThreadEventRecord) => void;
    } = {},
  ) {
    this.maxDepth = opts.maxDepth ?? DEFAULT_SUBAGENT_MAX_DEPTH;
  }

  /** Restart-safe cwd resolver for worktree-mode spawned subagents. */
  resolveThreadCwd(thread: ThreadRecord): string | null {
    if (thread.workspaceMode !== "worktree" || !thread.projectId || !this.opts.worktreeHandoff) {
      return null;
    }
    const wtPath = resolveWorktreePath(
      this.opts.worktreeHandoff.getWorktreesRoot(),
      thread.projectId,
      thread.id,
    );
    return existsSync(wtPath) ? wtPath : null;
  }

  /** Walk `parentThreadId` ancestry, rejecting missing parents and cycles. */
  private validateParentAndDepth(parentThreadId: string): { parent: ThreadRecord; depth: number } {
    const parent = this.repos.threads.get(parentThreadId);
    if (!parent) throw new Error(`Parent thread not found: ${parentThreadId}`);

    const visited = new Set<string>();
    let current: ThreadRecord | null = parent;
    let depth = 0;

    while (current) {
      if (visited.has(current.id)) {
        throw new Error(`Cycle detected in thread ancestry at ${current.id}`);
      }
      visited.add(current.id);
      const nextParentId: string | null = current.parentThreadId ?? null;
      if (!nextParentId) break;
      if (nextParentId === current.id) {
        throw new Error(`Self-referencing parent thread detected at ${current.id}`);
      }
      depth += 1;
      if (depth > 32) {
        throw new Error("Thread ancestry depth limit exceeded");
      }
      current = this.repos.threads.get(nextParentId);
    }

    if (depth + 1 > this.maxDepth) {
      throw new Error(
        `Subagent nesting depth limit exceeded (current depth ${depth}, max ${this.maxDepth})`,
      );
    }
    return { parent, depth };
  }

  private resolveUsableProfile(preferredId?: string | null) {
    if (preferredId) {
      const profile = this.repos.profiles.get(preferredId);
      if (!profile) throw new Error(`Profile not found: ${preferredId}`);
      if (profile.status === "needs_auth" || profile.status === "error") {
        throw new Error(`Profile "${profile.name}" is not usable (${profile.status})`);
      }
      return profile;
    }
    const defaultPref = parseModelPreference(this.repos.threadSettings.get().defaultModel);
    if (defaultPref) {
      const candidate = this.repos.profiles.get(defaultPref.profileId);
      if (candidate && candidate.status !== "needs_auth" && candidate.status !== "error") {
        return candidate;
      }
    }
    const usable = this.repos.profiles
      .list()
      .find((p) => p.status !== "needs_auth" && p.status !== "error");
    if (!usable) {
      throw new Error("No usable profile is available to run a subagent");
    }
    return usable;
  }

  private waitForSettlement(threadId: string, timeoutMs: number): Promise<TurnSettledOutcome | null> {
    return new Promise((resolveDone) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        const set = this.waiters.get(threadId);
        if (set) {
          set.delete(listener);
          if (set.size === 0) this.waiters.delete(threadId);
        }
      };
      const listener = (outcome: TurnSettledOutcome) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveDone(outcome);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveDone(null);
      }, timeoutMs);
      timer.unref?.();

      let set = this.waiters.get(threadId);
      if (!set) {
        set = new Set();
        this.waiters.set(threadId, set);
      }
      set.add(listener);
    });
  }

  private notifyWaiters(threadId: string, outcome: TurnSettledOutcome): void {
    const set = this.waiters.get(threadId);
    if (!set) return;
    this.waiters.delete(threadId);
    for (const listener of set) {
      try {
        listener(outcome);
      } catch {
        /* listener isolation */
      }
    }
  }

  async spawnSubagent(input: SpawnSubagentInput): Promise<SpawnSubagentResult> {
    const task = input.task.trim();
    if (!task) throw new Error('argument "task" must be a non-empty string');

    const parentThreadId = input.parentThreadId ?? input.callerThreadId ?? null;
    const parentInfo = parentThreadId ? this.validateParentAndDepth(parentThreadId) : null;
    const parent = parentInfo?.parent ?? null;

    // Resolve live local projectId (never trust external IDs).
    let projectId: string | null;
    if (input.projectId !== undefined) {
      projectId = input.projectId;
    } else {
      projectId = parent ? parent.projectId : null;
    }
    if (projectId !== null && !this.repos.projects.get(projectId)) {
      throw new Error(`Project not found: ${projectId}`);
    }

    const profile = this.resolveUsableProfile(input.profileId ?? parent?.profileId ?? null);
    const sameProfileAsParent = Boolean(parent && profile.id === parent.profileId);

    const model =
      input.model !== undefined
        ? input.model ?? undefined
        : sameProfileAsParent
          ? (parent?.model ?? undefined)
          : (profile.defaultModel ?? undefined);
    const effort =
      input.effort !== undefined
        ? input.effort ?? undefined
        : sameProfileAsParent
          ? (parent?.effort ?? undefined)
          : (profile.defaultEffort ?? undefined);
    const permissionMode: PermissionMode =
      input.permissionMode ?? parent?.permissionMode ?? "prompt";
    const workspaceMode: WorkspaceMode = input.workspaceMode ?? "shared";
    if (workspaceMode !== "shared" && workspaceMode !== "worktree") {
      throw new Error('workspaceMode must be "shared" or "worktree"');
    }
    if (workspaceMode === "worktree") {
      if (!projectId) {
        throw new Error('workspaceMode "worktree" requires a projectId');
      }
      if (!this.opts.worktreeHandoff) {
        throw new Error("Worktree provisioning is not available in this server context");
      }
    }

    const visibility: ThreadVisibility = input.visibility ?? "visible";
    const notifyParent: ThreadNotifyParent =
      input.notifyParent ?? (parent ? "auto" : "off");
    const title = input.title?.trim() || task.replace(/\s+/g, " ").slice(0, 80);

    let child = this.repos.threads.create({
      projectId,
      profileId: profile.id,
      title,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      permissionMode,
      workspaceMode,
      parentThreadId: parent ? parent.id : null,
      visibility,
      notifyParent,
      originKind: "spawn",
      actorId: input.actorId ?? "local-user",
    });

    let worktreePath: string | null = null;
    if (workspaceMode === "worktree" && projectId && this.opts.worktreeHandoff) {
      const project = this.repos.projects.get(projectId)!;
      const wtRes = await this.opts.worktreeHandoff.createWorktree({
        projectRootPath: project.rootPath,
        projectId,
        key: child.id,
        branchName: input.branchName ?? `noodlecup/subagent/${child.id.slice(0, 8)}`,
      });
      if (!wtRes.ok) {
        this.repos.threads.delete(child.id);
        throw new Error(wtRes.error);
      }
      worktreePath = wtRes.worktreePath;
      child = this.repos.threads.patch(child.id, { branchName: wtRes.branchName }) ?? child;
    }

    this.opts.broadcast?.({ type: "thread_created", thread: child });

    const shouldWait = input.wait === true;
    const waitPromise = shouldWait
      ? this.waitForSettlement(child.id, clampTimeoutMs(input.timeoutMs))
      : null;

    try {
      await this.sessionManager.sendMessage(child.id, task);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const updated = this.repos.threads.get(child.id) ?? child;
      this.notifyWaiters(child.id, { status: "error", error: message, lastAssistantText: null });
      this.opts.broadcast?.({ type: "thread_updated", thread: updated });
      if (shouldWait) {
        return {
          ok: false,
          status: updated.status,
          thread: updated,
          worktreePath,
          lastAssistantText: null,
          error: message,
          timedOut: false,
        };
      }
      throw err;
    }

    const startedThread = this.repos.threads.get(child.id) ?? child;
    this.opts.broadcast?.({ type: "thread_updated", thread: startedThread });

    if (!waitPromise) {
      return {
        ok: true,
        status: startedThread.status,
        thread: startedThread,
        worktreePath,
        lastAssistantText: null,
        error: startedThread.lastError ?? null,
        timedOut: false,
      };
    }

    const outcome = await waitPromise;
    const finalThread = this.repos.threads.get(child.id) ?? startedThread;
    if (outcome === null) {
      // Do NOT kill the child on timeout; return honest timedOut: true state.
      return {
        ok: true,
        status: finalThread.status,
        thread: finalThread,
        worktreePath,
        lastAssistantText: null,
        error: finalThread.lastError ?? null,
        timedOut: true,
      };
    }
    return {
      ok: outcome.status !== "error",
      status: finalThread.status,
      thread: finalThread,
      worktreePath,
      lastAssistantText: outcome.lastAssistantText ?? null,
      error: outcome.error ?? finalThread.lastError ?? null,
      timedOut: false,
    };
  }

  getStatus(threadId: string): SubagentStatusResult {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const events = this.repos.threadEvents.listByThread(threadId, 1000);
    const { subagents } = this.repos.threads.listSubagentsWithCounts(threadId);
    return {
      thread,
      status: thread.status,
      eventCount: this.repos.threadEvents.countByThread(threadId),
      lastAssistantText: extractLastAssistantText(events),
      lastError: thread.lastError ?? null,
      childCount: subagents.length,
    };
  }

  list(parentThreadId: string): {
    parent: SubagentThreadSummary | null;
    subagents: SubagentThreadSummary[];
  } {
    if (!this.repos.threads.get(parentThreadId)) {
      throw new Error(`Parent thread not found: ${parentThreadId}`);
    }
    return this.repos.threads.listSubagentsWithCounts(parentThreadId);
  }

  async cancel(threadId: string): Promise<{ ok: true; thread: ThreadRecord }> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    await this.sessionManager.cancel(threadId);
    const updated = this.repos.threads.get(threadId) ?? thread;
    this.notifyWaiters(threadId, {
      status: updated.status === "error" ? "error" : "idle",
      error: updated.lastError ?? null,
      cancelled: true,
    });
    this.opts.broadcast?.({ type: "thread_updated", thread: updated });
    return { ok: true, thread: updated };
  }

  /**
   * Called by `SessionManager.onTurnSettled` whenever a turn finishes.
   * Resolves active `wait: true` callers, then posts a concise wake-up
   * notice to the parent ONLY for live-spawned auto-notify subagents.
   */
  async handleTurnSettled(thread: ThreadRecord, outcome: TurnSettledOutcome): Promise<void> {
    this.notifyWaiters(thread.id, outcome);

    if (thread.originKind === "spawn") {
      this.opts.broadcast?.({ type: "thread_updated", thread });
    }

    if (outcome.cancelled) return;
    if (thread.originKind !== "spawn") return;
    if (thread.notifyParent !== "auto") return;
    if (!thread.parentThreadId) return;

    const parent = this.repos.threads.get(thread.parentThreadId);
    if (!parent || parent.archivedAt != null) return;

    const safeTitle = redactSecrets(thread.title).replace(/[\[\]]/g, "").slice(0, 120) || "Subagent";
    const heading = outcome.status === "error" ? "Subagent failed" : "Subagent completed";
    const detail =
      outcome.status === "error"
        ? summarizeText(outcome.error ?? thread.lastError ?? "Turn ended with an error.", 400)
        : summarizeText(outcome.lastAssistantText ?? "Completed with no assistant text.", 400);
    const notice = `[${heading}] [${safeTitle}](noodlecup-thread://${thread.id}) — ${detail}`;

    const ev = this.repos.threadEvents.append(parent.id, "system", {
      type: "status",
      status: outcome.status === "error" ? "error" : "idle",
      detail: notice,
    } as NormalizedEvent);
    this.opts.onEventPersisted?.(ev);

    if (this.sessionManager.isRunning(parent.id)) {
      this.repos.threadQueue.enqueue({
        threadId: parent.id,
        actorId: "system",
        text: notice,
        attachmentIds: [],
      });
      this.opts.broadcast?.({
        type: "queue_updated",
        threadId: parent.id,
        items: this.repos.threadQueue.listByThread(parent.id),
      });
      return;
    }

    try {
      await this.sessionManager.sendMessage(parent.id, notice, { skipUserMessage: true });
    } catch {
      /* notice event is already persisted on the parent timeline */
    }
  }
}
