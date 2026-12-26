import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  KeyRound,
  Loader2,
  Network,
  Play,
  QrCode,
  RefreshCw,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { api } from "../../api.js";
import { normalizeMeshNodes, normalizeMeshStatus } from "../../lib/connectionsNormalize.js";
import type {
  MeshMode,
  MeshNode,
  MeshPreauthKeyResult,
  MeshSettings,
  MeshStatus,
} from "../../lib/phaseT9Types.js";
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
import { CopyButton } from "../CopyButton.js";

const MODE_OPTIONS = [
  { value: "local_only", label: "Local only" },
  { value: "tailscale_saas", label: "Tailscale SaaS" },
  { value: "headscale_self_hosted", label: "Self-hosted Headscale" },
] as const satisfies ReadonlyArray<{ value: MeshMode; label: string }>;

const SUBMODE_OPTIONS = [
  { value: "managed", label: "Managed sidecar (this machine)" },
  { value: "external", label: "External URL (your VPS)" },
] as const;

interface MeshFormState {
  mode: MeshMode;
  submode: "managed" | "external";
  loginServerUrl: string;
  baseDomain: string;
  embeddedDerp: boolean;
  derpPort: string;
  exposeMcp: boolean;
  /** Write-only — cleared immediately after every submit. */
  apiKey: string;
}

const EMPTY_FORM: MeshFormState = {
  mode: "local_only",
  submode: "managed",
  loginServerUrl: "",
  baseDomain: "",
  embeddedDerp: false,
  derpPort: "3478",
  exposeMcp: false,
  apiKey: "",
};

function settingsToForm(settings: MeshSettings | null): MeshFormState {
  if (!settings) return EMPTY_FORM;
  return {
    mode: settings.mode,
    submode: settings.headscaleSubmode,
    loginServerUrl: settings.loginServerUrl ?? "",
    baseDomain: settings.baseDomain ?? "",
    embeddedDerp: settings.embeddedDerpEnabled,
    derpPort: String(settings.derpPort || 3478),
    exposeMcp: settings.exposeMcp,
    apiKey: "", // stored keys are never loaded back into the form
  };
}

/**
 * Settings → Connections: Self-Hosted Mesh (Headscale) card — Phase T9.2.
 *
 * Headscale replaces ONLY the Tailscale coordination plane; the data plane
 * stays peer-to-peer WireGuard E2EE with official Tailscale clients.
 *
 * Honesty rules: `installed`/`running` badges mirror the server's honest
 * status (never fabricated); the Headscale API key is write-only (SecretStore,
 * cleared from state immediately on submit); pre-auth keys are displayed
 * exactly once and never re-fetched; the `/mcp` expose toggle carries an
 * explicit security warning. Missing endpoints degrade to calm notices.
 */
