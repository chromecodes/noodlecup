import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  HardDrive,
  Loader2,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ScrollText,
  Scissors,
  Search,
  Server,
  Square,
  Trash2,
  Unplug,
} from "lucide-react";
import { api } from "../../api.js";
import type {
  DbConnectionEngine,
  DbConnectionRecord,
  DbTestResult,
  ServiceInstanceRecord,
  ServiceLogsResult,
} from "../../lib/connectionsTypes.js";
import type { ProcessSummary, ProjectDevScript } from "../../lib/phaseT9Types.js";
import { cn } from "../../lib/cn.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import { Input } from "../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";
import { ProcessesCard } from "./ProcessesCard.js";

const ENGINE_OPTIONS = [
  { value: "sqlite", label: "SQLite (file)" },
  { value: "postgres", label: "Postgres" },
  { value: "mysql", label: "MySQL" },
] as const;

const SSL_MODE_OPTIONS = [
  { value: "disable", label: "disable" },
  { value: "require", label: "require" },
  { value: "verify-ca", label: "verify-ca" },
  { value: "verify-full", label: "verify-full" },
] as const;

const STATUS_VARIANT = {
  running: "success",
  stopped: "muted",
  errored: "destructive",
} as const;

const BACKEND_OPTIONS = [
  { value: "pty", label: "PTY (portable default)" },
  { value: "tmux", label: "tmux (persistent session)" },
] as const;

function splitArgs(raw: string): string[] {
  return raw.trim().split(/\s+/).map((s) => s.trim()).filter(Boolean);
}

interface DbFormState {
  label: string;
  engine: DbConnectionEngine;
  filePath: string;
  host: string;
  port: string;
  databaseName: string;
  sslMode: string;
  secretValue: string;
}

const EMPTY_DB_FORM: DbFormState = {
  label: "",
  engine: "sqlite",
  filePath: "",
  host: "",
  port: "",
  databaseName: "",
  sslMode: "require",
  secretValue: "",
};

interface ServiceFormState {
  name: string;
  command: string;
  argsText: string;
  cwd: string;
  port: string;
  autoRestart: boolean;
  /** Phase T9 D7: persistence backend (tmux only when the server has it). */
  backend: "pty" | "tmux";
}

const EMPTY_SERVICE_FORM: ServiceFormState = { name: "", command: "", argsText: "", cwd: "", port: "", autoRestart: false, backend: "pty" };

/**
 * Settings → Databases & Services (Phase T4–T7 blueprint §4.2 + T9 D6/D7).
 *
 * Read-only database registry (secret values are write-only and never shown —
 * only a "Secret stored" indicator) and managed local service processes with
 * honest start/stop/restart, PID/port reporting, and a bounded log tail.
 * Phase T9 adds dev-script detection, an explicit port killer, the PTY/tmux
 * backend selector, and the Processes & Memory monitor card. Missing Track A
 * endpoints degrade to calm notices.
 */
