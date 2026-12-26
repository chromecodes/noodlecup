import { useCallback, useEffect, useState } from "react";
import {
  Cable,
  CheckCircle2,
  Download,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  Wifi,
  WifiOff,
  XCircle,
} from "lucide-react";
import { api } from "../../api.js";
import { normalizeArrayResponse } from "../../lib/connectionsNormalize.js";
import type { SshConfigAlias, SshHostRecord, SshTestResult, TailscaleStatus } from "../../lib/connectionsTypes.js";
import { cn } from "../../lib/cn.js";
import { MeshCard } from "./MeshCard.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import { Input } from "../ui/input.js";

/** `user@hostname:port` display (port omitted when the SSH default 22). */
function sshTarget(host: Pick<SshHostRecord, "user" | "hostname" | "port">): string {
  const userPart = host.user ? `${host.user}@` : "";
  const portPart = host.port && host.port !== 22 ? `:${host.port}` : "";
  return `${userPart}${host.hostname}${portPart}`;
}

interface SshFormState {
  label: string;
  alias: string;
  hostname: string;
  user: string;
  port: string;
  remoteRuntimeDir: string;
}

const EMPTY_FORM: SshFormState = { label: "", alias: "", hostname: "", user: "", port: "22", remoteRuntimeDir: "" };

/**
 * Settings → Connections: SSH host registry + opt-in Tailscale serve
 * (Phase T4–T7 blueprint §4.1).
 *
 * Honesty rules: no private key input exists anywhere (the identity note says
 * so explicitly); `Test` shows real latency or a real error; Tailscale badges
 * mirror the server's honest `installed`/`loggedIn`/`error` fields; enabling
 * `tailscale serve` requires an explicit confirmation that states the private
 * tailnet exposure. Missing Track A endpoints degrade to calm notices.
 */
