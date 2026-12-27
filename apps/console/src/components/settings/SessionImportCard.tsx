import { useCallback, useMemo, useState } from "react";
import { Download, RefreshCw, ScanSearch } from "lucide-react";
import { api } from "../../api.js";
import { cn } from "../../lib/cn.js";
import {
  checkedKeysToItems,
  filterSessions,
  formatImportSummary,
  formatSessionTime,
  selectUnimportedKeys,
  selectionKey,
  sourceBadgeLabel,
  SESSION_IMPORT_SOURCES,
  type DiscoveredSessionRow,
  type SessionImportSourceFilter,
  type SessionImportResponse,
  type SessionScanResponse,
} from "../../lib/sessionImport.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Input } from "../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";

/**
 * Old Session Importer card (docs/session-import-blueprint.md §6): scans,
 * previews, and idempotently imports local Pi / OpenCode / Antigravity
 * sessions into Noodlecup threads. Read-only against every external store;
 * imported rows can never be double-imported (disabled checkbox + server
 * dedupe on `import:<source>:<id>`).
 */

const SOURCE_PILLS: Array<{ value: SessionImportSourceFilter; label: string }> = [
  { value: "all", label: "All" },
  ...SESSION_IMPORT_SOURCES.map((s) => ({ value: s.value as SessionImportSourceFilter, label: s.label })),
];

