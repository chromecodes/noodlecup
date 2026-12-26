import type { ThreadRecord } from "@noodlecup/domain";
import { isUnread } from "./sidebar.js";

/**
 * Pure sidebar thread search + status filtering (blueprint §4.1.4):
 * title substring match, lifecycle status bucket, and optional
 * provider/profile scoping. React-free so the Sidebar and the Ctrl+K
 * command palette share one implementation.
 */

export type ThreadStatusFilter = "all" | "pinned" | "unread" | "archived";

export const THREAD_STATUS_FILTERS: readonly ThreadStatusFilter[] = ["all", "pinned", "unread", "archived"];

export interface ThreadFilterOptions {
  /** Case-insensitive substring of the thread title; empty/whitespace = no filter. */
  query?: string;
  /** Lifecycle bucket; defaults to `"all"`. */
  status?: ThreadStatusFilter;
  /** When non-null, keep only threads of this profile/provider id. */
  profileId?: string | null;
}

/** True when the thread title contains the (trimmed, lowercased) query. */
export function matchesThreadQuery(thread: ThreadRecord, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return thread.title.toLowerCase().includes(q);
}

/** True when the thread falls into the status bucket. */
export function matchesStatusFilter(thread: ThreadRecord, status: ThreadStatusFilter): boolean {
  switch (status) {
    case "pinned":
      return thread.pinnedAt != null;
    case "unread":
      return isUnread(thread);
    case "archived":
      return thread.archivedAt != null;
    case "all":
    default:
      return true;
  }
}

/** Filter threads by title query, status bucket, and optional profile id. */
export function filterThreads(
  threads: readonly ThreadRecord[],
  opts: ThreadFilterOptions = {},
): ThreadRecord[] {
  const { query = "", status = "all", profileId = null } = opts;
  return threads.filter(
    (t) =>
      matchesThreadQuery(t, query) &&
      matchesStatusFilter(t, status) &&
      (profileId === null || t.profileId === profileId),
  );
}

/** True when any user-facing filter is active (drives the empty-search state). */
export function hasActiveThreadFilter(opts: ThreadFilterOptions = {}): boolean {
  return (opts.query ?? "").trim().length > 0 || (opts.status ?? "all") !== "all";
}
