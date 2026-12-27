/**
 * Old Session Importer — pure console helpers (docs/session-import-blueprint.md §6).
 * React-free filtering/selection/formatting logic; the UI lives in
 * `components/settings/SessionImportCard.tsx`.
 */

export type SessionImportSource = "pi" | "opencode" | "antigravity";
export type SessionImportSourceFilter = "all" | SessionImportSource;

export interface DiscoveredSessionRow {
  source: SessionImportSource;
  id: string;
  title: string;
  subtitle: string | null;
  model: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number;
  alreadyImported: boolean;
}

export interface SourceScanStatus {
  available: boolean;
  root: string | null;
  sessionCount: number;
  error: string | null;
}

export interface SessionScanResponse {
  sources: Record<SessionImportSource, SourceScanStatus>;
  sessions: DiscoveredSessionRow[];
}

export interface SessionImportResponse {
  imported: number;
  skippedAlreadyImported: number;
  failed: number;
  threadIds: string[];
}

export interface SessionImportItem {
  source: SessionImportSource;
  id: string;
}

export const SESSION_IMPORT_SOURCES: readonly { value: SessionImportSource; label: string }[] = [
  { value: "pi", label: "Pi" },
  { value: "opencode", label: "OpenCode" },
  { value: "antigravity", label: "Antigravity" },
] as const;

/** Stable selection key for a discovered session (checkbox state). */
export function selectionKey(source: SessionImportSource, id: string): string {
  return `${source}:${id}`;
}

/** Filter by source pill + free-text search over title/subtitle/model. */
export function filterSessions(
  sessions: readonly DiscoveredSessionRow[],
  opts: { source: SessionImportSourceFilter; query: string },
): DiscoveredSessionRow[] {
  const q = opts.query.trim().toLowerCase();
  return sessions.filter((s) => {
    if (opts.source !== "all" && s.source !== opts.source) return false;
    if (q.length === 0) return true;
    return (
      s.title.toLowerCase().includes(q) ||
      (s.subtitle ?? "").toLowerCase().includes(q) ||
      (s.model ?? "").toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q)
    );
  });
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

/** Honest per-source badge label: "37 sessions" / "Not found" / "—" while loading. */
export function sourceBadgeLabel(status: SourceScanStatus | undefined): string {
  if (!status) return "—";
  if (!status.available) return "Not found";
  return status.sessionCount === 1 ? "1 session" : `${status.sessionCount} sessions`;
}

/** Result summary line: `Imported X · Skipped Y · Failed Z`. */
export function formatImportSummary(result: SessionImportResponse): string {
  return `Imported ${result.imported} · Skipped ${result.skippedAlreadyImported} · Failed ${result.failed}`;
}

/** Human-readable timestamp for preview rows; honest "—" for null. */
export function formatSessionTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "—";
  }
}