export function ConnectionsSection() {
  // ---- SSH hosts ----
  const [hosts, setHosts] = useState<SshHostRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, SshTestResult>>({});
  const [testingId, setTestingId] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<SshFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // ---- ~/.ssh/config import dialog ----
  const [importOpen, setImportOpen] = useState(false);
  const [aliases, setAliases] = useState<SshConfigAlias[] | null>(null);
  const [aliasesLoading, setAliasesLoading] = useState(false);
  const [selectedAliases, setSelectedAliases] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);

  // ---- Tailscale ----
  const [tsStatus, setTsStatus] = useState<TailscaleStatus | null>(null);
  const [tsLoading, setTsLoading] = useState(true);
  const [tsError, setTsError] = useState<string | null>(null);
  const [serveDialogOpen, setServeDialogOpen] = useState(false);
  const [servePort, setServePort] = useState("");
  const [serveBusy, setServeBusy] = useState(false);
  const [serveError, setServeError] = useState<string | null>(null);

  const loadHosts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listSshHosts();
      setHosts(res.ok ? normalizeArrayResponse<SshHostRecord>(res.data) : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setHosts(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadTailscale = useCallback(async () => {
    setTsLoading(true);
    setTsError(null);
    try {
      const res = await api.getTailscaleStatus();
      setTsStatus(res.ok ? res.data : null);
    } catch (e) {
      setTsError(e instanceof Error ? e.message : String(e));
      setTsStatus(null);
    } finally {
      setTsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHosts();
    void loadTailscale();
  }, [loadHosts, loadTailscale]);

  const openImportDialog = async () => {
    setImportOpen(true);
    setAliasesLoading(true);
    setSelectedAliases(new Set());
    try {
      const res = await api.listSshConfigAliases();
      setAliases(res.ok ? normalizeArrayResponse<SshConfigAlias>(res.data) : null);
    } catch (e) {
      setAliases(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAliasesLoading(false);
    }
  };

  const startAdd = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
    setFormError(null);
    setAdding(true);
  };

  const startEdit = (host: SshHostRecord) => {
    setForm({
      label: host.label,
      alias: host.alias ?? "",
      hostname: host.hostname,
      user: host.user ?? "",
      port: String(host.port || 22),
      remoteRuntimeDir: host.remoteRuntimeDir ?? "",
    });
    setEditingId(host.id);
    setFormError(null);
    setAdding(true);
  };

  const handleSave = async () => {
    setFormError(null);
    const label = form.label.trim();
    const hostname = form.hostname.trim();
    if (!label || !hostname) {
      setFormError("Label and hostname are required.");
      return;
    }
    const port = Number(form.port || "22");
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setFormError("Port must be an integer between 1 and 65535.");
      return;
    }
    const body = {
      label,
      alias: form.alias.trim() || null,
      hostname,
      user: form.user.trim() || null,
      port,
      remoteRuntimeDir: form.remoteRuntimeDir.trim() || null,
    };
    setSaving(true);
    try {
      if (editingId) {
        const updated = await api.patchSshHost(editingId, body);
        setHosts((prev) => (prev ? prev.map((h) => (h.id === updated.id ? updated : h)) : prev));
      } else {
        const created = await api.createSshHost(body);
        setHosts((prev) => (prev ? [...prev, created] : [created]));
      }
      setAdding(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (host: SshHostRecord) => {
    setBusyId(host.id);
    setError(null);
    try {
      const updated = await api.patchSshHost(host.id, { enabled: !host.enabled });
      setHosts((prev) => (prev ? prev.map((h) => (h.id === updated.id ? updated : h)) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (host: SshHostRecord) => {
    setBusyId(host.id);
    setError(null);
    try {
      await api.deleteSshHost(host.id);
      setHosts((prev) => (prev ? prev.filter((h) => h.id !== host.id) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async (host: SshHostRecord) => {
    setTestingId(host.id);
    setError(null);
    try {
      const res = await api.testSshHost(host.id);
      setTestResults((prev) => ({ ...prev, [host.id]: res }));
    } catch (e) {
      setTestResults((prev) => ({
        ...prev,
        [host.id]: { ok: false, latencyMs: 0, hostname: null, error: e instanceof Error ? e.message : String(e) },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleImportSelected = async () => {
    if (!aliases || selectedAliases.size === 0) return;
    setImporting(true);
    setError(null);
    try {
      for (const alias of aliases) {
        if (!selectedAliases.has(alias.alias)) continue;
        await api.createSshHost({
          label: alias.alias,
          alias: alias.alias,
          hostname: alias.hostname ?? "",
          user: alias.user,
          port: alias.port ?? 22,
        });
      }
      setImportOpen(false);
      await loadHosts();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  };

  const handleServe = async (enable: boolean) => {
    setServeBusy(true);
    setServeError(null);
    try {
      if (enable) {
        const port = servePort.trim() ? Number(servePort.trim()) : undefined;
        if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
          throw new Error("Serve port must be an integer between 1 and 65535.");
        }
        await api.enableTailscaleServe(port);
      } else {
        await api.disableTailscaleServe();
      }
      setServeDialogOpen(false);
      setServePort("");
      await loadTailscale();
    } catch (e) {
      setServeError(e instanceof Error ? e.message : String(e));
    } finally {
      setServeBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {error ? (
        <Alert variant="destructive" className="text-xs">
          {error}
        </Alert>
      ) : null}

      {/* ================= SSH Hosts ================= */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">
              <Server className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden="true" />
              SSH Hosts
            </h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Uses your system ~/.ssh/config and ssh-agent; private keys never leave your machine.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => void openImportDialog()}>
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Import from ~/.ssh/config</span>
            </Button>
            <Button variant={adding ? "ghost" : "secondary"} size="sm" onClick={() => (adding ? setAdding(false) : startAdd())}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{adding ? "Cancel" : "Add host"}</span>
            </Button>
          </div>
        </div>

        {adding ? (
          <Card className="space-y-3 p-4">
            <div className="text-sm font-medium text-[var(--foreground)]">
              {editingId ? "Edit SSH host" : "Add SSH host"}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Label</span>
                <Input className="w-full" placeholder="e.g. build-box" value={form.label} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Config alias (optional)</span>
                <Input className="w-full font-mono text-xs" placeholder="Host block name" value={form.alias} onChange={(e) => setForm((f) => ({ ...f, alias: e.target.value }))} />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Hostname</span>
                <Input className="w-full font-mono text-xs" placeholder="10.0.0.5 or build.internal" value={form.hostname} onChange={(e) => setForm((f) => ({ ...f, hostname: e.target.value }))} />
              </label>
              <div className="grid grid-cols-3 gap-2">
                <label className="space-y-1 text-xs">
                  <span className="text-[var(--muted-foreground)]">User</span>
                  <Input className="w-full font-mono text-xs" placeholder="ubuntu" value={form.user} onChange={(e) => setForm((f) => ({ ...f, user: e.target.value }))} />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-[var(--muted-foreground)]">Port</span>
                  <Input className="w-full font-mono text-xs" inputMode="numeric" placeholder="22" value={form.port} onChange={(e) => setForm((f) => ({ ...f, port: e.target.value }))} />
                </label>
                <div className="col-span-1" />
              </div>
            </div>
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--muted-foreground)]">Remote runtime dir (optional)</span>
              <Input className="w-full font-mono text-xs" placeholder="/home/ubuntu/.noodlecup" value={form.remoteRuntimeDir} onChange={(e) => setForm((f) => ({ ...f, remoteRuntimeDir: e.target.value }))} />
            </label>
            <p className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 text-[11px] text-[var(--muted-foreground)]">
              Identity comes from your system ~/.ssh/config and ssh-agent. There is deliberately no
              private key field here — key material never enters Noodlecup.
            </p>
            {formError ? <div className="text-xs text-[var(--destructive-text)]">{formError}</div> : null}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => { setAdding(false); setEditingId(null); }}>Cancel</Button>
              <Button variant="default" size="sm" disabled={saving} onClick={() => void handleSave()}>
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                <span>Save host</span>
              </Button>
            </div>
          </Card>
        ) : null}

        {loading ? (
          <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading SSH hosts…</span>
          </Card>
        ) : hosts === null ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            <p>Not available on this server yet.</p>
            <p className="mt-1">The SSH connection registry ships with a newer Noodlecup server.</p>
          </Card>
        ) : hosts.length === 0 ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            No SSH hosts saved yet. Add one manually or import your ~/.ssh/config aliases.
          </Card>
        ) : (
          <div className="space-y-3">
            {hosts.map((host) => {
              const test = testResults[host.id];
              const isBusy = busyId === host.id;
              const isTesting = testingId === host.id;
              return (
                <Card key={host.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-[var(--foreground)]">{host.label}</span>
                        {host.alias ? <Badge variant="outline" className="font-mono">{host.alias}</Badge> : null}
                        <Badge variant={host.enabled ? "success" : "muted"}>{host.enabled ? "Enabled" : "Disabled"}</Badge>
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-[var(--subtle-foreground)]">
                        {sshTarget(host)}
                      </div>
                      {host.remoteRuntimeDir ? (
                        <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--subtle-foreground)]">
                          runtime: {host.remoteRuntimeDir}
                        </div>
                      ) : null}
                      {host.identityNote ? (
                        <div className="mt-0.5 text-[11px] text-[var(--subtle-foreground)]">{host.identityNote}</div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button variant="secondary" size="sm" disabled={isTesting} onClick={() => void handleTest(host)}>
                        {isTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                        <span>Test</span>
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${host.label}`} onClick={() => startEdit(host)}>
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={host.enabled}
                        aria-label={`${host.enabled ? "Disable" : "Enable"} ${host.label}`}
                        disabled={isBusy}
                        onClick={() => void handleToggle(host)}
                        className={cn(
                          "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50",
                          host.enabled ? "bg-[var(--primary)]" : "bg-[var(--surface-recessed)]",
                        )}
                      >
                        <span
                          className={cn(
                            "inline-block h-3.5 w-3.5 rounded-full bg-[var(--foreground)] transition-transform",
                            host.enabled ? "translate-x-[18px]" : "translate-x-[2px]",
                          )}
                        />
                      </button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={isBusy}
                        aria-label={`Delete ${host.label}`}
                        className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                        onClick={() => void handleDelete(host)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                  {test ? (
                    <div className="mt-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 text-xs">
                      <div className="flex items-center gap-1.5">
                        {test.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-[var(--destructive-text)]" aria-hidden="true" />
                        )}
                        <span className={test.ok ? "text-[var(--foreground)]" : "text-[var(--destructive-text)]"}>
                          {test.ok
                            ? `Connected in ${test.latencyMs}ms${test.hostname ? ` (${test.hostname})` : ""}`
                            : test.error || "Connection failed"}
                        </span>
                      </div>
                    </div>
                  ) : null}
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* ================= Mesh (Headscale) — Phase T9.2 ================= */}
      <MeshCard />

      {/* ================= Tailscale ================= */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">
              <Cable className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden="true" />
              Tailscale
            </h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Honest tailnet status and the opt-in HTTPS MagicDNS proxy for private devices only.
            </p>
          </div>
          <Button variant="secondary" size="sm" disabled={tsLoading} onClick={() => void loadTailscale()}>
            {tsLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>Refresh status</span>
          </Button>
        </div>

        {tsError ? (
          <Alert variant="destructive" className="text-xs">{tsError}</Alert>
        ) : tsLoading ? (
          <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Checking Tailscale…</span>
          </Card>
        ) : tsStatus === null ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            <p>Not available on this server yet.</p>
            <p className="mt-1">Tailscale status ships with a newer Noodlecup server.</p>
          </Card>
        ) : !tsStatus.installed ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            <WifiOff className="mx-auto mb-2 h-5 w-5" aria-hidden="true" />
            <p>
              Tailscale is <span className="text-[var(--foreground)]">not installed</span> on this machine.
            </p>
            <p className="mt-1">Install it from tailscale.com to enable private-network serving.</p>
          </Card>
        ) : (
          <Card className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="success">Installed</Badge>
              <Badge variant={tsStatus.loggedIn ? "success" : "warning"}>
                {tsStatus.loggedIn ? "Logged in" : "Signed out"}
              </Badge>
              {tsStatus.serveUrl ? (
                <Badge variant="accent">
                  <Wifi className="h-3 w-3" aria-hidden="true" />
                  <span className="font-mono">serve: {tsStatus.serveUrl}</span>
                </Badge>
              ) : null}
            </div>

            {tsStatus.error ? (
              <Alert variant="warning" className="text-xs">{tsStatus.error}</Alert>
            ) : null}

            {tsStatus.self ? (
              <div className="text-xs text-[var(--muted-foreground)]">
                <span className="text-[var(--foreground)]">{tsStatus.self.name}</span>
                {tsStatus.self.dnsName ? <span className="ml-2 font-mono text-[11px]">{tsStatus.self.dnsName}</span> : null}
                {tsStatus.self.ips.length > 0 ? (
                  <span className="ml-2 font-mono text-[11px] text-[var(--subtle-foreground)]">{tsStatus.self.ips.join(", ")}</span>
                ) : null}
              </div>
            ) : (
              <div className="text-xs text-[var(--muted-foreground)]">No self node reported (signed out?).</div>
            )}

            {tsStatus.peers.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
                  Peers ({tsStatus.peers.filter((p) => p.online).length} online)
                </div>
                {tsStatus.peers.map((peer) => (
                  <div key={`${peer.name}-${peer.dnsName ?? ""}`} className="flex items-center gap-2 text-xs">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "inline-block h-2 w-2 shrink-0 rounded-full",
                        peer.online ? "bg-[var(--success)]" : "bg-[var(--subtle-foreground)]",
                      )}
                    />
                    <span className="text-[var(--foreground)]">{peer.name}</span>
                    {peer.dnsName ? <span className="font-mono text-[11px] text-[var(--subtle-foreground)]">{peer.dnsName}</span> : null}
                    {peer.os ? <span className="text-[11px] text-[var(--subtle-foreground)]">{peer.os}</span> : null}
                    <span className={cn("ml-auto text-[11px]", peer.online ? "text-[var(--success)]" : "text-[var(--subtle-foreground)]")}>
                      {peer.online ? "online" : "offline"}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-[var(--subtle-foreground)]">No peers on this tailnet account.</div>
            )}

            <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-3">
              {tsStatus.serveUrl ? (
                <Button variant="destructive" size="sm" disabled={serveBusy} onClick={() => void handleServe(false)}>
                  {serveBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                  <span>Disable tailscale serve</span>
                </Button>
              ) : (
                <Button variant="secondary" size="sm" disabled={!tsStatus.loggedIn || serveBusy} onClick={() => { setServeError(null); setServeDialogOpen(true); }}>
                  <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Enable tailscale serve…</span>
                </Button>
              )}
              <span className="text-[11px] text-[var(--subtle-foreground)]">
                Serving exposes Noodlecup over HTTPS to devices on your private tailnet — never the public internet.
              </span>
            </div>
          </Card>
        )}
      </section>

      {/* ================= Import dialog ================= */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent title="Import from ~/.ssh/config">
          <DialogDescription className="mb-3">
            Only <span className="text-[var(--foreground)]">Host</span> block names, hostnames, users, and
            ports are read — private key material is never touched.
          </DialogDescription>
          {aliasesLoading ? (
            <div className="flex items-center gap-2 p-4 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Parsing ~/.ssh/config…</span>
            </div>
          ) : aliases === null ? (
            <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
              Not available on this server yet — the ~/.ssh/config parser ships with a newer Noodlecup server.
            </Card>
          ) : aliases.length === 0 ? (
            <Card className="p-4 text-center text-xs text-[var(--subtle-foreground)]">
              No <span className="font-mono">Host</span> blocks found in ~/.ssh/config.
            </Card>
          ) : (
            <div className="space-y-2">
              {aliases.map((alias) => (
                <label
                  key={alias.alias}
                  className="flex cursor-pointer items-center gap-2.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2 text-xs transition hover:bg-[var(--state-hover)]"
                >
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-[var(--primary)]"
                    checked={selectedAliases.has(alias.alias)}
                    onChange={(e) =>
                      setSelectedAliases((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(alias.alias);
                        else next.delete(alias.alias);
                        return next;
                      })
                    }
                  />
                  <span className="font-mono text-[var(--foreground)]">{alias.alias}</span>
                  <span className="ml-auto truncate font-mono text-[11px] text-[var(--subtle-foreground)]">
                    {[alias.user, alias.hostname].filter(Boolean).join("@")}
                    {alias.port ? `:${alias.port}` : ""}
                  </span>
                </label>
              ))}
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="ghost" size="sm" onClick={() => setImportOpen(false)}>Cancel</Button>
                <Button
                  variant="default"
                  size="sm"
                  disabled={importing || selectedAliases.size === 0}
                  onClick={() => void handleImportSelected()}
                >
                  {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                  <span>Import selected ({selectedAliases.size})</span>
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ================= Serve confirmation dialog ================= */}
      <Dialog open={serveDialogOpen} onOpenChange={setServeDialogOpen}>
        <DialogContent title="Enable tailscale serve?">
          <DialogDescription className="mb-3">
            This runs <span className="font-mono text-[var(--foreground)]">tailscale serve</span> and exposes
            Noodlecup over <span className="text-[var(--foreground)]">HTTPS to devices on your private tailnet</span>.
            It is never reachable from the public internet.
          </DialogDescription>
          <Alert variant="warning" className="mb-3 text-xs">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Anyone (or anything) signed in to your tailnet will be able to reach this console. Only enable
              this on networks and tailnets you control.
            </span>
          </Alert>
          <label className="mb-3 block space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Port to serve (optional — defaults to the console port)</span>
            <Input className="w-full font-mono text-xs" inputMode="numeric" placeholder="e.g. 4317" value={servePort} onChange={(e) => setServePort(e.target.value)} />
          </label>
          {serveError ? <div className="mb-3 text-xs text-[var(--destructive-text)]">{serveError}</div> : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setServeDialogOpen(false)}>Cancel</Button>
            <Button variant="default" size="sm" disabled={serveBusy} onClick={() => void handleServe(true)}>
              {serveBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              <span>Enable serve</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
