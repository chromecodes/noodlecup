import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, QrCode, RefreshCw, Shield, Smartphone, Trash2 } from "lucide-react";
import { api, type RelayDeviceView, type RelayPairingView, type RelayStatusView } from "../../api.js";
import { formatRelativeSeen } from "../../lib/mobile.js";
import { CopyButton } from "../CopyButton.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import { Input } from "../ui/input.js";
import { PairingQrSvg } from "./MobileConnectSection.js";
import { SettingsEmptyState, SettingsField, SettingsRow } from "./SettingsPrimitives.js";
import { SettingsSwitchRow } from "./SettingsSwitchRow.js";

function relayUrlInputValid(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    if (url.protocol === "wss:") return true;
    if (url.protocol === "ws:") {
      const host = url.hostname.toLowerCase();
      return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
    }
    return false;
  } catch {
    return false;
  }
}

function stateBadge(state: RelayStatusView["state"]): { variant: "success" | "warning" | "muted" | "destructive" | "outline"; label: string } {
  switch (state) {
    case "connected":
      return { variant: "success", label: "Connected (E2EE)" };
    case "connecting":
      return { variant: "outline", label: "Connecting" };
    case "error":
      return { variant: "destructive", label: "Error" };
    case "disabled":
      return { variant: "muted", label: "Disabled" };
    default:
      return { variant: "warning", label: "Disconnected" };
  }
}

/**
 * Desktop Settings → Mobile Connect → E2EE Relay card (Noodlecup Mobile v2
 * Phase 2): outbound-only encrypted relay control — enable/disable, relay
 * URL (wss://, or loopback ws:// for local dev), one-time pairing QR with
 * SAS safety code, and pinned relay devices with two-step revoke. Token
 * classes only; custom primitives only, Dialog confirmations only.
 */
