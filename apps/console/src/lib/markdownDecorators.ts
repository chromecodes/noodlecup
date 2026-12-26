/**
 * Pure prose text decorators for assistant markdown responses:
 *   1. Subtle muted opacity shade for parenthetical remarks `(like this one)`.
 *   2. Conservative semantic coloring for metric deltas/statuses (`↑`, `↓`,
 *      `+12.4%`, `-5.2%`, `PASS`, `FAIL`, `OK`, `ERROR`).
 *
 * Strictly applied ONLY to plain prose text nodes — callers never pass code
 * blocks, inline code, URLs, or link hrefs through here.
 */

export type DecoratedSegmentKind = "text" | "paren" | "metric-up" | "metric-down";

export interface DecoratedSegment {
  kind: DecoratedSegmentKind;
  text: string;
}

/**
 * Conservative metric token regex:
 * - Up/down arrows: `↑`, `↓`
 * - Signed deltas: `+12.4%`, `-5.2%`, `+0.03`, `-4` when preceded by start or
 *   whitespace/`(`/`[`/`,`/`;`/`:` (prevents matching `read-only`, `2026-12-26`,
 *   or `foo-bar`).
 * - Standalone uppercase status words: `PASS`, `PASSED`, `OK`, `FAIL`, `FAILED`, `ERROR`.
 */
const METRIC_RE =
  /(↑|↓)|(?:(?<=^|[\s([,;:])(?:\+\d+(?:\.\d+)?%?|-\d+(?:\.\d+)?%|-\d+\.\d+)(?=$|[\s)\],;:.!?]))|\b(?:PASS(?:ED)?|OK|FAIL(?:ED)?|ERROR)\b/g;

const UP_STATUSES = new Set(["PASS", "PASSED", "OK"]);

function decorateMetricsOnly(text: string): DecoratedSegment[] {
  if (!text) return [];
  const out: DecoratedSegment[] = [];
  let cursor = 0;
  METRIC_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = METRIC_RE.exec(text)) !== null) {
    const start = m.index;
    const token = m[0];
    if (start > cursor) {
      out.push({ kind: "text", text: text.slice(cursor, start) });
    }
    let kind: DecoratedSegmentKind = "text";
    if (token === "↑" || token.startsWith("+") || UP_STATUSES.has(token)) {
      kind = "metric-up";
    } else if (token === "↓" || token.startsWith("-") || token === "FAIL" || token === "FAILED" || token === "ERROR") {
      kind = "metric-down";
    }
    out.push({ kind, text: token });
    cursor = start + token.length;
  }
  if (cursor < text.length) {
    out.push({ kind: "text", text: text.slice(cursor) });
  }
  return out;
}

/**
 * Split a prose text node into plain text, subtle parenthetical segments
 * `(like this)`, and semantic metric segments (`↑`, `+12.4%`, `PASS`, `FAIL`).
 * Unbalanced parentheses stay plain text so prose is never corrupted.
 */
export function decorateProseText(text: string): DecoratedSegment[] {
  if (!text) return [];
  const out: DecoratedSegment[] = [];
  let i = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end <= plainStart) return;
    out.push(...decorateMetricsOnly(text.slice(plainStart, end)));
  };

  while (i < text.length) {
    if (text[i] === "(") {
      // Find matching closing paren with balanced nesting.
      let depth = 1;
      let j = i + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "(") depth += 1;
        else if (text[j] === ")") depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        const parenContent = text.slice(i, j);
        // Only shade non-empty parenthetical remarks (skip bare `()`).
        if (parenContent.length > 2) {
          flushPlain(i);
          out.push({ kind: "paren", text: parenContent });
          i = j;
          plainStart = j;
          continue;
        }
      }
    }
    i += 1;
  }

  flushPlain(text.length);
  return out;
}
