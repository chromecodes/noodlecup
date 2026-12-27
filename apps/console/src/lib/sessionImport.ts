/**
 * Old Session Importer — pure console helpers
 * (docs/threads-settings-and-import-redesign-blueprint.md).
 * React-free filtering, sorting, grouping, auto-matching, and formatting logic.
 */

export type SessionImportSource = "pi" | "opencode" | "antigravity" | "bb" | "t3";
export type SessionImportSourceFilter = "all" | SessionImportSource;
export type SessionImportStatusFilter = "unimported" | "all" | "imported";
export type SessionImportSort = "newest" | "oldest" | "most_messages";
export type SessionImportGroupBy = "none" | "folder" | "date";

export interface DiscoveredChildSummary {
  id: string;
  parentId: string;
  title: string | null;
  model: string | null;
  status: string | null;
  depth: number;
}

export interface DiscoveredSessionRow {
  source: SessionImportSource;
  id: string;
  title: string;
  subtitle: string | null;
  model: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number;
  /** Recursive descendant subagent/child thread count (0 when flat). */
  subagentCount?: number;
  alreadyImported: boolean;
}

export interface SourceScanStatus {
  available: boolean;
  root: string | null;
  sessionCount: number;
  truncated?: boolean;
  error: string | null;
}

export interface SessionScanResponse {
  sources: Record<SessionImportSource, SourceScanStatus>;
  sessions: DiscoveredSessionRow[];
}

export interface SessionPreviewMessage {
  role: "user" | "assistant";
  text: string;
  createdAt: number | null;
  toolCount: number;
  truncated: boolean;
}

export interface SessionPreviewResponse {
  source: SessionImportSource;
  id: string;
  title: string;
  subtitle: string | null;
  model: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number;
  alreadyImported: boolean;
  messages: SessionPreviewMessage[];
  truncatedMessages: boolean;
  children?: DiscoveredChildSummary[];
}

export interface SessionImportFailure {
  source: SessionImportSource;
  id: string;
  reason: string;
}

export interface SessionImportResponse {
  imported: number;
  skippedAlreadyImported: number;
  backfilledSubagents?: number;
  repairedImports?: number;
  repairedEvents?: number;
  failed: number;
  threadIds: string[];
  subagentThreadIds?: string[];
  failures?: SessionImportFailure[];
}

export interface SessionImportItem {
  source: SessionImportSource;
  id: string;
}

const KNOWN_SOURCE_LABELS: Record<string, string> = {
  pi: "Pi",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  bb: "BB",
  t3: "T3 Code",
};

/** Parse `thread.forkSourceJson` into a concise provenance chip label, or `null`. */
export function formatForkSourceLabel(forkSourceJson: string | null | undefined): string | null {
  if (!forkSourceJson) return null;
  try {
    const parsed = JSON.parse(forkSourceJson) as { source?: unknown; forkMode?: unknown };
    if (typeof parsed.source !== "string" || !parsed.source.trim()) return null;
    const label = sourceDisplayLabel(parsed.source);
    return parsed.forkMode === false ? `Imported from ${label}` : `Forked from ${label}`;
  } catch {
    return null;
  }
}

/** Honest subagent badge label (`+2 subagents`), or `null` when flat. */
export function formatSubagentBadge(count: number | undefined): string | null {
  if (!count || count <= 0) return null;
  return count === 1 ? "+1 subagent" : `+${count} subagents`;
}

/** Display label for a source key returned by the server (never crashes on new sources). */
export function sourceDisplayLabel(source: string): string {
  return KNOWN_SOURCE_LABELS[source] ?? source.charAt(0).toUpperCase() + source.slice(1);
}

/** Dynamic source keys from a scan payload (data-driven, zero hardcoded list). */
export function sourceKeysFromScan(scan: SessionScanResponse | null): SessionImportSource[] {
  if (!scan) return [];
  return Object.keys(scan.sources) as SessionImportSource[];
}

/** Stable selection key for a discovered session (checkbox state). */
export function selectionKey(source: SessionImportSource, id: string): string {
  return `${source}:${id}`;
}

/** Count how many rows in a scan are already imported for a given source. */
export function countImportedForSource(sessions: readonly DiscoveredSessionRow[], source: SessionImportSource): number {
  let count = 0;
  for (const s of sessions) {
    if (s.source === source && s.alreadyImported) count += 1;
  }
  return count;
}

/** Filter by source pill, import status, and free-text search over title/subtitle/model/id. */
export function filterSessions(
  sessions: readonly DiscoveredSessionRow[],
  opts: {
    source: SessionImportSourceFilter;
    status?: SessionImportStatusFilter;
    query: string;
  },
): DiscoveredSessionRow[] {
  const status = opts.status ?? "all";
  const q = opts.query.trim().toLowerCase();
  return sessions.filter((s) => {
    if (opts.source !== "all" && s.source !== opts.source) return false;
    if (status === "unimported" && s.alreadyImported) return false;
    if (status === "imported" && !s.alreadyImported) return false;
    if (q.length === 0) return true;
    return (
      s.title.toLowerCase().includes(q) ||
      (s.subtitle ?? "").toLowerCase().includes(q) ||
      (s.model ?? "").toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q) ||
      sourceDisplayLabel(s.source).toLowerCase().includes(q)
    );
  });
}

/** Sort filtered sessions deterministically. */
export function sortSessions(
  sessions: readonly DiscoveredSessionRow[],
  sort: SessionImportSort,
): DiscoveredSessionRow[] {
  const copy = [...sessions];
  copy.sort((a, b) => {
    if (sort === "oldest") {
      return (a.updatedAt ?? Number.MAX_SAFE_INTEGER) - (b.updatedAt ?? Number.MAX_SAFE_INTEGER);
    }
    if (sort === "most_messages") {
      const diff = b.messageCount - a.messageCount;
      if (diff !== 0) return diff;
    }
    return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  });
  return copy;
}

