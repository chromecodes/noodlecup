import type { ProjectRecord, ThreadRecord } from "@noodlecup/domain";

/** localStorage key for the selected project filter in the sidebar. */
export const SELECTED_PROJECT_KEY = "noodlecup:selected-project";

/** Case-insensitive filter on project `name` or `rootPath`. Empty/blank query returns all projects. */
export function filterProjects(projects: ProjectRecord[], query: string): ProjectRecord[] {
  const q = query.trim().toLowerCase();
  if (!q) return projects;
  return projects.filter(
    (p) => p.name.toLowerCase().includes(q) || p.rootPath.toLowerCase().includes(q),
  );
}

/** Per-project thread rollup used by the project selector badges and status dots. */
export interface ProjectThreadStat {
  count: number;
  hasRunning: boolean;
  hasError: boolean;
}

export interface ProjectThreadStats {
  /** Total thread count across all projects. */
  total: number;
  /** Rollup keyed by project id; every input project gets an entry. */
  byProject: Record<string, ProjectThreadStat>;
}

/** Roll up thread counts + running/error status per project, plus the overall total. */
export function projectThreadStats(projects: ProjectRecord[], threads: ThreadRecord[]): ProjectThreadStats {
  const byProject: Record<string, ProjectThreadStat> = {};
  for (const p of projects) byProject[p.id] = { count: 0, hasRunning: false, hasError: false };
  let total = 0;
  for (const t of threads) {
    total += 1;
    if (t.projectId === null) continue; // projectless threads count toward total only
    const stat = byProject[t.projectId];
    if (!stat) continue; // thread referencing an unknown/deleted project still counts toward total
    stat.count += 1;
    if (t.status === "running") stat.hasRunning = true;
    if (t.status === "error") stat.hasError = true;
  }
  return { total, byProject };
}

/**
 * Shorten a long absolute path from the left while keeping the trailing folder
 * name readable, e.g. `/home/u/projects/ai_software_development/noodlecup` →
 * `.../ai_software_development/noodlecup`. Paths that already fit are returned
 * unchanged; the final folder segment is always kept.
 */
export function compactPath(rootPath: string, maxLen = 36): string {
  const path = rootPath.trim();
  if (path.length <= maxLen) return path;
  const segments = path.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) return path;
  const prefix = path.startsWith("/") ? "/" : "";
  let used = prefix.length;
  const kept: string[] = [];
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i] as string;
    const nextLen = used + seg.length + (kept.length > 0 ? 1 : 0);
    if (kept.length > 0 && nextLen > maxLen) break;
    kept.unshift(seg);
    used = nextLen;
  }
  const tail = `${prefix}${kept.join("/")}`;
  return kept.length === segments.length ? path : `...${tail}`;
}

/** Read the persisted selected-project id; `null` when unset or storage is unavailable. */
export function readSelectedProjectPref(): string | null {
  try {
    const saved = localStorage.getItem(SELECTED_PROJECT_KEY);
    return saved && saved.length > 0 ? saved : null;
  } catch {
    return null;
  }
}

/** Persist the selected-project id; passing `null` clears the key. Fails silently when storage is unavailable. */
export function writeSelectedProjectPref(id: string | null): void {
  try {
    if (id) localStorage.setItem(SELECTED_PROJECT_KEY, id);
    else localStorage.removeItem(SELECTED_PROJECT_KEY);
  } catch {
    /* ignore storage errors */
  }
}