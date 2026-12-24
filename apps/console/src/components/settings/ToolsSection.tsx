import { useCallback, useEffect, useState } from "react";
import type { McpServerRecord, McpServerTestResult, McpTransport } from "@noodlecup/domain";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Globe,
  Loader2,
  Plus,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import { api } from "../../api.js";
import { cn } from "../../lib/cn.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Input } from "../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

const TRANSPORT_OPTIONS = [
  { value: "stdio", label: "stdio (local command)" },
  { value: "http", label: "HTTP (remote URL)" },
] as const;

interface EnvRow {
  key: string;
  value: string;
}

/** Splits shell-like whitespace arguments without invoking a shell. */
function splitArgs(raw: string): string[] {
  return raw
    .trim()
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Settings → Tools: unified MCP Gateway management surface.
 * Lists built-in (`noodlecup-browser`, `noodlecup-orchestration`) and custom
 * stdio/HTTP servers, supports enable/disable toggles, real `Test` discovery,
 * and write-only secret env vars (values are never returned or displayed).
 */
export function ToolsSection() {
  const [servers, setServers] = useState<McpServerRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, McpServerTestResult>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  // Add server form state
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [url, setUrl] = useState("");
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listMcpServers();
      setServers(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const resetForm = () => {
    setName("");
    setTransport("stdio");
    setCommand("");
    setArgsText("");
    setUrl("");
    setEnvRows([]);
    setFormError(null);
  };

  const handleToggle = async (srv: McpServerRecord) => {
    setBusyId(srv.id);
    setError(null);
    try {
      const updated = await api.patchMcpServer(srv.id, { enabled: !srv.enabled });
      setServers((prev) => prev.map((s) => (s.id === srv.id || (srv.builtinId && s.builtinId === srv.builtinId) ? updated : s)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (srv: McpServerRecord) => {
    if (srv.builtinId) return;
    setBusyId(srv.id);
    setError(null);
    try {
      await api.deleteMcpServer(srv.id);
      setServers((prev) => prev.filter((s) => s.id !== srv.id));
      setTestResults((prev) => {
        const next = { ...prev };
        delete next[srv.id];
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async (srv: McpServerRecord) => {
    setTestingId(srv.id);
    setError(null);
    try {
      const res = await api.testMcpServer(srv.id);
      setTestResults((prev) => ({ ...prev, [srv.id]: res }));
    } catch (e) {
      setTestResults((prev) => ({
        ...prev,
        [srv.id]: {
          ok: false,
          serverId: srv.id,
          name: srv.name,
          toolCount: null,
          tools: [],
          error: e instanceof Error ? e.message : String(e),
          durationMs: 0,
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleAdd = async () => {
    setFormError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError("Server name is required.");
      return;
    }
    if (transport === "stdio" && !command.trim()) {
      setFormError("Command is required for stdio servers.");
      return;
    }
    if (transport === "http" && !url.trim()) {
      setFormError("URL is required for HTTP servers.");
      return;
    }
    const envValues: Record<string, string> = {};
    const envNames: string[] = [];
    for (const row of envRows) {
      const k = row.key.trim();
      if (!k) continue;
      envNames.push(k);
      if (row.value.length > 0) envValues[k] = row.value;
    }

    setSaving(true);
    try {
      const created = await api.createMcpServer({
        name: trimmedName,
        transport,
        ...(transport === "stdio"
          ? { command: command.trim(), args: splitArgs(argsText) }
          : { url: url.trim() }),
        ...(envNames.length > 0 ? { envNames } : {}),
        ...(Object.keys(envValues).length > 0 ? { envValues } : {}),
        scope: "global",
        enabled: true,
      });
      setServers((prev) => [...prev, created]);
      resetForm();
      setAdding(false);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[var(--muted-foreground)]">
          Register an MCP server once and share it across Pi, Antigravity, and OpenCode sessions.
        </p>
        <Button
          variant={adding ? "ghost" : "secondary"}
          size="sm"
          onClick={() => {
            if (adding) resetForm();
            setAdding((v) => !v);
          }}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{adding ? "Cancel" : "Add server"}</span>
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive" className="text-xs">
          {error}
        </Alert>
      ) : null}

      {adding ? (
        <Card className="space-y-3 p-4">
          <div className="text-sm font-medium text-[var(--foreground)]">Register MCP server</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-[var(--muted-foreground)]">Name</span>
              <Input
                className="w-full"
                placeholder="e.g. github-mcp"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="space-y-1 text-xs">
              <span className="block text-[var(--muted-foreground)]">Transport</span>
              <Select
                value={transport}
                onValueChange={(v) => setTransport(v === "http" ? "http" : "stdio")}
                items={toSelectItems(TRANSPORT_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
              >
                <SelectTrigger aria-label="Transport" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TRANSPORT_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {transport === "stdio" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Command</span>
                <Input
                  className="w-full font-mono text-xs"
                  placeholder="npx"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Arguments</span>
                <Input
                  className="w-full font-mono text-xs"
                  placeholder="-y @scope/server"
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                />
              </label>
            </div>
          ) : (
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--muted-foreground)]">Server URL</span>
              <Input
                className="w-full font-mono text-xs"
                placeholder="http://127.0.0.1:8080/mcp"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-[var(--muted-foreground)]">
                Secret env vars (stored write-only in SecretStore; never shown again)
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setEnvRows((prev) => [...prev, { key: "", value: "" }])}
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                <span>Add env</span>
              </Button>
            </div>
            {envRows.map((row, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <Input
                  className="w-44 font-mono text-xs"
                  placeholder="ENV_NAME"
                  value={row.key}
                  onChange={(e) =>
                    setEnvRows((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                    )
                  }
                />
                <Input
                  className="min-w-0 flex-1 font-mono text-xs"
                  type="password"
                  placeholder="Secret value"
                  value={row.value}
                  onChange={(e) =>
                    setEnvRows((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove env row"
                  onClick={() => setEnvRows((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>

          {formError ? (
            <div className="text-xs text-[var(--destructive-text)]">{formError}</div>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => { resetForm(); setAdding(false); }}>
              Cancel
            </Button>
            <Button variant="default" size="sm" disabled={saving} onClick={() => void handleAdd()}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              <span>Save server</span>
            </Button>
          </div>
        </Card>
      ) : null}

      {loading ? (
        <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading MCP servers…</span>
        </Card>
      ) : servers.length === 0 ? (
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          No MCP servers registered yet.
        </Card>
      ) : (
        <div className="space-y-3">
          {servers.map((srv) => {
            const test = testResults[srv.id];
            const expanded = Boolean(expandedTools[srv.id]);
            const isBusy = busyId === srv.id;
            const isTesting = testingId === srv.id;
            const TransportIcon = srv.transport === "http" ? Globe : Terminal;

            return (
              <Card key={srv.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Wrench className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                      <span className="text-sm font-medium text-[var(--foreground)]">{srv.name}</span>
                      {srv.builtinId ? <Badge variant="accent">Built-in</Badge> : null}
                      <Badge variant="outline">
                        <TransportIcon className="h-3 w-3" aria-hidden="true" />
                        <span>{srv.transport}</span>
                      </Badge>
                      <Badge variant={srv.enabled ? "success" : "muted"}>
                        {srv.enabled ? "Enabled" : "Disabled"}
                      </Badge>
                    </div>

                    <div className="mt-1.5 truncate font-mono text-[11px] text-[var(--subtle-foreground)]">
                      {srv.transport === "stdio"
                        ? [srv.command, ...srv.args].filter(Boolean).join(" ") || "not configured"
                        : srv.url || "no url"}
                    </div>

                    {srv.envNames.length > 0 ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-[var(--subtle-foreground)]">Secret env keys:</span>
                        {srv.envNames.map((key) => (
                          <Badge key={key} variant="muted" className="font-mono">
                            {key}
                          </Badge>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isTesting}
                      onClick={() => void handleTest(srv)}
                    >
                      {isTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                      <span>Test</span>
                    </Button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={srv.enabled}
                      aria-label={`${srv.enabled ? "Disable" : "Enable"} ${srv.name}`}
                      disabled={isBusy}
                      onClick={() => void handleToggle(srv)}
                      className={cn(
                        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50",
                        srv.enabled ? "bg-[var(--primary)]" : "bg-[var(--surface-recessed)]",
                      )}
                    >
                      <span
                        className={cn(
                          "inline-block h-3.5 w-3.5 rounded-full bg-[var(--foreground)] transition-transform",
                          srv.enabled ? "translate-x-[18px]" : "translate-x-[2px]",
                        )}
                      />
                    </button>
                    {!srv.builtinId ? (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={isBusy}
                        aria-label={`Delete ${srv.name}`}
                        className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                        onClick={() => void handleDelete(srv)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                </div>

                {test ? (
                  <div className="mt-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {test.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                        ) : (
                          <AlertCircle className="h-3.5 w-3.5 text-[var(--destructive-text)]" aria-hidden="true" />
                        )}
                        <span className={test.ok ? "text-[var(--foreground)]" : "text-[var(--destructive-text)]"}>
                          {test.ok
                            ? `${test.toolCount ?? 0} tool${test.toolCount === 1 ? "" : "s"} discovered (${test.durationMs}ms)`
                            : test.error || "Probe failed"}
                        </span>
                      </div>
                      {test.ok && test.tools.length > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTools((prev) => ({ ...prev, [srv.id]: !prev[srv.id] }))
                          }
                          className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                        >
                          <span>{expanded ? "Hide tools" : "Show tools"}</span>
                          {expanded ? (
                            <ChevronUp className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                      ) : null}
                    </div>
                    {expanded && test.tools.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {test.tools.map((t) => (
                          <Badge key={t.name} variant="muted" className="font-mono" title={t.description ?? ""}>
                            {t.name}
                          </Badge>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
