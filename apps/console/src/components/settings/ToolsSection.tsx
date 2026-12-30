import { useCallback, useEffect, useRef, useState } from "react";
import type { McpServerRecordExtended } from "../../lib/connectionsTypes.js";
import type { McpPresetRecord } from "../../lib/connectionsTypes.js";
import type { McpServerTestResult, McpTransport } from "@noodlecup/domain";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Globe,
  KeyRound,
  LayoutGrid,
  Loader2,
  Lock,
  Plus,
  Settings2,
  Terminal,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import { api } from "../../api.js";
import type {
  ToolProfileSummaryView,
  WebhookSourceView,
} from "../../api.js";
import { cn } from "../../lib/cn.js";
import { getDesktopBridge } from "../../lib/desktopBridge.js";
import { isCapacitorNative, getNativeServerUrl } from "../../lib/mobileConnection.js";
import { isToolAllowed, keyValueNames, parseKeyValueRows, toggleToolFilter } from "../../lib/mcpPresets.js";
import {
  readToolProfilePrefs,
  writeToolProfilePrefs,
  type ToolProfilePrefs,
} from "../../lib/workspacePrefs.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Input } from "../ui/input.js";
import { Switch } from "../ui/switch.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";
import { McpExposeCard } from "./McpExposeCard.js";
import { ToolProfilesAndWebhooksCard } from "./ToolProfilesAndWebhooksCard.js";
import type {
  CreateWebhookSourceInput,
  ToolProfileOverridesView,
} from "./ToolProfilesAndWebhooksCard.js";
import { SettingsEmptyState, SettingsToolbar } from "./SettingsPrimitives.js";
import { McpImportDialog } from "./McpImportDialog.js";
import { McpPresetDialog } from "./McpPresetDialog.js";
import { McpServerSecretsPanel } from "./McpServerSecretsPanel.js";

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
 * write-only secret env vars & HTTP headers (values are never returned or
 * displayed), per-tool allow/deny filters, OAuth metadata, curated presets,
 * host-config import, and the opt-in exposed `/mcp` endpoint.
 */
