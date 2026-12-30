/**
 * Project file discovery for the Code Symbol Index (blueprint §7.3 /
 * §5): reuses `project-graph.ts` ignore rules + git listing (zero duplicated
 * skip lists or security checks), adds the mandatory secret-file exclusions,
 * strict `realpathSync` root containment (symlinks escaping the root are
 * rejected), and content-level binary/minified detectors applied by the
 * service when it reads each file.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import {
  CODE_INDEX_BINARY_PROBE_BYTES,
  CODE_INDEX_MAX_FILE_BYTES,
  CODE_INDEX_MAX_FILES,
  isSecretIndexPath,
} from "@noodlecup/domain";
import { isIgnoredGraphPath, isSkippedDirName, listGitRespectingFiles, looksBinary } from "../project-graph.js";

/** ext → language tag (data-driven; the parser registry consumes these). */
export const INDEXED_LANGUAGES: Readonly<Record<string, string>> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  py: "python",
  pyi: "python",
  go: "go",
  rs: "rust",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  cs: "csharp",
};

export function extOf(relPath: string): string {
  const base = relPath.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/** Language tag for a project-relative path, or null when not indexable. */
export function languageForPath(relPath: string): string | null {
  return INDEXED_LANGUAGES[extOf(relPath)] ?? null;
}

/** Files ≤ 4 KB are never "minified"; above that, avg line length > 500 chars is. */
export function isMinifiedSource(content: string, sizeBytes: number): boolean {
  if (sizeBytes <= 4096) return false;
  const lines = content.split("\n");
  if (lines.length === 0) return false;
  return content.length / lines.length > 500;
}

/** NUL-byte sniff of the first probe bytes (blueprint §5.3). */
export function sniffBinary(content: Buffer): boolean {
  return content.subarray(0, CODE_INDEX_BINARY_PROBE_BYTES).includes(0);
}

export interface ScanCandidate {
  /** Project-relative POSIX path. */
  relPath: string;
  language: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface ScanSkipped {
  ignored: number;
  secret: number;
  notIndexable: number;
  oversize: number;
  symlinkEscape: number;
  notFile: number;
}

export interface ScanResult {
  files: ScanCandidate[];
  truncated: boolean;
  skipped: ScanSkipped;
}

export interface DiscoverOptions {
  maxFiles?: number;
}

/**
 * Discover indexable source files under `rootPath`. Prefers git's own
 * `.gitignore` resolution (`git ls-files`, arg-array spawn, zero shell
 * interpolation); falls back to a bounded directory walk. Deterministic:
 * output is sorted by path.
 */
export function discoverProjectFiles(rootPath: string, opts: DiscoverOptions = {}): ScanResult {
  const maxFiles = Math.max(1, Math.floor(opts.maxFiles ?? CODE_INDEX_MAX_FILES));
  const skipped: ScanSkipped = { ignored: 0, secret: 0, notIndexable: 0, oversize: 0, symlinkEscape: 0, notFile: 0 };
  const rootReal = realpathSync(rootPath);
  const resolvedRoot = resolve(rootPath);
  const files: ScanCandidate[] = [];
  let truncated = false;

  const accept = (rel: string): boolean => {
    if (isIgnoredGraphPath(rel)) {
      skipped.ignored += 1;
      return false;
    }
    if (isSecretIndexPath(rel)) {
      skipped.secret += 1;
      return false;
    }
    const language = languageForPath(rel);
    if (!language) {
      skipped.notIndexable += 1;
      return false;
    }
    const abs = join(resolvedRoot, rel);
    try {
      // Strict root containment first: symlinks resolving outside the root are
      // rejected; internal symlinks are stat'd through their real path.
      const real = realpathSync(abs);
      if (real !== rootReal && !real.startsWith(`${rootReal}${sep}`)) {
        skipped.symlinkEscape += 1;
        return false;
      }
      const st = statSync(real);
      if (!st.isFile()) {
        skipped.notFile += 1;
        return false;
      }
      if (st.size > CODE_INDEX_MAX_FILE_BYTES) {
        skipped.oversize += 1;
        return false;
      }
      if (files.length >= maxFiles) {
        truncated = true;
        return false;
      }
      files.push({ relPath: rel, language, sizeBytes: st.size, mtimeMs: Math.round(st.mtimeMs) });
      return true;
    } catch {
      skipped.notFile += 1;
      return false;
    }
  };

  const gitFiles = listGitRespectingFiles(resolvedRoot);
  if (gitFiles !== null) {
    for (const rel of [...new Set(gitFiles)].sort((a, b) => a.localeCompare(b))) {
      if (rel.split("/").includes("..")) {
        skipped.ignored += 1;
        continue;
      }
      accept(rel);
      if (truncated) break;
    }
    return { files, truncated, skipped };
  }

  const visit = (absDir: string, relPrefix: string): void => {
    if (truncated) return;
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        // Symlinked dirs are never traversed (escape risk); symlinked entries
        // go through the same containment check in accept() as regular files.
        accept(rel);
        continue;
      }
      if (entry.isDirectory()) {
        if (isSkippedDirName(entry.name)) {
          skipped.ignored += 1;
          continue;
        }
        visit(join(absDir, entry.name), rel);
        continue;
      }
      if (!entry.isFile()) continue;
      accept(rel);
    }
  };
  visit(resolvedRoot, "");
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { files, truncated, skipped };
}

/** Read + vet one file for parsing: returns null (with reason) when it must be skipped. */
export function vetFileContent(
  absPath: string,
  sizeBytes: number,
): { content: string; buffer: Buffer } | { skip: "binary" | "minified" | "unreadable" } {
  let buffer: Buffer;
  try {
    buffer = readFileSync(absPath);
  } catch {
    return { skip: "unreadable" };
  }
  if (sniffBinary(buffer)) return { skip: "binary" };
  if (isMinifiedSource(buffer.toString("utf8"), sizeBytes)) return { skip: "minified" };
  return { content: buffer.toString("utf8"), buffer };
}
