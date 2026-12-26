import type { DisplayTimelineItem } from "./timeline.js";

/**
 * Smart initial scroll position calculation when opening a thread.
 *
 * Rules:
 * - Working (`running`) thread → scroll to bottom (live working line).
 * - Already read thread (`lastReadAtAtOpen === null` or no unread items) → scroll to bottom.
 * - Unread thread (`lastReadAtAtOpen >= 0`) → scroll to the start of the unread
 *   response (first assistant / process_loop / error / permission / artifact item
 *   with `at > lastReadAtAtOpen`; falls back to first item with `at > lastReadAtAtOpen`).
 */
export type ThreadScrollTarget =
  | { kind: "bottom" }
  | { kind: "item"; itemKey: string };

function itemTimestamp(item: DisplayTimelineItem): number | null {
  if ("at" in item && typeof item.at === "number") return item.at;
  if ("endedAt" in item && typeof item.endedAt === "number") return item.endedAt;
  if ("startedAt" in item && typeof item.startedAt === "number") return item.startedAt;
  return null;
}

const RESPONSE_KINDS = new Set<DisplayTimelineItem["kind"]>([
  "assistant",
  "process_loop",
  "permission",
  "error",
  "html_artifact",
]);

export function resolveThreadScrollTarget({
  isRunning,
  lastReadAtAtOpen,
  items,
}: {
  isRunning: boolean;
  /** Captured `thread.lastReadAt` BEFORE `markThreadRead` advances it. `null` = already read on open. */
  lastReadAtAtOpen: number | null;
  items: readonly DisplayTimelineItem[];
}): ThreadScrollTarget {
  if (isRunning || items.length === 0) return { kind: "bottom" };
  if (lastReadAtAtOpen === null) return { kind: "bottom" };

  let firstUnreadAny: DisplayTimelineItem | null = null;
  for (const item of items) {
    const at = itemTimestamp(item);
    if (at === null || at <= lastReadAtAtOpen) continue;
    if (!firstUnreadAny) firstUnreadAny = item;
    if (RESPONSE_KINDS.has(item.kind)) {
      return { kind: "item", itemKey: item.key };
    }
  }

  if (firstUnreadAny) return { kind: "item", itemKey: firstUnreadAny.key };
  return { kind: "bottom" };
}