export function RelayConnectCard() {
  const [status, setStatus] = useState<RelayStatusView | null>(null);
  const [devices, setDevices] = useState<RelayDeviceView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [relayUrlInput, setRelayUrlInput] = useState("");
  const [urlDirty, setUrlDirty] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [deviceLabel, setDeviceLabel] = useState("");
  const [busy, setBusy] = useState<"save" | "reset" | "toggle" | "pair" | "revoke" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<RelayPairingView | null>(null);
  const [disableDialogOpen, setDisableDialogOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<RelayDeviceView | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const urlSeededRef = useRef(false);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setLoadError(null);
    try {
      const [nextStatus, nextDevices] = await Promise.all([api.relayStatus(), api.relayDevices()]);
      setStatus(nextStatus);
      setDevices(nextDevices);
      if (!urlSeededRef.current) {
        urlSeededRef.current = true;
        setRelayUrlInput(nextStatus.isCustomRelay ? nextStatus.relayUrl : "");
      }
    } catch (err: unknown) {
      if (!quiet) setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Honest live badge: refresh status a few times per minute while mounted.
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
      void load(true);
    }, 5000);
    return () => window.clearInterval(id);
  }, [load]);

  const badge = status ? stateBadge(status.state) : null;
  const enabled = status?.enabled ?? false;
  const configuredUrl = status?.relayUrl ?? null;
  const isCustomRelay = status?.isCustomRelay ?? false;
  const pairingExpired = pairing ? pairing.expiresAt <= nowMs : false;

  const handleSaveUrl = async () => {
    const trimmed = relayUrlInput.trim();
    if (!relayUrlInputValid(trimmed)) {
      setActionError("Enter a wss:// relay URL (ws:// is allowed only on loopback).");
      return;
    }
    setBusy("save");
    setActionError(null);
    try {
      await api.patchRelayConfig({ relayUrl: trimmed });
      setUrlDirty(false);
      await load(true);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to save relay URL");
    } finally {
      setBusy(null);
    }
  };

  const handleResetUrl = async () => {
    setBusy("reset");
    setActionError(null);
    try {
      await api.patchRelayConfig({ relayUrl: null });
      setRelayUrlInput("");
      setUrlDirty(false);
      await load(true);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to reset relay URL");
    } finally {
      setBusy(null);
    }
  };

  const handleToggle = async (next: boolean) => {
    if (!next) {
      setDisableDialogOpen(true);
      return;
    }
    setBusy("toggle");
    setActionError(null);
    try {
      await api.patchRelayConfig({ enabled: true });
      await load(true);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to enable relay");
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmDisable = async () => {
    setBusy("toggle");
    setActionError(null);
    try {
      await api.patchRelayConfig({ enabled: false });
      setDisableDialogOpen(false);
      await load(true);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to disable relay");
    } finally {
      setBusy(null);
    }
  };

  const handleGeneratePairing = async () => {
    setBusy("pair");
    setActionError(null);
    try {
      const created = await api.createRelayPairing(deviceLabel.trim() || undefined);
      setPairing(created);
      setNowMs(Date.now());
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to generate pairing code");
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setBusy("revoke");
    setActionError(null);
    try {
      await api.revokeRelayDevice(revokeTarget.id);
      setRevokeTarget(null);
      await load(true);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to revoke device");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4 px-4 py-4">
      {loadError ? (
        <Alert variant="destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{loadError}</span>
        </Alert>
      ) : null}
      {actionError ? (
        <Alert variant="destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </Alert>
      ) : null}

      <SettingsSwitchRow
        label="E2EE relay"
        description="Outbound-only encrypted relay for Noodlecup Mobile. The relay sees ciphertext only — keys never leave this host."
        checked={enabled}
        disabled={!status || busy !== null}
        onChange={(next) => void handleToggle(next)}
        note={
          status && status.state === "error" && status.lastError
            ? `Last error: ${status.lastError}`
            : undefined
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        {badge ? (
          <Badge variant={badge.variant}>{loading && !status ? "Checking…" : badge.label}</Badge>
        ) : (
          <Badge variant="muted">Unavailable</Badge>
        )}
        {status ? (
          <span className="text-[11px] text-[var(--muted-foreground)]">
            Room epoch {status.epoch} · {status.activeSessionCount} live session
            {status.activeSessionCount === 1 ? "" : "s"}
          </span>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden="true" />
          Refresh
        </Button>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--muted-foreground)]">
            {isCustomRelay && configuredUrl ? (
              <>
                Custom relay: <span className="font-mono">{configuredUrl}</span>
              </>
            ) : (
              "Using built-in zero-knowledge relay (no setup required)."
            )}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setAdvancedOpen((open) => !open)}
            aria-expanded={advancedOpen}
          >
            {advancedOpen ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Advanced
          </Button>
        </div>
        {advancedOpen ? (
          <div className="space-y-3 rounded-md border border-[var(--border)] bg-[var(--canvas)] p-3">
            <SettingsField
              label="Custom / Self-hosted relay URL"
              htmlFor="nc-relay-url"
              hint="Leave empty to use the built-in relay. wss://… in production; ws://127.0.0.1… only for local dev."
            >
              <Input
                id="nc-relay-url"
                value={relayUrlInput}
                onChange={(e) => {
                  setRelayUrlInput(e.target.value);
                  setUrlDirty(true);
                }}
                placeholder={status?.defaultRelayUrl ?? "wss://relay.example.com/room"}
                className="w-full font-mono text-xs"
              />
            </SettingsField>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={busy !== null || !relayUrlInput.trim() || (!urlDirty && isCustomRelay)}
                onClick={() => void handleSaveUrl()}
              >
                {busy === "save" ? "Saving…" : "Save custom URL"}
              </Button>
              {isCustomRelay ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void handleResetUrl()}
                >
                  {busy === "reset" ? "Resetting…" : "Reset to default"}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <Alert variant="info">
        <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>
          Pair once with the QR code below — Noodlecup Mobile then reconnects automatically with its
          pinned device key until you revoke it here. The pairing secret rides only in the QR
          fragment and expires in 5 minutes.
        </span>
      </Alert>

      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <SettingsField label="Device label (optional)" htmlFor="nc-relay-device-label">
            <Input
              id="nc-relay-device-label"
              value={deviceLabel}
              onChange={(e) => setDeviceLabel(e.target.value)}
              placeholder="e.g. Pixel phone"
              className="w-full text-xs"
            />
          </SettingsField>
          <Button
            variant="default"
            size="sm"
            disabled={busy !== null || !status}
            onClick={() => void handleGeneratePairing()}
          >
            <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
            {busy === "pair" ? "Generating…" : pairing ? "Regenerate Pairing QR" : "Generate Pairing QR"}
          </Button>
        </div>

        {pairing ? (
          <div className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
            <div className={pairingExpired ? "opacity-35 grayscale" : undefined}>
              <PairingQrSvg value={pairing.link} size={204} />
            </div>
            <div className="min-w-0 flex-1 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={pairingExpired ? "destructive" : "success"}>
                  {pairingExpired ? "Expired — regenerate" : "Scan within 5 minutes"}
                </Badge>
              </div>
              <Card className="p-3">
                <div className="mb-1 text-[11px] font-medium tracking-wider text-[var(--subtle-foreground)] uppercase">
                  Safety code (compare with the phone)
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-2xl font-semibold tracking-widest text-[var(--foreground)] tabular-nums">
                    {pairing.sas}
                  </span>
                  <CopyButton text={pairing.sas} label="Copy safety code" showLabel />
                </div>
                {status?.sas ? (
                  <p className="mt-2 text-[11px] text-[var(--muted-foreground)]">
                    Active session SAS: <span className="font-mono">{status.sas}</span>
                  </p>
                ) : null}
              </Card>
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-[var(--subtle-foreground)]">
                  Pairing link (contains the one-time secret)
                </div>
                <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                  <span className="min-w-0 flex-1 truncate">{pairing.link}</span>
                  <CopyButton text={pairing.link} label="Copy pairing link" />
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="space-y-2">
        <div className="text-[11px] font-medium tracking-wider text-[var(--subtle-foreground)] uppercase">
          Paired relay devices
        </div>
        {!loading && devices.length === 0 ? (
          <SettingsEmptyState
            icon={<Smartphone />}
            title="No paired relay devices yet"
            description="Generate a pairing QR code and scan it with Noodlecup Mobile."
          />
        ) : (
          devices.map((device) => {
            const revoked = device.revokedAt != null;
            return (
              <SettingsRow
                key={device.id}
                title={
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <Smartphone className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
                    <span>{device.label || "Relay device"}</span>
                    <Badge variant={revoked ? "muted" : "success"}>
                      {revoked ? "Revoked" : "Active"}
                    </Badge>
                  </span>
                }
                description={
                  <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>Last seen: {formatRelativeSeen(device.lastSeenAt, nowMs)}</span>
                    <span className="font-mono text-[11px]">{device.id.slice(0, 12)}…</span>
                  </span>
                }
                meta={
                  <div className="flex flex-wrap gap-1">
                    {device.scopes.map((scope) => (
                      <Badge key={scope} variant="outline">
                        {scope}
                      </Badge>
                    ))}
                  </div>
                }
                actions={
                  revoked ? null : (
                    <Button variant="destructive" size="sm" onClick={() => setRevokeTarget(device)}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Revoke
                    </Button>
                  )
                }
              />
            );
          })
        )}
      </div>

      <Dialog open={disableDialogOpen} onOpenChange={(open) => !open && setDisableDialogOpen(false)}>
        <DialogContent
          title="Disable the E2EE relay?"
          onClose={() => setDisableDialogOpen(false)}
        >
          <DialogDescription>
            Noodlecup Mobile will lose its encrypted connection to this host until you enable the
            relay again. Paired devices stay pinned — no re-pairing is needed afterwards.
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setDisableDialogOpen(false)} disabled={busy !== null}>
              Cancel
            </Button>
            <Button variant="destructiveSolid" size="sm" onClick={() => void handleConfirmDisable()} disabled={busy !== null}>
              {busy === "toggle" ? "Disabling…" : "Disable Relay"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={revokeTarget !== null} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <DialogContent title="Revoke relay device?" onClose={() => setRevokeTarget(null)}>
          <DialogDescription>
            {revokeTarget
              ? `"${revokeTarget.label || "Relay device"}" will immediately lose its encrypted connection, the room epoch will rotate, and its next handshake will be rejected.`
              : ""}
          </DialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setRevokeTarget(null)} disabled={busy !== null}>
              Cancel
            </Button>
            <Button variant="destructiveSolid" size="sm" onClick={() => void handleConfirmRevoke()} disabled={busy !== null}>
              {busy === "revoke" ? "Revoking…" : "Revoke Device"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
