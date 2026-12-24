/**
 * Pure fuzzy/substring ranker for the global Ctrl+K command palette
 * (blueprint §4.1.6). React-free: App builds the command/thread/module/action
 * list; this module scores and orders it. No DOM, no side effects.
 */

export type CommandPaletteKind = "thread" | "module" | "action";

export interface CommandPaletteEntry {
  /** Stable id (used as the React key and for de-duplication). */
  id: string;
  kind: CommandPaletteKind;
  /** Primary searchable/visible label. */
  label: string;
  /** Optional secondary text (thread project, action shortcut hint, …). */
  hint?: string;
  /** Extra searchable keywords folded into the match score. */
  keywords?: readonly string[];
}

export interface RankedCommandEntry<T extends CommandPaletteEntry> {
  entry: T;
  /** Higher is better; 0 means "no match" and the entry is dropped. */
  score: number;
}

/**
 * Score a single query term against one label. Returns 0 for no match.
 * Exact > prefix > word-boundary > substring > subsequence, with earlier
 * matches and shorter spans scoring higher.
 */
export function scoreLabel(label: string, query: string): number {
  if (!query) return 0;
  const hay = label.toLowerCase();
  if (hay === query) return 1000;
  if (hay.startsWith(query)) return 900 - Math.min(hay.length - query.length, 100);

  // Word-boundary start (e.g. "git" in "Open Git Diff").
  const boundary = hay.search(new RegExp(`(^|[^a-z0-9])${escapeRegExp(query)}`));
  if (boundary >= 0) return 700 - Math.min(boundary, 100);

  // Plain substring.
  const sub = hay.indexOf(query);
  if (sub >= 0) return 500 - Math.min(sub, 100);

  // Contiguous subsequence fallback (fuzzy): every query char in order.
  let qi = 0;
  let lastMatch = -1;
  let gaps = 0;
  for (let hi = 0; hi < hay.length && qi < query.length; hi += 1) {
    if (hay[hi] === query[qi]) {
      if (lastMatch >= 0) gaps += hi - lastMatch - 1;
      lastMatch = hi;
      qi += 1;
    }
  }
  if (qi === query.length) return 300 - Math.min(gaps * 10, 200);
  return 0;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rank `entries` against `query`. Empty query returns everything in input
 * order (score 1). Non-matching entries are dropped. Ties keep input order
 * (stable). Hint/keywords act as a secondary signal (smaller bonus).
 */
export function rankCommandPalette<T extends CommandPaletteEntry>(
  entries: readonly T[],
  query: string,
): RankedCommandEntry<T>[] {
  const q = query.trim().toLowerCase();
  const ranked: RankedCommandEntry<T>[] = [];
  entries.forEach((entry, index) => {
    if (!q) {
      ranked.push({ entry, score: 1 });
      return;
    }
    let score = scoreLabel(entry.label, q);
    if (score === 0 && entry.hint) score = scoreLabel(entry.hint, q) * 0.5;
    if (score === 0 && entry.keywords) {
      for (const kw of entry.keywords) {
        const s = scoreLabel(kw, q);
        if (s > 0) {
          score = Math.max(score, s * 0.4);
          break;
        }
      }
    }
    if (score > 0) ranked.push({ entry, score });
  });
  // Stable sort: score desc, then original index asc.
  return ranked
    .map((r, i) => ({ ...r, i }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ entry, score }) => ({ entry, score }));
}

/** Convenience: ranked entries only (drops the score wrapper). */
export function filterCommandPalette<T extends CommandPaletteEntry>(
  entries: readonly T[],
  query: string,
): T[] {
  return rankCommandPalette(entries, query).map((r) => r.entry);
}
