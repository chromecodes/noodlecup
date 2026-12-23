import { readdirSync } from "node:fs";
import { join } from "node:path";

export const PROJECT_FILES_SKIP_DIRS = new Set([".git", "node_modules", "dist", "release", ".next"]);
export const PROJECT_FILES_MAX_INDEXED = 2000;

export interface ProjectFilesResult {
  files: string[];
  truncated: boolean;
}

/**
 * Bounded deterministic walk of a project root. Skips `.git`, `node_modules`,
 * `dist`, `release`, `.next`, ignores symlinks, and stops indexing at
 * `maxFiles` (default 2000).
 */
export function collectProjectFiles(
  rootPath: string,
  opts: { maxFiles?: number } = {},
): ProjectFilesResult {
  const maxFiles = Math.max(1, Math.min(PROJECT_FILES_MAX_INDEXED, opts.maxFiles ?? PROJECT_FILES_MAX_INDEXED));
  if (!rootPath) return { files: [], truncated: false };
  const files: string[] = [];
  let truncated = false;
  const visit = (dir: string, relPrefix: string): void => {
    if (truncated) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    // Deterministic order regardless of filesystem iteration order.
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (PROJECT_FILES_SKIP_DIRS.has(entry.name)) continue;
        const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        visit(join(dir, entry.name), nextRel);
      } else if (entry.isFile()) {
        if (files.length >= maxFiles) {
          truncated = true;
          return;
        }
        files.push(relPrefix ? `${relPrefix}/${entry.name}` : entry.name);
      }
    }
  };
  visit(rootPath, "");
  files.sort((a, b) => a.localeCompare(b));
  return { files, truncated };
}

function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
}

/**
 * Relative file index for `GET /api/projects/:id/files?q=&limit=100`.
 * Case-insensitive substring matching; when no substring matches, falls back
 * to an in-order fuzzy subsequence match. `truncated` honestly reports either
 * the directory-walk cap or a limit cut.
 */
export function listProjectFiles(
  rootPath: string,
  opts: { q?: string; limit?: number } = {},
): ProjectFilesResult {
  const limitRaw = opts.limit ?? 100;
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(PROJECT_FILES_MAX_INDEXED, Math.floor(limitRaw))) : 100;
  const indexed = collectProjectFiles(rootPath);
  const q = (opts.q ?? "").trim().toLowerCase();
  let matched = indexed.files;
  if (q.length > 0) {
    const substring = indexed.files.filter((f) => f.toLowerCase().includes(q));
    if (substring.length > 0) {
      matched = substring;
    } else {
      matched = indexed.files.filter((f) => {
        const lower = f.toLowerCase();
        return isSubsequence(q, lower) || isSubsequence(q, lower.split("/").pop() ?? lower);
      });
    }
  }
  const files = matched.slice(0, limit);
  const truncated = indexed.truncated || matched.length > limit;
  return { files, truncated };
}
