/**
 * Pure helpers for clickable `file:line` references (Phase T9 plan D1 —
 * "IDE Connect Everywhere") plus markdown `file://` links and inline-code
 * file references.
 *
 * Safety contract: relative references are ALWAYS project-relative and
 * traversal-free. `..` segments, control chars, Windows separators/drives and
 * non-`file:` URL schemes are rejected. Explicit `file://` URIs may point
 * outside the active project root, but are marked `insideProject: false` so
 * the console routes them through the external-app launcher instead of the
 * read-only project Files tab. The server re-validates traversal-safety and
 * spawns external launchers with fixed argv arrays (never a shell).
 */

import { KNOWN_FILE_EXTENSIONS } from "./fileIcons.js";
import { THREAD_LINK_SCHEME } from "./subagents.js";

/** Custom scheme used to round-trip references through MarkdownRenderer. */
export const FILE_LINK_SCHEME = "noodlecup-file";

export interface FileReference {
  /** Normalized project-relative path (leading `./` stripped, `/` separators). */
  path: string;
  line: number | null;
  column: number | null;
  /** Original matched text (`path/to/file.ts:42:7`), for display + copy. */
  raw: string;
  /** Optional absolute filesystem path (populated for `file://` URIs). */
  absolutePath?: string;
  /** False when a `file://` URI points outside the active project root. */
  insideProject?: boolean;
  /** True when the `file://` target looks like a directory (no file extension). */
  isDirectory?: boolean;
}

/**
 * Matches version-number / numeric-only tokens such as `v26.14.0`, `26.14.0`,
 * `1.2.3`, `V2.0`, `3.14.159`, `v1.2.3-rc.1`, plus dotted durations/sizes
 * (`12.5s`, `450.2ms`, `3.5B`, `1.2.3rc1`) once the suffix is accounted for.
 */
const VERSION_OR_NUMERIC_RE = /^[vV]?\d+(?:\.\d+)+(?:[-+][A-Za-z0-9._-]+)?$/;
const NUMERIC_VERSION_OR_UNIT_RE =
  /^[vV]?\d+(?:\.\d+)+(?:[-+][A-Za-z0-9._-]+|[A-Za-z%][A-Za-z0-9%]*)?$/;
const NUMERIC_STEM_RE = /^[vV]?\d+(?:\.\d+)*$/;
const ISO_TIMESTAMP_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/i;
const CLOCK_TIME_RE = /^\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+[A-Za-z]*)?$/;
const UNIT_OR_VERSION_EXT_RE = /^(?:s|sec|secs|second|seconds|ms|msec|us|ns|min|mins|minute|minutes|hr|hrs|hour|hours|h|d|day|days|wk|mo|yr|k|m|b|kb|mb|gb|tb|pb|kib|mib|gib|px|pt|rem|em|vw|vh|vmin|vmax|pct|fps|hz|khz|mhz|ghz|x|z|rc\d*|alpha\d*|beta\d*|pre\d*|canary\d*|nightly\d*)$/i;

/**
 * Final segment must carry a real file extension containing at least one ASCII
 * letter (rejects `.0`, `.14`, `.3` numeric tails found in version strings).
 */
