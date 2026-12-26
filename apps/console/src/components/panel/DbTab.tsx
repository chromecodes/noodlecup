import { useCallback, useEffect, useState } from "react";
import { Database, Loader2, Play, ShieldCheck, TriangleAlert } from "lucide-react";
import { api } from "../../api.js";
import type { DbQueryResult, DbTableSummary } from "../../lib/phaseT9Types.js";
import type { DbConnectionRecord } from "../../lib/connectionsTypes.js";
import { cn } from "../../lib/cn.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Textarea } from "../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

const MAX_RENDERED_ROWS = 100;

/** Client-side SELECT-only guard (the server enforces it too). */
function isReadOnlySql(sql: string): boolean {
  const trimmed = sql.trim().toLowerCase();
  if (!trimmed) return false;
  if (!/^(select|with)\b/.test(trimmed)) return false;
  // Reject stacked statements and obvious write keywords outside string literals.
  const withoutStrings = trimmed.replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""');
  if (withoutStrings.includes(";") && !withoutStrings.trim().endsWith(";")) return false;
  return !/\b(insert|update|delete|drop|alter|create|attach|pragma|truncate|replace|grant|revoke)\b/.test(
    withoutStrings,
  );
}

/**
 * Phase T9 D2 — Read-Only DB Explorer tab.
 *
 * Connection select from the registered read-only registry, schema table
 * tree, a SELECT-only SQL editor, and a capped 100-row result table. Missing
 * `pg`/`mysql2` drivers surface the honest `driver_not_installed` message —
 * never a fake result set.
 */
