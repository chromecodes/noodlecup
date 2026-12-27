/**
 * Pure, React-free timeline windowing helpers
 * (docs/bb-and-t3-fork-import-blueprint.md §6.2).
 *
 * Keeps Electron / browser DOM small and fast on 2,500–10,000+ event imported
 * threads without adding heavy virtualization dependencies.
 */

export const DEFAULT_TIMELINE_WINDOW = 200;
export const TIMELINE_WINDOW_STEP = 200;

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