const REAL_FILE_EXT_RE = /\.(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{1,10}$/;

/** True when the final path segment has a real (letter-bearing) extension. */
function hasFileExtension(base: string): boolean {
  const dotIdx = base.lastIndexOf(".");
  return dotIdx > 0 && REAL_FILE_EXT_RE.test(base);
}

/**
 * Loose candidate token: path-ish chars (including route-group parens/brackets,
 * leading dots and percent escapes), optional `:line(:col)?` suffix.
 * Starts exclude `(`/`[` so surrounding prose punctuation is never captured.
 */
const CANDIDATE_RE =
  /[A-Za-z0-9_@.][A-Za-z0-9_@.()\[\]%/-]*(?::\d{1,9}(?::\d{1,6})?)?/g;

/** Tokens after which a bare `file://` scan may begin. */
const BARE_URI_STOP_CHARS = new Set([
  " ",
  "\t",
  "\r",
  "\n",
  '"',
  "'",
  "`",
  "<",
  ">",
  "{",
  "}",
  "|",
  "\\",
]);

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

/** Percent-decode a path safely, keeping the literal input when malformed. */
function safeDecodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * Strip sentence-trailing dots/commas and unbalanced closing `)`/`]` from a
 * scanned token (`[src/app/(client)/page.tsx:42]).` → `src/app/(client)/page.tsx:42`).
 */
function trimCandidateToken(token: string): string {
  let out = token;
  let changed = true;
  while (changed && out.length > 0) {
    changed = false;
    const trimmedPunct = out.replace(/[.,;:]+$/, "");
    if (trimmedPunct !== out) {
      out = trimmedPunct;
      changed = true;
    }
    const last = out[out.length - 1];
    if (last === ")" || last === "]") {
      const openChar = last === ")" ? "(" : "[";
      let opens = 0;
      let closes = 0;
      for (const ch of out) {
        if (ch === openChar) opens += 1;
        else if (ch === last) closes += 1;
      }
      if (closes > opens) {
        out = out.slice(0, -1);
        changed = true;
      }
    }
  }
  return out;
}

/**
 * Parse and validate one `path/to/file.ts:42:7` reference.
 *
 * Rules:
 * - relative, traversal-safe path (see {@link isSafeRelativePath}); percent
 *   escapes such as `%20` are decoded for the resolved `path` while `raw`
 *   preserves the original token,
 * - the final segment must carry a file extension (`file.ts`, `Makefile`-style
 *   extensionless names are NOT linked — keeps prose like "v1.2:3" out),
 * - optional `:line` and `:column`, positive integers within sane bounds.
 *
 * Returns `null` for anything unsafe or malformed (never throws).
 */
export function parseFileReference(raw: string): FileReference | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;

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

  // Normalize leading `./` away (before and after decoding), then validate.
  let pathRaw = rest;
  while (pathRaw.startsWith("./")) pathRaw = pathRaw.slice(2);
  let path = safeDecodePath(pathRaw);
  while (path.startsWith("./")) path = path.slice(2);
  if (!isSafeRelativePath(path)) return null;
  // Final segment must have a real file extension (containing at least one
  // letter) and must not be a version number, timestamp, clock time, duration,
  // or size token (`v26.14.0`, `12.5s`, `450.2ms`, `00:23:17.123Z`, `3.5B`).
  const base = path.split("/").pop() ?? "";
  if (
    ISO_TIMESTAMP_RE.test(trimmed) ||
    CLOCK_TIME_RE.test(trimmed) ||
    CLOCK_TIME_RE.test(path) ||
    CLOCK_TIME_RE.test(base)
  ) {
    return null;
  }
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0) return null;
  const stem = base.slice(0, dotIdx);
  const ext = base.slice(dotIdx + 1).toLowerCase();
  if (!REAL_FILE_EXT_RE.test(base)) return null;
  // Numeric version/duration/size tokens are never files, with or without a
  // directory prefix (`logs/12.5s`, `releases/26.14.0-rc1`, `assets/3.5B`).
  if (NUMERIC_VERSION_OR_UNIT_RE.test(base)) return null;
  if (!path.includes("/")) {
    if (VERSION_OR_NUMERIC_RE.test(base)) return null;
    if (NUMERIC_STEM_RE.test(stem)) return null;
    if (!KNOWN_FILE_EXTENSIONS.has(ext)) return null;
  } else if (UNIT_OR_VERSION_EXT_RE.test(ext) && NUMERIC_STEM_RE.test(stem)) {
    return null;
  }

  return { path, line, column, raw: trimmed };
}

/**
 * Resolve any markdown link `href` that represents a local file reference:
 * `file://` URIs, plain absolute paths (`/home/.../file.ts:42`), or safe
 * relative paths (`apps/console/src/App.tsx:10`, `./docs/plan.md`,
 * `src/app/(client)/page.tsx:42`, `PR%20Doc/file.ts`).
 */
export function parseMarkdownFileHref(
  href: string | undefined,
  projectRootPath?: string | null,
): FileReference | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed) return null;
  if (/^file:\/\//i.test(trimmed)) return parseFileUri(trimmed, projectRootPath);
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("#") || trimmed.startsWith("//")) {
    return null;
  }
  if (trimmed.startsWith("/")) {
    const asUri = parseFileUri(`file://${trimmed}`, projectRootPath);
    if (!asUri || asUri.isDirectory) return null;
    const base = asUri.path.split("/").pop() ?? "";
    if (!hasFileExtension(base)) return null;
    return asUri;
  }
  return parseFileReference(trimmed);
}

/**
 * Parse a `file://` URI (e.g. `file:///home/user/proj/src/app.ts#L42`,
 * `file:///abs/PR%20Doc/.ai-export/build_context.py:12:3`, or a directory
 * `file:///home/user/projects/personal_doc`) into a {@link FileReference}.
 * When `projectRootPath` is given and the resolved path sits inside it, `path`
 * is converted to a normalized project-relative path with `insideProject: true`.
 */
