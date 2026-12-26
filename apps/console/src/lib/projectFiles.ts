/**
 * Pure normalization helper for `GET /api/projects/:id/files`.
 *
 * The server returns `{ files: string[], truncated: boolean }`, while console
 * callers (`FilesTab`, `Composer` `@file` autocomplete) consume structured
 * `ProjectFileEntry[]` records. Normalizing here keeps the single API seam
 * resilient to both the canonical server object and legacy/mock array shapes.
 */

export interface ProjectFileEntry {
  path: string;
  name: string;
  isDirectory?: boolean;
}

function fileNameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function toEntry(item: unknown): ProjectFileEntry | null {
  if (typeof item === "string") {
    const path = item.trim();
    if (!path) return null;
    return { path, name: fileNameOf(path) };
  }
  if (typeof item === "object" && item !== null && !Array.isArray(item)) {
    const rec = item as Record<string, unknown>;
    if (typeof rec.path !== "string" || !rec.path.trim()) return null;
    const path = rec.path.trim();
    const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : fileNameOf(path);
    const entry: ProjectFileEntry = { path, name };
    if (typeof rec.isDirectory === "boolean") entry.isDirectory = rec.isDirectory;
    return entry;
  }
  return null;
}

/** Normalize any project-files API payload into a safe `ProjectFileEntry[]`. */
export function normalizeProjectFilesResponse(payload: unknown): ProjectFileEntry[] {
  let rawList: unknown[] | null = null;
  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (typeof payload === "object" && payload !== null) {
    const rec = payload as Record<string, unknown>;
    if (Array.isArray(rec.files)) rawList = rec.files;
  }
  if (!rawList) return [];
  const out: ProjectFileEntry[] = [];
  for (const item of rawList) {
    const entry = toEntry(item);
    if (entry) out.push(entry);
  }
  return out;
}
