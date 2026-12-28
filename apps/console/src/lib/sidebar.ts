import type { ThreadRecord } from "@noodlecup/domain";

/** Sidebar filter state (lifecycle + empty-project visibility). */
export interface SidebarFilters {
  /** Show non-archived threads. Default true. */
  showActive: boolean;
  /** Show archived threads. Default false. At least one of active/archived stays on. */
  showArchived: boolean;
  /** Show project groups with zero visible threads. Default true. */
  showEmptyProjects: boolean;
  /** Show subagent threads marked `visibility: "hidden"`. Default false. */
  showHiddenSubagents?: boolean;
}

export const DEFAULT_SIDEBAR_FILTERS: SidebarFilters = {
  showActive: true,
  showArchived: false,
  showEmptyProjects: true,
  showHiddenSubagents: false,
};

export interface GroupedThreads {
  /** Threads with `pinnedAt != null` — never duplicated in `general` or `byProject`. */
  pinned: ThreadRecord[];
  /** Unpinned threads with `projectId === null`. */
  general: ThreadRecord[];
  /** Unpinned threads keyed by `projectId`. */
  byProject: Map<string, ThreadRecord[]>;
  /** Threads currently snoozed (`snoozedUntil === -1` or `snoozedUntil > now`). */
  snoozed: ThreadRecord[];
  /** Threads marked settled (`settledAt != null`) and not snoozed. */
  settled: ThreadRecord[];
}

export function isSnoozed(thread: Pick<ThreadRecord, "snoozedUntil">, nowMs: number = Date.now()): boolean {
  if (thread.snoozedUntil === undefined || thread.snoozedUntil === null) return false;
  if (thread.snoozedUntil === -1) return true;
  return thread.snoozedUntil > nowMs;
}

export function isSettled(thread: Pick<ThreadRecord, "settledAt">): boolean {
  return thread.settledAt !== undefined && thread.settledAt !== null;
}

/** Aggregated activity for a (possibly collapsed) group header. */
export interface GroupActivity {
  hasRunning: boolean;
  hasUnread: boolean;
}

export function isRunning(thread: ThreadRecord): boolean {
  return thread.status === "running";
}

/**
 * Unread means the thread has never been read (`lastReadAt` null/0) OR it has
 * been updated since the user last read it (`updatedAt > lastReadAt`).
 */
export function isUnread(thread: Pick<ThreadRecord, "lastReadAt" | "updatedAt">): boolean {
  const readAt = thread.lastReadAt ?? 0;
  if (readAt === 0) return true;
  return thread.updatedAt > readAt;
}

/**
 * Sort one sidebar group: running threads first (newest `createdAt` first),
 * then everything else by `updatedAt` descending. Does not mutate the input.
 */
export function sortSidebarGroup(threads: readonly ThreadRecord[]): ThreadRecord[] {
  return [...threads].sort((a, b) => {
    const aRunning = a.status === "running";
    const bRunning = b.status === "running";
    if (aRunning !== bRunning) return aRunning ? -1 : 1;
    if (aRunning && bRunning) return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
    return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.id.localeCompare(b.id);
  });
}

/**
 * Group threads for the BB-style sidebar, mirroring BB's `thread-list`:
 * 1. Filter lifecycle first (active/archived per `filters`).
 * 2. Pinned threads get a dedicated top group and never appear elsewhere.
 * 3. Unpinned projectless threads go to `general`.
 * 4. Remaining unpinned threads group by `projectId`.
 * Every group is sorted via `sortSidebarGroup`.
 */
export function groupThreadsForSidebar(
  threads: readonly ThreadRecord[],
  filters: SidebarFilters,
  nowMs: number = Date.now(),
): GroupedThreads {
  const visible = threads.filter((t) => {
    const lifecycleOk = t.archivedAt != null ? filters.showArchived : filters.showActive;
    if (!lifecycleOk) return false;
    if (t.visibility === "hidden" && !filters.showHiddenSubagents) return false;
    return true;
  });

  const pinned: ThreadRecord[] = [];
  const general: ThreadRecord[] = [];
  const byProject = new Map<string, ThreadRecord[]>();
  const snoozed: ThreadRecord[] = [];
  const settled: ThreadRecord[] = [];

  for (const t of visible) {
    if (isSnoozed(t, nowMs)) {
      snoozed.push(t);
      continue;
    }
    if (isSettled(t)) {
      settled.push(t);
      continue;
    }
    if (t.pinnedAt != null) {
      pinned.push(t);
      continue;
    }
    if (t.projectId === null) {
      general.push(t);
      continue;
    }
    const bucket = byProject.get(t.projectId);
    if (bucket) bucket.push(t);
    else byProject.set(t.projectId, [t]);
  }

  return {
    pinned: sortSidebarGroup(pinned),
    general: sortSidebarGroup(general),
    byProject: new Map(Array.from(byProject, ([id, list]) => [id, sortSidebarGroup(list)])),
    snoozed: sortSidebarGroup(snoozed),
    settled: sortSidebarGroup(settled),
  };
}

/**
 * Collapse-safe activity probe for group headers: whether any thread is
 * running or unread, so a collapsed group can still show its activity dot.
 */
export function groupActivity(threads: readonly ThreadRecord[]): GroupActivity {
  let hasRunning = false;
  let hasUnread = false;
  for (const t of threads) {
    if (!hasRunning && t.status === "running") hasRunning = true;
    if (!hasUnread && isUnread(t)) hasUnread = true;
    if (hasRunning && hasUnread) break;
  }
  return { hasRunning, hasUnread };
}

/**
 * Toggle a lifecycle filter while guaranteeing at least one of
 * active/archived stays on. Returns the new filters unchanged when the
 * toggle would hide everything.
 */
export function toggleLifecycleFilter(
  filters: SidebarFilters,
  key: "showActive" | "showArchived",
): SidebarFilters {
  const other: "showActive" | "showArchived" = key === "showActive" ? "showArchived" : "showActive";
  if (filters[key] && !filters[other]) return filters; // would hide everything
  return { ...filters, [key]: !filters[key] };
}

export interface ThreadTreeView {
  roots: ThreadRecord[];
  childrenByParent: Map<string, ThreadRecord[]>;
}

/**
 * Nest child/subagent threads beneath their `parentThreadId` within a single
 * sidebar group while keeping deterministic ordering. Orphaned children
 * (whose parent is absent from this group) remain visible as roots.
 */
export function buildThreadTree(threads: readonly ThreadRecord[]): ThreadTreeView {
  const idSet = new Set(threads.map((t) => t.id));
  const roots: ThreadRecord[] = [];
  const childrenByParent = new Map<string, ThreadRecord[]>();
  for (const t of threads) {
    const pid = t.parentThreadId ?? null;
    if (pid && pid !== t.id && idSet.has(pid)) {
      const list = childrenByParent.get(pid) ?? [];
      list.push(t);
      childrenByParent.set(pid, list);
    } else {
      roots.push(t);
    }
  }
  return { roots, childrenByParent };
}