export function parseFileUri(
  href: string,
  projectRootPath?: string | null,
): FileReference | null {
  if (!href || !/^file:\/\//i.test(href)) return null;
  let rest = href.slice("file://".length);
  // Strip optional `localhost` authority (`file://localhost/path`).
  if (/^localhost\//i.test(rest)) rest = rest.slice("localhost".length);
  if (!rest.startsWith("/")) return null;

  let line: number | null = null;
  let column: number | null = null;

  // Support `#L12` / `#L12C4` fragment syntax.
  const hashIdx = rest.indexOf("#");
  if (hashIdx >= 0) {
    const frag = rest.slice(hashIdx + 1);
    rest = rest.slice(0, hashIdx);
    const fragMatch = frag.match(/^L(\d{1,9})(?:C(\d{1,6}))?$/i);
    if (fragMatch) {
      const l = Number(fragMatch[1]);
      if (Number.isInteger(l) && l >= 1 && l <= MAX_LINE) line = l;
      if (fragMatch[2]) {
        const c = Number(fragMatch[2]);
        if (Number.isInteger(c) && c >= 1 && c <= MAX_COLUMN) column = c;
      }
    }
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return null;
  }

  // Strip query string if any.
  const qIdx = decoded.indexOf("?");
  if (qIdx >= 0) decoded = decoded.slice(0, qIdx);

  // Support trailing `:line(:col)?` suffix on decoded path.
  if (line === null) {
    const withCol = decoded.match(/^(.*):(\d{1,9}):(\d{1,6})$/);
    if (withCol) {
      decoded = withCol[1] ?? decoded;
      const l = Number(withCol[2]);
      const c = Number(withCol[3]);
      if (Number.isInteger(l) && l >= 1 && l <= MAX_LINE) line = l;
      if (Number.isInteger(c) && c >= 1 && c <= MAX_COLUMN) column = c;
    } else {
      const withLine = decoded.match(/^(.*):(\d{1,9})$/);
      if (withLine) {
        decoded = withLine[1] ?? decoded;
        const l = Number(withLine[2]);
        if (Number.isInteger(l) && l >= 1 && l <= MAX_LINE) line = l;
      }
    }
  }

  // eslint-disable-next-line no-control-regex
  if (!decoded || /[\u0000-\u001f\u007f]/.test(decoded)) return null;
  if (decoded.split("/").some((s) => s === "..")) return null;
  // Normalize duplicate slashes and trailing slash (directories allowed).
  const collapsed = decoded.replace(/\/{2,}/g, "/");
  const hadTrailingSlash = collapsed.length > 1 && collapsed.endsWith("/");
  const absPath = hadTrailingSlash ? collapsed.replace(/\/+$/, "") : collapsed;
  const baseName = absPath.split("/").pop() ?? absPath;
  if (!baseName) return null;
  const isDirectory = hadTrailingSlash || !hasFileExtension(baseName);
  const directoryProp = isDirectory ? ({ isDirectory: true } as const) : {};

  const normalizedRoot = projectRootPath
    ? projectRootPath.replace(/\\/g, "/").replace(/\/+$/, "")
    : null;

  if (normalizedRoot && absPath.startsWith(`${normalizedRoot}/`)) {
    const rel = absPath.slice(normalizedRoot.length + 1);
    if (isSafeRelativePath(rel)) {
      return {
        path: rel,
        line,
        column,
        raw: baseName,
        absolutePath: absPath,
        insideProject: true,
        ...directoryProp,
      };
    }
  }

  return {
    path: absPath,
    line,
    column,
    raw: baseName,
    absolutePath: absPath,
    insideProject: false,
    ...directoryProp,
  };
}

/**
 * Normalize a path string arriving from a UI request or chat link:
 * percent-decodes safely (`%20` → space), converts `\` to `/`, collapses
 * duplicate/trailing slashes and strips leading `./`. Never escapes the input.
 */
export function decodeFileRefPath(path: string): string {
  let normalized = safeDecodePath(path).replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  return normalized.replace(/\/+$/, "");
}

/**
 * Normalize and validate a project-relative path arriving from a UI request
 * or chat link (`%20` → space, `\` → `/`, `./` stripped). Returns `null` for
 * absolute paths, drives, control chars, URL schemes, empty/`.`/`..` segments
 * — callers must treat `null` as an unsafe path, never silently drop it.
 */
export function normalizeProjectFilePath(rawPath: string): string | null {
  if (typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  // Reject URL schemes / Windows drives both raw and percent-encoded.
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(safeDecodePath(trimmed))) return null;
  const normalized = decodeFileRefPath(trimmed);
  if (!normalized || normalized.includes("://")) return null;
  if (!isSafeRelativePath(normalized)) return null;
  return normalized;
}

/**
 * Parse an inline-code span (`` `README.md` ``, `` `src/app/(client)/page.tsx` ``,
 * `` `/abs/backup.tar.gz` ``, `` `file:///...` ``) as a single-token file
 * reference. Anything with whitespace (commands/arguments), unsafe traversal,
 * URL schemes, versions, sizes, or unknown extensions returns null.
 */
export function parseInlineCodeFileReference(
  raw: string,
  projectRootPath?: string | null,
): FileReference | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (/^file:\/\//i.test(trimmed)) return parseFileUri(trimmed, projectRootPath);
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  if (trimmed.startsWith("/")) return parseMarkdownFileHref(trimmed, projectRootPath);
  return parseFileReference(trimmed);
}

/** True when MarkdownRenderer's urlTransform must preserve this href verbatim. */
export function shouldPreserveLinkHref(href: string): boolean {
  return /^(?:file|noodlecup-thread):/i.test(href) || href.startsWith(`${FILE_LINK_SCHEME}:`);
}

/** Return the display basename for a path (supports `/` and `\`). */
export function fileBasename(filePath: string): string {
  const clean = filePath.replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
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
    const core = trimCandidateToken(token);
    if (!core) continue;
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

/**
 * Replace inline code spans (single or multi-backtick runs, balanced per
 * CommonMark) with protected placeholders so later scanners never touch them.
 */
function protectInlineCodeSpans(line: string, protect: (span: string) => string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      out += line[i];
      i += 1;
      continue;
    }
    let runEnd = i;
    while (runEnd < line.length && line[runEnd] === "`") runEnd += 1;
    const runLen = runEnd - i;
    let j = runEnd;
    let closeEnd = -1;
    while (j < line.length) {
      if (line[j] !== "`") {
        j += 1;
        continue;
      }
      let m = j;
      while (m < line.length && line[m] === "`") m += 1;
      if (m - j === runLen) {
        closeEnd = m;
        break;
      }
      j = m;
    }
    if (closeEnd === -1) {
      out += line.slice(i, runEnd);
      i = runEnd;
    } else {
      out += protect(line.slice(i, closeEnd));
      i = closeEnd;
    }
  }
  return out;
}

/** Find the matching `]` for a markdown link label starting at `openIdx` (`[`). */
function findLinkLabelEnd(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Find the matching `)` for a markdown link destination starting at
 * `openParenIdx`, honoring balanced parentheses, `<...>` destinations, quoted
 * titles and backslash escapes (so `(client)` route groups stay intact).
 */
function findLinkDestinationEnd(text: string, openParenIdx: number): number {
  let depth = 0;
  let inAngle = false;
  let quote: string | null = null;
  let inDestination = true;
  let sawWhitespaceAfterDest = false;
  for (let i = openParenIdx + 1; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (inAngle) {
      if (ch === ">") {
        inAngle = false;
        inDestination = false;
      }
      continue;
    }
    if (inDestination) {
      if (i === openParenIdx + 1 && ch === "<") {
        inAngle = true;
        continue;
      }
      if (ch === "(") {
        depth += 1;
        continue;
      }
      if (ch === ")") {
        if (depth === 0) return i;
        depth -= 1;
        continue;
      }
      if (/\s/.test(ch)) {
        inDestination = false;
        sawWhitespaceAfterDest = true;
      }
      continue;
    }
    if (sawWhitespaceAfterDest && (ch === '"' || ch === "'")) {
      quote = ch;
      sawWhitespaceAfterDest = false;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      continue;
    }
    if (ch === ")") {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

/**
 * Protect existing markdown links/images (`[text](dest)` / `![alt](dest)`)
 * using a balanced scanner so destinations containing route-group parens,
 * spaces in `<>`, or optional titles are never split or double-linkified.
 */
function protectMarkdownLinks(text: string, protect: (span: string) => string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const isImage = text[i] === "!" && text[i + 1] === "[";
    const bracketIdx = isImage ? i + 1 : text[i] === "[" ? i : -1;
    if (bracketIdx === -1) {
      if (text[i] === "\\") {
        out += text.slice(i, i + 2);
        i += 2;
        continue;
      }
      out += text[i];
      i += 1;
      continue;
    }
    const labelEnd = findLinkLabelEnd(text, bracketIdx);
    if (labelEnd === -1 || text[labelEnd + 1] !== "(") {
      out += text[i];
      i += 1;
      continue;
    }
    const destEnd = findLinkDestinationEnd(text, labelEnd + 1);
    if (destEnd === -1) {
      out += text[i];
      i += 1;
      continue;
    }
    out += protect(text.slice(i, destEnd + 1));
    i = destEnd + 1;
  }
  return out;
}

/** Strip trailing sentence punctuation from a scanned bare `file://` URI. */
function trimTrailingFileUriPunctuation(uri: string): string {
  return uri.replace(/[.,;:!]+$/, "");
}

/**
 * Linkify one line, protecting inline code spans (balanced backtick runs) and
 * markdown links (`[text](url)` with balanced destination parens).
 * Also converts bare `file:///absolute/path/to/file.ext` URIs (including
 * quoted `"file:///..."`, `(client)` route groups, `%20` spaces, directories,
 * and `#L10` / `:10:4` forms) into clickable markdown links.
 */
function linkifyLine(line: string): string {
  const protectedSpans: string[] = [];
  const protect = (span: string) => {
    protectedSpans.push(span);
    return `\u0000PROT${protectedSpans.length - 1}\u0000`;
  };
  // Protect inline code spans first, then existing markdown links/images so
  // we never double-wrap `[report.md](file:///...)` or linkify text inside.
  let working = protectInlineCodeSpans(line, protect);
  working = protectMarkdownLinks(working, protect);

  // Convert bare `file:///...` URIs into markdown links and protect them so
  // CANDIDATE_RE never double-matches segments inside the URI.
  working = linkifyBareFileUris(working, protect);

  CANDIDATE_RE.lastIndex = 0;
  let result = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = CANDIDATE_RE.exec(working)) !== null) {
    const start = match.index;
    const token = match[0];
    const prev = start > 0 ? working[start - 1] : "";
    if (prev === "/" || prev === ":") continue;
    const core = trimCandidateToken(token);
    if (!core) continue;
    const ref = parseFileReference(core);
    if (!ref) continue;
    result += working.slice(cursor, start) + `[${core}](${buildFileLinkHref(ref)})`;
    cursor = start + core.length;
  }
  result += working.slice(cursor);
  // Restore protected spans (each token maps to its exact index, and code
  // spans inside links stay intact).
  return result.replace(/\u0000PROT(\d+)\u0000/g, (_m, i: string) => protectedSpans[Number(i)] ?? "");
}

/**
 * Balanced scanner for bare `file:///...` URIs: stops at whitespace, quotes,
 * angle brackets and brackets, but consumes balanced parentheses so
 * `file:///repo/src/app/(client)/page.tsx` is scanned as one URI.
 */
function linkifyBareFileUris(working: string, protect: (span: string) => string): string {
  const lower = working.toLowerCase();
  let out = "";
  let pos = 0;
  while (pos < working.length) {
    const idx = lower.indexOf("file://", pos);
    if (idx === -1) {
      out += working.slice(pos);
      break;
    }
    const prev = idx > 0 ? working[idx - 1] ?? "" : "";
    if (/[A-Za-z0-9_]/.test(prev)) {
      out += working.slice(pos, idx + "file://".length);
      pos = idx + "file://".length;
      continue;
    }
    let end = idx + "file://".length;
    let depth = 0;
    let bracketDepth = 0;
    while (end < working.length) {
      const ch = working[end]!;
      if (BARE_URI_STOP_CHARS.has(ch)) break;
      if (ch === "(") {
        depth += 1;
        end += 1;
        continue;
      }
      if (ch === ")") {
        if (depth === 0) break;
        depth -= 1;
        end += 1;
        continue;
      }
      if (ch === "[") {
        bracketDepth += 1;
        end += 1;
        continue;
      }
      if (ch === "]") {
        if (bracketDepth === 0) break;
        bracketDepth -= 1;
        end += 1;
        continue;
      }
      end += 1;
    }
    const rawMatch = working.slice(idx, end);
    const cleaned = trimTrailingFileUriPunctuation(rawMatch);
    const trailing = rawMatch.slice(cleaned.length);
    const ref = parseFileUri(cleaned);
    if (!ref) {
      out += working.slice(pos, end);
      pos = end;
      continue;
    }
    const base = fileBasename(ref.path);
    const lineSuffix = ref.line !== null ? `:${ref.line}${ref.column !== null ? `:${ref.column}` : ""}` : "";
    out += working.slice(pos, idx) + protect(`[${base}${lineSuffix}](${cleaned})`) + trailing;
    pos = end;
  }
  return out;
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
