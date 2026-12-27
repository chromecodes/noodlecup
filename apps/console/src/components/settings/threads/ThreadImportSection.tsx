import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  Folder,
  GitBranch,
  MessageSquare,
  RefreshCw,
  Search,
} from "lucide-react";
import { api } from "../../../api.js";
import { cn } from "../../../lib/cn.js";
import {
  checkedKeysToItems,
  countImportedForSource,
  filterSessions,
  folderBasename,
  formatImportFailure,
  formatImportSummary,
  formatRelativeTime,
  formatSessionTime,
  formatSubagentBadge,
  groupSessions,
  hasTruncatedSource,
  matchProjectForSessions,
  selectUnimportedKeys,
  selectionKey,
  sortSessions,
  sourceBadgeLabel,
  sourceDisplayLabel,
  sourceKeysFromScan,
  type DiscoveredSessionRow,
  type SessionImportGroupBy,
  type SessionImportResponse,
  type SessionImportSort,
  type SessionImportSourceFilter,
  type SessionImportStatusFilter,
  type SessionPreviewResponse,
  type SessionScanResponse,
} from "../../../lib/sessionImport.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { Alert } from "../../ui/alert.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Card } from "../../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../../ui/dialog.js";
import { Input } from "../../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";

const STATUS_FILTERS: readonly { value: SessionImportStatusFilter; label: string }[] = [
  { value: "unimported", label: "Unimported" },
  { value: "all", label: "All" },
  { value: "imported", label: "Imported" },
] as const;

const SORT_OPTIONS: readonly { value: SessionImportSort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "most_messages", label: "Most messages" },
] as const;

const GROUP_OPTIONS: readonly { value: SessionImportGroupBy; label: string }[] = [
  { value: "date", label: "Group: Date" },
  { value: "folder", label: "Group: Folder" },
  { value: "none", label: "Group: Flat" },
] as const;

/**
 * Redesigned local Thread / Session Importer inside Settings → Threads.
 * Read-only against every external store; auto-scans on mount, renders source
 * health dynamically from `scan.sources`, supports status/source/search/sort/group
 * controls, offers a redacted preview dialog, auto-matches target project by cwd,
 * and displays exact per-item import failures honestly.
 */
