import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Download,
  Eye,
  FileCode2,
  Loader2,
  PackageOpen,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Store,
  Trash2,
  Wand2,
} from "lucide-react";
import { api } from "../../api.js";
import type {
  InstalledPluginRecord,
  PluginMarketplaceEntry,
  PluginMarketplaceRecord,
  PluginSkillResult,
} from "../../lib/phaseT9Types.js";
import {
  permissionChips,
  requiresApproval,
  trustLevelMeta,
} from "../../lib/pluginTrust.js";
import { cn } from "../../lib/cn.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import { Input } from "../ui/input.js";
import { SettingsToolbar } from "./SettingsPrimitives.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";
import { MarkdownRenderer } from "../markdown/MarkdownRenderer.js";

const MARKETPLACE_SOURCE_OPTIONS = [
  { value: "local", label: "Local directory path" },
  { value: "git", label: "Git repository URL" },
  { value: "index", label: "HTTPS JSON index URL" },
] as const;

/** Guided authoring prompt inserted into the chat composer. */
const SCAFFOLD_PROMPT = [
  "Scaffold a new Noodlecup plugin for me.",
  "",
  "Please ask me for: the plugin name, a one-line description, and the trust level",
  "(prefer `declarative` — manifests, skills, and UI metadata with zero host code;",
  "only choose `code` when the plugin genuinely must run logic).",
  "",
  "Then generate the plugin folder with a valid manifest (Zod-validated against",
  "`@noodlecup/plugin-sdk`), the declared permissions from the explicit allowlist",
  "(`ui:module`, `ui:panel`, `mcp:register`, `skill:provide`, `api:routes`,",
  "`fs:project`), and a `SKILL.md` playbook. Do NOT auto-enable anything — I will",
  "review it in Settings → Plugins and approve explicitly.",
].join("\n");

type PluginsTab = "installed" | "marketplace";

/**
 * Settings → Plugins (Phase T9.4): installed plugin registry with honest
 * trust levels & permission chips, an explicit approval gate for `code`
 * plugins, a SKILL.md viewer, uninstall confirmation, and a Marketplace tab
 * that stages (never auto-runs) installs from local paths, Git URLs, or JSON
 * index URLs. A missing endpoint degrades to a calm notice.
 */
