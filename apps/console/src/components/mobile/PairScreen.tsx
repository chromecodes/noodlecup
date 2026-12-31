import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  CheckCircle2,
  QrCode,
  Smartphone,
} from "lucide-react";
import {
  detectPushPlatform,
  isInsecureRemoteContext,
  isIosNotStandalone,
  parsePairCodeFromHash,
} from "../../lib/mobile.js";
import {
  formatMobileApiError,
  isWebPushSupported,
  mobileApi,
  savePairedDeviceMeta,
  subscribeCurrentDeviceToWebPush,
} from "../../lib/mobileApi.js";
import {
  getNativeServerUrl,
  isCapacitorNative,
  normalizeServerBaseUrl,
  parsePairingInput,
  saveNativeConnection,
} from "../../lib/mobileConnection.js";
import type { ScannedPairingPayloadSuccess } from "../../lib/qrScanner.js";
import { BrandMark } from "../BrandMark.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Input } from "../ui/input.js";
import { QrScannerDialog } from "./QrScannerDialog.js";

function defaultDeviceName(): string {
  if (typeof navigator === "undefined") return "My Phone";
  const platform = detectPushPlatform(navigator.userAgent, navigator.maxTouchPoints);
  if (platform === "ios") return "iPhone";
  if (platform === "android") return "Android Phone";
  if (platform === "desktop") return "Desktop Browser";
  return "My Phone";
}

export interface PairScreenProps {
  onPaired?: () => void;
}

/**
 * Full-viewport `/pair` screen.
 * Captures `#code=` synchronously, immediately scrubs the URL bar via
 * `history.replaceState`, and never triggers `Notification.requestPermission()`
 * automatically after pairing — push opt-in is strictly an explicit button click.
 */