export function DbTab() {
  const [connections, setConnections] = useState<DbConnectionRecord[] | null>(null);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [tables, setTables] = useState<DbTableSummary[] | null>(null);
  const [tablesLoading, setTablesLoading] = useState(false);
  const [sql, setSql] = useState("SELECT 1;");
  const [result, setResult] = useState<DbQueryResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api
      .listDbConnections()
      .then((res) => {
        if (cancelled) return;
        setConnections(res.ok ? res.data : null);
        const first = res.ok ? res.data.find((c) => c.enabled) ?? res.data[0] : undefined;
        if (first) setConnectionId(first.id);
      })
      .catch(() => {
        if (!cancelled) setConnections(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadTables = useCallback(async (id: string) => {
    setTablesLoading(true);
    setTables(null);
    try {
      const res = await api.listDbTables(id);
      setTables(res.ok ? res.data : null);
    } catch {
      setTables(null);
    } finally {
      setTablesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (connectionId) {
      setResult(null);
      setError(null);
      void loadTables(connectionId);
    }
  }, [connectionId, loadTables]);

  const handleRun = async () => {
    if (!connectionId) return;
    if (!isReadOnlySql(sql)) {
      setError("Only read-only SELECT / WITH statements are allowed here.");
      return;
    }
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.queryDbConnection(connectionId, sql.trim());
      if (!res.ok) {
        setError("Not available on this server yet — the DB query seam ships with a newer Noodlecup server.");
      } else {
        setResult(res.data);
        if (!res.data.ok && res.data.error) setError(res.data.error);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  if (connections === null) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--subtle-foreground)]">
        Not available on this server yet — register a database in Settings → Databases &amp; Services first.
      </div>
    );
  }

  if (connections.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
        No database connections registered yet. Add one in Settings → Databases &amp; Services.
      </div>
    );
  }

  const selected = connections.find((c) => c.id === connectionId) ?? null;
  const rows = result ? result.rows.slice(0, MAX_RENDERED_ROWS) : [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header: connection + read-only badge */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <Select
          value={connectionId ?? ""}
          onValueChange={(v) => setConnectionId(v || null)}
          items={toSelectItems(connections.map((c) => ({ value: c.id, label: `${c.label} (${c.engine})` })))}
        >
          <SelectTrigger aria-label="Database connection" className="h-6 min-w-0 flex-1 px-2 text-[11px]">
            <SelectValue placeholder="connection…" />
          </SelectTrigger>
          <SelectContent>
            {connections.map((c) => (
              <SelectItem key={c.id} value={c.id}>{c.label} ({c.engine})</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Badge variant="accent" title="Noodlecup only ever opens registered databases read-only.">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          <span>read-only</span>
        </Badge>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* Table tree */}
        <div className="w-44 shrink-0 overflow-y-auto border-r border-[var(--border-hairline)] py-1">
          {tablesLoading ? (
            <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-[var(--subtle-foreground)]">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              <span>Loading schema…</span>
            </div>
          ) : tables === null ? (
            <div className="px-2 py-1 text-[11px] text-[var(--subtle-foreground)]">
              Schema not reported — try a <span className="font-mono">SELECT</span> below.
            </div>
          ) : tables.length === 0 ? (
            <div className="px-2 py-1 text-[11px] text-[var(--subtle-foreground)]">No tables reported.</div>
          ) : (
            tables.map((table) => (
              <button
                key={`${table.schema ?? ""}.${table.name}`}
                type="button"
                onClick={() => setSql(`SELECT * FROM ${table.schema ? `"${table.schema}"."${table.name}"` : `"${table.name}"`} LIMIT 100;`)}
                className="block w-full cursor-pointer px-2 py-1 text-left transition hover:bg-[var(--state-hover)]"
                title={table.rowCount !== null ? `${table.rowCount.toLocaleString()} rows` : table.name}
              >
                <span className="block truncate font-mono text-[11px] text-[var(--foreground)]">{table.name}</span>
                {table.rowCount !== null ? (
                  <span className="text-[10px] text-[var(--subtle-foreground)]">{table.rowCount.toLocaleString()} rows</span>
                ) : null}
              </button>
            ))
          )}
        </div>

        {/* SQL + results */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="shrink-0 space-y-1.5 border-b border-[var(--border-hairline)] p-2">
            <Textarea
              value={sql}
              onChange={(e) => setSql(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void handleRun();
                }
              }}
              placeholder="SELECT … (read-only)"
              aria-label="Read-only SQL"
              rows={3}
              spellCheck={false}
              className="w-full font-mono text-[11px]"
            />
            <div className="flex items-center gap-2">
              <Button variant="default" size="sm" className="h-7 px-2 text-[11px]" disabled={running || !connectionId} onClick={() => void handleRun()}>
                {running ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Play className="h-3 w-3" aria-hidden="true" />}
                <span>Run</span>
              </Button>
              <span className="text-[10px] text-[var(--subtle-foreground)]">
                Ctrl/Cmd+Enter · SELECT-only · capped at {MAX_RENDERED_ROWS} rows
              </span>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {error ? (
              <div className="p-3">
                <Alert variant={selected === null ? "info" : "destructive"} className="text-xs">
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </Alert>
              </div>
            ) : result === null ? (
              <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
                Run a SELECT to see results here.
              </div>
            ) : result.driverNotInstalled ? (
              <div className="p-3">
                <Alert variant="warning" className="text-xs">
                  <Database className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Driver not installed — Noodlecup cannot query this engine yet. Install the{" "}
                    <span className="font-mono">{result.engine === "mysql" ? "mysql2" : "pg"}</span> package
                    on the server. No fake results are shown.
                  </span>
                </Alert>
              </div>
            ) : !result.ok ? (
              <div className="p-3 text-xs text-[var(--destructive-text)]">{result.error ?? "Query failed."}</div>
            ) : result.columns.length === 0 ? (
              <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
                Query returned no columns.
              </div>
            ) : (
              <table className="w-max min-w-full border-collapse font-mono text-[11px]">
                <thead className="sticky top-0 bg-[var(--surface-raised)]">
                  <tr>
                    {result.columns.map((column) => (
                      <th
                        key={column}
                        className="border-b border-[var(--border-hairline)] px-2 py-1 text-left font-semibold text-[var(--muted-foreground)]"
                      >
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, i) => (
                    <tr key={i} className={cn(i % 2 === 1 && "bg-[var(--surface-recessed)]")}>
                      {result.columns.map((_, j) => (
                        <td key={j} className="max-w-[280px] truncate border-b border-[var(--border-hairline)] px-2 py-1 text-[var(--readback-foreground)]">
                          {formatCell(row[j])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {result && result.ok && result.rows.length > MAX_RENDERED_ROWS ? (
              <div className="border-t border-[var(--border-hairline)] px-2 py-1 text-[10px] text-[var(--subtle-foreground)]">
                Showing the first {MAX_RENDERED_ROWS} of {result.rows.length.toLocaleString()} rows
                {result.truncated ? " (server-capped)" : ""}.
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Honest cell rendering — nulls stay `NULL`, objects become compact JSON. */
function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}