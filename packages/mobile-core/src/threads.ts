/**
 * Pure thread inbox grouping & unread/status helpers for the mobile app.
 * `groupThreadsForMobileInbox` is extracted verbatim (logic) from
 * `apps/console/src/lib/mobile.ts`; the rest is thin data-driven derivations
 * over the shared `ThreadRecord` shape (`@noodlecup/domain`) — no invented fields.
 */
import type { ThreadRecord } from "@noodlecup/domain";

export type MobileThreadLike = Pick<ThreadRecord, "id" | "status" | "updatedAt" | "archivedAt">;

export interface MobileInboxGroups<T extends MobileThreadLike = MobileThreadLike> {
  needsApproval: T[];
  running: T[];
  error: T[];
  recent: T[];
}

function compareByUpdatedDesc<T extends MobileThreadLike>(a: T, b: T): number {
  return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
}

/** Group non-archived threads by attention priority (console logic verbatim). */
export function groupThreadsForMobileInbox<T extends MobileThreadLike>(
  threads: readonly T[],
  pendingPermissionThreadIds: ReadonlySet<string>,
): MobileInboxGroups<T> {
  const needsApproval: T[] = [];
  const running: T[] = [];
  const error: T[] = [];
  const recent: T[] = [];
  for (const thread of threads) {
    if (thread.archivedAt != null) continue;
    if (pendingPermissionThreadIds.has(thread.id)) needsApproval.push(thread);
    else if (thread.status === "running") running.push(thread);
    else if (thread.status === "error") error.push(thread);
    else recent.push(thread);
  }
  needsApproval.sort(compareByUpdatedDesc);
  running.sort(compareByUpdatedDesc);
  error.sort(compareByUpdatedDesc);
  recent.sort(compareByUpdatedDesc);
  return { needsApproval, running, error, recent };
}

/** Unread per shipped semantics: `lastReadAt` missing/0, or older than `updatedAt`. */
export function isThreadUnread(thread: Pick<ThreadRecord, "updatedAt" | "lastReadAt">): boolean {
  const last = thread.lastReadAt ?? 0;
  return last === 0 || last < thread.updatedAt;
}

/**
 * Thread list filters. `"working"` is the mobile Working tab (processing /
 * running / pending-permission threads, never archived); `"active"` is kept
 * as the legacy alias for "everything non-archived". `"all"` / `"project"`
 * include archived rows only when the caller opts in via `includeArchived`.
 */
export type ThreadFilter = "active" | "working" | "all" | "archived" | "project";
export type ThreadStatusTone = "running" | "error" | "idle" | "muted";

export function threadStatusTone(status: string): ThreadStatusTone {
  if (status === "running") return "running";
  if (status === "error") return "error";
  if (status === "idle") return "idle";
  return "muted";
}

/** Honest relative age from a real timestamp (never fabricated). */
export function formatElapsedSince(ts: number | null | undefined, nowMs: number = Date.now()): string {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return "—";
  const diffMs = Math.max(0, nowMs - ts);
  if (diffMs < 60_000) return "just now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** Subagent summary shape fed by `GET /api/threads/:id/subagents` (host-enforced depth). */
export interface SubagentThreadSummaryLike {
  id: string;
  title?: string | null;
  parentThreadId?: string | null;
  status: string;
  model?: string | null;
  harnessId?: string | null;
  updatedAt: number;
  createdAt?: number;
  eventCount?: number;
  depth?: number;
}

export interface SubagentTreeNode<T extends SubagentThreadSummaryLike = SubagentThreadSummaryLike> {
  thread: T;
  depth: number;
  children: SubagentTreeNode<T>[];
}

/** Build a parent→child forest from `parentThreadId`, roots sorted newest-first. */
export function buildSubagentForest<T extends SubagentThreadSummaryLike>(
  threads: readonly T[],
): SubagentTreeNode<T>[] {
  const byId = new Map<string, SubagentTreeNode<T>>();
  for (const t of threads) byId.set(t.id, { thread: t, depth: t.depth ?? 0, children: [] });
  const roots: SubagentTreeNode<T>[] = [];
  for (const node of byId.values()) {
    const parentId = node.thread.parentThreadId ?? null;
    const parent = parentId ? byId.get(parentId) : undefined;
    if (parent && parent !== node) {
      parent.children.push(node);
      node.depth = parent.depth + 1;
    } else {
      roots.push(node);
    }
  }
  const sortRec = (nodes: SubagentTreeNode<T>[]): void => {
    nodes.sort((a, b) => b.thread.updatedAt - a.thread.updatedAt || a.thread.id.localeCompare(b.thread.id));
    for (const n of nodes) sortRec(n.children);
  };
  sortRec(roots);
  return roots;
}

/** Flatten a thread list by a data-driven filter + search (title/id/model). */
export function filterThreads<
  T extends Pick<ThreadRecord, "id" | "title" | "archivedAt" | "projectId"> & { status?: string },
>(
  threads: readonly T[],
  filter: ThreadFilter,
  opts: {
    projectId?: string | null;
    search?: string;
    /** Include archived rows in `all` / `project` (mobile General/Project tabs). Default `false`. */
    includeArchived?: boolean;
    /** Threads with pending permission prompts — counted as working. */
    pendingThreadIds?: ReadonlySet<string>;
  } = {},
): T[] {
  const q = (opts.search ?? "").trim().toLowerCase();
  const includeArchived = opts.includeArchived ?? false;
  return threads.filter((t) => {
    if (filter === "archived") {
      if (t.archivedAt == null) return false;
    } else if (filter === "working") {
      if (t.archivedAt != null) return false;
      const busy = t.status === "running" || opts.pendingThreadIds?.has(t.id) === true;
      if (!busy) return false;
    } else if (t.archivedAt != null && !includeArchived) {
      return false;
    }
    if (filter === "project" && opts.projectId != null && t.projectId !== opts.projectId) return false;
    if (q && !t.title.toLowerCase().includes(q) && !t.id.toLowerCase().includes(q)) return false;
    return true;
  });
}