export function PairScreen({ onPaired }: PairScreenProps) {
  const isNative = useMemo(() => isCapacitorNative(), []);
  const [serverUrl, setServerUrl] = useState<string>(() =>
    isCapacitorNative() ? (getNativeServerUrl() ?? "") : "",
  );
  const [qrCode, setQrCode] = useState<string>(() =>
    typeof window === "undefined" ? "" : parsePairCodeFromHash(window.location.hash),
  );
  const [pin, setPin] = useState("");
  const [deviceName, setDeviceName] = useState<string>(() => defaultDeviceName());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [focusPairAfterScan, setFocusPairAfterScan] = useState(false);

  const [pairedDevice, setPairedDevice] = useState<{ deviceId: string; deviceName: string } | null>(
    null,
  );
  const [pushBusy, setPushBusy] = useState(false);
  const [pushStatus, setPushStatus] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);

  const insecure = useMemo(() => {
    if (typeof window === "undefined") return false;
    if (isNative) {
      const normalized = normalizeServerBaseUrl(serverUrl);
      if (!normalized) return false;
      try {
        const parsed = new URL(normalized);
        return isInsecureRemoteContext(parsed.protocol, parsed.hostname);
      } catch {
        return false;
      }
    }
    return isInsecureRemoteContext(window.location.protocol, window.location.hostname);
  }, [isNative, serverUrl]);

  const iosNeedsInstall = useMemo(() => !isNative && isIosNotStandalone(), [isNative]);

  // Immediately scrub `#code=` secret from URL bar and history on mount.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.hash || window.location.pathname !== "/pair") {
      window.history.replaceState(null, "", "/pair");
    }
  }, []);

  // After a successful scan, move keyboard/AT focus to the explicit Pair Device
  // button — the user still reviews the device name and confirms the tap.
  useEffect(() => {
    if (!focusPairAfterScan) return;
    setFocusPairAfterScan(false);
    const frame = window.requestAnimationFrame(() => {
      document.getElementById("nc-pair-submit")?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusPairAfterScan]);

  const handleScanDetected = (payload: ScannedPairingPayloadSuccess) => {
    setScannerOpen(false);
    if (payload.serverBaseUrl) {
      setServerUrl(payload.serverBaseUrl);
    }
    setQrCode(payload.code);
    setPin("");
    setError(null);
    setFocusPairAfterScan(true);
  };

  const handleServerUrlChange = (raw: string) => {
    const parsed = parsePairingInput(raw);
    if (parsed.serverBaseUrl && parsed.code) {
      setServerUrl(parsed.serverBaseUrl);
      setQrCode(parsed.code);
      setPin("");
      setError(null);
      return;
    }
    setServerUrl(raw);
  };

  const handlePinChange = (raw: string) => {
    if (isNative && (raw.includes("://") || raw.includes("#code="))) {
      const parsed = parsePairingInput(raw);
      if (parsed.serverBaseUrl) {
        setServerUrl(parsed.serverBaseUrl);
      }
      if (parsed.code) {
        setQrCode(parsed.code);
        setPin("");
        setError(null);
        return;
      }
      if (parsed.pin) {
        setPin(parsed.pin);
        return;
      }
    }
    setPin(raw.replace(/\D/g, "").slice(0, 6));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = deviceName.trim();
    if (!trimmedName) {
      setError("Enter a name for this device.");
      return;
    }
    let normalizedServerUrl: string | undefined;
    if (isNative) {
      const parsedUrl = normalizeServerBaseUrl(serverUrl);
      if (!parsedUrl) {
        setError(
          "Enter a valid http:// or https:// host server URL (for example https://your-machine.tailnet.ts.net).",
        );
        return;
      }
      normalizedServerUrl = parsedUrl;
    }
    const cleanPin = pin.replace(/\D/g, "");
    if (!qrCode && cleanPin.length !== 6) {
      setError("Enter the 6-digit PIN shown on your desktop.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const result = await mobileApi.pair(
        {
          ...(qrCode ? { code: qrCode } : { pin: cleanPin }),
          deviceName: trimmedName,
        },
        normalizedServerUrl,
      );
      if (isNative && normalizedServerUrl) {
        saveNativeConnection(normalizedServerUrl, result.token);
      }
      savePairedDeviceMeta(result.deviceId, result.deviceName);
      setPairedDevice({ deviceId: result.deviceId, deviceName: result.deviceName });
    } catch (err: unknown) {
      setError(formatMobileApiError(err, "Pairing failed"));
    } finally {
      setSubmitting(false);
    }
  };

  // Explicit user-gesture handler — NEVER called automatically after pair().
  const handleEnablePush = async () => {
    setPushBusy(true);
    setPushError(null);
    setPushStatus(null);
    try {
      await subscribeCurrentDeviceToWebPush();
      setPushStatus("Push notifications enabled on this device.");
    } catch (err: unknown) {
      setPushError(formatMobileApiError(err, "Could not enable push notifications"));
    } finally {
      setPushBusy(false);
    }
  };

  const handleOpenApp = () => {
    if (onPaired) {
      onPaired();
    } else {
      window.location.assign("/");
    }
  };

  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-[var(--canvas)] px-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-[var(--foreground)]">
      <div className="w-full max-w-sm space-y-5 py-8">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--foreground)]">
            <BrandMark className="h-5 w-5" />
          </div>
          <h1 className="text-lg font-semibold tracking-tight">Pair with Noodlecup</h1>
          <p className="text-xs text-[var(--muted-foreground)]">
            Connect this device securely over your private network.
          </p>
        </div>

        {insecure ? (
          <Alert variant="warning">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Connected over plain HTTP. Pairing works on a trusted LAN, but Web Push notifications
              and Secure cookies require HTTPS (for example via Tailscale Serve or a reverse proxy).
            </span>
          </Alert>
        ) : null}

        {pairedDevice ? (
          <Card className="space-y-4 p-5">
            <div className="flex items-start gap-2.5">
              <CheckCircle2
                className="mt-0.5 h-5 w-5 shrink-0 text-[var(--success)]"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">Device paired</h2>
                <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                  Connected as <span className="font-medium text-[var(--foreground)]">{pairedDevice.deviceName}</span>.
                </p>
              </div>
            </div>

            {iosNeedsInstall ? (
              <Alert variant="info">
                <Smartphone className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  On iOS, add Noodlecup to your Home Screen first (tap Share, then Add to Home
                  Screen) and reopen it from there so Safari can receive Web Push notifications.
                </span>
              </Alert>
            ) : null}

            {pushStatus ? (
              <Alert variant="info">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]" aria-hidden="true" />
                <span>{pushStatus}</span>
              </Alert>
            ) : null}

            {pushError ? (
              <Alert variant="destructive">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{pushError}</span>
              </Alert>
            ) : null}

            {isNative ? (
              <Alert variant="info">
                <Bell className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Connected to host. Live alerts work while the app is open; background Android push
                  notifications are planned in a follow-up.
                </span>
              </Alert>
            ) : null}

            <div className="flex flex-col gap-2">
              {!isNative && !insecure && isWebPushSupported() ? (
                <Button
                  variant="secondary"
                  size="lg"
                  className="w-full"
                  disabled={pushBusy || Boolean(pushStatus)}
                  onClick={() => void handleEnablePush()}
                >
                  <Bell className="h-4 w-4" aria-hidden="true" />
                  {pushBusy
                    ? "Enabling…"
                    : pushStatus
                      ? "Push Notifications Enabled"
                      : "Enable Push Notifications"}
                </Button>
              ) : null}

              <Button variant="default" size="lg" className="w-full" onClick={handleOpenApp}>
                Open Noodlecup
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </Card>
        ) : (
          <Card className="p-5">
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              <Button
                type="button"
                variant="secondary"
                size="lg"
                className="w-full"
                onClick={() => setScannerOpen(true)}
              >
                <QrCode className="h-4 w-4" aria-hidden="true" />
                Scan QR Code
              </Button>

              {error ? (
                <Alert variant="destructive">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </Alert>
              ) : null}

              {isNative ? (
                <div className="space-y-1.5">
                  <label
                    htmlFor="nc-pair-server-url"
                    className="block text-xs font-medium text-[var(--foreground)]"
                  >
                    Host Server URL
                  </label>
                  <Input
                    id="nc-pair-server-url"
                    type="url"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="off"
                    value={serverUrl}
                    onChange={(e) => handleServerUrlChange(e.target.value)}
                    placeholder="https://your-machine.tailnet.ts.net"
                    className="h-10 w-full font-mono text-base sm:text-sm"
                  />
                  <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
                    Paste your host origin or full pairing link. On the host machine, set{" "}
                    <code className="rounded bg-[var(--canvas)] px-1 py-0.5 font-mono text-[10px]">
                      NOODLECUP_ALLOWED_ORIGINS=https://localhost,capacitor://localhost
                    </code>{" "}
                    to allow Capacitor requests over Tailscale.
                  </p>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <label
                  htmlFor="nc-pair-device-name"
                  className="block text-xs font-medium text-[var(--foreground)]"
                >
                  Device name
                </label>
                <Input
                  id="nc-pair-device-name"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  maxLength={120}
                  placeholder="My Phone"
                  autoComplete="off"
                  className="h-10 w-full text-base"
                />
              </div>

              {qrCode ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5">
                  <Badge variant="success">
                    <QrCode className="h-3 w-3" aria-hidden="true" />
                    Pairing code detected
                  </Badge>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setQrCode("");
                      setError(null);
                    }}
                  >
                    Use PIN instead
                  </Button>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label
                    htmlFor="nc-pair-pin"
                    className="block text-xs font-medium text-[var(--foreground)]"
                  >
                    6-digit pairing PIN
                  </label>
                  <Input
                    id="nc-pair-pin"
                    inputMode={isNative ? "text" : "numeric"}
                    autoComplete="one-time-code"
                    pattern={isNative ? undefined : "\\d{6}"}
                    maxLength={isNative ? undefined : 6}
                    value={pin}
                    onChange={(e) => handlePinChange(e.target.value)}
                    placeholder="000000"
                    className="h-11 w-full text-center font-mono text-base tracking-widest tabular-nums sm:text-lg"
                  />
                </div>
              )}

              <Button
                id="nc-pair-submit"
                type="submit"
                variant="default"
                size="lg"
                className="w-full"
                disabled={submitting}
              >
                {submitting ? "Pairing…" : "Pair Device"}
              </Button>
            </form>

            <QrScannerDialog
              open={scannerOpen}
              onOpenChange={(next) => {
                if (!next) setScannerOpen(false);
              }}
              allowCodeOnly={!isNative}
              onDetected={handleScanDetected}
            />
          </Card>
        )}
      </div>
    </div>
  );
}