export function MeshCard() {
  const [settings, setSettings] = useState<MeshSettings | null>(null);
  const [status, setStatus] = useState<MeshStatus | null>(null);
  const [nodes, setNodes] = useState<MeshNode[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [sidecarBusy, setSidecarBusy] = useState(false);

  const [form, setForm] = useState<MeshFormState>(EMPTY_FORM);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  // One-time pre-auth key (shown once, never persisted).
  const [preauthKey, setPreauthKey] = useState<MeshPreauthKeyResult | null>(null);
  const [reusable, setReusable] = useState(false);
  const [minting, setMinting] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);

  // Docker Compose VPS starter template modal.
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeTemplate, setComposeTemplate] = useState<string | null>(null);
  const [composeLoading, setComposeLoading] = useState(false);
  const [composeError, setComposeError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, statusRes, nodesRes] = await Promise.all([
        api.getMeshSettings(),
        api.getMeshStatus(),
        api.listMeshNodes(),
      ]);
      const nextSettings = settingsRes.ok ? settingsRes.data : null;
      setSettings(nextSettings);
      setForm((cur) => (dirtyRef.current ? cur : settingsToForm(nextSettings)));
      setStatus(statusRes.ok ? normalizeMeshStatus(statusRes.data) : null);
      setNodes(nodesRes.ok ? normalizeMeshNodes(nodesRes.data) : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateForm = (patch: Partial<MeshFormState>) => {
    setDirty(true);
    setForm((cur) => ({ ...cur, ...patch }));
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const derpPort = Number(form.derpPort || "3478");
      const body = {
        mode: form.mode,
        headscaleSubmode: form.submode,
        loginServerUrl: form.loginServerUrl.trim() || null,
        baseDomain: form.baseDomain.trim() || null,
        embeddedDerpEnabled: form.embeddedDerp,
        derpPort: Number.isInteger(derpPort) && derpPort >= 1 && derpPort <= 65535 ? derpPort : 3478,
        exposeMcp: form.exposeMcp,
        ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
      };
      const saved = await api.putMeshSettings(body);
      setSettings(saved);
      // Write-only key hygiene: clear the input immediately after submit.
      setForm((cur) => ({ ...cur, apiKey: "" }));
      setDirty(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleSidecar = async (action: "start" | "stop") => {
    setSidecarBusy(true);
    setError(null);
    try {
      if (action === "start") await api.startMeshHeadscale();
      else await api.stopMeshHeadscale();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSidecarBusy(false);
    }
  };

  const handleMintKey = async () => {
    setMinting(true);
    setMintError(null);
    try {
      const result = await api.mintMeshPreauthKey({ reusable });
      setPreauthKey(result); // shown once; never stored or re-fetched
    } catch (e) {
      setMintError(e instanceof Error ? e.message : String(e));
    } finally {
      setMinting(false);
    }
  };

  const openComposeTemplate = async () => {
    setComposeOpen(true);
    setComposeLoading(true);
    setComposeError(null);
    setComposeTemplate(null);
    try {
      const res = await api.getMeshComposeTemplate();
      if (!res.ok) {
        setComposeTemplate(null);
      } else {
        const payload = res.data;
        const template =
          typeof payload === "string"
            ? payload
            : payload?.template ?? payload?.yaml ?? null;
        setComposeTemplate(template);
      }
    } catch (e) {
      setComposeError(e instanceof Error ? e.message : String(e));
    } finally {
      setComposeLoading(false);
    }
  };

  const unavailable = !loading && settings === null && status === null;
  const showHeadscale = form.mode === "headscale_self_hosted";

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">
            <Network className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden="true" />
            Mesh (Headscale)
          </h2>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            Self-hosted Tailscale coordination — peer-to-peer WireGuard stays end-to-end encrypted with
            official Tailscale clients.
          </p>
        </div>
        <Button variant="secondary" size="sm" disabled={loading} onClick={() => void load()}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>Refresh</span>
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive" className="text-xs">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </Alert>
      ) : null}

      {loading ? (
        <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Checking mesh status…</span>
        </Card>
      ) : unavailable ? (
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          <p>Not available on this server yet.</p>
          <p className="mt-1">The mesh / Headscale runtime ships with a newer Noodlecup server.</p>
        </Card>
      ) : (
        <Card className="space-y-4 p-4">
          {/* Mode + honest status badges */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-72">
              <Select
                value={form.mode}
                onValueChange={(v) => updateForm({ mode: v === "tailscale_saas" || v === "headscale_self_hosted" ? v : "local_only" })}
                items={toSelectItems(MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
              >
                <SelectTrigger aria-label="Mesh mode" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MODE_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {status ? (
              <>
                <Badge variant={status.installed ? "success" : "muted"}>
                  {status.installed ? "headscale installed" : "headscale not installed"}
                </Badge>
                <Badge variant={status.running ? "success" : "outline"}>
                  {status.running ? "running" : "stopped"}
                </Badge>
                {status.version ? (
                  <Badge variant="outline" className="font-mono">{status.version}</Badge>
                ) : null}
                {status.nodeCount !== null && status.nodeCount !== undefined ? (
                  <Badge variant="accent">{status.nodeCount} node{status.nodeCount === 1 ? "" : "s"}</Badge>
                ) : null}
                {status.tailscaleInstalled === false ? (
                  <Badge variant="warning">tailscale client missing</Badge>
                ) : null}
              </>
            ) : (
              <Badge variant="muted">status unavailable</Badge>
            )}
            {status?.error ? (
              <span className="text-[11px] text-[var(--warning-text)]">{status.error}</span>
            ) : null}
          </div>

          {/* Headscale submode + fields */}
          {showHeadscale ? (
            <div className="space-y-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1 text-xs">
                  <span className="block text-[var(--muted-foreground)]">Deployment</span>
                  <Select
                    value={form.submode}
                    onValueChange={(v) => updateForm({ submode: v === "external" ? "external" : "managed" })}
                    items={toSelectItems(SUBMODE_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                  >
                    <SelectTrigger aria-label="Headscale deployment" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SUBMODE_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <label className="space-y-1 text-xs">
                  <span className="text-[var(--muted-foreground)]">Login server URL</span>
                  <Input
                    className="w-full font-mono text-xs"
                    placeholder="https://headscale.example.com"
                    value={form.loginServerUrl}
                    onChange={(e) => updateForm({ loginServerUrl: e.target.value })}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-[var(--muted-foreground)]">Base domain (optional)</span>
                  <Input
                    className="w-full font-mono text-xs"
                    placeholder="example.com"
                    value={form.baseDomain}
                    onChange={(e) => updateForm({ baseDomain: e.target.value })}
                  />
                </label>
                {form.submode === "external" ? (
                  <label className="space-y-1 text-xs">
                    <span className="text-[var(--muted-foreground)]">
                      Headscale API key (write-only{settings ? " — stored key hidden" : ""})
                    </span>
                    <Input
                      className="w-full font-mono text-xs"
                      type="password"
                      autoComplete="off"
                      placeholder={settings ? "•••••• (stored in SecretStore)" : "hsk_…"}
                      value={form.apiKey}
                      onChange={(e) => updateForm({ apiKey: e.target.value })}
                    />
                  </label>
                ) : (
                  <div className="flex items-end gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={form.embeddedDerp}
                      aria-label="Embedded DERP relay"
                      onClick={() => updateForm({ embeddedDerp: !form.embeddedDerp })}
                      className={cn(
                        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                        form.embeddedDerp ? "bg-[var(--primary)]" : "bg-[var(--surface-recessed)]",
                      )}
                    >
                      <span
                        className={cn(
                          "inline-block h-3.5 w-3.5 rounded-full bg-[var(--foreground)] transition-transform",
                          form.embeddedDerp ? "translate-x-[18px]" : "translate-x-[2px]",
                        )}
                      />
                    </button>
                    <span className="pb-0.5 text-xs text-[var(--muted-foreground)]">Embedded DERP relay</span>
                    {form.embeddedDerp ? (
                      <label className="w-24 space-y-1 text-xs">
                        <span className="block text-[var(--muted-foreground)]">UDP port</span>
                        <Input
                          className="w-full font-mono text-xs"
                          inputMode="numeric"
                          placeholder="3478"
                          value={form.derpPort}
                          onChange={(e) => updateForm({ derpPort: e.target.value })}
                        />
                      </label>
                    ) : null}
                  </div>
                )}
              </div>

              {/* Managed sidecar start/stop */}
              {form.submode === "managed" && status?.installed ? (
                <div className="flex items-center gap-2">
                  {status.running ? (
                    <Button variant="destructive" size="sm" disabled={sidecarBusy} onClick={() => void handleSidecar("stop")}>
                      {sidecarBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Square className="h-3.5 w-3.5" aria-hidden="true" />}
                      <span>Stop sidecar</span>
                    </Button>
                  ) : (
                    <Button variant="secondary" size="sm" disabled={sidecarBusy} onClick={() => void handleSidecar("start")}>
                      {sidecarBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
                      <span>Start sidecar</span>
                    </Button>
                  )}
                  <span className="text-[11px] text-[var(--subtle-foreground)]">
                    Spawns <span className="font-mono">headscale serve</span> as a supervised child process.
                  </span>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => void openComposeTemplate()}>
                  <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Docker Compose template…</span>
                </Button>
                <span className="text-[11px] text-[var(--subtle-foreground)]">
                  Copyable VPS starter config (Headscale is BSD-3-Clause).
                </span>
              </div>
            </div>
          ) : null}

          {/* Opt-in /mcp expose with explicit warning */}
          <div className="space-y-2">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={form.exposeMcp}
                aria-label="Expose /mcp on mesh"
                onClick={() => updateForm({ exposeMcp: !form.exposeMcp })}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  form.exposeMcp ? "bg-[var(--primary)]" : "bg-[var(--surface-recessed)]",
                )}
              >
                <span
                  className={cn(
                    "inline-block h-3.5 w-3.5 rounded-full bg-[var(--foreground)] transition-transform",
                    form.exposeMcp ? "translate-x-[18px]" : "translate-x-[2px]",
                  )}
                />
              </button>
              <span className="text-xs text-[var(--muted-foreground)]">Expose /mcp on Mesh (OAuth 2.0)</span>
            </div>
            {form.exposeMcp ? (
              <Alert variant="warning" className="text-xs">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  This lets any device on your tailnet reach the Noodlecup MCP endpoint. Access is protected
                  by OAuth 2.0 (PKCE) with tokens stored only as SHA-256 hashes — but only enable this on
                  tailnets you control.
                </span>
              </Alert>
            ) : null}
          </div>

          <div className="flex justify-end">
            <Button variant="default" size="sm" disabled={saving || !dirty} onClick={() => void handleSave()}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              <span>Save mesh settings</span>
            </Button>
          </div>

          {/* Pre-auth key minter */}
          <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[var(--foreground)]">Pair a device</span>
              <button
                type="button"
                role="switch"
                aria-checked={reusable}
                aria-label="Reusable pre-auth key"
                onClick={() => setReusable((v) => !v)}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  reusable ? "bg-[var(--primary)]" : "bg-[var(--surface-recessed)]",
                )}
              >
                <span
                  className={cn(
                    "inline-block h-3.5 w-3.5 rounded-full bg-[var(--foreground)] transition-transform",
                    reusable ? "translate-x-[18px]" : "translate-x-[2px]",
                  )}
                />
              </button>
              <span className="text-[11px] text-[var(--muted-foreground)]">{reusable ? "Reusable key" : "Single-use key"}</span>
              <Button variant="secondary" size="sm" disabled={minting} onClick={() => void handleMintKey()}>
                {minting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>Mint pre-auth key</span>
              </Button>
            </div>
            {mintError ? (
              <div className="text-xs text-[var(--destructive-text)]">{mintError}</div>
            ) : null}

            {preauthKey ? (
              <div className="space-y-2.5 rounded-[var(--radius)] border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div>
                      <div className="text-xs font-medium text-[var(--warning-text)]">
                        Pre-auth key — shown exactly once
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <code className="min-w-0 flex-1 truncate rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2 py-1 font-mono text-[11px] text-[var(--foreground)]">
                          {preauthKey.key}
                        </code>
                        <CopyButton text={preauthKey.key} label="Copy pre-auth key" />
                      </div>
                      {preauthKey.expiresAt ? (
                        <div className="mt-1 text-[11px] text-[var(--warning-text)]">
                          Expires {new Date(preauthKey.expiresAt).toLocaleString()}
                          {preauthKey.reusable ? " (reusable)" : " (single use)"}
                        </div>
                      ) : null}
                    </div>
                    <div>
                      <div className="text-[11px] font-medium text-[var(--foreground)]">
                        Run on the device to join:
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <code className="min-w-0 flex-1 truncate rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2 py-1 font-mono text-[11px] text-[var(--foreground)]">
                          {preauthKey.tailscaleUpCommand}
                        </code>
                        <CopyButton text={preauthKey.tailscaleUpCommand} label="Copy tailscale up command" />
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--foreground)]">
                        <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Mobile pairing payload</span>
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <code className="min-w-0 flex-1 truncate rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2 py-1 font-mono text-[11px] text-[var(--foreground)]">
                          {preauthKey.qrPayload}
                        </code>
                        <CopyButton text={preauthKey.qrPayload} label="Copy QR payload" />
                      </div>
                      <p className="mt-1 text-[11px] text-[var(--warning-text)]">
                        Encode this payload as a QR (or paste it into the Tailscale mobile app) to pair a
                        phone. Noodlecup never stores the key — closing this box loses it forever.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Dismiss pre-auth key"
                    onClick={() => setPreauthKey(null)}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--warning-text)] transition hover:bg-[var(--state-hover)]"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* Nodes (MagicDNS list) */}
          <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-3">
            <div className="text-[11px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
              Mesh nodes {nodes !== null ? `(${nodes.filter((n) => n.online).length} online)` : ""}
            </div>
            {nodes === null ? (
              <div className="text-[11px] text-[var(--subtle-foreground)]">Node list not available on this server yet.</div>
            ) : nodes.length === 0 ? (
              <div className="text-[11px] text-[var(--subtle-foreground)]">No nodes paired yet — mint a pre-auth key above.</div>
            ) : (
              nodes.map((node) => (
                <div key={node.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "inline-block h-2 w-2 shrink-0 rounded-full",
                      node.online ? "bg-[var(--success)]" : "bg-[var(--subtle-foreground)]",
                    )}
                  />
                  <span className="text-[var(--foreground)]">{node.name}</span>
                  {node.dnsName ? (
                    <span className="font-mono text-[11px] text-[var(--subtle-foreground)]">{node.dnsName}</span>
                  ) : null}
                  {node.ips.length > 0 ? (
                    <span className="font-mono text-[11px] text-[var(--subtle-foreground)]">{node.ips.join(", ")}</span>
                  ) : null}
                  {node.userLabel ? (
                    <Badge variant="outline">{node.userLabel}</Badge>
                  ) : null}
                  <span className={cn("ml-auto text-[11px]", node.online ? "text-[var(--success)]" : "text-[var(--subtle-foreground)]")}>
                    {node.online ? "online" : node.lastSeenAt ? `seen ${new Date(node.lastSeenAt).toLocaleString()}` : "offline"}
                  </span>
                </div>
              ))
            )}
          </div>
        </Card>
      )}

      {/* Docker Compose template modal */}
      <Dialog open={composeOpen} onOpenChange={setComposeOpen}>
        <DialogContent title="Docker Compose — Headscale on a VPS" className="max-w-2xl">
          <DialogDescription className="mb-3">
            Copyable starter config for a self-hosted Headscale coordination server. Review before running;
            Noodlecup never executes this template for you.
          </DialogDescription>
          {composeLoading ? (
            <div className="flex items-center gap-2 p-4 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Generating template…</span>
            </div>
          ) : composeError ? (
            <Alert variant="destructive" className="text-xs">{composeError}</Alert>
          ) : composeTemplate === null ? (
            <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
              Not available on this server yet — the template generator ships with a newer Noodlecup server.
            </Card>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--subtle-foreground)]">docker-compose.yml</span>
                <div className="flex items-center gap-1.5">
                  <CopyButton text={composeTemplate} label="Copy compose template" showLabel />
                </div>
              </div>
              <pre className="max-h-[50vh] overflow-auto rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3 font-mono text-[11px] text-[var(--readback-foreground)]">
                {composeTemplate}
              </pre>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}