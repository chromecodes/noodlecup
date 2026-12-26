import type { ThreadRecord, ThreadStatus } from "@noodlecup/domain";
import { shouldNotifyForTransition, type AgentNotificationKind } from "./notifications.js";
import { isUnread } from "./sidebar.js";

/**
 * Pure read/unread optimistic-state, poll-reconciliation, and status-transition
 * notification helpers. React-free so `useWorkspace.ts`, `App.tsx`, and tests
 * share one exact implementation.
 */

/** Compute the client `lastReadAt` target for marking a thread read. */
export function computeReadTarget(threadUpdatedAt: number, now = Date.now()): number {
  return Math.max(now, threadUpdatedAt);
}

/** Whether selecting `thread` should issue a mark-read PATCH. */
export function shouldMarkReadOnSelect(
  thread: Pick<ThreadRecord, "lastReadAt" | "updatedAt"> | undefined,
): boolean {
  return thread ? isUnread(thread) : false;
}

/**
 * Reconcile incoming polled/refetched threads against optimistic pending
 * `lastReadAt` intents (`threadId -> targetLastReadAt`, where `0` = unread).
 *
 * Rules:
 * - `target === 0` (mark unread): clears once server confirms `lastReadAt === 0`;
 *   otherwise keeps `lastReadAt: 0` overlaid so stale polls do not flicker read.
 * - `target > 0` (mark read):
 *   - If the server reports newer activity (`t.updatedAt > target`), clear the
 *     stale pending read intent and return `t` untouched so genuine new unread
 *     activity is never hidden.
 *   - If the server confirms read (`serverRead >= target`, or clamped
 *     `serverRead > 0 && serverRead >= t.updatedAt`), clear pending and return `t`.
 *   - Otherwise keep `lastReadAt: target` overlaid against stale polls.
 */
export function reconcileThreadsWithPending(
  incoming: ThreadRecord[],
  pending: Map<string, number>,
): ThreadRecord[] {
  if (pending.size === 0) return incoming;
  return incoming.map((t) => {
    const target = pending.get(t.id);
    if (target === undefined) return t;
    const serverRead = t.lastReadAt ?? 0;
    if (target === 0) {
      if (serverRead === 0) {
        pending.delete(t.id);
        return t;
      }
      return { ...t, lastReadAt: 0 };
    }
    if (t.updatedAt > target) {
      pending.delete(t.id);
      return t;
    }
    if (serverRead >= target || (serverRead > 0 && serverRead >= t.updatedAt)) {
      pending.delete(t.id);
      return t;
    }
    return { ...t, lastReadAt: target };
  });
}

/**
 * Clear a pending read/unread entry after a PATCH succeeds only if no newer
 * intent has superseded `sentTarget`. Returns true when cleared.
 */
export function resolvePendingOnPatchSuccess(
  pending: Map<string, number>,
  threadId: string,
  sentTarget: number,
): boolean {
  const current = pending.get(threadId);
  if (current === undefined) return false;
  if (sentTarget === 0) {
    if (current === 0) {
      pending.delete(threadId);
      return true;
    }
    return false;
  }
  if (current > 0 && current <= sentTarget) {
    pending.delete(threadId);
    return true;
  }
  return false;
}

/**
 * Clear a pending read/unread entry after a PATCH fails only if it still
 * matches `sentTarget`. Returns true when the caller should roll back state.
 */
export function resolvePendingOnPatchError(
  pending: Map<string, number>,
  threadId: string,
  sentTarget: number,
): boolean {
  if (pending.get(threadId) !== sentTarget) return false;
  pending.delete(threadId);
  return true;
}

export interface PendingNotification {
  threadId: string;
  kind: AgentNotificationKind;
  title: string;
  body: string;
  dedupeKey: string;
}

export interface ThreadTransitionResult {
  seeded: boolean;
  markReadTargets: Array<{ id: string; updatedAt: number }>;
  notifications: PendingNotification[];
}

/**
 * Evaluate thread status transitions across a snapshot update.
 * Mutates `prevStatuses` and `notifiedKeys` in place (mirrors the refs in
 * `App.tsx`). Suppresses all notifications on initial seed.
 */
export function evaluateThreadTransitions(
  prevStatuses: Map<string, ThreadStatus>,
  notifiedKeys: Set<string>,
  alreadySeeded: boolean,
  threads: readonly ThreadRecord[],
  activeThreadId: string | null,
  windowFocused: boolean,
  cancelledThreadIds?: Set<string>,
): ThreadTransitionResult {
  if (!alreadySeeded && threads.length > 0) {
    for (const t of threads) prevStatuses.set(t.id, t.status);
    return { seeded: true, markReadTargets: [], notifications: [] };
  }

  const markReadTargets: Array<{ id: string; updatedAt: number }> = [];
  const notifications: PendingNotification[] = [];

  for (const t of threads) {
    const before = prevStatuses.get(t.id);
    prevStatuses.set(t.id, t.status);
    if (before !== "running" || t.status === "running") continue;

    // User-cancelled/killed turn: never fire a fake "Thread finished" completion notification.
    if (t.status !== "error" && cancelledThreadIds?.has(t.id)) {
      cancelledThreadIds.delete(t.id);
      continue;
    }
    cancelledThreadIds?.delete(t.id);

    if (t.id === activeThreadId && windowFocused) {
      if (isUnread(t)) {
        markReadTargets.push({ id: t.id, updatedAt: t.updatedAt });
      }
      continue;
    }

    const kind = shouldNotifyForTransition(before, t, activeThreadId, windowFocused);
    if (!kind) continue;
    const dedupeKey = `${t.id}:${t.updatedAt}:${t.status}`;
    if (notifiedKeys.has(dedupeKey)) continue;
    notifiedKeys.add(dedupeKey);
    notifications.push({
      threadId: t.id,
      kind,
      title: kind === "errored" ? `Thread errored — ${t.title}` : `Thread finished — ${t.title}`,
      body: kind === "errored" ? (t.lastError ?? "The last turn ended in error.") : "Open Noodlecup to see the result.",
      dedupeKey,
    });
  }

  return { seeded: alreadySeeded, markReadTargets, notifications };
}