/** Extract clean folder basename from a cwd path (`null` → `"No folder"`). */
export function folderBasename(cwd: string | null): string {
  if (!cwd) return "No folder";
  const trimmed = cwd.replace(/\/+$/, "");
  if (!trimmed) return "/";
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

function dateBucketLabel(ms: number | null, nowMs: number): string {
  if (ms === null || !Number.isFinite(ms)) return "Unknown date";
  const d = new Date(ms);
  const now = new Date(nowMs);
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return "Last 7 days";
  if (diffDays < 30) return "Last 30 days";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short" });
}

export interface SessionGroup {
  key: string;
  label: string;
  rows: DiscoveredSessionRow[];
}

/** Group already-filtered/sorted sessions by folder basename, date bucket, or flat list. */
export function groupSessions(
  sessions: readonly DiscoveredSessionRow[],
  groupBy: SessionImportGroupBy,
  nowMs: number = Date.now(),
): SessionGroup[] {
  if (groupBy === "none") {
    return sessions.length > 0 ? [{ key: "all", label: "", rows: [...sessions] }] : [];
  }
  const map = new Map<string, SessionGroup>();
  for (const row of sessions) {
    const label = groupBy === "folder" ? folderBasename(row.subtitle) : dateBucketLabel(row.updatedAt, nowMs);
    const key = groupBy === "folder" ? `folder:${row.subtitle ?? "__none__"}` : `date:${label}`;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = { key, label, rows: [] };
      map.set(key, bucket);
    }
    bucket.rows.push(row);
  }
  return [...map.values()];
}

/** Keys of every unimported session currently in view (Select all action). */
export function selectUnimportedKeys(sessions: readonly DiscoveredSessionRow[]): string[] {
  return sessions.filter((s) => !s.alreadyImported).map((s) => selectionKey(s.source, s.id));
}

/** Turn checked keys back into API items (unknown/already-imported excluded). */
export function checkedKeysToItems(
  sessions: readonly DiscoveredSessionRow[],
  checked: ReadonlySet<string>,
): SessionImportItem[] {
  return sessions
    .filter((s) => !s.alreadyImported && checked.has(selectionKey(s.source, s.id)))
    .map((s) => ({ source: s.source, id: s.id }));
}

function normalizePathForMatch(path: string): string {
  return path.trim().replace(/\/+$/, "").toLowerCase();
}

/**
 * Auto-suggest a target project id when every selected row with a `cwd` maps
 * unambiguously to a single project rootPath (exact or subdirectory match).
 */
export function matchProjectForSessions(
  selectedRows: readonly DiscoveredSessionRow[],
  projects: readonly { id: string; rootPath: string }[],
): string | null {
  const cwds = [...new Set(selectedRows.map((r) => r.subtitle).filter((c): c is string => Boolean(c && c.trim())))];
  if (cwds.length === 0 || projects.length === 0) return null;

  const matchedIds = new Set<string>();
  for (const cwd of cwds) {
    const normCwd = normalizePathForMatch(cwd);
    // Longest matching project root wins (handles nested repos cleanly).
    let best: { id: string; len: number } | null = null;
    for (const p of projects) {
      const normRoot = normalizePathForMatch(p.rootPath);
      if (!normRoot) continue;
      if (normCwd === normRoot || normCwd.startsWith(`${normRoot}/`)) {
        if (!best || normRoot.length > best.len) {
          best = { id: p.id, len: normRoot.length };
        }
      }
    }
    if (!best) return null;
    matchedIds.add(best.id);
  }
  return matchedIds.size === 1 ? [...matchedIds][0] ?? null : null;
}

/** Honest per-source badge label: `"37 sessions"` / `"200+ (truncated)"` / `"Not found"` / `"—"`. */
export function sourceBadgeLabel(status: SourceScanStatus | undefined): string {
  if (!status) return "—";
  if (!status.available) return "Not found";
  if (status.truncated) return `${status.sessionCount}+ (truncated)`;
  return status.sessionCount === 1 ? "1 session" : `${status.sessionCount} sessions`;
}

/** True if any source hit the scan limit. */
export function hasTruncatedSource(scan: SessionScanResponse | null): boolean {
  if (!scan) return false;
  return Object.values(scan.sources).some((s) => s.truncated === true);
}

/** Result summary line: `Imported X · Skipped Y · Backfilled Z · Failed W`. */
export function formatImportSummary(result: SessionImportResponse): string {
  const parts = [`Imported ${result.imported}`, `Skipped ${result.skippedAlreadyImported}`];
  if (result.backfilledSubagents && result.backfilledSubagents > 0) {
    parts.push(`Backfilled ${result.backfilledSubagents}`);
  }
  if (result.repairedImports && result.repairedImports > 0) {
    parts.push(`Repaired ${result.repairedImports}`);
  }
  parts.push(`Failed ${result.failed}`);
  return parts.join(" · ");
}

/** Format one per-item failure for honest display. */
export function formatImportFailure(failure: SessionImportFailure): string {
  return `${sourceDisplayLabel(failure.source)} · ${failure.id}: ${failure.reason}`;
}

/** Human-readable relative time for compact rows; falls back to locale date. */
export function formatRelativeTime(ms: number | null, nowMs: number = Date.now()): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  const diffSec = Math.round((nowMs - ms) / 1000);
  if (diffSec < 0) return formatSessionTime(ms);
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  try {
    return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return "—";
  }
}

/** Human-readable full timestamp for preview dialogs; honest `"—"` for null. */
export function formatSessionTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "—";
  }
}
