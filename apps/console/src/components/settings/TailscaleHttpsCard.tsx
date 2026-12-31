import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, RefreshCw, ShieldAlert, Terminal, Wifi, WifiOff } from "lucide-react";
import { api } from "../../api.js";
import type { TailscaleStatus } from "../../lib/connectionsTypes.js";
import { CopyButton } from "../CopyButton.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import { Input } from "../ui/input.js";
import { SettingsField } from "./SettingsPrimitives.js";

/** Default HTTPS listener port — keeps existing :443 routes (e.g. /pvvault) safe. */
const DEFAULT_HTTPS_PORT = "8443";

function parseHttpsPort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 65535) return null;
  return value;
}

export interface TailscaleHttpsCardProps {
  /** Local Noodlecup server port (from network info) for the manual CLI hint. */
  serverPort?: number;
  /**
   * Reports the active serve URL (only when one exists) so the parent can
   * auto-select it as the pairing base URL for generated QR codes.
   */
  onServeUrlChange: (url: string) => void;
  /** Fired after a successful enable/disable so the parent refreshes network info. */
  onStatusChanged?: () => void;
}

/**
 * 1-click Tailscale HTTPS control card for Settings → Mobile Connect.
 *
 * Replaces the copy-paste `tailscale serve` CLI snippet: honest live status
 * (Not installed / Not signed in / Off / Active), an HTTPS port input that
 * defaults to 8443 so unrelated :443 routes survive, Dialog confirmations
 * matching the server's `confirm: true` contract, and auto-reporting of the
 * active serve URL for pairing QR codes. Zero hex colors, zero native
 * selects, no browser confirm dialogs — primitives only.
 */
