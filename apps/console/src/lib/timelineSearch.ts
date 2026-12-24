/**
 * Pure case-insensitive in-thread message search (blueprint §4.1.5).
 * Returns an ordered hit list plus wrap-around next/prev index helpers so
 * the Timeline search bar can page through matches without owning any DOM.
 */

export interface TimelineSearchTarget {
  /** Stable DOM/React key for the item (used to scroll + highlight). */
  itemKey: string;
  /** Searchable text of the item. */
  text: string;
}

export interface TimelineSearchHit {
  itemKey: string;
  /** Index of the first match within this item's text (0-based). */
  matchIndex: number;
  /** Total number of case-insensitive occurrences within this item. */
  count: number;
}

/** Count non-overlapping case-insensitive occurrences of `needle` in `haystack`. */
function countMatches(haystack: string, needle: string): { first: number; count: number } {
  const hay = haystack.toLowerCase();
  let first = -1;
  let count = 0;
  let from = 0;
  for (;;) {
    const idx = hay.indexOf(needle, from);
    if (idx < 0) break;
    if (first < 0) first = idx;
    count += 1;
    from = idx + needle.length;
  }
  return { first, count };
}

/**
 * Ordered hit list over `targets` for `query` (case-insensitive substring).
 * Empty/whitespace queries yield no hits. Items appear in input order; each
 * hit carries its first match index and total occurrence count.
 */
export function searchTimeline(
  targets: readonly TimelineSearchTarget[],
  query: string,
): TimelineSearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hits: TimelineSearchHit[] = [];
  for (const t of targets) {
    const { first, count } = countMatches(t.text, needle);
    if (count > 0) hits.push({ itemKey: t.itemKey, matchIndex: first, count });
  }
  return hits;
}

/** Total occurrences across all hits (for a "N matches" summary). */
export function totalMatches(hits: readonly TimelineSearchHit[]): number {
  return hits.reduce((sum, h) => sum + h.count, 0);
}

/**
 * Wrap-around "next" index. `current < 0` (nothing selected yet) starts at 0;
 * past the end wraps to 0. Returns -1 for an empty hit list.
 */
export function nextHitIndex(current: number, total: number): number {
  if (total <= 0) return -1;
  if (current < 0) return 0;
  return (current + 1) % total;
}

/**
 * Wrap-around "previous" index. `current < 0` starts at the last hit; before
 * the start wraps to the end. Returns -1 for an empty hit list.
 */
export function prevHitIndex(current: number, total: number): number {
  if (total <= 0) return -1;
  if (current < 0) return total - 1;
  return (current - 1 + total) % total;
}
