/**
 * Pure helpers for clickable `file:line` references (Phase T9 plan D1 —
 * "IDE Connect Everywhere").
 *
 * Safety contract: references are ALWAYS project-relative. Absolute paths,
 * `..` traversal, URL schemes (`https://…`, `file://…`), Windows paths and
 * drive letters are rejected, so a crafted message can never trick the console
 * into opening something outside the project root. The server re-validates
 * traversal-safety before launching an IDE — this is defense in depth.
 */

/** Custom scheme used to round-trip references through MarkdownRenderer. */
export const FILE_LINK_SCHEME = "noodlecup-file";

export interface FileReference {
  /** Normalized project-relative path (leading `./` stripped, `/` separators). */
  path: string;
  line: number | null;
  column: number | null;
  /** Original matched text (`path/to/file.ts:42:7`), for display + copy. */
  raw: string;
}

/** Loose candidate token: path-ish chars, optional `:line(:col)?` suffix. */
const CANDIDATE_RE =
  /[A-Za-z0-9_@][A-Za-z0-9_@.\-/]*(?::\d{1,9}(?::\d{1,6})?)?/g;

/**
 * Strip sentence-trailing dots from a scanned token (`docs/plan.md.` at the
 * end of a sentence is really `docs/plan.md`). Internal dots are kept.
 */
function tokenCore(token: string): string {
  return token.replace(/\.+$/, "");
}

const MAX_LINE = 1_000_000_000;
const MAX_COLUMN = 1_000_000;

/** True when a path segment list is traversal-safe and relative. */
function isSafeRelativePath(path: string): boolean {
  if (path.length === 0) return false;
  if (path.startsWith("/")) return false; // absolute
  if (/^[A-Za-z]:/.test(path)) return false; // Windows drive letter
  if (path.includes("\\")) return false; // Windows separators
  if (path.includes("://")) return false; // URL schemes
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return false; // control chars
  const segments = path.split("/");
  for (const seg of segments) {
    if (seg.length === 0) return false; // empty segment (`a//b`, trailing `/`)
    if (seg === "." || seg === "..") return false; // traversal / self
  }
  return true;
}

/**
 * Parse and validate one `path/to/file.ts:42:7` reference.
 *
 * Rules:
 * - relative, traversal-safe path (see {@link isSafeRelativePath}),
 * - the final segment must carry a file extension (`file.ts`, `Makefile`-style
 *   extensionless names are NOT linked — keeps prose like "v1.2:3" out),
 * - optional `:line` and `:column`, positive integers within sane bounds.
 *
 * Returns `null` for anything unsafe or malformed (never throws).
 */
export function parseFileReference(raw: string): FileReference | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  let rest = trimmed;
  let line: number | null = null;
  let column: number | null = null;

  // Greedy path group + anchored numeric suffixes: `path:line:col` first,
  // then plain `path:line`.
  const withColumn = rest.match(/^(.*):(\d{1,9}):(\d{1,6})$/);
  if (withColumn) {
    rest = withColumn[1] ?? rest;
    line = Number(withColumn[2] ?? 0);
    column = Number(withColumn[3] ?? 0);
  } else {
    const withLine = rest.match(/^(.*):(\d{1,9})$/);
    if (withLine) {
      rest = withLine[1] ?? rest;
      line = Number(withLine[2] ?? 0);
    }
  }
  if (line !== null && (!Number.isInteger(line) || line < 1 || line > MAX_LINE)) return null;
  if (column !== null && (!Number.isInteger(column) || column < 1 || column > MAX_COLUMN)) return null;

  // Normalize leading `./` away, then validate.
  let path = rest;
  while (path.startsWith("./")) path = path.slice(2);
  if (!isSafeRelativePath(path)) return null;
  // Final segment must have an extension (heuristic against prose false
  // positives like "TODO:3" or version strings).
  const base = path.split("/").pop() ?? "";
  if (!/\.[A-Za-z0-9]{1,10}$/.test(base)) return null;

  return { path, line, column, raw: trimmed };
}

/** One text/reference segment for React rendering. */
export type FileTextSegment =
  | { type: "text"; text: string }
  | { type: "ref"; ref: FileReference; text: string };

/**
 * Scan plain text for safe file references (diff lines, error messages, tool
 * output). Matches preceded by `/` or `:` are skipped (URL paths / schemes);
 * everything else is validated through {@link parseFileReference}.
 */
