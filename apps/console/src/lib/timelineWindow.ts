/**
 * Pure, React-free timeline windowing helpers
 * (docs/bb-and-t3-fork-import-blueprint.md §6.2).
 *
 * Keeps Electron / browser DOM small and fast on 2,500–10,000+ event imported
 * threads without adding heavy virtualization dependencies.
 */

export const DEFAULT_TIMELINE_WINDOW = 200;
export const TIMELINE_WINDOW_STEP = 200;
export const DEFAULT_LAZY_RESPONSES = 3;
export const DEFAULT_LAZY_MAX_BYTES = 512 * 1024;
export const TOP_LOAD_THRESHOLD_PX = 160;

export type AutoLoadTarget = "local" | "server" | null;

/**
 * Decide whether scrolling near the top of the timeline should expand the local
 * display slice first or fetch the next older page from the server.
 */
export function shouldAutoLoadEarlier(opts: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  initialScrollDone: boolean;
  loadingEarlier: boolean;
  hasHiddenLocal: boolean;
  hasMoreServer: boolean;
  allowNonOverflow?: boolean;
  thresholdPx?: number;
}): AutoLoadTarget {
  if (!opts.initialScrollDone || opts.loadingEarlier) return null;
  if (!opts.allowNonOverflow && opts.scrollHeight <= opts.clientHeight) return null;
  const threshold = opts.thresholdPx ?? TOP_LOAD_THRESHOLD_PX;
  if (opts.scrollTop > threshold) return null;
  if (opts.hasHiddenLocal) return "local";
  if (opts.hasMoreServer) return "server";
  return null;
}

/** Preserve the visible message position when older events are prepended above it. */
export function computePrependScrollTop(opts: {
  prevScrollHeight: number;
  prevScrollTop: number;
  nextScrollHeight: number;
}): number {
  const delta = opts.nextScrollHeight - opts.prevScrollHeight;
  return Math.max(0, opts.prevScrollTop + delta);
}

export interface LazyEventsMeta {
  hasMore: boolean;
  oldestSeq: number | null;
  totalCount: number;
  loadedResponses: number;
  loadedBytes: number;
  mode: "responses" | "single_loop";
}

/** Merge an older lazy page ahead of current records without duplicating seqs. */
export function mergeOlderEventPage<T extends { seq: number }>(
  current: readonly T[],
  older: readonly T[],
): T[] {
  if (older.length === 0) return [...current];
  const seen = new Set(current.map((r) => r.seq));
  const prepended = older.filter((r) => !seen.has(r.seq));
  if (prepended.length === 0) return [...current];
  return [...prepended, ...current].sort((a, b) => a.seq - b.seq);
}

/** Honest compact status label for lazy-loaded response/loop history. */
export function formatLazyContextNotice(meta: LazyEventsMeta, loadedEventsCount: number): string {
  const kb = Math.max(1, Math.round(meta.loadedBytes / 1024));
  if (meta.mode === "single_loop") {
    return `Large turn · loaded 1 loop (${kb} KB · ${loadedEventsCount}/${meta.totalCount} events)`;
  }
  const turnsLabel = meta.loadedResponses > 0
    ? `${meta.loadedResponses} latest ${meta.loadedResponses === 1 ? "response" : "responses"}`
    : `${loadedEventsCount} events`;
  return `Showing ${turnsLabel} (${kb} KB · ${loadedEventsCount}/${meta.totalCount} events)`;
}

export interface TimelineWindowResult<T> {
  visible: T[];
  hiddenCount: number;
  startIndex: number;
}

/**
 * Return the trailing `visibleCount` items from `items`, plus how many earlier
 * items remain hidden behind the "Show earlier events" button.
 */
export function sliceTimelineWindow<T>(
  items: readonly T[],
  visibleCount: number = DEFAULT_TIMELINE_WINDOW,
): TimelineWindowResult<T> {
  const total = items.length;
  const count = Math.max(0, Math.floor(visibleCount));
  if (total <= count) {
    return { visible: [...items], hiddenCount: 0, startIndex: 0 };
  }
  const startIndex = total - count;
  return {
    visible: items.slice(startIndex),
    hiddenCount: startIndex,
    startIndex,
  };
}

/** Expand window enough to include the display item at `targetIndex` (used by search). */
export function expandWindowForIndex(total: number, currentWindow: number, targetIndex: number): number {
  if (targetIndex < 0 || total <= currentWindow) return currentWindow;
  const needed = total - targetIndex;
  return needed > currentWindow ? needed : currentWindow;
}
