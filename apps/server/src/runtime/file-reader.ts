import { readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

export const PROJECT_FILE_MAX_BYTES = 512 * 1024;
export const PROJECT_FILE_EXISTS_MAX_BATCH = 64;

/**
 * Batch-check whether project-relative paths resolve to real regular files
 * inside `rootPath`. Reuses strict lexical + `realpath` root containment:
 * traversal, absolute paths, symlink escapes, directories, missing entries,
 * and secret-like denylisted names all return `false` without leaking paths.
 */
export async function checkProjectFilesExist(
  rootPath: string,
  paths: readonly string[],
): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  if (typeof rootPath !== "string" || !rootPath.trim()) return out;
  const rootAbs = resolve(rootPath);
  let realRoot: string;
  try {
    realRoot = await realpath(rootAbs);
  } catch {
    return out;
  }
  const unique = [...new Set(paths.filter((p): p is string => typeof p === "string" && p.trim().length > 0))].slice(
    0,
    PROJECT_FILE_EXISTS_MAX_BATCH,
  );
  await Promise.all(
    unique.map(async (rawPath) => {
      try {
        const lexicalTarget = resolveProjectRelativePath(rootAbs, rawPath);
        if (isDeniedFileName(rawPath) || isDeniedFileName(lexicalTarget)) {
          out[rawPath] = false;
          return;
        }
        const realTarget = await realpath(lexicalTarget);
        if (!isWithin(realRoot, realTarget) || realTarget === realRoot || isDeniedFileName(realTarget)) {
          out[rawPath] = false;
          return;
        }
        const st = await stat(realTarget);
        out[rawPath] = st.isFile();
      } catch {
        out[rawPath] = false;
      }
    }),
  );
  return out;
}

export class FileReadError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "FileReadError";
  }
}

/**
 * Secret-like filenames that must never be served through the project file
 * seam even when they live inside the project root.
 */
export function isDeniedFileName(filePathOrName: string): boolean {
  const name = basename(String(filePathOrName ?? ""))
    .trim()
    .toLowerCase();
  if (!name) return false;
  if (name.startsWith(".env")) return true;
  if (name.endsWith(".pem") || name.endsWith(".key")) return true;
  if (name === "secrets.enc" || name === "mcp-auth.json") return true;
  if (name.startsWith("id_rsa")) return true;
  return false;
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Resolve a traversal-safe relative path under a project root (no FS access). */
export function resolveProjectRelativePath(rootPath: string, rawPath: string): string {
  const relRaw = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!relRaw || relRaw.length > 1024 || relRaw.includes("\u0000")) {
    throw new FileReadError(400, "invalid_path", "path is required");
  }
  if (isAbsolute(relRaw) || relRaw.startsWith("/") || relRaw.startsWith("\\")) {
    throw new FileReadError(400, "invalid_path", "path must be relative to the project root");
  }
  if (relRaw.split(/[\\/]/).includes("..")) {
    throw new FileReadError(400, "invalid_path", "path must stay inside the project root");
  }
  const rootAbs = resolve(rootPath);
  const target = resolve(rootAbs, relRaw);
  if (!isWithin(rootAbs, target) || target === rootAbs) {
    throw new FileReadError(400, "invalid_path", "path must stay inside the project root");
  }
  return target;
}

export interface ProjectFileReadResult {
  path: string;
  content: string;
  bytes: number;
  sizeBytes: number;
}

/**
 * Read a UTF-8 text file from a project root with strict traversal/symlink
 * containment, a 512 KB bound, and the secret filename denylist.
 */
export async function readProjectTextFile(
  rootPath: string,
  rawPath: string,
  opts: { maxBytes?: number } = {},
): Promise<ProjectFileReadResult> {
  if (typeof rootPath !== "string" || !rootPath.trim()) {
    throw new FileReadError(404, "project_root_missing", "project root is not available");
  }
  const maxBytes = opts.maxBytes ?? PROJECT_FILE_MAX_BYTES;
  const rootAbs = resolve(rootPath);
  const lexicalTarget = resolveProjectRelativePath(rootAbs, rawPath);
  if (isDeniedFileName(rawPath) || isDeniedFileName(lexicalTarget)) {
    throw new FileReadError(403, "denied_file", "access denied: secret-like file is not readable");
  }
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = await realpath(rootAbs);
  } catch {
    throw new FileReadError(404, "project_root_missing", "project root not found");
  }
  try {
    realTarget = await realpath(lexicalTarget);
  } catch {
    throw new FileReadError(404, "file_not_found", "file not found");
  }
  if (!isWithin(realRoot, realTarget) || realTarget === realRoot) {
    throw new FileReadError(403, "path_escape", "access denied: path resolves outside the project root");
  }
  if (isDeniedFileName(realTarget)) {
    throw new FileReadError(403, "denied_file", "access denied: secret-like file is not readable");
  }
  const st = await stat(realTarget).catch(() => null);
  if (!st) throw new FileReadError(404, "file_not_found", "file not found");
  if (st.isDirectory()) {
    throw new FileReadError(400, "is_directory", "path is a directory; only text files can be read");
  }
  if (!st.isFile()) {
    throw new FileReadError(415, "not_a_file", "only regular text files can be read");
  }
  if (st.size > maxBytes) {
    throw new FileReadError(413, "file_too_large", `file exceeds ${maxBytes} byte limit`);
  }
  const buf = await readFile(realTarget);
  if (buf.length > maxBytes) {
    throw new FileReadError(413, "file_too_large", `file exceeds ${maxBytes} byte limit`);
  }
  if (buf.includes(0)) {
    throw new FileReadError(415, "binary_file", "binary files are not readable as text");
  }
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new FileReadError(415, "binary_file", "file is not valid UTF-8 text");
  }
  const normalized = relative(realRoot, realTarget).split(sep).join("/");
  return {
    path: normalized,
    content,
    bytes: buf.length,
    sizeBytes: st.size,
  };
}
