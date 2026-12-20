import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { FsEntry, FsListResponse, FsQuickRoot } from "@noodlecup/domain";

/** Typed filesystem browsing error carrying the HTTP status to surface. */
export class FsBrowserError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
    this.name = "FsBrowserError";
  }
}

const isGitRepo = (fullPath: string) => existsSync(join(fullPath, ".git"));

/** Well-known starting points for the folder browser, deduplicated and filtered to existing dirs. */
export function getQuickRoots(): FsQuickRoot[] {
  const home = homedir();
  const candidates: FsQuickRoot[] = [
    { label: "Home", path: home },
    { label: "projects", path: join(home, "projects") },
    { label: "Projects", path: join(home, "Projects") },
    { label: "Desktop", path: join(home, "Desktop") },
    { label: "/", path: "/" },
  ];
  const seen = new Set<string>();
  return candidates.filter((root) => {
    const key = resolve(root.path);
    if (seen.has(key) || !existsSync(key)) return false;
    seen.add(key);
    return true;
  });
}

function mapFsError(e: unknown): FsBrowserError {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT") return new FsBrowserError(404, "path not found");
  if (code === "EACCES" || code === "EPERM") return new FsBrowserError(403, "permission denied");
  if (code === "ENOTDIR") return new FsBrowserError(400, "not a directory");
  if (code === "EEXIST") return new FsBrowserError(409, "folder already exists");
  return new FsBrowserError(500, "failed to read directory");
}

/** A single safe directory component: no separators, no `.`, no `..`, no NUL bytes. */
function assertSafeName(name: string): void {
  if (!name || name === "." || name === ".." || /[/\\\0]/.test(name)) {
    throw new FsBrowserError(400, "unsafe folder name");
  }
}

/**
 * List directories (never file contents) inside `targetPath` (defaults to the home
 * directory). Dotfolders are skipped unless `showHidden` is true.
 */
export async function listDirectories(targetPath?: string, showHidden = false): Promise<FsListResponse> {
  if (targetPath?.includes("\0")) throw new FsBrowserError(400, "invalid path");
  const resolved = resolve(targetPath && targetPath.length > 0 ? targetPath : homedir());
  let dirents;
  try {
    dirents = await readdir(resolved, { withFileTypes: true });
  } catch (e) {
    throw mapFsError(e);
  }
  const entries: FsEntry[] = [];
  for (const dirent of dirents) {
    const isDir = dirent.isDirectory();
    // Symlinks count only when they resolve to a directory (safe stat, no content reads).
    if (!isDir && !dirent.isSymbolicLink()) continue;
    if (!isDir) {
      try {
        if (!(await stat(join(resolved, dirent.name))).isDirectory()) continue;
      } catch {
        continue; // broken symlink or unreadable target — skip
      }
    }
    const isHidden = dirent.name.startsWith(".");
    if (isHidden && !showHidden) continue;
    const fullPath = join(resolved, dirent.name);
    entries.push({ name: dirent.name, path: fullPath, isGitRepo: isGitRepo(fullPath), isHidden });
  }
  // Git repos first, then case-insensitive alphabetical.
  entries.sort(
    (a, b) =>
      Number(b.isGitRepo) - Number(a.isGitRepo) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
  return {
    path: resolved,
    parentPath: resolved === dirname(resolved) ? null : dirname(resolved),
    quickRoots: getQuickRoots(),
    entries,
  };
}

/** Create `name` strictly inside `parentPath`; returns the created entry. */
export async function createDirectory(parentPath: string, name: string): Promise<FsEntry> {
  if (parentPath.includes("\0")) throw new FsBrowserError(400, "invalid path");
  assertSafeName(name);
  const base = resolve(parentPath);
  const fullPath = join(base, name); // single safe component => always inside `base`
  try {
    await mkdir(fullPath); // non-recursive: parent must already exist
  } catch (e) {
    throw mapFsError(e);
  }
  return { name, path: fullPath, isGitRepo: false, isHidden: name.startsWith(".") };
}
