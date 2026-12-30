import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import { IntegrationIcon } from "../IntegrationIcon.js";
import { api } from "../../api.js";
import type {
  McpOauthHealthSnapshot,
  McpPresetRecord,
  McpServerRecordExtended,
} from "../../lib/connectionsTypes.js";
import {
  deriveOauthHealthBadge,
  describePresetAuth,
  filterPresetsByQuery,
  findMatchingServerForPreset,
  summarizeIntegrationStatus,
} from "../../lib/mcpOauthUi.js";
import {
  filterPresetsByCategory,
  PRESET_CATEGORY_FILTERS,
  type PresetCategoryFilter,
} from "../../lib/mcpPresets.js";
import { cn } from "../../lib/cn.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import { Input } from "../ui/input.js";
import { Switch } from "../ui/switch.js";
import { McpServerSecretsPanel } from "./McpServerSecretsPanel.js";
import { SettingsPageHeader, SettingsToolbar } from "./SettingsPrimitives.js";
import type { SettingsSectionId } from "./sections.js";

export interface IntegrationsSectionProps {
  /** Optional jump back to Settings → Tools for granular allow/deny filters. */
  onNavigate?: (section: SettingsSectionId) => void;
  /**
   * Bumped whenever the server broadcasts `mcp_server_updated` (WS) so the
   * gallery refreshes live without a manual reload (0.1 integration wiring).
   */
  refreshTick?: number;
}

/**
 * Settings → Integrations: dedicated external app MCP gallery & connection hub
 * (docs/app-connect-mcp-blueprint.md).
 *
 * Fully data-driven from `GET /api/mcp/presets` × `GET /api/mcp/servers` —
 * zero hardcoded app lists or secrets. Reuses `McpServerSecretsPanel` for HTTP
 * OAuth & headers and stores all keys write-only in `SecretStore`.
 */