export function PluginsSection({ insertComposerText }: { insertComposerText?: (text: string) => void } = {}) {
  const [tab, setTab] = useState<PluginsTab>("installed");
  const [error, setError] = useState<string | null>(null);

  // ---- Installed ----
  const [plugins, setPlugins] = useState<InstalledPluginRecord[] | null>(null);
  const [pluginsLoading, setPluginsLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [approveTarget, setApproveTarget] = useState<InstalledPluginRecord | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<InstalledPluginRecord | null>(null);
  const [skillView, setSkillView] = useState<{ plugin: InstalledPluginRecord; skill: PluginSkillResult | null; loading: boolean } | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);

  // ---- Marketplace ----
  const [marketplaces, setMarketplaces] = useState<PluginMarketplaceRecord[] | null>(null);
  const [marketplacesLoading, setMarketplacesLoading] = useState(true);
  const [entriesByMarketplace, setEntriesByMarketplace] = useState<Record<string, PluginMarketplaceEntry[]>>({});
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [entrySearch, setEntrySearch] = useState("");
  const [mpAdding, setMpAdding] = useState(false);
  const [mpForm, setMpForm] = useState({ name: "", sourceType: "local" as "local" | "git" | "index", sourceRef: "" });
  const [mpFormError, setMpFormError] = useState<string | null>(null);
  const [mpSaving, setMpSaving] = useState(false);

  const loadPlugins = useCallback(async () => {
    setPluginsLoading(true);
    try {
      const res = await api.listPlugins();
      setPlugins(res.ok ? res.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPlugins(null);
    } finally {
      setPluginsLoading(false);
    }
  }, []);

  const loadMarketplaces = useCallback(async () => {
    setMarketplacesLoading(true);
    try {
      const res = await api.listPluginMarketplaces();
      setMarketplaces(res.ok ? res.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setMarketplaces(null);
    } finally {
      setMarketplacesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlugins();
    void loadMarketplaces();
  }, [loadPlugins, loadMarketplaces]);

  // ---- Installed handlers ----
  const handleToggleEnabled = async (plugin: InstalledPluginRecord) => {
    setBusyId(plugin.id);
    setError(null);
    try {
      const updated = plugin.enabled
        ? await api.disablePlugin(plugin.id)
        : await api.enablePlugin(plugin.id);
      setPlugins((prev) => (prev ? prev.map((p) => (p.id === updated.id ? updated : p)) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleApprove = async (plugin: InstalledPluginRecord) => {
    setBusyId(plugin.id);
    setError(null);
    try {
      await api.approvePlugin(plugin.id);
      // Approval alone does not enable — the user still flips the switch,
      // EXCEPT this flow is explicitly "Approve & Enable".
      const enabled = await api.enablePlugin(plugin.id);
      setPlugins((prev) => (prev ? prev.map((p) => (p.id === enabled.id ? enabled : p)) : prev));
      setApproveTarget(null);
      setActionNote(`"${plugin.name}" approved and enabled. Code plugins are audit-logged on every activation.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleUninstall = async (plugin: InstalledPluginRecord) => {
    setBusyId(plugin.id);
    setError(null);
    try {
      await api.uninstallPlugin(plugin.id);
      setPlugins((prev) => (prev ? prev.filter((p) => p.id !== plugin.id) : prev));
      setUninstallTarget(null);
      setActionNote(`"${plugin.name}" uninstalled.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const openSkillViewer = async (plugin: InstalledPluginRecord) => {
    setSkillView({ plugin, skill: null, loading: true });
    try {
      const res = await api.getPluginSkill(plugin.id);
      setSkillView({ plugin, skill: res.ok ? res.data : null, loading: false });
    } catch (e) {
      setSkillView({ plugin, skill: null, loading: false });
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // ---- Marketplace handlers ----
  const handleAddMarketplace = async () => {
    setMpFormError(null);
    const name = mpForm.name.trim();
    const sourceRef = mpForm.sourceRef.trim();
    if (!name || !sourceRef) {
      setMpFormError("Name and source are required.");
      return;
    }
    if (mpForm.sourceType === "index" && !/^https:\/\//.test(sourceRef)) {
      setMpFormError("JSON index sources must be an https:// URL.");
      return;
    }
    setMpSaving(true);
    try {
      const created = await api.addPluginMarketplace({ name, sourceType: mpForm.sourceType, sourceRef });
      setMarketplaces((prev) => (prev ? [...prev, created] : [created]));
      setMpAdding(false);
      setMpForm({ name: "", sourceType: "local", sourceRef: "" });
    } catch (e) {
      setMpFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setMpSaving(false);
    }
  };

  const handleDeleteMarketplace = async (marketplace: PluginMarketplaceRecord) => {
    setBusyId(marketplace.id);
    setError(null);
    try {
      await api.deletePluginMarketplace(marketplace.id);
      setMarketplaces((prev) => (prev ? prev.filter((m) => m.id !== marketplace.id) : prev));
      setEntriesByMarketplace((prev) => {
        const next = { ...prev };
        delete next[marketplace.id];
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleSync = async (marketplace: PluginMarketplaceRecord) => {
    setSyncingId(marketplace.id);
    setError(null);
    try {
      const res = await api.syncPluginMarketplace(marketplace.id);
      setEntriesByMarketplace((prev) => ({ ...prev, [marketplace.id]: Array.isArray(res) ? res : [] }));
      await loadMarketplaces();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncingId(null);
    }
  };

  const handleStageInstall = async (entry: PluginMarketplaceEntry) => {
    setBusyId(entry.id);
    setError(null);
    try {
      await api.installPlugin({ sourceType: entry.sourceType, sourceRef: entry.sourceRef, name: entry.name });
      setActionNote(
        `"${entry.name}" staged. ${entry.trustLevel === "code" ? "Code plugins stay blocked until you approve them in the Installed tab." : "Declarative plugins activate on next load."}`,
      );
      await loadPlugins();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const allEntries = useMemo(() => {
    const list = Object.values(entriesByMarketplace).flat();
    const q = entrySearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (entry) =>
        entry.name.toLowerCase().includes(q) ||
        (entry.description ?? "").toLowerCase().includes(q),
    );
  }, [entriesByMarketplace, entrySearch]);

  return (
    <div className="space-y-4">
      {/* Header: tabs + scaffold action */}
      <SettingsToolbar className="justify-between">
        <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-recessed)] p-0.5">
          {(["installed", "marketplace"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              onClick={() => setTab(t)}
              className={cn(
                "cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium capitalize transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                tab === t
                  ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-xs"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {insertComposerText ? (
            <Button
              variant="secondary"
              size="sm"
              title="Insert a guided plugin-authoring prompt into the chat composer"
              onClick={() => insertComposerText(SCAFFOLD_PROMPT)}
            >
              <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Scaffold new plugin</span>
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh plugins"
            onClick={() => { void loadPlugins(); void loadMarketplaces(); }}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      </SettingsToolbar>

      {error ? (
        <Alert variant="destructive" className="text-xs">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </Alert>
      ) : null}
      {actionNote ? (
        <Alert variant="info" className="text-xs">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="flex-1">{actionNote}</span>
          <button
            type="button"
            aria-label="Dismiss note"
            onClick={() => setActionNote(null)}
            className="shrink-0 cursor-pointer rounded p-0.5 hover:bg-[var(--state-hover)]"
          >
            ×
          </button>
        </Alert>
      ) : null}

      {/* ================= Installed tab ================= */}
      {tab === "installed" ? (
        pluginsLoading ? (
          <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading installed plugins…</span>
          </Card>
        ) : plugins === null ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            <PackageOpen className="mx-auto mb-2 h-5 w-5" aria-hidden="true" />
            <p>Not available on this server yet.</p>
            <p className="mt-1">The plugin runtime ships with a newer Noodlecup server.</p>
          </Card>
        ) : plugins.length === 0 ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            No plugins installed yet. Browse the Marketplace tab or scaffold your own.
          </Card>
        ) : (
          <div className="space-y-3">
            {plugins.map((plugin) => {
              const trust = trustLevelMeta(plugin.trustLevel);
              const blocked = requiresApproval(plugin);
              const isBusy = busyId === plugin.id;
              return (
                <Card key={plugin.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <FileCode2 className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                        <span className="text-sm font-medium text-[var(--foreground)]">{plugin.name}</span>
                        <Badge variant="outline" className="font-mono">v{plugin.version}</Badge>
                        <Badge variant={trust.tone} title={trust.description}>{trust.label}</Badge>
                        <Badge variant="muted">{plugin.sourceType}</Badge>
                        {blocked ? <Badge variant="destructive">approval required</Badge> : null}
                        {plugin.enabled && !blocked ? <Badge variant="success">enabled</Badge> : null}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {permissionChips(plugin.permissions).map((chip) => (
                          <Badge key={chip.permission} variant={chip.tone} title={chip.description}>
                            {chip.label}
                          </Badge>
                        ))}
                        {plugin.permissions.length === 0 ? (
                          <span className="text-[11px] text-[var(--subtle-foreground)]">No permissions declared.</span>
                        ) : null}
                      </div>
                      <div className="mt-1 truncate font-mono text-[10.5px] text-[var(--subtle-foreground)]" title={plugin.sourceRef}>
                        {plugin.sourceRef}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button variant="ghost" size="sm" onClick={() => void openSkillViewer(plugin)} title="View SKILL.md">
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>SKILL.md</span>
                      </Button>
                      {blocked ? (
                        <Button variant="destructive" size="sm" disabled={isBusy} onClick={() => setApproveTarget(plugin)}>
                          <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Approve &amp; Enable…</span>
                        </Button>
                      ) : (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={plugin.enabled}
                          aria-label={`${plugin.enabled ? "Disable" : "Enable"} ${plugin.name}`}
                          disabled={isBusy}
                          onClick={() => void handleToggleEnabled(plugin)}
                          className={cn(
                            "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50",
                            plugin.enabled ? "bg-[var(--primary)]" : "bg-[var(--surface-recessed)]",
                          )}
                        >
                          <span
                            className={cn(
                              "inline-block h-3.5 w-3.5 rounded-full bg-[var(--foreground)] transition-transform",
                              plugin.enabled ? "translate-x-[18px]" : "translate-x-[2px]",
                            )}
                          />
                        </button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={isBusy}
                        aria-label={`Uninstall ${plugin.name}`}
                        className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                        onClick={() => setUninstallTarget(plugin)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )
      ) : null}

      {/* ================= Marketplace tab ================= */}
      {tab === "marketplace" ? (
        <div className="space-y-4">
          <SettingsToolbar className="justify-between">
            <p className="min-w-0 flex-1 text-xs text-[var(--muted-foreground)]">
              Sources are synced read-only; installing always stages first — code never auto-runs.
            </p>
            <Button variant={mpAdding ? "ghost" : "secondary"} size="sm" onClick={() => setMpAdding((v) => !v)}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{mpAdding ? "Cancel" : "Add source"}</span>
            </Button>
          </SettingsToolbar>

          {mpAdding ? (
            <Card className="space-y-3 p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="text-[var(--muted-foreground)]">Name</span>
                  <Input className="w-full" placeholder="e.g. noodlecup-community" value={mpForm.name} onChange={(e) => setMpForm((f) => ({ ...f, name: e.target.value }))} />
                </label>
                <div className="space-y-1 text-xs">
                  <span className="block text-[var(--muted-foreground)]">Source type</span>
                  <Select
                    value={mpForm.sourceType}
                    onValueChange={(v) =>
                      setMpForm((f) => ({
                        ...f,
                        sourceType: v === "git" || v === "index" ? v : "local",
                      }))
                    }
                    items={toSelectItems(MARKETPLACE_SOURCE_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                  >
                    <SelectTrigger aria-label="Marketplace source type" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MARKETPLACE_SOURCE_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <label className="block space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">
                  {mpForm.sourceType === "local"
                    ? "Local directory path"
                    : mpForm.sourceType === "git"
                      ? "Git repository URL (shallow-cloned, never executed)"
                      : "HTTPS JSON index URL"}
                </span>
                <Input
                  className="w-full font-mono text-xs"
                  placeholder={
                    mpForm.sourceType === "local"
                      ? "/home/me/plugins-index"
                      : mpForm.sourceType === "git"
                        ? "https://github.com/org/plugins-index.git"
                        : "https://example.com/plugins.json"
                  }
                  value={mpForm.sourceRef}
                  onChange={(e) => setMpForm((f) => ({ ...f, sourceRef: e.target.value }))}
                />
              </label>
              {mpFormError ? <div className="text-xs text-[var(--destructive-text)]">{mpFormError}</div> : null}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setMpAdding(false)}>Cancel</Button>
                <Button variant="default" size="sm" disabled={mpSaving} onClick={() => void handleAddMarketplace()}>
                  {mpSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                  <span>Add source</span>
                </Button>
              </div>
            </Card>
          ) : null}

          {marketplacesLoading ? (
            <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Loading marketplace sources…</span>
            </Card>
          ) : marketplaces === null ? (
            <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
              <Store className="mx-auto mb-2 h-5 w-5" aria-hidden="true" />
              <p>Not available on this server yet.</p>
              <p className="mt-1">The plugin marketplace ships with a newer Noodlecup server.</p>
            </Card>
          ) : marketplaces.length === 0 ? (
            <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
              No marketplace sources yet. Add a local path, a Git URL, or an HTTPS JSON index.
            </Card>
          ) : (
            <div className="space-y-3">
              {marketplaces.map((marketplace) => (
                <Card key={marketplace.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Store className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                        <span className="text-sm font-medium text-[var(--foreground)]">{marketplace.name}</span>
                        <Badge variant="outline">{marketplace.sourceType}</Badge>
                        {marketplace.lastSyncedAt ? (
                          <span className="text-[11px] text-[var(--subtle-foreground)]">
                            synced {new Date(marketplace.lastSyncedAt).toLocaleString()}
                          </span>
                        ) : (
                          <span className="text-[11px] text-[var(--subtle-foreground)]">never synced</span>
                        )}
                      </div>
                      <div className="mt-1 truncate font-mono text-[10.5px] text-[var(--subtle-foreground)]" title={marketplace.sourceRef}>
                        {marketplace.sourceRef}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={syncingId === marketplace.id}
                        onClick={() => void handleSync(marketplace)}
                      >
                        {syncingId === marketplace.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>Sync</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={busyId === marketplace.id}
                        aria-label={`Remove ${marketplace.name}`}
                        className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                        onClick={() => void handleDeleteMarketplace(marketplace)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </Card>
              ))}

              {/* Staged entries (from the last sync) with search + stage install */}
              {allEntries.length > 0 || entrySearch.trim() ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <Input
                      value={entrySearch}
                      onChange={(e) => setEntrySearch(e.target.value)}
                      placeholder="Search synced entries…"
                      aria-label="Search marketplace entries"
                      className="h-7 max-w-xs px-2 text-xs"
                    />
                    <span className="text-[11px] text-[var(--subtle-foreground)]">
                      {allEntries.length} entr{allEntries.length === 1 ? "y" : "ies"}
                    </span>
                  </div>
                  {allEntries.length === 0 ? (
                    <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
                      No entries match “{entrySearch.trim()}”.
                    </Card>
                  ) : (
                    allEntries.map((entry) => {
                      const trust = trustLevelMeta(entry.trustLevel);
                      return (
                        <Card key={entry.id} className="flex flex-wrap items-center gap-2 p-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-medium text-[var(--foreground)]">{entry.name}</span>
                              {entry.version ? <Badge variant="outline" className="font-mono">v{entry.version}</Badge> : null}
                              <Badge variant={trust.tone} title={trust.description}>{trust.label}</Badge>
                              {entry.installed ? <Badge variant="success">installed</Badge> : null}
                            </div>
                            {entry.description ? (
                              <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--muted-foreground)]">{entry.description}</p>
                            ) : null}
                            {entry.permissions.length > 0 ? (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {permissionChips(entry.permissions).map((chip) => (
                                  <Badge key={chip.permission} variant={chip.tone} title={chip.description}>
                                    {chip.label}
                                  </Badge>
                                ))}
                              </div>
                            ) : null}
                          </div>
                          <Button
                            variant={entry.installed ? "ghost" : "secondary"}
                            size="sm"
                            disabled={entry.installed || busyId === entry.id}
                            onClick={() => void handleStageInstall(entry)}
                            title={entry.installed ? "Already installed" : "Stage install (never auto-runs code)"}
                          >
                            {busyId === entry.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>{entry.installed ? "Installed" : "Stage install"}</span>
                          </Button>
                        </Card>
                      );
                    })
                  )}
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      {/* ================= Approval dialog (code plugins) ================= */}
      <Dialog open={approveTarget !== null} onOpenChange={(open) => { if (!open) setApproveTarget(null); }}>
        <DialogContent title={`Approve "${approveTarget?.name ?? ""}"?`}>
          <DialogDescription className="mb-3">
            This plugin declares <span className="text-[var(--foreground)]">Code (Full Trust)</span> — it
            will run arbitrary code on this machine as soon as it is enabled. Only approve plugins you
            trust and have reviewed.
          </DialogDescription>
          <Alert variant="warning" className="mb-3 text-xs">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Declared permissions:
              {approveTarget && approveTarget.permissions.length > 0 ? (
                <span className="mt-1 block">
                  {approveTarget.permissions.map((p) => (
                    <Badge key={p} variant="warning" className="mr-1 mb-1 font-mono">{p}</Badge>
                  ))}
                </span>
              ) : (
                <span className="ml-1">none declared (review the source first).</span>
              )}
            </span>
          </Alert>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setApproveTarget(null)}>Cancel</Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              disabled={approveTarget === null || busyId !== null}
              onClick={() => { if (approveTarget) void handleApprove(approveTarget); }}
            >
              {busyId !== null ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              <span>Approve &amp; Enable</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ================= Uninstall dialog ================= */}
      <Dialog open={uninstallTarget !== null} onOpenChange={(open) => { if (!open) setUninstallTarget(null); }}>
        <DialogContent title={`Uninstall "${uninstallTarget?.name ?? ""}"?`}>
          <DialogDescription className="mb-3">
            This removes the plugin from disk and disables it immediately. Installed files under its
            install path are deleted; project data is never touched.
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setUninstallTarget(null)}>Cancel</Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              disabled={uninstallTarget === null || busyId !== null}
              onClick={() => { if (uninstallTarget) void handleUninstall(uninstallTarget); }}
            >
              {busyId !== null ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              <span>Uninstall</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ================= SKILL.md viewer ================= */}
      <Dialog open={skillView !== null} onOpenChange={(open) => { if (!open) setSkillView(null); }}>
        <DialogContent title={skillView ? `SKILL.md — ${skillView.plugin.name}` : "SKILL.md"} className="max-w-2xl">
          {skillView?.loading ? (
            <div className="flex items-center gap-2 p-4 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Loading SKILL.md…</span>
            </div>
          ) : skillView?.skill === null || skillView?.skill === undefined ? (
            <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
              Not available — this plugin ships no SKILL.md, or the viewer endpoint is not on this server yet.
            </Card>
          ) : (
            <div className="max-h-[60vh] overflow-y-auto rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
              <MarkdownRenderer text={skillView.skill.skillMarkdown} />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}