export function ToolsSection({ refreshTick }: { refreshTick?: number } = {}) {
  const [servers, setServers] = useState<McpServerRecordExtended[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, McpServerTestResult>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [expandedSecrets, setExpandedSecrets] = useState<Record<string, boolean>>({});
  const [toolFilterBusyId, setToolFilterBusyId] = useState<string | null>(null);

  // Tool profiles & webhooks card state (server-computed summaries + CRUD).
  const [profileSummaries, setProfileSummaries] = useState<ToolProfileSummaryView[]>([]);
  const [webhookSources, setWebhookSources] = useState<WebhookSourceView[]>([]);
  const [profilePrefs, setProfilePrefs] = useState<ToolProfilePrefs>(() => readToolProfilePrefs());
  const [ingestBaseUrl, setIngestBaseUrl] = useState("");

  // Add server form state
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [url, setUrl] = useState("");
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [headerRows, setHeaderRows] = useState<EnvRow[]>([]);
  const [showOAuth, setShowOAuth] = useState(false);
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthAuthUrl, setOauthAuthUrl] = useState("");
  const [oauthTokenUrl, setOauthTokenUrl] = useState("");
  const [oauthScopes, setOauthScopes] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  // Presets / import dialogs
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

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

  // Live refresh when the server broadcasts `mcp_server_updated` (WS tick).
  // The ref skips the mount run — the initial load above already covers it.
  const lastTickRef = useRef(refreshTick);
  useEffect(() => {
    if (refreshTick === undefined || refreshTick === lastTickRef.current) return;
    lastTickRef.current = refreshTick;
    void load();
  }, [refreshTick, load]);

  const loadToolProfiles = useCallback(async () => {
    try {
      const res = await api.toolProfiles();
      setProfileSummaries(res.profiles);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loadWebhookSources = useCallback(async () => {
    try {
      const res = await api.listWebhookSources();
      setWebhookSources(res.sources);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void loadToolProfiles();
    void loadWebhookSources();
  }, [loadToolProfiles, loadWebhookSources]);

  // Copy-ready ingest base: the desktop shell knows the attached server URL;
  // native clients use the stored pairing URL; web falls back to this origin.
  useEffect(() => {
    let cancelled = false;
    const bridge = getDesktopBridge();
    if (bridge) {
      bridge.app
        .info()
        .then((info) => {
          if (!cancelled) setIngestBaseUrl(info.serverUrl);
        })
        .catch(() => {
          if (!cancelled) setIngestBaseUrl(window.location.origin);
        });
      return () => {
        cancelled = true;
      };
    }
    if (isCapacitorNative()) {
      setIngestBaseUrl(getNativeServerUrl() ?? window.location.origin);
    } else {
      setIngestBaseUrl(window.location.origin);
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const handleProfileChange = (profileId: string) => {
    setProfilePrefs((prev) => {
      const next = { ...prev, profileId };
      writeToolProfilePrefs(next);
      return next;
    });
  };

  const handleOverridesChange = (next: ToolProfileOverridesView) => {
    setProfilePrefs((prev) => {
      const updated = { ...prev, include: next.include, exclude: next.exclude };
      writeToolProfilePrefs(updated);
      return updated;
    });
  };

  const handleCreateSource = async (input: CreateWebhookSourceInput) => {
    setError(null);
    try {
      await api.createWebhookSource({
        name: input.name,
        provider: input.provider,
        secret: input.secret,
        eventAllowlist: input.events,
      });
      await loadWebhookSources();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleUpdateSource = async (
    id: string,
    patch: Partial<Pick<WebhookSourceView, "name" | "provider" | "enabled">> & {
      events?: string[];
      rotateSecret?: string;
    },
  ) => {
    setError(null);
    try {
      await api.patchWebhookSource(id, {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.events !== undefined ? { eventAllowlist: patch.events } : {}),
        ...(patch.rotateSecret !== undefined && patch.rotateSecret.length > 0 ? { secret: patch.rotateSecret } : {}),
      });
      await loadWebhookSources();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDeleteSource = async (id: string) => {
    setError(null);
    try {
      await api.deleteWebhookSource(id);
      await loadWebhookSources();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const resetForm = () => {
    setName("");
    setTransport("stdio");
    setCommand("");
    setArgsText("");
    setUrl("");
    setEnvRows([]);
    setHeaderRows([]);
    setShowOAuth(false);
    setOauthClientId("");
    setOauthAuthUrl("");
    setOauthTokenUrl("");
    setOauthScopes("");
    setOauthClientSecret("");
    setFormError(null);
  };

  /** Prefill the Add Server form from a curated preset (Phase T4–T7 §4.5). */
  const handlePickPreset = (preset: McpPresetRecord) => {
    setName(preset.name);
    setTransport(preset.transport);
    setCommand(preset.command ?? "");
    setArgsText(preset.args.join(" "));
    setUrl(preset.url ?? "");
    setEnvRows(preset.envNames.map((key) => ({ key, value: "" })));
    setHeaderRows(preset.headerNames.map((key) => ({ key, value: "" })));
    setShowOAuth(preset.transport === "http");
    setAdding(true);
    setFormError(null);
  };

  const handleToggle = async (srv: McpServerRecordExtended) => {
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

  const handleDelete = async (srv: McpServerRecordExtended) => {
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

  const handleTest = async (srv: McpServerRecordExtended) => {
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

  /** Per-tool allow/deny toggle via `toggleToolFilter` + PATCH (blueprint §4.5). */
  const handleToolToggle = async (
    srv: McpServerRecordExtended,
    toolName: string,
    enabled: boolean,
    allTools: string[],
  ) => {
    setToolFilterBusyId(srv.id);
    setError(null);
    try {
      const next = toggleToolFilter(srv.allowedTools ?? null, srv.deniedTools ?? [], toolName, enabled, allTools);
      const updated = await api.patchMcpServer(srv.id, {
        allowedTools: next.allowedTools,
        deniedTools: next.deniedTools,
      });
      setServers((prev) => prev.map((s) => (s.id === srv.id ? updated : s)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setToolFilterBusyId(null);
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
    const envEntries = parseKeyValueRows(envRows);
    const envNames = keyValueNames(envRows);
    const envValues: Record<string, string> = {};
    for (const entry of envEntries) {
      if (entry.value.length > 0) envValues[entry.key] = entry.value;
    }
    const headerEntries = transport === "http" ? parseKeyValueRows(headerRows) : [];
    const headerNames = transport === "http" ? keyValueNames(headerRows) : [];
    const headerValues: Record<string, string> = {};
    for (const entry of headerEntries) {
      if (entry.value.length > 0) headerValues[entry.key] = entry.value;
    }

    setSaving(true);
    try {
      const scopes = oauthScopes.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      const created = await api.createMcpServer({
        name: trimmedName,
        transport,
        ...(transport === "stdio"
          ? { command: command.trim(), args: splitArgs(argsText) }
          : { url: url.trim() }),
        ...(envNames.length > 0 ? { envNames } : {}),
        ...(Object.keys(envValues).length > 0 ? { envValues } : {}),
        ...(transport === "http" && headerNames.length > 0 ? { headerNames } : {}),
        ...(transport === "http" && Object.keys(headerValues).length > 0 ? { headerValues } : {}),
        ...(transport === "http" && (oauthClientId.trim() || oauthAuthUrl.trim() || oauthTokenUrl.trim() || scopes.length > 0)
          ? {
              ...(oauthClientId.trim() ? { oauthClientId: oauthClientId.trim() } : {}),
              ...(oauthAuthUrl.trim() ? { oauthAuthUrl: oauthAuthUrl.trim() } : {}),
              ...(oauthTokenUrl.trim() ? { oauthTokenUrl: oauthTokenUrl.trim() } : {}),
              ...(scopes.length > 0 ? { oauthScopes: scopes } : {}),
              ...(oauthClientSecret ? { oauthClientSecret } : {}),
            }
          : {}),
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
      <SettingsToolbar className="justify-between">
        <p className="min-w-0 flex-1 text-xs text-[var(--muted-foreground)]">
          Register an MCP server once and share it across Pi, Antigravity, and OpenCode sessions.
        </p>
        <Button variant="secondary" size="sm" onClick={() => setPresetsOpen(true)}>
          <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Browse Presets</span>
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setImportOpen(true)}>
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Import from Host</span>
        </Button>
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
      </SettingsToolbar>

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

          {transport === "http" ? (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[var(--muted-foreground)]">
                    HTTP header secrets (write-only; key names shown, values never displayed)
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setHeaderRows((prev) => [...prev, { key: "", value: "" }])}
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    <span>Add header</span>
                  </Button>
                </div>
                {headerRows.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <Input
                      className="w-44 font-mono text-xs"
                      placeholder="HEADER_NAME"
                      value={row.key}
                      onChange={(e) =>
                        setHeaderRows((prev) =>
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
                        setHeaderRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                        )
                      }
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Remove header row"
                      onClick={() => setHeaderRows((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                ))}
              </div>

              <div className="rounded-[var(--radius)] border border-[var(--border-hairline)]">
                <button
                  type="button"
                  onClick={() => setShowOAuth((v) => !v)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>OAuth metadata (optional)</span>
                  </span>
                  {showOAuth ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
                </button>
                {showOAuth ? (
                  <div className="space-y-2 border-t border-[var(--border-hairline)] p-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="space-y-1 text-xs">
                        <span className="text-[var(--muted-foreground)]">Client ID</span>
                        <Input className="w-full font-mono text-xs" placeholder="client id" value={oauthClientId} onChange={(e) => setOauthClientId(e.target.value)} />
                      </label>
                      <label className="space-y-1 text-xs">
                        <span className="text-[var(--muted-foreground)]">Client secret (write-only)</span>
                        <Input className="w-full font-mono text-xs" type="password" autoComplete="off" placeholder="client secret" value={oauthClientSecret} onChange={(e) => setOauthClientSecret(e.target.value)} />
                      </label>
                      <label className="space-y-1 text-xs">
                        <span className="text-[var(--muted-foreground)]">Authorization URL</span>
                        <Input className="w-full font-mono text-xs" placeholder="https://…/authorize" value={oauthAuthUrl} onChange={(e) => setOauthAuthUrl(e.target.value)} />
                      </label>
                      <label className="space-y-1 text-xs">
                        <span className="text-[var(--muted-foreground)]">Token URL</span>
                        <Input className="w-full font-mono text-xs" placeholder="https://…/token" value={oauthTokenUrl} onChange={(e) => setOauthTokenUrl(e.target.value)} />
                      </label>
                    </div>
                    <label className="block space-y-1 text-xs">
                      <span className="text-[var(--muted-foreground)]">Scopes (space or comma separated)</span>
                      <Input className="w-full font-mono text-xs" placeholder="repo read:org" value={oauthScopes} onChange={(e) => setOauthScopes(e.target.value)} />
                    </label>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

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
        <SettingsEmptyState
          icon={<Wrench />}
          title="No MCP servers registered yet."
          description="Add one manually, browse the presets, or import from a host CLI."
        />
      ) : (
        <div className="space-y-3">
          {servers.map((srv) => {
            const test = testResults[srv.id];
            const expanded = Boolean(expandedTools[srv.id]);
            const secretsOpen = Boolean(expandedSecrets[srv.id]);
            const isBusy = busyId === srv.id;
            const isTesting = testingId === srv.id;
            const isToolFilterBusy = toolFilterBusyId === srv.id;
            const TransportIcon = srv.transport === "http" ? Globe : Terminal;
            const headerNames = srv.headerNames ?? [];
            const allowedTools = srv.allowedTools ?? null;
            const deniedTools = srv.deniedTools ?? [];
            const hasOAuthMeta = Boolean(srv.oauthConnected || srv.oauthClientId || srv.oauthAuthUrl);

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
                      {srv.oauthConnected ? (
                        <Badge variant="success">
                          <KeyRound className="h-3 w-3" aria-hidden="true" />
                          <span>OAuth connected</span>
                        </Badge>
                      ) : hasOAuthMeta ? (
                        <Badge variant="outline">
                          <KeyRound className="h-3 w-3" aria-hidden="true" />
                          <span>OAuth configured</span>
                        </Badge>
                      ) : null}
                      {allowedTools !== null ? (
                        <Badge variant="outline" title="Explicit tool allowlist">
                          {allowedTools.length} allowed
                        </Badge>
                      ) : deniedTools.length > 0 ? (
                        <Badge variant="outline" title="Tools denied by name">
                          {deniedTools.length} denied
                        </Badge>
                      ) : null}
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

                    {headerNames.length > 0 ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-[var(--subtle-foreground)]">Header keys:</span>
                        {headerNames.map((key) => (
                          <Badge key={key} variant="muted" className="font-mono">
                            <Lock className="h-2.5 w-2.5" aria-hidden="true" />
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
                    {srv.transport === "http" ? (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${secretsOpen ? "Hide" : "Show"} headers & OAuth for ${srv.name}`}
                        aria-expanded={secretsOpen}
                        onClick={() => setExpandedSecrets((prev) => ({ ...prev, [srv.id]: !prev[srv.id] }))}
                      >
                        <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    ) : null}
                    <Switch
                      checked={srv.enabled}
                      onCheckedChange={() => void handleToggle(srv)}
                      ariaLabel={`${srv.enabled ? "Disable" : "Enable"} ${srv.name}`}
                      disabled={isBusy}
                    />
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

                {secretsOpen && srv.transport === "http" ? (
                  <McpServerSecretsPanel
                    server={srv}
                    onUpdated={(updated) =>
                      setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))
                    }
                    onRefresh={load}
                    onError={(message) => setError(message)}
                  />
                ) : null}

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
                      <div className="mt-2">
                        <div className="mb-1.5 text-[11px] text-[var(--subtle-foreground)]">
                          Click a tool to allow or deny it for this server (filters applied at the gateway).
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {test.tools.map((t) => {
                            const effective = isToolAllowed(allowedTools, deniedTools, t.name);
                            return (
                              <button
                                key={t.name}
                                type="button"
                                disabled={isToolFilterBusy}
                                title={
                                  t.description
                                    ? `${t.description}\n\nClick to ${effective ? "deny" : "allow"} this tool.`
                                    : `Click to ${effective ? "deny" : "allow"} this tool.`
                                }
                                onClick={() =>
                                  void handleToolToggle(
                                    srv,
                                    t.name,
                                    !effective,
                                    test.tools.map((tool) => tool.name),
                                  )
                                }
                                className={cn(
                                  "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium whitespace-nowrap transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50",
                                  effective
                                    ? "bg-[color-mix(in_oklch,var(--success)_14%,transparent)] text-[var(--success)]"
                                    : "bg-[var(--muted)] text-[var(--subtle-foreground)] line-through",
                                )}
                              >
                                {effective ? (
                                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                ) : (
                                  <XCircle className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>{t.name}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}

      {/* Tool context-budget profiles + event webhooks (0.1 integration wiring;
          summaries come live from GET /api/mcp/tool-profiles, sources from
          /api/webhooks/sources — zero mock data). */}
      <ToolProfilesAndWebhooksCard
        profiles={profileSummaries}
        activeProfile={profilePrefs.profileId}
        onProfileChange={handleProfileChange}
        overrides={{ include: profilePrefs.include, exclude: profilePrefs.exclude }}
        onOverridesChange={handleOverridesChange}
        sources={webhookSources.map((s) => ({
          id: s.id,
          name: s.name,
          provider: s.provider,
          enabled: s.enabled,
          events: s.eventAllowlist,
          hasSecret: s.hasSecret,
        }))}
        ingestBaseUrl={ingestBaseUrl}
        onCreateSource={handleCreateSource}
        onUpdateSource={handleUpdateSource}
        onDeleteSource={handleDeleteSource}
      />

      {/* Expose /mcp card (blueprint §4.5: top or bottom of the section). */}
      <McpExposeCard />

      <McpPresetDialog open={presetsOpen} onOpenChange={setPresetsOpen} onPick={handlePickPreset} />
      <McpImportDialog open={importOpen} onOpenChange={setImportOpen} onImported={load} />
    </div>
  );
}