export function TailscaleHttpsCard({ serverPort, onServeUrlChange, onStatusChanged }: TailscaleHttpsCardProps) {
  const [status, setStatus] = useState<TailscaleStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [httpsPortInput, setHttpsPortInput] = useState(DEFAULT_HTTPS_PORT);
  const [portError, setPortError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"enable" | "disable" | null>(null);
  const [dialog, setDialog] = useState<"enable" | "disable" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showManual, setShowManual] = useState(false);

  // Stable refs so the mount-only effect never re-fetches on parent re-renders.
  const onServeUrlChangeRef = useRef(onServeUrlChange);
  onServeUrlChangeRef.current = onServeUrlChange;
  const onStatusChangedRef = useRef(onStatusChanged);
  onStatusChangedRef.current = onStatusChanged;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.getTailscaleStatus();
      if (res.ok) {
        setStatus(res.data);
        if (res.data.serveUrl) onServeUrlChangeRef.current(res.data.serveUrl);
      } else {
        setStatus(null);
      }
    } catch (err: unknown) {
      setStatus(null);
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const active = status?.serveUrl ?? null;

  const statusBadge = useMemo(() => {
    if (loading && !status) return { variant: "muted" as const, label: "Checking…" };
    if (loadError) return { variant: "destructive" as const, label: "Status unavailable" };
    if (!status) return { variant: "muted" as const, label: "Unavailable" };
    if (!status.installed) return { variant: "muted" as const, label: "Not installed" };
    if (!status.loggedIn) return { variant: "warning" as const, label: "Not signed in" };
    if (status.serveUrl) return { variant: "success" as const, label: "Active" };
    return { variant: "muted" as const, label: "Off" };
  }, [loading, loadError, status]);

  const openDialog = (which: "enable" | "disable") => {
    if (parseHttpsPort(httpsPortInput) === null) {
      setPortError("Enter a valid HTTPS port between 1 and 65535.");
      return;
    }
    setPortError(null);
    setActionError(null);
    setDialog(which);
  };

  const handleConfirm = async () => {
    if (dialog === null || busy !== null) return;
    const port = parseHttpsPort(httpsPortInput);
    if (port === null) {
      setPortError("Enter a valid HTTPS port between 1 and 65535.");
      setDialog(null);
      return;
    }
    setBusy(dialog === "enable" ? "enable" : "disable");
    setActionError(null);
    try {
      const result =
        dialog === "enable"
          ? await api.enableTailscaleServe(undefined, port)
          : await api.disableTailscaleServe(port);
      if (!result.ok) {
        setActionError(result.error ?? "tailscale serve failed");
        return;
      }
      setDialog(null);
      await load();
      onStatusChangedRef.current?.();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const manualCmd =
    serverPort !== undefined
      ? `tailscale serve --bg --https=${httpsPortInput.trim() || DEFAULT_HTTPS_PORT} http://127.0.0.1:${serverPort}`
      : null;

  return (
    <div className="space-y-3 px-4 py-3.5">
      {loadError ? (
        <Alert variant="destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Tailscale status is unavailable: {loadError}</span>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={statusBadge.variant}>
          {statusBadge.variant === "success" ? (
            <Wifi className="h-3 w-3" aria-hidden="true" />
          ) : statusBadge.variant === "muted" && !loading ? (
            <WifiOff className="h-3 w-3" aria-hidden="true" />
          ) : null}
          <span>{statusBadge.label}</span>
        </Badge>
        {active ? (
          <span className="flex min-w-0 items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--foreground)]">
            <span className="min-w-0 flex-1 truncate">{active}</span>
            <CopyButton text={active} label="Copy Tailscale HTTPS URL" />
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={loading}
          onClick={() => void load()}
          aria-label="Refresh Tailscale status"
        >
          <RefreshCw className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden="true" />
        </Button>
      </div>

      {status?.error ? (
        <Alert variant="warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{status.error}</span>
        </Alert>
      ) : null}

      {status && !status.installed ? (
        <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
          Tailscale is not installed on this machine. Install it from tailscale.com to expose
          Noodlecup over private tailnet HTTPS with automatic certificates.
        </p>
      ) : null}
      {status && status.installed && !status.loggedIn ? (
        <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
          Tailscale is installed but not signed in. Run <code className="rounded bg-[var(--canvas)] px-1 py-0.5 font-mono text-[10px]">tailscale up</code>{" "}
          on the host, then refresh this card.
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-2">
        <SettingsField
          label="HTTPS port"
          htmlFor="nc-mobile-tailscale-https-port"
          hint="8443 keeps existing :443 routes (e.g. /pvvault) untouched."
          className="w-40"
        >
          <Input
            id="nc-mobile-tailscale-https-port"
            value={httpsPortInput}
            onChange={(e) => {
              setHttpsPortInput(e.target.value);
              setPortError(null);
            }}
            inputMode="numeric"
            autoComplete="off"
            disabled={busy !== null}
            aria-label="Tailscale HTTPS port"
            className="w-full font-mono text-xs"
          />
        </SettingsField>
        {active ? (
          <Button
            variant="destructive"
            size="sm"
            disabled={busy !== null}
            onClick={() => openDialog("disable")}
          >
            {busy === "disable" ? "Disabling…" : "Disable Tailscale HTTPS"}
          </Button>
        ) : (
          <Button
            variant="default"
            size="sm"
            disabled={!status?.installed || !status?.loggedIn || busy !== null || loading}
            onClick={() => openDialog("enable")}
          >
            {busy === "enable" ? "Enabling…" : "Enable Tailscale HTTPS"}
          </Button>
        )}
      </div>

      {portError ? (
        <p role="alert" className="text-[11px] text-[var(--destructive-text)]">
          {portError}
        </p>
      ) : null}
      {actionError ? (
        <Alert variant="destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </Alert>
      ) : null}

      <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
        {active
          ? "Pairing QR codes automatically use this HTTPS URL. Disabling removes only the Noodlecup route on this HTTPS port — other tailscale serve routes stay untouched."
          : "Exposes Noodlecup over HTTPS to devices on your private tailnet — never the public internet. The pairing QR automatically uses the resulting URL."}
      </p>

      {manualCmd ? (
        <div className="space-y-1.5">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--muted-foreground)] transition hover:text-[var(--foreground)]"
            onClick={() => setShowManual((prev) => !prev)}
            aria-expanded={showManual}
          >
            <Terminal className="h-3 w-3" aria-hidden="true" />
            {showManual ? "Hide" : "Show"} manual CLI (power users)
          </button>
          {showManual ? (
            <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--foreground)]">
              <code className="min-w-0 flex-1 truncate">{manualCmd}</code>
              <CopyButton text={manualCmd} label="Copy tailscale serve command" />
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Enable confirmation — mirrors the server's explicit confirm:true contract */}
      <Dialog
        open={dialog === "enable"}
        onOpenChange={(open) => {
          if (!open && busy === null) setDialog(null);
        }}
      >
        <DialogContent
          title="Enable Tailscale HTTPS?"
          onClose={() => {
            if (busy === null) setDialog(null);
          }}
        >
          <DialogDescription>
            {`Runs tailscale serve --bg --https=${httpsPortInput.trim() || DEFAULT_HTTPS_PORT} and exposes Noodlecup over HTTPS to devices on your private tailnet. It is never reachable from the public internet.`}
          </DialogDescription>
          <Alert variant="warning" className="mt-3">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {`Anyone signed in to your tailnet will be able to reach this console. Enabling replaces any existing tailscale serve route on HTTPS port ${httpsPortInput.trim() || DEFAULT_HTTPS_PORT}; routes on other ports (e.g. :443) stay untouched.`}
            </span>
          </Alert>
          {actionError ? (
            <Alert variant="destructive" className="mt-3">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{actionError}</span>
            </Alert>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => setDialog(null)}
            >
              Cancel
            </Button>
            <Button variant="default" size="sm" disabled={busy !== null} onClick={() => void handleConfirm()}>
              {busy === "enable" ? "Enabling…" : "Enable HTTPS Serve"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Disable confirmation — scoped to the chosen HTTPS port only */}
      <Dialog
        open={dialog === "disable"}
        onOpenChange={(open) => {
          if (!open && busy === null) setDialog(null);
        }}
      >
        <DialogContent
          title="Disable Tailscale HTTPS?"
          onClose={() => {
            if (busy === null) setDialog(null);
          }}
        >
          <DialogDescription>
            {`Removes only the Noodlecup route on HTTPS port ${httpsPortInput.trim() || DEFAULT_HTTPS_PORT} (tailscale serve --https=${httpsPortInput.trim() || DEFAULT_HTTPS_PORT} off). Other tailscale serve routes — for example /pvvault on :443 — stay untouched.`}
          </DialogDescription>
          {actionError ? (
            <Alert variant="destructive" className="mt-3">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{actionError}</span>
            </Alert>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => setDialog(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              disabled={busy !== null}
              onClick={() => void handleConfirm()}
            >
              {busy === "disable" ? "Disabling…" : "Disable HTTPS Serve"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}