export function ThreadImportSection({
  onDataChanged,
  onOpenThread,
}: {
  onDataChanged?: () => void | Promise<void>;
  onOpenThread?: (threadId: string) => void;
}) {
  const [scan, setScan] = useState<SessionScanResponse | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<SessionImportSourceFilter>("all");
  const [statusFilter, setStatusFilter] = useState<SessionImportStatusFilter>("all");
  const [sortBy, setSortBy] = useState<SessionImportSort>("newest");
  const [groupBy, setGroupBy] = useState<SessionImportGroupBy>("date");
  const [query, setQuery] = useState("");
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [projects, setProjects] = useState<Array<{ id: string; name: string; rootPath: string }>>([]);
  const [profiles, setProfiles] = useState<Array<{ id: string; name: string }>>([]);
  const [importedThreadByKey, setImportedThreadByKey] = useState<ReadonlyMap<string, string>>(new Map());
  const [targetProjectId, setTargetProjectId] = useState<string>("");
  const [projectTouched, setProjectTouched] = useState(false);
  const [targetProfileId, setTargetProfileId] = useState<string>("");
  const [includeSubagents, setIncludeSubagents] = useState(true);
  const [forkMode, setForkMode] = useState(true);
  const [importing, setImporting] = useState(false);
  const [syncingKey, setSyncingKey] = useState<string | null>(null);
  const [result, setResult] = useState<SessionImportResponse | null>(null);
  const [lastSyncedThreadId, setLastSyncedThreadId] = useState<string | null>(null);

  // Preview dialog state
  const [previewTarget, setPreviewTarget] = useState<DiscoveredSessionRow | null>(null);
  const [previewData, setPreviewData] = useState<SessionPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const runScan = useCallback(async (opts?: { preserveResult?: boolean }) => {
    setScanning(true);
    setScanError(null);
    try {
      const [next, projectRows, profileRows, threadRows] = await Promise.all([
        api.scanSessionImports("all", 200),
        api.projects().catch(() => null),
        api.profiles().catch(() => null),
        api.threads().catch(() => null),
      ]);
      setScan(next);
      setChecked(new Set());
      if (!opts?.preserveResult) setResult(null);
      if (projectRows) {
        setProjects(projectRows.map((p) => ({ id: p.id, name: p.name, rootPath: p.rootPath })));
      }
      if (profileRows) {
        setProfiles(profileRows.map((p) => ({ id: p.id, name: p.name })));
      }
      if (threadRows) {
        const map = new Map<string, string>();
        for (const t of threadRows) {
          if (t.importKey) map.set(t.importKey, t.id);
          if (t.harnessSessionId && t.harnessSessionId.startsWith("import:")) map.set(t.harnessSessionId, t.id);
        }
        setImportedThreadByKey(map);
      }
    } catch (e) {
      setScanError(e instanceof Error ? e.message : "Failed to scan local sessions");
    } finally {
      setScanning(false);
    }
  }, []);

  // Auto-scan on mount so users never land on an empty card waiting for a click.
  useEffect(() => {
    void runScan();
  }, [runScan]);

  const sourceKeys = useMemo(() => sourceKeysFromScan(scan), [scan]);

  const visible = useMemo(() => {
    if (!scan) return [];
    const filtered = filterSessions(scan.sessions, {
      source: sourceFilter,
      status: statusFilter,
      query,
    });
    return sortSessions(filtered, sortBy);
  }, [scan, sourceFilter, statusFilter, query, sortBy]);

  const groups = useMemo(() => groupSessions(visible, groupBy), [visible, groupBy]);

  const selectedRows = useMemo(() => {
    if (!scan) return [];
    return scan.sessions.filter((s) => !s.alreadyImported && checked.has(selectionKey(s.source, s.id)));
  }, [scan, checked]);

  const selectedItems = useMemo(
    () => (scan ? checkedKeysToItems(scan.sessions, checked) : []),
    [scan, checked],
  );
  const selectedSubagentTotal = useMemo(
    () => (includeSubagents ? selectedRows.reduce((sum, row) => sum + (row.subagentCount ?? 0), 0) : 0),
    [selectedRows, includeSubagents],
  );

  // Auto-match target project when selected rows unambiguously share a cwd matching a project rootPath.
  useEffect(() => {
    if (projectTouched || selectedRows.length === 0 || projects.length === 0) return;
    const matched = matchProjectForSessions(selectedRows, projects);
    if (matched) setTargetProjectId(matched);
  }, [selectedRows, projects, projectTouched]);

  const toggle = (row: DiscoveredSessionRow) => {
    if (row.alreadyImported) return;
    const key = selectionKey(row.source, row.id);
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openPreview = useCallback(async (row: DiscoveredSessionRow) => {
    setPreviewTarget(row);
    setPreviewData(null);
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      const data = await api.previewSessionImport(row.source, row.id);
      setPreviewData(data);
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : "Could not load session preview");
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const closePreview = () => {
    setPreviewTarget(null);
    setPreviewData(null);
    setPreviewError(null);
  };

  const runImport = useCallback(async () => {
    if (selectedItems.length === 0) return;
    setImporting(true);
    setScanError(null);
    setResult(null);
    try {
      const res = await api.importSessions({
        items: selectedItems,
        projectId: targetProjectId || null,
        profileId: targetProfileId || null,
        includeSubagents,
        forkMode,
      });
      setResult(res);
      setLastSyncedThreadId(null);
      setChecked(new Set());
      setProjectTouched(false);
      await runScan({ preserveResult: true });
      if ((res.threadIds.length > 0 || (res.backfilledSubagents ?? 0) > 0 || (res.repairedImports ?? 0) > 0) && onDataChanged) await onDataChanged();
    } catch (e) {
      setScanError(e instanceof Error ? e.message : "Import failed");
    } finally {
      setImporting(false);
    }
  }, [selectedItems, targetProjectId, targetProfileId, includeSubagents, forkMode, runScan, onDataChanged]);

  const syncSubagentsForRow = useCallback(async (row: DiscoveredSessionRow) => {
    const rowKey = selectionKey(row.source, row.id);
    if (syncingKey === rowKey || importing) return;
    setSyncingKey(rowKey);
    setImporting(true);
    setScanError(null);
    setResult(null);
    try {
      const res = await api.importSessions({
        items: [{ source: row.source, id: row.id }],
        projectId: targetProjectId || null,
        profileId: targetProfileId || null,
        includeSubagents: true,
        forkMode,
      });
      setResult(res);
      setLastSyncedThreadId(importedThreadByKey.get(`import:${row.source}:${row.id}`) ?? null);
      const changed = res.imported > 0 || (res.backfilledSubagents ?? 0) > 0 || (res.repairedImports ?? 0) > 0;
      if (changed) {
        await runScan({ preserveResult: true });
        if (onDataChanged) await onDataChanged();
      }
    } catch (e) {
      setScanError(e instanceof Error ? e.message : "Subagent sync failed");
    } finally {
      setImporting(false);
      setSyncingKey(null);
    }
  }, [syncingKey, importing, targetProjectId, targetProfileId, forkMode, importedThreadByKey, runScan, onDataChanged]);

  const statusCounts = useMemo(() => {
    if (!scan) return { unimported: 0, all: 0, imported: 0 };
    const scoped = sourceFilter === "all" ? scan.sessions : scan.sessions.filter((s) => s.source === sourceFilter);
    const imported = scoped.filter((s) => s.alreadyImported).length;
    return { unimported: scoped.length - imported, all: scoped.length, imported };
  }, [scan, sourceFilter]);

  const visibleUnimportedKeys = useMemo(() => selectUnimportedKeys(visible), [visible]);
  const truncated = hasTruncatedSource(scan);

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-medium text-[var(--foreground)]">Import local threads</h2>
            <Badge variant="success">Read-only scan</Badge>
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
            Import historical sessions from local stores into Noodlecup threads. External files are never modified;
            secrets are redacted before preview and import.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void runScan()} disabled={scanning}>
          <RefreshCw className={cn("h-3.5 w-3.5", scanning && "animate-spin")} aria-hidden="true" />
          {scanning ? "Scanning…" : "Refresh"}
        </Button>
      </div>

      {/* Dynamic source health bar driven directly from scan.sources */}
      {scan ? (
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          {sourceKeys.map((srcKey) => {
            const status = scan.sources[srcKey];
            const importedCount = countImportedForSource(scan.sessions, srcKey);
            return (
              <div
                key={srcKey}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-[var(--foreground)]">
                    <ProviderIcon harnessId={srcKey} className="h-3.5 w-3.5" />
                    <span className="truncate">{sourceDisplayLabel(srcKey)}</span>
                  </span>
                  <Badge variant={status?.available ? (status.truncated ? "warning" : "accent") : "muted"}>
                    {sourceBadgeLabel(status)}
                  </Badge>
                </div>
                <div className="mt-1 truncate text-[11px] text-[var(--subtle-foreground)]">
                  {status?.error
                    ? status.error
                    : status?.available
                      ? `${importedCount} already imported`
                      : "Store not found on this machine"}
                </div>
              </div>
            );
          })}
        </div>
      ) : scanning ? (
        <div className="mt-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 text-xs text-[var(--muted-foreground)]">
          Scanning local stores…
        </div>
      ) : null}

      {truncated ? (
        <Alert variant="warning" className="mt-3">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            At least one source reached the 200-session scan limit. Use search or filter by source; older sessions beyond
            the cap are not shown.
          </span>
        </Alert>
      ) : null}

      {scanError ? (
        <Alert variant="destructive" className="mt-3">
          {scanError}
        </Alert>
      ) : null}

      {scan ? (
        <>
          {/* Filter / search / sort / group toolbar */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {/* Source pills (dynamic from scan.sources) */}
            <div className="inline-flex overflow-hidden rounded-md border border-[var(--border)]">
              <button
                type="button"
                onClick={() => setSourceFilter("all")}
                className={cn(
                  "cursor-pointer px-2.5 py-1 text-xs transition",
                  sourceFilter === "all"
                    ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                    : "bg-[var(--surface-raised)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                )}
              >
                All sources
              </button>
              {sourceKeys.map((srcKey) => (
                <button
                  key={srcKey}
                  type="button"
                  onClick={() => setSourceFilter(srcKey)}
                  className={cn(
                    "cursor-pointer border-l border-[var(--border)] px-2.5 py-1 text-xs transition",
                    sourceFilter === srcKey
                      ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                      : "bg-[var(--surface-raised)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                  )}
                >
                  {sourceDisplayLabel(srcKey)}
                </button>
              ))}
            </div>

            {/* Status filter pills */}
            <div className="inline-flex overflow-hidden rounded-md border border-[var(--border)]">
              {STATUS_FILTERS.map((pill, idx) => (
                <button
                  key={pill.value}
                  type="button"
                  onClick={() => setStatusFilter(pill.value)}
                  className={cn(
                    "cursor-pointer px-2.5 py-1 text-xs transition",
                    idx > 0 && "border-l border-[var(--border)]",
                    statusFilter === pill.value
                      ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                      : "bg-[var(--surface-raised)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                  )}
                >
                  {pill.label} ({statusCounts[pill.value]})
                </button>
              ))}
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px] flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]"
                aria-hidden="true"
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search title, folder, model, id…"
                aria-label="Search sessions"
                className="pl-8"
              />
            </div>

            <div className="w-[148px]">
              <Select
                value={sortBy}
                onValueChange={(v) => {
                  if (v === "newest" || v === "oldest" || v === "most_messages") setSortBy(v);
                }}
                items={toSelectItems(SORT_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
              >
                <SelectTrigger aria-label="Sort sessions" className="py-1 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORT_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="w-[148px]">
              <Select
                value={groupBy}
                onValueChange={(v) => {
                  if (v === "date" || v === "folder" || v === "none") setGroupBy(v);
                }}
                items={toSelectItems(GROUP_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
              >
                <SelectTrigger aria-label="Group sessions" className="py-1 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GROUP_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setChecked(new Set(visibleUnimportedKeys))}
                disabled={visibleUnimportedKeys.length === 0}
              >
                Select all visible ({visibleUnimportedKeys.length})
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setChecked(new Set())}
                disabled={checked.size === 0}
              >
                Clear
              </Button>
            </div>
          </div>

          {/* Grouped session list */}
          <div className="mt-2.5 max-h-80 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)]">
            {visible.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
                {scan.sessions.length === 0
                  ? "No importable sessions found in local stores."
                  : statusFilter === "unimported"
                    ? "All matching sessions are already imported. Switch status filter to “All” to inspect them."
                    : "No sessions match the current filters."}
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.key}>
                  {group.label ? (
                    <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-1 text-[11px] font-medium text-[var(--muted-foreground)]">
                      <span className="truncate">{group.label}</span>
                      <span className="shrink-0 text-[var(--subtle-foreground)]">{group.rows.length}</span>
                    </div>
                  ) : null}
                  {group.rows.map((row) => {
                    const key = selectionKey(row.source, row.id);
                    const isChecked = checked.has(key);
                    return (
                      <div
                        key={key}
                        className={cn(
                          "flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-3 py-2 last:border-b-0",
                          row.alreadyImported
                            ? "opacity-65"
                            : isChecked
                              ? "bg-[var(--surface-selected)]"
                              : "hover:bg-[var(--state-hover)]",
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={row.alreadyImported}
                          onChange={() => toggle(row)}
                          className="shrink-0 accent-[var(--primary)]"
                          aria-label={`Select ${row.title}`}
                        />
                        <button
                          type="button"
                          onClick={() => void openPreview(row)}
                          className="min-w-0 flex-1 cursor-pointer text-left outline-none focus-visible:underline"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-[var(--foreground)]">{row.title}</span>
                            {formatSubagentBadge(row.subagentCount) ? (
                              <Badge variant="accent">
                                <GitBranch className="h-3 w-3" aria-hidden="true" />
                                {formatSubagentBadge(row.subagentCount)}
                              </Badge>
                            ) : null}
                            {row.alreadyImported ? (
                              <Badge variant="outline">
                                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                Imported
                              </Badge>
                            ) : null}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--subtle-foreground)]">
                            <span className="inline-flex items-center gap-1">
                              <ProviderIcon harnessId={row.source} className="h-3 w-3" />
                              {sourceDisplayLabel(row.source)}
                            </span>
                            {row.model ? <span className="truncate font-mono">{row.model}</span> : null}
                            <span className="inline-flex items-center gap-0.5">
                              <MessageSquare className="h-3 w-3" aria-hidden="true" />
                              {row.messageCount}
                            </span>
                            {row.subtitle ? (
                              <span className="inline-flex min-w-0 items-center gap-0.5">
                                <Folder className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span className="truncate">{folderBasename(row.subtitle)}</span>
                              </span>
                            ) : null}
                            <span className="shrink-0">{formatRelativeTime(row.updatedAt)}</span>
                          </div>
                        </button>
                        {row.alreadyImported && onOpenThread && importedThreadByKey.get(`import:${row.source}:${row.id}`) ? (
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => onOpenThread(importedThreadByKey.get(`import:${row.source}:${row.id}`)!)}
                            title="Open this imported thread"
                          >
                            Open
                          </Button>
                        ) : null}
                        {row.alreadyImported && (row.subagentCount ?? 0) > 0 ? (
                          <Button
                            variant="secondary"
                            size="xs"
                            disabled={importing}
                            onClick={() => void syncSubagentsForRow(row)}
                            title="Backfill any missing subagent threads for this imported thread"
                          >
                            <GitBranch className="h-3 w-3" aria-hidden="true" />
                            <span>{syncingKey === selectionKey(row.source, row.id) ? "Syncing…" : "Sync subagents"}</span>
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void openPreview(row)}
                          aria-label={`Preview ${row.title}`}
                          title="Preview session"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          {/* Bulk action bar */}
          <div className="mt-3 flex flex-wrap items-end gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
            <div className="min-w-[160px] flex-1">
              <div className="mb-1 text-[11px] text-[var(--muted-foreground)]">Target project (optional)</div>
              <Select
                value={targetProjectId}
                onValueChange={(v) => {
                  setProjectTouched(true);
                  setTargetProjectId(v || "");
                }}
                items={toSelectItems([
                  { value: "", label: "No project" },
                  ...projects.map((p) => ({ value: p.id, label: p.name })),
                ])}
              >
                <SelectTrigger aria-label="Target project" className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">No project</SelectItem>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-[160px] flex-1">
              <div className="mb-1 text-[11px] text-[var(--muted-foreground)]">Target profile (optional)</div>
              <Select
                value={targetProfileId}
                onValueChange={(v) => setTargetProfileId(v || "")}
                items={toSelectItems([
                  { value: "", label: "First available" },
                  ...profiles.map((p) => ({ value: p.id, label: p.name })),
                ])}
              >
                <SelectTrigger aria-label="Target profile" className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">First available</SelectItem>
                  {profiles.map((p) => (
                    <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button onClick={() => void runImport()} disabled={importing || selectedItems.length === 0}>
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {importing
                ? selectedSubagentTotal > 0
                  ? `Importing ${selectedItems.length} + ${selectedSubagentTotal} subagents…`
                  : "Importing…"
                : `${forkMode ? "Fork" : "Import"} selected (${selectedItems.length})`}
            </Button>
            <div className="flex w-full flex-wrap items-center gap-4 border-t border-[var(--border-hairline)] pt-2 text-xs text-[var(--muted-foreground)]">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={includeSubagents}
                  onChange={(e) => setIncludeSubagents(e.target.checked)}
                  className="accent-[var(--primary)]"
                />
                <span>Include subagents</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={forkMode}
                  onChange={(e) => setForkMode(e.target.checked)}
                  className="accent-[var(--primary)]"
                />
                <span>Fork (continue chatting)</span>
              </label>
            </div>
          </div>
        </>
      ) : null}

      {/* Post-import summary with exact per-item failures */}
      {result ? (
        <Alert variant={result.failed > 0 ? "warning" : "info"} className="mt-3 flex-col items-stretch">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-[var(--foreground)]">{formatImportSummary(result)}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {(result.threadIds[0] ?? lastSyncedThreadId) && onOpenThread ? (
                <Button variant="default" size="sm" onClick={() => onOpenThread((result.threadIds[0] ?? lastSyncedThreadId)!)}>
                  Open imported thread
                </Button>
              ) : null}
              {(result.threadIds.length > 0 || (result.repairedImports ?? 0) > 0) && onDataChanged ? (
                <Button variant="ghost" size="sm" onClick={() => void onDataChanged()}>
                  Refresh threads
                </Button>
              ) : null}
            </div>
          </div>
          {result.failures && result.failures.length > 0 ? (
            <ul className="mt-1.5 space-y-1 border-t border-[var(--border-hairline)] pt-1.5 font-mono text-[11px]">
              {result.failures.map((failure) => (
                <li key={`${failure.source}:${failure.id}`}>{formatImportFailure(failure)}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : null}

      {/* Read-only redacted session preview dialog */}
      <Dialog open={previewTarget !== null} onOpenChange={(open) => { if (!open) closePreview(); }}>
        <DialogContent
          title={previewTarget?.title ?? "Session preview"}
          onClose={closePreview}
          className="max-w-2xl"
        >
          {previewTarget ? (
            <div className="space-y-3">
              <DialogDescription>
                Read-only, secret-redacted preview. Source files are never modified.
              </DialogDescription>
              <dl className="grid grid-cols-1 gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-[11px] text-[var(--subtle-foreground)]">Source</dt>
                  <dd className="mt-0.5 inline-flex items-center gap-1.5 font-medium text-[var(--foreground)]">
                    <ProviderIcon harnessId={previewTarget.source} className="h-3.5 w-3.5" />
                    {sourceDisplayLabel(previewTarget.source)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--subtle-foreground)]">Session ID</dt>
                  <dd className="mt-0.5 truncate font-mono text-[11px] text-[var(--foreground)]">{previewTarget.id}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--subtle-foreground)]">Model</dt>
                  <dd className="mt-0.5 truncate font-mono text-[11px] text-[var(--foreground)]">
                    {previewData?.model ?? previewTarget.model ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--subtle-foreground)]">Messages</dt>
                  <dd className="mt-0.5 text-[var(--foreground)]">
                    {previewData?.messageCount ?? previewTarget.messageCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--subtle-foreground)]">Folder</dt>
                  <dd className="mt-0.5 truncate font-mono text-[11px] text-[var(--foreground)]">
                    {previewData?.subtitle ?? previewTarget.subtitle ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--subtle-foreground)]">Updated</dt>
                  <dd className="mt-0.5 text-[var(--foreground)]">
                    {formatSessionTime(previewData?.updatedAt ?? previewTarget.updatedAt)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--subtle-foreground)]">Created</dt>
                  <dd className="mt-0.5 text-[var(--foreground)]">
                    {formatSessionTime(previewData?.createdAt ?? previewTarget.createdAt)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--subtle-foreground)]">Status</dt>
                  <dd className="mt-0.5 text-[var(--foreground)]">
                    {previewTarget.alreadyImported ? "Already imported" : "Ready to import"}
                  </dd>
                </div>
              </dl>

              {previewData && previewData.children && previewData.children.length > 0 ? (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2.5">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-[var(--foreground)]">
                    <GitBranch className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
                    <span>Subagent tree ({previewData.children.length})</span>
                  </div>
                  <ul className="space-y-1 text-xs">
                    {previewData.children.map((child) => (
                      <li
                        key={child.id}
                        className="flex items-center justify-between gap-2 text-[var(--muted-foreground)]"
                        style={{ paddingLeft: `${Math.min(child.depth - 1, 4) * 14}px` }}
                      >
                        <span className="truncate">{child.title || child.id}</span>
                        <span className="shrink-0 font-mono text-[11px] text-[var(--subtle-foreground)]">
                          {child.model || child.status || `d${child.depth}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {previewLoading ? (
                <div className="rounded-lg border border-[var(--border-hairline)] px-3 py-6 text-center text-xs text-[var(--muted-foreground)]">
                  Loading redacted preview…
                </div>
              ) : previewError ? (
                <Alert variant="destructive">{previewError}</Alert>
              ) : previewData ? (
                <div className="space-y-2">
                  {previewData.messages.length === 0 ? (
                    <div className="rounded-lg border border-[var(--border-hairline)] px-3 py-4 text-center text-xs text-[var(--muted-foreground)]">
                      No text messages found in this session.
                    </div>
                  ) : (
                    previewData.messages.map((msg, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2.5"
                      >
                        <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-[var(--subtle-foreground)]">
                          <span className="font-medium capitalize text-[var(--foreground)]">{msg.role}</span>
                          <span>
                            {msg.toolCount > 0 ? `${msg.toolCount} tool${msg.toolCount === 1 ? "" : "s"} · ` : ""}
                            {formatSessionTime(msg.createdAt)}
                          </span>
                        </div>
                        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--muted-foreground)]">
                          {msg.text || "(empty text turn)"}
                        </p>
                      </div>
                    ))
                  )}
                  {previewData.truncatedMessages ? (
                    <p className="text-center text-[11px] text-[var(--subtle-foreground)]">
                      Showing first {previewData.messages.length} of {previewData.messageCount} messages.
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="flex items-center justify-end gap-2 pt-1">
                {!previewTarget.alreadyImported ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const key = selectionKey(previewTarget.source, previewTarget.id);
                      setChecked((prev) => new Set([...prev, key]));
                      closePreview();
                    }}
                  >
                    Select for import
                  </Button>
                ) : (previewTarget.subagentCount ?? 0) > 0 ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={importing}
                    onClick={() => {
                      const target = previewTarget;
                      closePreview();
                      void syncSubagentsForRow(target);
                    }}
                  >
                    <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                    Sync subagents
                  </Button>
                ) : null}
                <Button variant="ghost" size="sm" onClick={closePreview}>
                  Close
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