export function IntegrationsSection({ onNavigate, refreshTick }: IntegrationsSectionProps) {
  const [presets, setPresets] = useState<McpPresetRecord[] | null>(null);
  const [servers, setServers] = useState<McpServerRecordExtended[]>([]);
  const [healthById, setHealthById] = useState<Record<string, McpOauthHealthSnapshot>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<PresetCategoryFilter>("all");
  const [connectedOnly, setConnectedOnly] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Active app management dialog
  const [activePreset, setActivePreset] = useState<McpPresetRecord | null>(null);
  const [expandOauthInDialog, setExpandOauthInDialog] = useState(false);
  const [stdioEnvDraft, setStdioEnvDraft] = useState<Record<string, string>>({});
  const [savingStdioEnv, setSavingStdioEnv] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [presetsRes, serversList] = await Promise.all([
        api.listMcpPresets(),
        api.listMcpServers(),
      ]);
      setPresets(presetsRes.ok ? presetsRes.data : null);
      setServers(serversList);
      // Best-effort health snapshots for installed HTTP servers (no secrets returned).
      const httpServers = serversList.filter((s) => !s.builtinId && s.transport === "http");
      if (httpServers.length > 0) {
        const entries = await Promise.all(
          httpServers.map(async (srv) => {
            try {
              const res = await api.getMcpOauthHealth(srv.id);
              return res.ok ? ([srv.id, res.data] as const) : null;
            } catch {
              return null;
            }
          }),
        );
        const nextHealth: Record<string, McpOauthHealthSnapshot> = {};
        for (const entry of entries) {
          if (entry) nextHealth[entry[0]] = entry[1];
        }
        setHealthById(nextHealth);
      } else {
        setHealthById({});
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Live refresh when the server broadcasts `mcp_server_updated` (WS tick).
  // The ref skips the mount run — the initial load above already covers it.
  const lastTickRef = useRef(refreshTick);
  useEffect(() => {
    if (refreshTick === undefined || refreshTick === lastTickRef.current) return;
    lastTickRef.current = refreshTick;
    void loadAll();
  }, [refreshTick, loadAll]);

  // Refresh status automatically when returning from the OAuth browser tab.
  useEffect(() => {
    const onFocus = () => {
      void loadAll();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loadAll]);

  const activeServer = useMemo(
    () => (activePreset ? findMatchingServerForPreset(activePreset, servers) : null),
    [activePreset, servers],
  );

  const applyServerUpdate = useCallback((updated: McpServerRecordExtended) => {
    setServers((prev) => {
      const exists = prev.some((s) => s.id === updated.id);
      return exists ? prev.map((s) => (s.id === updated.id ? updated : s)) : [...prev, updated];
    });
  }, []);

  const ensureServerForPreset = useCallback(
    async (preset: McpPresetRecord): Promise<McpServerRecordExtended> => {
      const existing = findMatchingServerForPreset(preset, servers);
      if (existing) return existing;
      const created = await api.createMcpServer({
        name: preset.name,
        transport: preset.transport,
        ...(preset.transport === "stdio"
          ? {
              command: preset.command,
              args: preset.args,
              envNames: preset.envNames,
            }
          : {
              url: preset.url,
              headerNames: preset.headerNames,
              ...(preset.oauthScopes && preset.oauthScopes.length > 0
                ? { oauthScopes: preset.oauthScopes }
                : {}),
            }),
        scope: "global",
        enabled: true,
      });
      applyServerUpdate(created);
      return created;
    },
    [servers, applyServerUpdate],
  );

  const handleConnectPreset = async (preset: McpPresetRecord) => {
    setBusyKey(preset.id);
    setError(null);
    setNotice(null);
    setExpandOauthInDialog(false);
    try {
      const srv = await ensureServerForPreset(preset);
      if (preset.transport === "http" && preset.authKind === "oauth_auto") {
        try {
          const started = await api.startMcpOauth(srv.id);
          window.open(started.authUrl, "_blank", "noopener,noreferrer");
          setNotice(
            started.registeredClient
              ? `${preset.name}: registered OAuth client and opened your browser to sign in.`
              : `${preset.name}: opened sign-in in your browser. Status updates when you return.`,
          );
          setActivePreset(preset);
          return;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          // Fall through to management sheet with manual credential form open when required.
          setExpandOauthInDialog(/client id|client_id_required/i.test(msg));
          setActivePreset(preset);
          setError(`${preset.name}: ${msg}`);
          return;
        }
      }
      setStdioEnvDraft({});
      setExpandOauthInDialog(preset.authKind === "oauth_manual");
      setActivePreset(preset);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleEnabled = async (srv: McpServerRecordExtended, enabled: boolean) => {
    setBusyKey(srv.id);
    setError(null);
    try {
      const updated = await api.patchMcpServer(srv.id, { enabled });
      applyServerUpdate(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestServer = async (srv: McpServerRecordExtended) => {
    setTestingId(srv.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.testMcpServer(srv.id);
      if (res.ok) {
        setNotice(`${srv.name}: ${res.toolCount ?? 0} tool${res.toolCount === 1 ? "" : "s"} discovered (${res.durationMs}ms).`);
      } else {
        setError(`${srv.name}: ${res.error ?? "Connection test failed"}`);
      }
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setTestingId(null);
    }
  };

  const handleSaveStdioEnv = async (preset: McpPresetRecord, srv: McpServerRecordExtended) => {
    setSavingStdioEnv(true);
    setError(null);
    setNotice(null);
    try {
      const envValues: Record<string, string> = {};
      for (const key of preset.envNames) {
        const val = stdioEnvDraft[key];
        if (val && val.length > 0) envValues[key] = val;
      }
      const envNames = [...new Set([...srv.envNames, ...preset.envNames])];
      const updated = await api.patchMcpServer(srv.id, { envNames, envValues });
      applyServerUpdate(updated);
      setStdioEnvDraft({});
      setNotice(`${srv.name}: keys saved write-only to SecretStore.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingStdioEnv(false);
    }
  };

  const visiblePresets = useMemo(() => {
    if (!presets) return [];
    let list = filterPresetsByCategory(presets, category);
    list = filterPresetsByQuery(list, query);
    if (connectedOnly) {
      list = list.filter((p) => {
        const srv = findMatchingServerForPreset(p, servers);
        return Boolean(srv && srv.enabled);
      });
    }
    return list;
  }, [presets, category, query, connectedOnly, servers]);

  const connectedCount = useMemo(() => {
    if (!presets) return 0;
    return presets.filter((p) => Boolean(findMatchingServerForPreset(p, servers))).length;
  }, [presets, servers]);

  return (
    <div className="space-y-5">
      <SettingsPageHeader
        title="Integrations"
        description="Connect external apps via MCP — Notion, Obsidian, Google Calendar, Gmail, Drive, Outlook, Slack, Linear, Figma, Stripe, and more. All tokens live strictly in SecretStore."
      />

      <SettingsToolbar className="flex-wrap gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search apps (Notion, Obsidian, Calendar…)"
            aria-label="Search integrations"
            className="pl-8"
          />
        </div>
        <Button
          variant={connectedOnly ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setConnectedOnly((v) => !v)}
        >
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Added ({connectedCount})</span>
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void loadAll()} disabled={loading}>
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
        {onNavigate ? (
          <Button variant="outline" size="sm" onClick={() => onNavigate("tools")}>
            <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Tool filters</span>
          </Button>
        ) : null}
      </SettingsToolbar>

      {error ? (
        <Alert variant="destructive" className="text-xs">
          {error}
        </Alert>
      ) : null}
      {notice ? (
        <Alert variant="info" className="text-xs">
          {notice}
        </Alert>
      ) : null}

      {presets && presets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter integrations by category">
          {PRESET_CATEGORY_FILTERS.map((filter) => {
            const count = filterPresetsByCategory(presets, filter.id).length;
            if (filter.id !== "all" && count === 0) return null;
            const active = category === filter.id;
            return (
              <button
                key={filter.id}
                type="button"
                aria-pressed={active}
                onClick={() => setCategory(filter.id)}
                className={cn(
                  "cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  active
                    ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--primary)]"
                    : "border-[var(--border-hairline)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                )}
              >
                {filter.label}
                <span className="ml-1 text-[10px] opacity-70">{count}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 py-8 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading integrations…</span>
        </div>
      ) : presets === null ? (
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          Integration catalog is not available on this server yet.
        </Card>
      ) : visiblePresets.length === 0 ? (
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          No integrations match your filter.
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {visiblePresets.map((preset) => {
            const srv = findMatchingServerForPreset(preset, servers);
            const auth = describePresetAuth(preset);
            const health = srv ? healthById[srv.id] : undefined;
            const statusBadge = srv
              ? preset.transport === "http" && preset.authKind !== "none"
                ? deriveOauthHealthBadge(health?.state, Boolean(srv.oauthConnected))
                : { label: srv.enabled ? "Added" : "Disabled", variant: srv.enabled ? ("success" as const) : ("muted" as const) }
              : null;
            const summary = summarizeIntegrationStatus(srv, health);
            const TransportIcon = preset.transport === "http" ? Globe : Terminal;
            const isBusy = busyKey === preset.id || (srv ? busyKey === srv.id : false);

            return (
              <Card key={preset.id} className="flex flex-col justify-between gap-3 p-4">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <IntegrationIcon id={preset.id} name={preset.name} size="md" />
                      <div className="min-w-0">
                        <span className="block truncate text-sm font-medium text-[var(--foreground)]">{preset.name}</span>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <Badge variant={auth.variant}>{auth.label}</Badge>
                          <Badge variant="outline" className="font-mono">
                            <TransportIcon className="h-3 w-3" aria-hidden="true" />
                            <span>{preset.transport}</span>
                          </Badge>
                          {statusBadge ? <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge> : null}
                        </div>
                      </div>
                    </div>
                    {srv ? (
                      <Switch
                        checked={srv.enabled}
                        disabled={isBusy}
                        ariaLabel={`${srv.enabled ? "Disable" : "Enable"} ${preset.name}`}
                        onCheckedChange={(checked) => void handleToggleEnabled(srv, checked)}
                      />
                    ) : null}
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">{preset.description}</p>
                  {srv ? (
                    <p className="text-[11px] text-[var(--subtle-foreground)]">{summary}</p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5">
                  <div className="flex items-center gap-1.5">
                    {srv ? (
                      <>
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() => {
                            setStdioEnvDraft({});
                            setExpandOauthInDialog(false);
                            setActivePreset(preset);
                          }}
                        >
                          <span>Manage</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={testingId === srv.id}
                          onClick={() => void handleTestServer(srv)}
                        >
                          {testingId === srv.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : (
                            <RefreshCw className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>Test</span>
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="default"
                        size="xs"
                        disabled={isBusy}
                        onClick={() => void handleConnectPreset(preset)}
                      >
                        {isBusy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
                        <span>Connect</span>
                      </Button>
                    )}
                  </div>
                  {preset.docsUrl ? (
                    <a
                      href={preset.docsUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    >
                      <span>Docs</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  ) : null}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* ---- App setup & credential management dialog ---- */}
      <Dialog
        open={activePreset !== null}
        onOpenChange={(open) => {
          if (!open) setActivePreset(null);
        }}
      >
        {activePreset ? (
          <DialogContent title={activePreset.name} className="max-w-2xl">
            <div className="flex items-center gap-3">
              <IntegrationIcon id={activePreset.id} name={activePreset.name} size="lg" />
              <DialogDescription className="min-w-0 flex-1">
                {describePresetAuth(activePreset).hint}
              </DialogDescription>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[var(--subtle-foreground)]">
              <span className="truncate font-mono">
                {activePreset.transport === "stdio"
                  ? [activePreset.command, ...activePreset.args].filter(Boolean).join(" ")
                  : activePreset.url}
              </span>
              {activePreset.docsUrl ? (
                <a
                  href={activePreset.docsUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-1 text-[var(--primary)] hover:underline"
                >
                  <span>Official setup guide</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              ) : null}
            </div>

            {activeServer && activePreset.transport === "http" ? (
              <McpServerSecretsPanel
                server={activeServer}
                defaultExpandOauthCredentials={expandOauthInDialog}
                onUpdated={(updated) => {
                  applyServerUpdate(updated);
                  void loadAll();
                }}
                onRefresh={loadAll}
                onError={(msg) => setError(msg)}
              />
            ) : activeServer && activePreset.transport === "stdio" ? (
              <div className="mt-3 space-y-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
                {activePreset.envNames.length === 0 ? (
                  <p className="text-xs text-[var(--muted-foreground)]">
                    No credentials required — click Test below to verify discovery.
                  </p>
                ) : (
                  <div className="space-y-2">
                    <span className="text-xs text-[var(--muted-foreground)]">
                      Required environment keys (write-only, stored strictly in SecretStore)
                    </span>
                    {activePreset.envNames.map((key) => (
                      <div key={key} className="space-y-1">
                        <label className="block font-mono text-[11px] text-[var(--muted-foreground)]">
                          {key}
                        </label>
                        <Input
                          type="password"
                          autoComplete="off"
                          placeholder={
                            activeServer.envNames.includes(key)
                              ? "Enter value to store or replace"
                              : "Enter value (write-only)"
                          }
                          value={stdioEnvDraft[key] ?? ""}
                          onChange={(e) =>
                            setStdioEnvDraft((prev) => ({ ...prev, [key]: e.target.value }))
                          }
                          className="font-mono text-xs"
                        />
                      </div>
                    ))}
                    <div className="flex justify-end gap-2 pt-1">
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={savingStdioEnv}
                        onClick={() => void handleSaveStdioEnv(activePreset, activeServer)}
                      >
                        {savingStdioEnv ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : null}
                        <span>Save keys</span>
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="mt-4 flex justify-end">
                <Button
                  variant="default"
                  size="sm"
                  disabled={busyKey === activePreset.id}
                  onClick={() => void handleConnectPreset(activePreset)}
                >
                  <span>Add integration</span>
                </Button>
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
              {onNavigate ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setActivePreset(null);
                    onNavigate("tools");
                  }}
                >
                  <Wrench className="h-3 w-3" aria-hidden="true" />
                  <span>Configure per-tool filters in Tools</span>
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                {activeServer ? (
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={testingId === activeServer.id}
                    onClick={() => void handleTestServer(activeServer)}
                  >
                    {testingId === activeServer.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>Test connection</span>
                  </Button>
                ) : null}
                <Button variant="ghost" size="xs" onClick={() => setActivePreset(null)}>
                  <span>Close</span>
                </Button>
              </div>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
