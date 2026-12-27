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

import { KNOWN_FILE_EXTENSIONS } from "./fileIcons.js";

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
}

/**
 * Matches version-number / numeric-only / duration / size / prerelease dotted
 * tokens such as `v26.14.0`, `26.14.0`, `1.2.3`, `V2.0`, `3.14.159`,
 * `v1.2.3-rc.1`, `12.5s`, `450.2ms`, `3.2sec`, `1.5min`, `2.0h`, `3.5B`.
 */
const VERSION_OR_NUMERIC_RE = /^[vV]?\d+(?:\.\d+)+(?:[-+][A-Za-z0-9._-]+)?$/;
const NUMERIC_STEM_RE = /^[vV]?\d+(?:\.\d+)*$/;
const ISO_TIMESTAMP_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/i;
const CLOCK_TIME_RE = /^\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+[A-Za-z]*)?$/;
const UNIT_OR_VERSION_EXT_RE = /^(?:s|sec|secs|second|seconds|ms|msec|us|ns|min|mins|minute|minutes|hr|hrs|hour|hours|h|d|day|days|wk|mo|yr|k|m|b|kb|mb|gb|tb|pb|kib|mib|gib|px|pt|rem|em|vw|vh|vmin|vmax|pct|fps|hz|khz|mhz|ghz|x|z|rc\d*|alpha\d*|beta\d*|pre\d*|canary\d*|nightly\d*)$/i;

/**
 * Final segment must carry a real file extension containing at least one ASCII
 * letter (rejects `.0`, `.14`, `.3` numeric tails found in version strings).
 */
const REAL_FILE_EXT_RE = /\.(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{1,10}$/;

/** Loose candidate token: path-ish chars, optional `:line(:col)?` suffix. */
const CANDIDATE_RE =
  /[A-Za-z0-9_@][A-Za-z0-9_@.\-/]*(?::\d{1,9}(?::\d{1,6})?)?/g;

/** Bare `file:///...` URI in prose (stops before whitespace, quotes, angle brackets, or closing delimiters). */
const BARE_FILE_URI_RE =
  /file:\/\/(?:localhost)?\/[^\s"'<>`)\]]+/gi;

/** Strip trailing punctuation that belongs to the surrounding sentence (`.`, `,`, `;`, `:`). */
function trimTrailingFileUriPunctuation(uri: string): string {
  return uri.replace(/[.,;:]+$/, "");
}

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
  // Final segment must have a real file extension (containing at least one
  // letter) and must not be a version number, timestamp, clock time, duration,
  // or size token (`v26.14.0`, `12.5s`, `450.2ms`, `00:23:17.123Z`, `3.5B`).
  if (ISO_TIMESTAMP_RE.test(trimmed) || CLOCK_TIME_RE.test(trimmed)) return null;
  const base = path.split("/").pop() ?? "";
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0) return null;
  const stem = base.slice(0, dotIdx);
  const ext = base.slice(dotIdx + 1).toLowerCase();
  if (!REAL_FILE_EXT_RE.test(base)) return null;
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
 * relative paths (`apps/console/src/App.tsx:10`, `./docs/plan.md`).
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
    if (!asUri) return null;
    const base = asUri.path.split("/").pop() ?? "";
    const dotIdx = base.lastIndexOf(".");
    if (dotIdx <= 0 || !REAL_FILE_EXT_RE.test(base)) return null;
    return asUri;
  }
  return parseFileReference(trimmed);
}

/**
 * Parse a `file://` URI (e.g. `file:///home/user/proj/src/app.ts#L42` or
 * `file:///abs/path/report.md:12:3`) into a {@link FileReference}. When
 * `projectRootPath` is given and the resolved path sits inside it, `path` is
 * converted to a normalized project-relative path with `insideProject: true`.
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
  // Normalize duplicate slashes.
  const absPath = decoded.replace(/\/{2,}/g, "/");
  const baseName = absPath.split("/").pop() ?? absPath;
  if (!baseName) return null;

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
  };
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

/**
 * Linkify one line, protecting inline code spans (`` `…` ``) and markdown links (`[text](url)`).
 * Also converts bare `file:///absolute/path/to/file.ext` URIs (including quoted
 * `"file:///..."` and `#L10` / `:10:4` forms) into clickable markdown links.
 */
function linkifyLine(line: string): string {
  const protectedSpans: string[] = [];
  const protect = (span: string) => {
    protectedSpans.push(span);
    return `\u0000PROT${protectedSpans.length - 1}\u0000`;
  };
  // Protect inline code spans first, then existing markdown links/images so we
  // never double-wrap `[report.md](file:///...)` or linkify URL text inside links.
  let working = line
    .replace(/`[^`]*`/g, protect)
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, protect);

  // Convert bare `file:///...` URIs into markdown links and protect them so
  // CANDIDATE_RE never double-matches segments inside the URI.
  working = working.replace(BARE_FILE_URI_RE, (rawMatch) => {
    const cleaned = trimTrailingFileUriPunctuation(rawMatch);
    const trailing = rawMatch.slice(cleaned.length);
    const ref = parseFileUri(cleaned);
    if (!ref) return rawMatch;
    const base = fileBasename(ref.path);
    const lineSuffix = ref.line !== null ? `:${ref.line}${ref.column !== null ? `:${ref.column}` : ""}` : "";
    return protect(`[${base}${lineSuffix}](${cleaned})`) + trailing;
  });

  CANDIDATE_RE.lastIndex = 0;
  let result = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = CANDIDATE_RE.exec(working)) !== null) {
    const start = match.index;
    const token = match[0];
    const prev = start > 0 ? working[start - 1] : "";
    if (prev === "/" || prev === ":") continue;
    const core = tokenCore(token);
    const ref = parseFileReference(core);
    if (!ref) continue;
    result += working.slice(cursor, start) + `[${core}](${buildFileLinkHref(ref)})`;
    cursor = start + core.length;
  }
  result += working.slice(cursor);
  // Restore protected spans (reverse order not strictly needed because each
  // token maps to its exact index, and code spans inside links stay intact).
  return result.replace(/\u0000PROT(\d+)\u0000/g, (_m, i: string) => protectedSpans[Number(i)] ?? "");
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