export function splitTextByFileReferences(text: string): FileTextSegment[] {
  if (!text) return [];
  const segments: FileTextSegment[] = [];
  let cursor = 0;
  CANDIDATE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CANDIDATE_RE.exec(text)) !== null) {
    const start = match.index;
    const token = match[0];
    const prev = start > 0 ? text[start - 1] : "";
    if (prev === "/" || prev === ":") {
      continue; // inside a URL/path or after a scheme colon
    }
    const core = tokenCore(token);
    const ref = parseFileReference(core);
    if (!ref) continue;
    if (start > cursor) segments.push({ type: "text", text: text.slice(cursor, start) });
    segments.push({ type: "ref", ref, text: core });
    cursor = start + core.length;
  }
  if (cursor < text.length) segments.push({ type: "text", text: text.slice(cursor) });
  return segments;
}

/** All safe references in plain text (deduped by `raw`, first-seen order). */
export function findFileReferences(text: string): FileReference[] {
  const seen = new Set<string>();
  const out: FileReference[] = [];
  for (const seg of splitTextByFileReferences(text)) {
    if (seg.type !== "ref" || seen.has(seg.ref.raw)) continue;
    seen.add(seg.ref.raw);
    out.push(seg.ref);
  }
  return out;
}

/** Encode a reference into a `noodlecup-file://` href (MarkdownRenderer). */
export function buildFileLinkHref(ref: FileReference): string {
  return `${FILE_LINK_SCHEME}://${encodeURIComponent(ref.raw)}`;
}

/** Decode a `noodlecup-file://` href back to a validated reference (or null). */
export function parseFileLinkHref(href: string): FileReference | null {
  const prefix = `${FILE_LINK_SCHEME}://`;
  if (!href.startsWith(prefix)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(href.slice(prefix.length));
  } catch {
    return null;
  }
  return parseFileReference(decoded);
}

/**
 * Linkify safe `file:line` references in Markdown text for
 * MarkdownRenderer: each reference becomes `[raw](noodlecup-file://<encoded>)`.
 * Fenced code blocks and inline code spans are left untouched (agents paste
 * stack traces and commands there; linkifying them would corrupt copy).
 */
export function linkifyFileReferences(markdown: string): string {
  const lines = markdown.split("\n");
  let inFence = false;
  const out = lines.map((line) => {
    const fenceMatch = line.match(/^\s*(```|~~~)/);
    if (fenceMatch) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;
    return linkifyLine(line);
  });
  return out.join("\n");
}

/** Linkify one line, protecting inline code spans (`` `…` ``). */
function linkifyLine(line: string): string {
  const protectedSpans: string[] = [];
  const withoutCode = line.replace(/`[^`]*`/g, (span) => {
    protectedSpans.push(span);
    return `\u0000CODE${protectedSpans.length - 1}\u0000`;
  });
  CANDIDATE_RE.lastIndex = 0;
  let result = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = CANDIDATE_RE.exec(withoutCode)) !== null) {
    const start = match.index;
    const token = match[0];
    const prev = start > 0 ? withoutCode[start - 1] : "";
    if (prev === "/" || prev === ":") continue;
    const core = tokenCore(token);
    const ref = parseFileReference(core);
    if (!ref) continue;
    result += withoutCode.slice(cursor, start) + `[${core}](${buildFileLinkHref(ref)})`;
    cursor = start + core.length;
  }
  result += withoutCode.slice(cursor);
  // Restore protected inline-code spans.
  return result.replace(/\u0000CODE(\d+)\u0000/g, (_m, i: string) => protectedSpans[Number(i)] ?? "");
}

/** IDE launch payload for a reference (`POST …/open-in` body). */
export interface OpenInFilePayload {
  app: "vscode" | "cursor" | "zed" | "files";
  path: string;
  line?: number;
  column?: number;
}

/** Build the open-in payload; never emits undefined fields. */
export function buildOpenInPayload(
  ref: Pick<FileReference, "path" | "line" | "column">,
  app: OpenInFilePayload["app"],
): OpenInFilePayload {
  return {
    app,
    path: ref.path,
    ...(ref.line !== null && ref.line !== undefined ? { line: ref.line } : {}),
    ...(ref.column !== null && ref.column !== undefined ? { column: ref.column } : {}),
  };
}