export function SessionImportCard({ onDataChanged }: { onDataChanged?: () => void | Promise<void> }) {
  const [scan, setScan] = useState<SessionScanResponse | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<SessionImportSourceFilter>("all");
  const [query, setQuery] = useState("");
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [targetProjectId, setTargetProjectId] = useState<string>("");
  const [targetProfileId, setTargetProfileId] = useState<string>("");
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [profiles, setProfiles] = useState<Array<{ id: string; name: string }>>([]);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<SessionImportResponse | null>(null);

  const runScan = useCallback(async () => {
    setScanning(true);
    setScanError(null);
    try {
      const next = await api.scanSessionImports("all", 200);
      setScan(next);
      setChecked(new Set());
      setResult(null);
      const [projectRows, profileRows] = await Promise.allSettled([api.projects(), api.profiles()]);
      if (projectRows.status === "fulfilled") setProjects(projectRows.value.map((p) => ({ id: p.id, name: p.name })));
      if (profileRows.status === "fulfilled") setProfiles(profileRows.value.map((p) => ({ id: p.id, name: p.name })));
    } catch (e) {
      setScanError(e instanceof Error ? e.message : "scan failed");
    } finally {
      setScanning(false);
    }
  }, []);

  const visible = useMemo(
    () => (scan ? filterSessions(scan.sessions, { source: sourceFilter, query }) : []),
    [scan, sourceFilter, query],
  );
  const selectedItems = useMemo(
    () => (scan ? checkedKeysToItems(scan.sessions, checked) : []),
    [scan, checked],
  );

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

  const runImport = useCallback(async () => {
    if (selectedItems.length === 0) return;
    setImporting(true);
    setResult(null);
    try {
      const res = await api.importSessions({
        items: selectedItems,
        projectId: targetProjectId || null,
        profileId: targetProfileId || null,
      });
      setResult(res);
      setChecked(new Set());
      await runScan(); // refresh already-imported badges
      if (res.threadIds.length > 0 && onDataChanged) await onDataChanged();
    } catch (e) {
      setScanError(e instanceof Error ? e.message : "import failed");
    } finally {
      setImporting(false);
    }
  }, [selectedItems, targetProjectId, targetProfileId, runScan, onDataChanged]);

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-[var(--foreground)]">Old session import</div>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            Scan and import existing local Pi, OpenCode, and Antigravity sessions as read-only history.
            Source files are never modified; already-imported sessions are skipped.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={runScan} disabled={scanning}>
          {scanning ? <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <ScanSearch className="h-3.5 w-3.5" aria-hidden />}
          {scanning ? "Scanning…" : "Scan local sessions"}
        </Button>
      </div>

      {scan && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {SESSION_IMPORT_SOURCES.map((s) => (
            <Badge key={s.value} variant={scan.sources[s.value]?.available ? "accent" : "muted"}>
              {s.label} · {sourceBadgeLabel(scan.sources[s.value])}
            </Badge>
          ))}
        </div>
      )}

      {scanError && (
        <Alert variant="destructive" className="mt-3">
          {scanError}
        </Alert>
      )}

      {scan && scan.sessions.length > 0 && (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div className="inline-flex overflow-hidden rounded-md border border-[var(--border)]">
              {SOURCE_PILLS.map((pill) => (
                <button
                  key={pill.value}
                  type="button"
                  onClick={() => setSourceFilter(pill.value)}
                  className={cn(
                    "px-2.5 py-1 text-xs transition",
                    sourceFilter === pill.value
                      ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                      : "bg-[var(--surface-raised)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
                  )}
                >
                  {pill.label}
                </button>
              ))}
            </div>
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search sessions…"
              aria-label="Search sessions"
              className="max-w-[220px] flex-1"
            />
            <div className="ml-auto flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setChecked(new Set(selectUnimportedKeys(visible)))}>
                Select all unimported
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setChecked(new Set())}>
                Clear
              </Button>
            </div>
          </div>

          <div className="mt-2 max-h-64 overflow-y-auto rounded-md border border-[var(--border-hairline)]">
            {visible.length === 0 && (
              <div className="px-3 py-4 text-center text-xs text-[var(--muted-foreground)]">No sessions match.</div>
            )}
            {visible.map((row) => {
              const key = selectionKey(row.source, row.id);
              const isChecked = checked.has(key);
              return (
                <label
                  key={key}
                  className={cn(
                    "flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-3 py-2 last:border-b-0",
                    row.alreadyImported ? "opacity-60" : "cursor-pointer hover:bg-[var(--state-hover)]",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={row.alreadyImported}
                    onChange={() => toggle(row)}
                    className="accent-[var(--primary)]"
                    aria-label={`Select ${row.title}`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-[var(--foreground)]">{row.title}</span>
                      {row.alreadyImported && (
                        <Badge variant="outline">
                          Imported
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--subtle-foreground)]">
                      <Badge variant="muted">{SESSION_IMPORT_SOURCES.find((s) => s.value === row.source)?.label ?? row.source}</Badge>
                      <span className="truncate">{row.subtitle ?? row.model ?? `${row.messageCount} messages`}</span>
                      <span aria-hidden>·</span>
                      <span className="shrink-0">{formatSessionTime(row.updatedAt)}</span>
                    </div>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div className="min-w-[160px]">
              <div className="mb-1 text-[11px] text-[var(--muted-foreground)]">Target project (optional)</div>
              <Select
                value={targetProjectId}
                onValueChange={(v) => setTargetProjectId(v || "")}
                items={toSelectItems([
                  { value: "", label: "No project" },
                  ...projects.map((p) => ({ value: p.id, label: p.name })),
                ])}
              >
                <SelectTrigger aria-label="Target project" className="max-w-[220px]">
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
            <div className="min-w-[160px]">
              <div className="mb-1 text-[11px] text-[var(--muted-foreground)]">Target profile (optional)</div>
              <Select
                value={targetProfileId}
                onValueChange={(v) => setTargetProfileId(v || "")}
                items={toSelectItems([
                  { value: "", label: "First available" },
                  ...profiles.map((p) => ({ value: p.id, label: p.name })),
                ])}
              >
                <SelectTrigger aria-label="Target profile" className="max-w-[220px]">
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
            <Button onClick={runImport} disabled={importing || selectedItems.length === 0}>
              <Download className="h-3.5 w-3.5" aria-hidden />
              {importing ? "Importing…" : `Import selected (${selectedItems.length})`}
            </Button>
          </div>
        </>
      )}

      {scan && scan.sessions.length === 0 && !scanning && (
        <Alert className="mt-3">No importable sessions found in the local Pi, OpenCode, or Antigravity stores.</Alert>
      )}

      {result && (
        <Alert variant={result.failed > 0 ? "warning" : "info"} className="mt-3">
          <span>{formatImportSummary(result)}</span>
          {result.threadIds.length > 0 && onDataChanged && (
            <Button variant="ghost" size="sm" className="ml-2" onClick={() => void onDataChanged()}>
              Refresh threads
            </Button>
          )}
        </Alert>
      )}
    </Card>
  );
}