export function ServicesSection({ projectId = null }: { projectId?: string | null } = {}) {
  const [error, setError] = useState<string | null>(null);

  // ---- Phase T9 D6: dev-script detection + port killer ----
  const [devScripts, setDevScripts] = useState<ProjectDevScript[] | null>(null);
  const [devScriptsLoading, setDevScriptsLoading] = useState(false);
  const [devScriptsError, setDevScriptsError] = useState<string | null>(null);
  const [portDialogOpen, setPortDialogOpen] = useState(false);
  const [portValue, setPortValue] = useState("");
  const [portBusy, setPortBusy] = useState(false);
  const [portError, setPortError] = useState<string | null>(null);
  const [portResult, setPortResult] = useState<string | null>(null);

  // ---- Phase T9 D7: process summary (honest tmux availability) ----
  const [processSummary, setProcessSummary] = useState<ProcessSummary | null>(null);
  const tmuxAvailable = processSummary?.tmuxAvailable === true;

  // ---- Databases ----
  const [dbs, setDbs] = useState<DbConnectionRecord[] | null>(null);
  const [dbsLoading, setDbsLoading] = useState(true);
  const [dbBusyId, setDbBusyId] = useState<string | null>(null);
  const [dbTestingId, setDbTestingId] = useState<string | null>(null);
  const [dbTestResults, setDbTestResults] = useState<Record<string, DbTestResult>>({});
  const [dbAdding, setDbAdding] = useState(false);
  const [dbEditingId, setDbEditingId] = useState<string | null>(null);
  const [dbForm, setDbForm] = useState<DbFormState>(EMPTY_DB_FORM);
  const [dbFormError, setDbFormError] = useState<string | null>(null);
  const [dbSaving, setDbSaving] = useState(false);

  // ---- Services ----
  const [services, setServices] = useState<ServiceInstanceRecord[] | null>(null);
  const [servicesLoading, setServicesLoading] = useState(true);
  const [svcBusyId, setSvcBusyId] = useState<string | null>(null);
  const [svcAdding, setSvcAdding] = useState(false);
  const [svcForm, setSvcForm] = useState<ServiceFormState>(EMPTY_SERVICE_FORM);
  const [svcFormError, setSvcFormError] = useState<string | null>(null);
  const [svcSaving, setSvcSaving] = useState(false);
  const [logsOpen, setLogsOpen] = useState<Record<string, boolean>>({});
  const [logs, setLogs] = useState<Record<string, ServiceLogsResult | null>>({});
  const [logsLoadingId, setLogsLoadingId] = useState<string | null>(null);

  const loadDbs = useCallback(async () => {
    setDbsLoading(true);
    setError(null);
    try {
      const res = await api.listDbConnections();
      setDbs(res.ok ? res.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setDbs(null);
    } finally {
      setDbsLoading(false);
    }
  }, []);

  const loadServices = useCallback(async () => {
    setServicesLoading(true);
    setError(null);
    try {
      const res = await api.listServices();
      setServices(res.ok ? res.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setServices(null);
    } finally {
      setServicesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDbs();
    void loadServices();
  }, [loadDbs, loadServices]);

  // Process summary for the honest tmux-availability hint (D7).
  useEffect(() => {
    let cancelled = false;
    void api
      .listProcesses()
      .then((res) => {
        if (!cancelled) setProcessSummary(res.ok ? res.data?.summary ?? null : null);
      })
      .catch(() => {
        if (!cancelled) setProcessSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // ---- Phase T9 D6 handlers ----
  const detectDevScripts = async () => {
    if (!projectId) return;
    setDevScriptsLoading(true);
    setDevScriptsError(null);
    setDevScripts(null);
    try {
      const res = await api.listDevScripts(projectId);
      setDevScripts(res.ok ? res.data : null);
    } catch (e) {
      setDevScriptsError(e instanceof Error ? e.message : String(e));
      setDevScripts(null);
    } finally {
      setDevScriptsLoading(false);
    }
  };

  const addDevScriptAsService = async (script: ProjectDevScript) => {
    setError(null);
    try {
      const created = await api.createService({
        name: script.name,
        command: script.command,
        args: script.args,
        cwd: null,
        port: null,
        autoRestart: false,
        backend: tmuxAvailable ? "tmux" : "pty",
      });
      setServices((prev) => (prev ? [...prev, created] : [created]));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleKillPort = async () => {
    const port = Number(portValue.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setPortError("Port must be an integer between 1 and 65535.");
      return;
    }
    setPortBusy(true);
    setPortError(null);
    setPortResult(null);
    try {
      await api.killPort(port);
      setPortResult(`Port ${port} released (the owning process was validated and stopped).`);
      setPortValue("");
      await loadServices();
    } catch (e) {
      setPortError(e instanceof Error ? e.message : String(e));
    } finally {
      setPortBusy(false);
    }
  };

  // ---- DB handlers ----
  const startDbAdd = () => {
    setDbForm(EMPTY_DB_FORM);
    setDbEditingId(null);
    setDbFormError(null);
    setDbAdding(true);
  };

  const startDbEdit = (db: DbConnectionRecord) => {
    setDbForm({
      label: db.label,
      engine: db.engine,
      filePath: db.filePath ?? "",
      host: db.host ?? "",
      port: db.port ? String(db.port) : "",
      databaseName: db.databaseName ?? "",
      sslMode: db.sslMode ?? "require",
      secretValue: "", // stored secrets are never loaded back into the form
    });
    setDbEditingId(db.id);
    setDbFormError(null);
    setDbAdding(true);
  };

  const handleDbSave = async () => {
    setDbFormError(null);
    const label = dbForm.label.trim();
    if (!label) {
      setDbFormError("Label is required.");
      return;
    }
    if (dbForm.engine === "sqlite" && !dbForm.filePath.trim()) {
      setDbFormError("SQLite connections need a file path.");
      return;
    }
    if (dbForm.engine !== "sqlite" && (!dbForm.host.trim() || !dbForm.databaseName.trim())) {
      setDbFormError("Host and database name are required for Postgres/MySQL.");
      return;
    }
    const port = dbForm.port.trim() ? Number(dbForm.port.trim()) : null;
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      setDbFormError("Port must be an integer between 1 and 65535.");
      return;
    }
    const body = {
      label,
      engine: dbForm.engine,
      filePath: dbForm.engine === "sqlite" ? dbForm.filePath.trim() : null,
      host: dbForm.engine === "sqlite" ? null : dbForm.host.trim(),
      port: dbForm.engine === "sqlite" ? null : port,
      databaseName: dbForm.engine === "sqlite" ? null : dbForm.databaseName.trim(),
      sslMode: dbForm.engine === "sqlite" ? null : dbForm.sslMode,
      ...(dbForm.secretValue ? { secretValue: dbForm.secretValue } : {}),
    };
    setDbSaving(true);
    try {
      if (dbEditingId) {
        const updated = await api.patchDbConnection(dbEditingId, body);
        setDbs((prev) => (prev ? prev.map((d) => (d.id === updated.id ? updated : d)) : prev));
      } else {
        const created = await api.createDbConnection(body);
        setDbs((prev) => (prev ? [...prev, created] : [created]));
      }
      setDbAdding(false);
      setDbEditingId(null);
      setDbForm(EMPTY_DB_FORM);
    } catch (e) {
      setDbFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setDbSaving(false);
    }
  };

  const handleDbDelete = async (db: DbConnectionRecord) => {
    setDbBusyId(db.id);
    setError(null);
    try {
      await api.deleteDbConnection(db.id);
      setDbs((prev) => (prev ? prev.filter((d) => d.id !== db.id) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDbBusyId(null);
    }
  };

  const handleDbTest = async (db: DbConnectionRecord) => {
    setDbTestingId(db.id);
    setError(null);
    try {
      const res = await api.testDbConnection(db.id);
      setDbTestResults((prev) => ({ ...prev, [db.id]: res }));
    } catch (e) {
      setDbTestResults((prev) => ({
        ...prev,
        [db.id]: { ok: false, engine: db.engine, status: "error", error: e instanceof Error ? e.message : String(e), latencyMs: 0 },
      }));
    } finally {
      setDbTestingId(null);
    }
  };

  // ---- Service handlers ----
  const handleSvcSave = async () => {
    setSvcFormError(null);
    const name = svcForm.name.trim();
    const command = svcForm.command.trim();
    if (!name || !command) {
      setSvcFormError("Name and command are required.");
      return;
    }
    const port = svcForm.port.trim() ? Number(svcForm.port.trim()) : null;
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      setSvcFormError("Port must be an integer between 1 and 65535.");
      return;
    }
    setSvcSaving(true);
    try {
      const created = await api.createService({
        name,
        command,
        args: splitArgs(svcForm.argsText),
        cwd: svcForm.cwd.trim() || null,
        port,
        autoRestart: svcForm.autoRestart,
        // Phase T9 D7: only send tmux when the server actually has it.
        ...(svcForm.backend === "tmux" && tmuxAvailable ? { backend: "tmux" as const } : {}),
      });
      setServices((prev) => (prev ? [...prev, created] : [created]));
      setSvcAdding(false);
      setSvcForm(EMPTY_SERVICE_FORM);
    } catch (e) {
      setSvcFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSvcSaving(false);
    }
  };

  const handleSvcAction = async (svc: ServiceInstanceRecord, action: "start" | "stop" | "restart") => {
    setSvcBusyId(svc.id);
    setError(null);
    try {
      const fn = action === "start" ? api.startService : action === "stop" ? api.stopService : api.restartService;
      const updated = await fn(svc.id);
      setServices((prev) => (prev ? prev.map((s) => (s.id === updated.id ? updated : s)) : prev));
      // Refresh the log tail when the process state changed.
      if (logsOpen[svc.id]) await loadLogs(svc.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSvcBusyId(null);
    }
  };

  const handleSvcDelete = async (svc: ServiceInstanceRecord) => {
    setSvcBusyId(svc.id);
    setError(null);
    try {
      await api.deleteService(svc.id);
      setServices((prev) => (prev ? prev.filter((s) => s.id !== svc.id) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSvcBusyId(null);
    }
  };

  const loadLogs = useCallback(async (id: string) => {
    setLogsLoadingId(id);
    try {
      const res = await api.getServiceLogs(id, 100);
      setLogs((prev) => ({ ...prev, [id]: res.ok ? res.data : null }));
    } catch (e) {
      setLogs((prev) => ({ ...prev, [id]: { lines: [], error: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setLogsLoadingId(null);
    }
  }, []);

  const toggleLogs = (svc: ServiceInstanceRecord) => {
    const next = !logsOpen[svc.id];
    setLogsOpen((prev) => ({ ...prev, [svc.id]: next }));
    if (next) void loadLogs(svc.id);
  };

  return (
    <div className="space-y-6">
      {error ? (
        <Alert variant="destructive" className="text-xs">
          {error}
        </Alert>
      ) : null}

      {/* ================= Read-only databases ================= */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">
              <Database className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden="true" />
              Read-Only Databases
            </h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Register databases for agent read-only queries. DSNs and passwords are stored write-only in
              SecretStore — never in SQLite, never shown again.
            </p>
          </div>
          <Button variant={dbAdding ? "ghost" : "secondary"} size="sm" onClick={() => (dbAdding ? setDbAdding(false) : startDbAdd())}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{dbAdding ? "Cancel" : "Add database"}</span>
          </Button>
        </div>

        {dbAdding ? (
          <Card className="space-y-3 p-4">
            <div className="text-sm font-medium text-[var(--foreground)]">
              {dbEditingId ? "Edit database connection" : "Add database connection"}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Label</span>
                <Input className="w-full" placeholder="e.g. prod-analytics (ro)" value={dbForm.label} onChange={(e) => setDbForm((f) => ({ ...f, label: e.target.value }))} />
              </label>
              <div className="space-y-1 text-xs">
                <span className="block text-[var(--muted-foreground)]">Engine</span>
                <Select
                  value={dbForm.engine}
                  onValueChange={(v) =>
                    setDbForm((f) => ({ ...f, engine: v === "postgres" || v === "mysql" ? v : "sqlite" }))
                  }
                  items={toSelectItems(ENGINE_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                >
                  <SelectTrigger aria-label="Database engine" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ENGINE_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {dbForm.engine === "sqlite" ? (
              <label className="block space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">SQLite file path</span>
                <Input className="w-full font-mono text-xs" placeholder="/home/me/data/app.db" value={dbForm.filePath} onChange={(e) => setDbForm((f) => ({ ...f, filePath: e.target.value }))} />
              </label>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="text-[var(--muted-foreground)]">Host</span>
                    <Input className="w-full font-mono text-xs" placeholder="db.internal" value={dbForm.host} onChange={(e) => setDbForm((f) => ({ ...f, host: e.target.value }))} />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-[var(--muted-foreground)]">Port</span>
                    <Input className="w-full font-mono text-xs" inputMode="numeric" placeholder={dbForm.engine === "mysql" ? "3306" : "5432"} value={dbForm.port} onChange={(e) => setDbForm((f) => ({ ...f, port: e.target.value }))} />
                  </label>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="text-[var(--muted-foreground)]">Database name</span>
                    <Input className="w-full font-mono text-xs" placeholder="analytics" value={dbForm.databaseName} onChange={(e) => setDbForm((f) => ({ ...f, databaseName: e.target.value }))} />
                  </label>
                  <div className="space-y-1 text-xs">
                    <span className="block text-[var(--muted-foreground)]">SSL mode</span>
                    <Select
                      value={dbForm.sslMode}
                      onValueChange={(v) => setDbForm((f) => ({ ...f, sslMode: v ?? f.sslMode }))}
                      items={toSelectItems(SSL_MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                    >
                      <SelectTrigger aria-label="SSL mode" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SSL_MODE_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <label className="block space-y-1 text-xs">
                  <span className="text-[var(--muted-foreground)]">
                    {dbEditingId ? "Replace DSN / password (optional — leave blank to keep the stored secret)" : "DSN or password (write-only)"}
                  </span>
                  <Input
                    className="w-full font-mono text-xs"
                    type="password"
                    autoComplete="off"
                    placeholder={dbEditingId ? "•••••• (stored secret hidden)" : "postgres://user:pass@host/db or password"}
                    value={dbForm.secretValue}
                    onChange={(e) => setDbForm((f) => ({ ...f, secretValue: e.target.value }))}
                  />
                </label>
              </>
            )}

            {dbFormError ? <div className="text-xs text-[var(--destructive-text)]">{dbFormError}</div> : null}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => { setDbAdding(false); setDbEditingId(null); }}>Cancel</Button>
              <Button variant="default" size="sm" disabled={dbSaving} onClick={() => void handleDbSave()}>
                {dbSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                <span>Save connection</span>
              </Button>
            </div>
          </Card>
        ) : null}

        {dbsLoading ? (
          <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading database connections…</span>
          </Card>
        ) : dbs === null ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            <p>Not available on this server yet.</p>
            <p className="mt-1">The read-only database registry ships with a newer Noodlecup server.</p>
          </Card>
        ) : dbs.length === 0 ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            No database connections registered yet.
          </Card>
        ) : (
          <div className="space-y-3">
            {dbs.map((db) => {
              const test = dbTestResults[db.id];
              const isBusy = dbBusyId === db.id;
              const isTesting = dbTestingId === db.id;
              const EngineIcon = db.engine === "sqlite" ? HardDrive : Database;
              return (
                <Card key={db.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <EngineIcon className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                        <span className="text-sm font-medium text-[var(--foreground)]">{db.label}</span>
                        <Badge variant="outline">{db.engine === "sqlite" ? "SQLite" : db.engine === "postgres" ? "Postgres" : "MySQL"}</Badge>
                        <Badge variant="accent">Read-only</Badge>
                        {db.hasSecret ? (
                          <Badge variant="muted" title="A DSN/password is stored in SecretStore; the value is never displayed.">
                            <Lock className="h-3 w-3" aria-hidden="true" />
                            <span>Secret stored</span>
                          </Badge>
                        ) : null}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-[var(--subtle-foreground)]">
                        {db.engine === "sqlite"
                          ? db.filePath || "no file path"
                          : `${db.host ?? "?"}${db.port ? `:${db.port}` : ""}/${db.databaseName ?? "?"}`}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button variant="secondary" size="sm" disabled={isTesting} onClick={() => void handleDbTest(db)}>
                        {isTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                        <span>Test</span>
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${db.label}`} onClick={() => startDbEdit(db)}>
                        <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={isBusy}
                        aria-label={`Delete ${db.label}`}
                        className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                        onClick={() => void handleDbDelete(db)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                  {test ? (
                    <div className="mt-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 text-xs">
                      {test.status === "connected" ? (
                        <div className="flex items-center gap-1.5 text-[var(--foreground)]">
                          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                          <span>
                            Connected in {test.latencyMs}ms — {test.tables?.length ?? 0} table
                            {test.tables?.length === 1 ? "" : "s"}
                            {test.tables && test.tables.length > 0 ? ` (${test.tables.slice(0, 8).join(", ")}${test.tables.length > 8 ? ", …" : ""})` : ""}
                          </span>
                        </div>
                      ) : test.status === "driver_not_installed" ? (
                        <div className="text-[var(--warning-text)]">
                          Driver not installed — Noodlecup cannot probe this engine yet. Install the{" "}
                          <span className="font-mono">{db.engine === "postgres" ? "pg" : "mysql2"}</span> package
                          on the server for real connectivity checks. No fake success is reported.
                        </div>
                      ) : (
                        <div className="text-[var(--destructive-text)]">{test.error || "Test failed"}</div>
                      )}
                    </div>
                  ) : null}
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* ================= Managed local services ================= */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">
              <Server className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden="true" />
              Managed Local Services
            </h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Run dev servers and long-lived helpers as supervised child processes with bounded log capture.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {/* Phase T9 D6: detect dev scripts from the active project */}
            <Button
              variant="secondary"
              size="sm"
              disabled={!projectId || devScriptsLoading}
              title={projectId ? "Detect package.json / Makefile / docker-compose scripts (read-only)" : "Open a thread with a project first"}
              onClick={() => void detectDevScripts()}
            >
              {devScriptsLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Detect dev scripts</span>
            </Button>
            {/* Phase T9 D6: explicit port killer */}
            <Button variant="secondary" size="sm" onClick={() => { setPortError(null); setPortResult(null); setPortDialogOpen(true); }}>
              <Unplug className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Free port…</span>
            </Button>
            <Button variant={svcAdding ? "ghost" : "secondary"} size="sm" onClick={() => (svcAdding ? setSvcAdding(false) : setSvcAdding(true))}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{svcAdding ? "Cancel" : "Add service"}</span>
            </Button>
          </div>
        </div>

        {/* Phase T9 D6: detected dev scripts (never auto-executed) */}
        {devScriptsError ? (
          <Alert variant="destructive" className="text-xs">{devScriptsError}</Alert>
        ) : devScripts !== null ? (
          devScripts.length === 0 ? (
            <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
              No dev scripts detected in this project (package.json / Makefile / docker-compose).
            </Card>
          ) : (
            <Card className="space-y-2 p-4">
              <div className="flex items-center gap-2 text-xs font-medium text-[var(--foreground)]">
                <Scissors className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
                <span>Detected dev scripts — read-only, nothing was executed</span>
              </div>
              <div className="space-y-1.5">
                {devScripts.map((script) => (
                  <div key={`${script.source}:${script.name}`} className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-1.5">
                    <Badge variant="muted">{script.source}</Badge>
                    <span className="font-mono text-[11px] text-[var(--foreground)]">{script.name}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-[var(--subtle-foreground)]" title={[script.command, ...script.args].join(" ")}>
                      {[script.command, ...script.args].filter(Boolean).join(" ")}
                    </span>
                    <Button variant="ghost" size="xs" onClick={() => void addDevScriptAsService(script)}>
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      <span>Add as service</span>
                    </Button>
                  </div>
                ))}
              </div>
            </Card>
          )
        ) : null}

        {svcAdding ? (
          <Card className="space-y-3 p-4">
            <div className="text-sm font-medium text-[var(--foreground)]">Add managed service</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Name</span>
                <Input className="w-full" placeholder="e.g. docs-dev" value={svcForm.name} onChange={(e) => setSvcForm((f) => ({ ...f, name: e.target.value }))} />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Command</span>
                <Input className="w-full font-mono text-xs" placeholder="pnpm" value={svcForm.command} onChange={(e) => setSvcForm((f) => ({ ...f, command: e.target.value }))} />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Arguments</span>
                <Input className="w-full font-mono text-xs" placeholder="run dev --filter docs" value={svcForm.argsText} onChange={(e) => setSvcForm((f) => ({ ...f, argsText: e.target.value }))} />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Working directory (optional)</span>
                <Input className="w-full font-mono text-xs" placeholder="/home/me/project" value={svcForm.cwd} onChange={(e) => setSvcForm((f) => ({ ...f, cwd: e.target.value }))} />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Port (optional)</span>
                <Input className="w-full font-mono text-xs" inputMode="numeric" placeholder="5173" value={svcForm.port} onChange={(e) => setSvcForm((f) => ({ ...f, port: e.target.value }))} />
              </label>
              <div className="flex items-center gap-2.5 pt-4">
                <button
                  type="button"
                  role="switch"
                  aria-checked={svcForm.autoRestart}
                  aria-label="Auto-restart on exit"
                  onClick={() => setSvcForm((f) => ({ ...f, autoRestart: !f.autoRestart }))}
                  className={cn(
                    "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    svcForm.autoRestart ? "bg-[var(--primary)]" : "bg-[var(--surface-recessed)]",
                  )}
                >
                  <span
                    className={cn(
                      "inline-block h-3.5 w-3.5 rounded-full bg-[var(--foreground)] transition-transform",
                      svcForm.autoRestart ? "translate-x-[18px]" : "translate-x-[2px]",
                    )}
                  />
                </button>
                <span className="text-xs text-[var(--muted-foreground)]">Auto-restart on exit</span>
              </div>
              {/* Phase T9 D7: PTY vs tmux persistence backend */}
              <div className="space-y-1 text-xs">
                <span className="block text-[var(--muted-foreground)]">Process backend</span>
                <Select
                  value={svcForm.backend}
                  onValueChange={(v) => setSvcForm((f) => ({ ...f, backend: v === "tmux" && tmuxAvailable ? "tmux" : "pty" }))}
                  items={toSelectItems(BACKEND_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                >
                  <SelectTrigger aria-label="Process backend" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BACKEND_OPTIONS.map((o) => (
                      <SelectItem
                        key={o.value}
                        value={o.value}
                        disabled={o.value === "tmux" && !tmuxAvailable}
                      >
                        {o.value === "tmux" && !tmuxAvailable ? `${o.label} — tmux not installed` : o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!tmuxAvailable ? (
                  <span className="block text-[10.5px] text-[var(--subtle-foreground)]">
                    tmux not installed on this server — the portable PTY backend is used instead (honest
                    fallback, no fake persistence).
                  </span>
                ) : null}
              </div>
            </div>
            {svcFormError ? <div className="text-xs text-[var(--destructive-text)]">{svcFormError}</div> : null}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setSvcAdding(false)}>Cancel</Button>
              <Button variant="default" size="sm" disabled={svcSaving} onClick={() => void handleSvcSave()}>
                {svcSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                <span>Create service</span>
              </Button>
            </div>
          </Card>
        ) : null}

        {servicesLoading ? (
          <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading services…</span>
          </Card>
        ) : services === null ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            <p>Not available on this server yet.</p>
            <p className="mt-1">The managed service runtime ships with a newer Noodlecup server.</p>
          </Card>
        ) : services.length === 0 ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            No managed services yet.
          </Card>
        ) : (
          <div className="space-y-3">
            {services.map((svc) => {
              const isBusy = svcBusyId === svc.id;
              const open = Boolean(logsOpen[svc.id]);
              const logRes = logs[svc.id];
              return (
                <Card key={svc.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-[var(--foreground)]">{svc.name}</span>
                        <Badge variant={STATUS_VARIANT[svc.status]}>{svc.status}</Badge>
                        {svc.pid ? (
                          <Badge variant="muted" className="font-mono">pid {svc.pid}</Badge>
                        ) : null}
                        {svc.port ? (
                          <Badge variant="outline" className="font-mono">:{svc.port}</Badge>
                        ) : null}
                        {svc.autoRestart ? <Badge variant="outline">auto-restart</Badge> : null}
                        {svc.status === "errored" && svc.lastExitCode !== null ? (
                          <Badge variant="destructive" className="font-mono">exit {svc.lastExitCode}</Badge>
                        ) : null}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-[var(--subtle-foreground)]">
                        {[svc.command, ...svc.args].filter(Boolean).join(" ")}
                        {svc.cwd ? <span className="ml-2 text-[var(--subtle-foreground)]">in {svc.cwd}</span> : null}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button variant="secondary" size="sm" disabled={isBusy || svc.status === "running"} onClick={() => void handleSvcAction(svc, "start")}>
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Start</span>
                      </Button>
                      <Button variant="secondary" size="sm" disabled={isBusy || svc.status !== "running"} onClick={() => void handleSvcAction(svc, "stop")}>
                        <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Stop</span>
                      </Button>
                      <Button variant="secondary" size="sm" disabled={isBusy} onClick={() => void handleSvcAction(svc, "restart")}>
                        {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />}
                        <span>Restart</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={isBusy}
                        aria-label={`Delete ${svc.name}`}
                        className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                        onClick={() => void handleSvcDelete(svc)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={() => toggleLogs(svc)}
                      className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    >
                      <ScrollText className="h-3 w-3" aria-hidden="true" />
                      <span>{open ? "Hide logs" : "Logs"}</span>
                      {open ? <ChevronUp className="h-3 w-3" aria-hidden="true" /> : <ChevronDown className="h-3 w-3" aria-hidden="true" />}
                    </button>
                    {open ? (
                      <div className="mt-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2">
                        <div className="mb-1.5 flex items-center justify-between">
                          <span className="text-[11px] text-[var(--subtle-foreground)]">Last 100 lines (ring buffer)</span>
                          <Button variant="ghost" size="xs" disabled={logsLoadingId === svc.id} onClick={() => void loadLogs(svc.id)}>
                            {logsLoadingId === svc.id ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3 w-3" aria-hidden="true" />}
                            <span>Refresh</span>
                          </Button>
                        </div>
                        {logRes === undefined ? (
                          <div className="flex items-center gap-1.5 p-2 text-[11px] text-[var(--muted-foreground)]">
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            <span>Loading logs…</span>
                          </div>
                        ) : logRes === null ? (
                          <div className="p-2 text-[11px] text-[var(--subtle-foreground)]">Not available on this server yet.</div>
                        ) : logRes.error ? (
                          <div className="p-2 text-[11px] text-[var(--destructive-text)]">{logRes.error}</div>
                        ) : logRes.lines.length === 0 ? (
                          <div className="p-2 text-[11px] text-[var(--subtle-foreground)]">No output captured yet.</div>
                        ) : (
                          <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-[var(--readback-foreground)]">
                            {logRes.lines.join("\n")}
                          </pre>
                        )}
                      </div>
                    ) : null}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* ================= Phase T9 D7: Processes & Memory ================= */}
      <ProcessesCard />

      {/* ================= Phase T9 D6: port killer dialog ================= */}
      <Dialog open={portDialogOpen} onOpenChange={setPortDialogOpen}>
        <DialogContent title="Free a loopback port?">
          <DialogDescription className="mb-3">
            Finds the process listening on this port, validates that it is a loopback-owned child, and
            stops it cleanly. The action is audit-logged. Only use this on ports you control.
          </DialogDescription>
          <label className="mb-3 block space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Port</span>
            <Input
              className="w-full font-mono text-xs"
              inputMode="numeric"
              placeholder="e.g. 5173"
              value={portValue}
              onChange={(e) => setPortValue(e.target.value)}
            />
          </label>
          {portError ? <div className="mb-3 text-xs text-[var(--destructive-text)]">{portError}</div> : null}
          {portResult ? <div className="mb-3 text-xs text-[var(--success)]">{portResult}</div> : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPortDialogOpen(false)}>Close</Button>
            <Button variant="destructive" size="sm" disabled={portBusy || !portValue.trim()} onClick={() => void handleKillPort()}>
              {portBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Scissors className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>Free port</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
