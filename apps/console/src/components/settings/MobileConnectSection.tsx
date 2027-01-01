import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  NetworkInfo,
  NotificationLevel,
  NotificationSettingLevel,
  NotificationSettings,
  PairedDevice,
  PairingTokenCreateResult,
  PatchNotificationSettingsInput,
} from "@noodlecup/domain";
import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  Info,
  Monitor,
  QrCode,
  RefreshCw,
  Shield,
  Smartphone,
  Trash2,
  Unlink,
} from "lucide-react";
import QRCode from "qrcode";
import { ApiError } from "../../api.js";
import {
  formatCountdown,
  formatRelativeSeen,
  isInsecureRemoteContext,
  isIosNotStandalone,
  shouldUseMobileShell,
} from "../../lib/mobile.js";
import {
  clearPairedDeviceMeta,
  formatMobileApiError,
  getCurrentPushSubscription,
  isWebPushSupported,
  mobileApi,
  readPairedDeviceMeta,
  subscribeCurrentDeviceToWebPush,
  unsubscribeCurrentDeviceFromWebPush,
} from "../../lib/mobileApi.js";
import {
  clearNativeConnection,
  getNativeServerUrl,
  isCapacitorNative,
} from "../../lib/mobileConnection.js";
import {
  isNotificationSupported,
  notificationPermission,
  requestNotificationPermission,
} from "../../lib/notifications.js";
import { CopyButton } from "../CopyButton.js";
import { TailscaleHttpsCard } from "./TailscaleHttpsCard.js";
import { RelayConnectCard } from "./RelayConnectCard.js";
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
import {
  SettingsEmptyState,
  SettingsField,
  SettingsGroup,
  SettingsRow,
} from "./SettingsPrimitives.js";
import { SettingsSwitchRow } from "./SettingsSwitchRow.js";

const DEFAULT_LEVEL_OPTIONS: ReadonlyArray<{ value: NotificationSettingLevel; label: string }> = [
  { value: "all", label: "All events" },
  { value: "input-only", label: "Input & errors only" },
  { value: "muted", label: "Muted" },
];

const CHILD_LEVEL_OPTIONS: ReadonlyArray<{ value: NotificationLevel; label: string }> = [
  { value: "inherit", label: "Inherit global default" },
  { value: "all", label: "All events" },
  { value: "input-only", label: "Input & errors only" },
  { value: "muted", label: "Muted" },
];

const DEFAULT_LEVEL_ITEMS = toSelectItems(DEFAULT_LEVEL_OPTIONS);
const CHILD_LEVEL_ITEMS = toSelectItems(CHILD_LEVEL_OPTIONS);

function buildQrSvgPath(value: string, margin = 2): { size: number; path: string } {
  const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
  const modules = qr.modules;
  const count = modules.size;
  const parts: string[] = [];
  for (let row = 0; row < count; row += 1) {
    let col = 0;
    while (col < count) {
      if (!modules.get(row, col)) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < count && modules.get(row, col)) col += 1;
      parts.push(`M${start + margin} ${row + margin}h${col - start}v1h-${col - start}z`);
    }
  }
  return { size: count + margin * 2, path: parts.join("") };
}

/**
 * Local in-browser QR code renderer (zero external calls, zero hex literals,
 * zero dangerouslySetInnerHTML). Dark-on-white quiet zone keeps camera scanners
 * reliable across both dark and light themes.
 */
export function PairingQrSvg({ value, size = 204 }: { value: string; size?: number }) {
  const matrix = useMemo(() => buildQrSvgPath(value, 2), [value]);
  return (
    <div className="inline-flex rounded-lg border border-[var(--border)] bg-white p-2 text-black">
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${matrix.size} ${matrix.size}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label="Device pairing QR code"
      >
        <path d={matrix.path} fill="currentColor" />
      </svg>
    </div>
  );
}

function formatPinSpaced(pin: string): string {
  const clean = pin.replace(/\D/g, "");
  return clean.length === 6 ? `${clean.slice(0, 3)} ${clean.slice(3)}` : pin;
}

function isUrlInsecureRemote(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return isInsecureRemoteContext(parsed.protocol, parsed.hostname);
  } catch {
    return false;
  }
}

interface TestFeedback {
  channel: "web" | "mobile";
  message: string;
  isError: boolean;
}

export function MobileConnectSection() {
  const isNative = useMemo(() => isCapacitorNative(), []);
  const nativeServerUrl = useMemo(() => (isNative ? getNativeServerUrl() : null), [isNative]);
  const [pairedDeviceMode, setPairedDeviceMode] = useState(false);
  const [pairedDeviceName] = useState(
    () => readPairedDeviceMeta()?.deviceName?.trim() || "Paired Device",
  );
  const [mobileShellActive, setMobileShellActive] = useState(() =>
    typeof window === "undefined"
      ? false
      : shouldUseMobileShell(window.innerWidth, window.location.search),
  );
  const isInsecureContext = useMemo(
    () =>
      typeof window === "undefined"
        ? false
        : isInsecureRemoteContext(window.location.protocol, window.location.hostname),
    [],
  );
  const iosNeedsInstall = useMemo(() => isIosNotStandalone(), []);
  const webPushSupported = useMemo(() => isWebPushSupported(), []);

  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<{ message: string; isError: boolean } | null>(
    null,
  );
  const [unpairDialogOpen, setUnpairDialogOpen] = useState(false);
  const [unpairBusy, setUnpairBusy] = useState(false);
  const [unpairError, setUnpairError] = useState<string | null>(null);

  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);
  const [networkLoading, setNetworkLoading] = useState(true);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [selectedUrl, setSelectedUrl] = useState("");

  const [pairing, setPairing] = useState<PairingTokenCreateResult | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<PairedDevice | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [browserPerm, setBrowserPerm] = useState<NotificationPermission | "unsupported">(() =>
    notificationPermission(),
  );
  const [testBusy, setTestBusy] = useState<"web" | "mobile" | null>(null);
  const [testFeedback, setTestFeedback] = useState<TestFeedback | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadNetworkInfo = useCallback(async () => {
    setNetworkLoading(true);
    setNetworkError(null);
    try {
      const info = await mobileApi.networkInfo();
      setNetworkInfo(info);
      setSelectedUrl((prev) => {
        if (prev.trim()) return prev;
        return info.recommendedUrls[0]?.url ?? "";
      });
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 403) {
        setPairedDeviceMode(true);
        setNetworkError(null);
        setDevicesError(null);
      } else {
        setNetworkError(formatMobileApiError(err, "Failed to load network info"));
      }
    } finally {
      setNetworkLoading(false);
    }
  }, []);

  const loadDevices = useCallback(async () => {
    setDevicesLoading(true);
    setDevicesError(null);
    try {
      const list = await mobileApi.listDevices();
      setDevices(list);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 403) {
        setPairedDeviceMode(true);
        setNetworkError(null);
        setDevicesError(null);
      } else {
        setDevicesError(formatMobileApiError(err, "Failed to load paired devices"));
      }
    } finally {
      setDevicesLoading(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    setSettingsError(null);
    try {
      const next = await mobileApi.getNotificationSettings();
      setSettings(next);
    } catch (err: unknown) {
      setSettingsError(formatMobileApiError(err, "Failed to load notification settings"));
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNetworkInfo();
    void loadDevices();
    void loadSettings();
  }, [loadNetworkInfo, loadDevices, loadSettings]);

  // Keep mobile shell detection in sync across resizes/orientation changes.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = () => {
      setMobileShellActive(shouldUseMobileShell(window.innerWidth, window.location.search));
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Inspect existing push subscription status when entering paired-device mode.
  useEffect(() => {
    if (!pairedDeviceMode || !webPushSupported || isInsecureContext) return;
    let cancelled = false;
    void getCurrentPushSubscription().then((sub) => {
      if (!cancelled) setPushSubscribed(Boolean(sub));
    });
    return () => {
      cancelled = true;
    };
  }, [pairedDeviceMode, webPushSupported, isInsecureContext]);

  // 1s ticker only while an active pairing code countdown is on screen.
  useEffect(() => {
    if (!pairing) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [pairing]);

  const urlOptions = useMemo(() => {
    const base = (networkInfo?.recommendedUrls ?? []).map((u) => {
      const lower = u.label.toLowerCase();
      const hasProto = lower.includes("https") || lower.includes("http");
      return {
        value: u.url,
        label: hasProto ? u.label : `${u.label} (${u.https ? "HTTPS" : "HTTP"})`,
      };
    });
    return [{ value: "", label: "Custom URL" }, ...base];
  }, [networkInfo]);

  const urlItems = useMemo(() => toSelectItems(urlOptions), [urlOptions]);

  const dropdownValue = useMemo(() => {
    const matched = networkInfo?.recommendedUrls.some((u) => u.url === selectedUrl);
    return matched ? selectedUrl : "";
  }, [networkInfo, selectedUrl]);

  const pairingExpired = pairing ? pairing.expiresAt <= nowMs : false;
  const insecureSelectedUrl = isUrlInsecureRemote(selectedUrl);

  // Auto-select the active Tailscale HTTPS serve URL for pairing QR codes when
  // the current selection is empty or still the pre-serve suggestion. Custom
  // URLs typed by the user are never stomped.
  const handleServeUrlChange = useCallback(
    (url: string) => {
      const clean = url.replace(/\/+$/, "");
      setSelectedUrl((prev) => {
        const trimmed = prev.trim();
        if (!trimmed) return clean;
        const suggestion = networkInfo?.tailscale.suggestedUrl?.trim().replace(/\/+$/, "") ?? "";
        if (suggestion && trimmed === suggestion) return clean;
        return prev;
      });
    },
    [networkInfo],
  );

  const handleGeneratePairing = async () => {
    setPairingBusy(true);
    setPairingError(null);
    try {
      const created = await mobileApi.createPairing(selectedUrl.trim() || undefined);
      setPairing(created);
      setNowMs(Date.now());
    } catch (err: unknown) {
      setPairingError(formatMobileApiError(err, "Failed to generate pairing code"));
    } finally {
      setPairingBusy(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevokeBusy(true);
    setRevokeError(null);
    setDevicesError(null);
    try {
      await mobileApi.revokeDevice(revokeTarget.id);
      setRevokeTarget(null);
      await loadDevices();
    } catch (err: unknown) {
      const msg = formatMobileApiError(err, "Failed to revoke device");
      setRevokeError(msg);
      setDevicesError(msg);
    } finally {
      setRevokeBusy(false);
    }
  };

  const handlePatchSettings = async (patch: PatchNotificationSettingsInput) => {
    if (!settings) return;
    const previous = settings;
    setSettings({ ...settings, ...patch });
    setSettingsError(null);
    try {
      const saved = await mobileApi.patchNotificationSettings(patch);
      setSettings(saved);
    } catch (err: unknown) {
      setSettings(previous);
      setSettingsError(formatMobileApiError(err, "Failed to save notification settings"));
    }
  };

  const handleRequestBrowserPermission = async () => {
    const next = await requestNotificationPermission();
    setBrowserPerm(next);
  };

  const handleToggleDevicePush = async () => {
    setPushBusy(true);
    setPushFeedback(null);
    try {
      if (pushSubscribed) {
        await unsubscribeCurrentDeviceFromWebPush();
        setPushSubscribed(false);
        setPushFeedback({ message: "Push notifications disabled on this device.", isError: false });
      } else {
        await subscribeCurrentDeviceToWebPush();
        setPushSubscribed(true);
        setPushFeedback({ message: "Push notifications enabled on this device.", isError: false });
      }
      setBrowserPerm(notificationPermission());
    } catch (err: unknown) {
      setPushFeedback({
        message: formatMobileApiError(
          err,
          pushSubscribed
            ? "Could not disable push notifications"
            : "Could not enable push notifications",
        ),
        isError: true,
      });
    } finally {
      setPushBusy(false);
    }
  };

  const handleConfirmUnpair = async () => {
    setUnpairBusy(true);
    setUnpairError(null);
    try {
      await mobileApi.unpair();
      clearNativeConnection();
      clearPairedDeviceMeta();
      window.location.assign("/pair");
    } catch (err: unknown) {
      setUnpairError(formatMobileApiError(err, "Failed to unpair this device"));
    } finally {
      setUnpairBusy(false);
    }
  };

  const handleSwitchToDesktop = () => {
    window.location.assign("/?view=desktop");
  };

  const handleTestNotification = async (channel: "web" | "mobile") => {
    setTestBusy(channel);
    setTestFeedback(null);
    try {
      const res = await mobileApi.testNotification(channel);
      setTestFeedback({
        channel,
        isError: false,
        message: `Sent ${res.sent} · Pruned ${res.pruned} · Failed ${res.failed}`,
      });
    } catch (err: unknown) {
      setTestFeedback({
        channel,
        isError: true,
        message: formatMobileApiError(err, `Failed to send ${channel} test`),
      });
    } finally {
      setTestBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {pairedDeviceMode ? (
        <>
          <Alert variant="info">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Viewing from a paired device. Device pairing and revocation are managed from your
              desktop console.
            </span>
          </Alert>

          <SettingsGroup
            title="This Device"
            description="Manage push notifications, layout mode, and pairing for this device."
          >
            <SettingsRow
              title={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <Smartphone className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
                  <span>{pairedDeviceName}</span>
                </span>
              }
              description={
                <span className="space-y-1">
                  <span className="block">
                    {isNative
                      ? "Connected from the standalone Android app. Live alerts work while the app is open."
                      : isInsecureContext
                        ? "Connected over plain HTTP. Browsers require HTTPS for Web Push notifications and Secure cookies."
                        : webPushSupported
                          ? "Connected over a secure context. Web Push is supported in this browser."
                          : "Web Push is not supported in this browser or context."}
                  </span>
                  {nativeServerUrl ? (
                    <span className="block break-all font-mono text-[11px] text-[var(--foreground)]">
                      Host: {nativeServerUrl}
                    </span>
                  ) : null}
                </span>
              }
              meta={
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={isInsecureContext ? "warning" : "success"}>
                    {isInsecureContext ? "Plain HTTP" : "HTTPS"}
                  </Badge>
                  <Badge variant={pushSubscribed ? "success" : "muted"}>
                    {!webPushSupported || isInsecureContext
                      ? "Push unavailable"
                      : pushSubscribed
                        ? "Push enabled"
                        : "Push off"}
                  </Badge>
                </div>
              }
            />

            {iosNeedsInstall ? (
              <div className="px-4 py-3">
                <Alert variant="info">
                  <Smartphone className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    On iOS, tap Share → Add to Home Screen and reopen Noodlecup from your Home
                    Screen so Web Push notifications work.
                  </span>
                </Alert>
              </div>
            ) : null}

            <SettingsRow
              title="Push notifications"
              description="Enable or disable Web Push alerts on this paired device."
              meta={
                pushFeedback ? (
                  <span
                    role="status"
                    className={
                      pushFeedback.isError
                        ? "inline-flex items-center gap-1.5 text-[11px] text-[var(--destructive-text)]"
                        : "inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]"
                    }
                  >
                    {pushFeedback.isError ? (
                      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--success)]" aria-hidden="true" />
                    )}
                    <span>{pushFeedback.message}</span>
                  </span>
                ) : null
              }
              actions={
                <Button
                  variant={pushSubscribed ? "outline" : "default"}
                  size="sm"
                  disabled={pushBusy || (!pushSubscribed && (isInsecureContext || !webPushSupported))}
                  onClick={() => void handleToggleDevicePush()}
                >
                  {pushSubscribed ? (
                    <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {pushBusy
                    ? pushSubscribed
                      ? "Disabling…"
                      : "Enabling…"
                    : pushSubscribed
                      ? "Disable Push Notifications"
                      : "Enable Push Notifications"}
                </Button>
              }
            />

            <SettingsRow
              title="Test push delivery"
              description="Send a real mobile push notification and inspect delivery counters."
              meta={
                testFeedback && testFeedback.channel === "mobile" ? (
                  <span
                    role="status"
                    className={
                      testFeedback.isError
                        ? "inline-flex items-center gap-1.5 text-[11px] text-[var(--destructive-text)]"
                        : "inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]"
                    }
                  >
                    {testFeedback.isError ? (
                      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--success)]" aria-hidden="true" />
                    )}
                    <span>{testFeedback.message}</span>
                  </span>
                ) : null
              }
              actions={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={testBusy !== null}
                  onClick={() => void handleTestNotification("mobile")}
                >
                  <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                  {testBusy === "mobile" ? "Sending…" : "Send Test Push"}
                </Button>
              }
            />

            {mobileShellActive ? (
              <SettingsRow
                title="Desktop layout"
                description="View the full multi-column workspace layout on this device."
                actions={
                  <Button variant="outline" size="sm" onClick={handleSwitchToDesktop}>
                    <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                    Switch to Desktop Layout
                  </Button>
                }
              />
            ) : null}

            <SettingsRow
              title="Unpair this device"
              description="Revoke this device's access token and return to the pairing screen."
              actions={
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    setUnpairError(null);
                    setUnpairDialogOpen(true);
                  }}
                >
                  <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                  Unpair This Device
                </Button>
              }
            />
          </SettingsGroup>
        </>
      ) : (
        <>
          {/* 1. Connection & Transport URL */}
          <SettingsGroup
        title="Connection & Transport URL"
        description="Choose the private address embedded in pairing QR codes. HTTPS is required for Web Push notifications."
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={networkLoading}
            onClick={() => void loadNetworkInfo()}
          >
            <RefreshCw className={networkLoading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden="true" />
            Refresh
          </Button>
        }
      >
        <div className="space-y-3 px-4 py-3.5">
          {networkError ? (
            <Alert variant="destructive">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{networkError}</span>
            </Alert>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <SettingsField label="Detected address">
              <Select
                value={dropdownValue}
                onValueChange={(value) => {
                  setSelectedUrl(value ?? "");
                }}
                items={urlItems}
              >
                <SelectTrigger aria-label="Detected transport URL" disabled={networkLoading}>
                  <SelectValue placeholder="Custom URL" />
                </SelectTrigger>
                <SelectContent>
                  {urlOptions.map((opt) => (
                    <SelectItem key={opt.value || "__custom"} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsField>

            <SettingsField
              label="Pairing base URL"
              htmlFor="nc-mobile-base-url"
              hint="Override if you terminate TLS behind a custom reverse proxy."
            >
              <Input
                id="nc-mobile-base-url"
                value={selectedUrl}
                onChange={(e) => setSelectedUrl(e.target.value)}
                placeholder="https://host.ts.net"
                className="w-full font-mono text-xs"
              />
            </SettingsField>
          </div>

          {networkInfo?.headscale.configured ? (
            <Alert variant="info">
              <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-medium text-[var(--foreground)]">
                  Self-hosted Headscale detected ({networkInfo.headscale.mode})
                </p>
                <p>
                  {networkInfo.headscale.note ||
                    "Headscale does not automatically provision node-level TLS certificates. Put a reverse proxy (for example Caddy with DNS-01 wildcard certs) in front of Noodlecup for trusted mobile HTTPS and Web Push."}
                </p>
                {networkInfo.headscale.baseDomain ? (
                  <p className="break-all font-mono text-[11px] text-[var(--subtle-foreground)]">
                    Base domain: {networkInfo.headscale.baseDomain}
                  </p>
                ) : null}
              </div>
            </Alert>
          ) : null}

          {insecureSelectedUrl ? (
            <Alert variant="warning">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                This URL uses plain HTTP on a non-loopback host. Pairing and live chat work on a trusted LAN,
                but browsers disable Web Push notifications and Secure cookies without HTTPS.
              </span>
            </Alert>
          ) : null}
        </div>
      </SettingsGroup>

      {/* 1b. Tailscale HTTPS — 1-click serve with HTTPS-port safety */}
      <SettingsGroup
        title="Tailscale HTTPS"
        description="One-click private tailnet HTTPS for this console — no CLI, no environment variables. Port 8443 by default keeps existing :443 routes untouched."
      >
        <TailscaleHttpsCard
          serverPort={networkInfo?.port}
          onServeUrlChange={handleServeUrlChange}
          onStatusChanged={() => void loadNetworkInfo()}
        />
      </SettingsGroup>

      {/* 2. Pair a Device */}
      <SettingsGroup
        title="Pair a Device"
        description="One-time QR code and 6-digit PIN (5-minute expiry, single-use, SHA-256 hashed)."
        actions={
          <Button
            variant="default"
            size="sm"
            disabled={pairingBusy}
            onClick={() => void handleGeneratePairing()}
          >
            <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
            {pairingBusy ? "Generating…" : pairing ? "Regenerate" : "Generate Pairing QR & PIN"}
          </Button>
        }
      >
        <div className="px-4 py-4">
          {pairingError ? (
            <Alert variant="destructive" className="mb-3">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{pairingError}</span>
            </Alert>
          ) : null}

          {!pairing ? (
            <SettingsEmptyState
              icon={<QrCode />}
              title="No active pairing code"
              description="Generate a one-time QR code and 6-digit PIN to pair your phone."
              action={
                <Button
                  variant="default"
                  size="sm"
                  disabled={pairingBusy}
                  onClick={() => void handleGeneratePairing()}
                >
                  <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                  Generate Pairing QR & PIN
                </Button>
              }
            />
          ) : (
            <div className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
              <div className={pairingExpired ? "opacity-35 grayscale" : undefined}>
                <PairingQrSvg value={pairing.qrUrl} size={204} />
              </div>

              <div className="min-w-0 flex-1 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={pairingExpired ? "destructive" : "success"}>
                    {pairingExpired
                      ? "Expired — regenerate"
                      : `Expires in ${formatCountdown(pairing.expiresAt, nowMs)}`}
                  </Badge>
                </div>

                <Card className="p-3">
                  <div className="mb-1 text-[11px] font-medium tracking-wider text-[var(--subtle-foreground)] uppercase">
                    6-digit PIN fallback
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-2xl font-semibold tracking-widest text-[var(--foreground)] tabular-nums">
                      {formatPinSpaced(pairing.pin)}
                    </span>
                    <CopyButton text={pairing.pin} label="Copy PIN" showLabel />
                  </div>
                </Card>

                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[var(--subtle-foreground)]">
                    Pairing link
                  </div>
                  <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                    <span className="min-w-0 flex-1 truncate">{pairing.qrUrl}</span>
                    <CopyButton text={pairing.qrUrl} label="Copy link" />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </SettingsGroup>

      {/* 3. Paired Devices */}
      <SettingsGroup
        title="Paired Devices"
        description="Devices granted revocable access via HttpOnly session cookies or Bearer tokens."
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={devicesLoading}
            onClick={() => void loadDevices()}
          >
            <RefreshCw className={devicesLoading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden="true" />
            Refresh
          </Button>
        }
      >
        {devicesError ? (
          <div className="px-4 py-3">
            <Alert variant="destructive">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{devicesError}</span>
            </Alert>
          </div>
        ) : null}

        {!devicesLoading && devices.length === 0 ? (
          <div className="p-4">
            <SettingsEmptyState
              icon={<Smartphone />}
              title="No paired devices yet"
              description="Scan a pairing QR code or enter a 6-digit PIN from your phone to connect."
            />
          </div>
        ) : (
          devices.map((device) => {
            const revoked = device.revokedAt != null;
            return (
              <SettingsRow
                key={device.id}
                title={
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <Smartphone className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
                    <span>{device.name}</span>
                    <Badge variant={revoked ? "muted" : "success"}>
                      {revoked ? "Revoked" : "Active"}
                    </Badge>
                  </span>
                }
                description={
                  <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>Last seen: {formatRelativeSeen(device.lastSeenAt, nowMs)}</span>
                    {revoked && device.revokedAt ? (
                      <span>Revoked: {formatRelativeSeen(device.revokedAt, nowMs)}</span>
                    ) : null}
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
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => setRevokeTarget(device)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Revoke
                    </Button>
                  )
                }
              />
            );
          })
        )}
      </SettingsGroup>

      {/* 3b. E2EE Relay (Noodlecup Mobile v2) */}
      <SettingsGroup
        title="E2EE Relay"
        description="Permanent outbound encrypted relay for Noodlecup Mobile — pair once, no Tailscale or open ports required."
      >
        <RelayConnectCard />
      </SettingsGroup>
        </>
      )}

      {/* 4. Notifications */}
      <SettingsGroup
        title="Notifications"
        description="Configure cross-device push routing, defaults, and browser permission."
      >
        {settingsError ? (
          <div className="px-4 py-3">
            <Alert variant="destructive">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{settingsError}</span>
            </Alert>
          </div>
        ) : null}

        {settingsLoading && !settings ? (
          <div className="px-4 py-4 text-xs text-[var(--muted-foreground)]">
            Loading notification settings…
          </div>
        ) : settings ? (
          <>
            <SettingsSwitchRow
              label="Web notifications"
              description="Show desktop browser alerts when background threads need input, error, or finish."
              checked={settings.webEnabled}
              onChange={(next) => void handlePatchSettings({ webEnabled: next })}
            />

            <SettingsSwitchRow
              label="Mobile push notifications"
              description="Deliver Web Push notifications to subscribed paired devices."
              checked={settings.mobileEnabled}
              onChange={(next) => void handlePatchSettings({ mobileEnabled: next })}
            />

            <SettingsSwitchRow
              label="Active device first"
              description="Defer mobile push while desktop was active within 2 minutes (90s defer, 5s desktop ack fallback)."
              checked={settings.activeDeviceFirst}
              onChange={(next) => void handlePatchSettings({ activeDeviceFirst: next })}
            />

            <SettingsRow
              title="Default thread level"
              description="Applied when a thread leaves its notification level set to Inherit."
              actions={
                <SettingsField className="w-full sm:w-52">
                  <Select
                    value={settings.defaultLevel}
                    onValueChange={(value) => {
                      if (value) {
                        void handlePatchSettings({ defaultLevel: value as NotificationSettingLevel });
                      }
                    }}
                    items={DEFAULT_LEVEL_ITEMS}
                  >
                    <SelectTrigger aria-label="Default thread notification level">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {DEFAULT_LEVEL_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsField>
              }
            />

            <SettingsRow
              title="Subagent thread level"
              description="Default notification policy for child and spawned threads."
              actions={
                <SettingsField className="w-full sm:w-52">
                  <Select
                    value={settings.childLevel}
                    onValueChange={(value) => {
                      if (value) {
                        void handlePatchSettings({ childLevel: value as NotificationLevel });
                      }
                    }}
                    items={CHILD_LEVEL_ITEMS}
                  >
                    <SelectTrigger aria-label="Subagent thread notification level">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CHILD_LEVEL_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsField>
              }
            />

            <SettingsRow
              title="Browser permission"
              description="Explicitly allow desktop notifications in this browser."
              meta={
                <Badge
                  variant={
                    browserPerm === "granted"
                      ? "success"
                      : browserPerm === "denied"
                        ? "destructive"
                        : "muted"
                  }
                >
                  {browserPerm}
                </Badge>
              }
              actions={
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!isNotificationSupported() || browserPerm === "granted"}
                  onClick={() => void handleRequestBrowserPermission()}
                >
                  <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                  {browserPerm === "granted" ? "Allowed" : "Enable in Browser"}
                </Button>
              }
            />

            <SettingsRow
              title="Test notifications"
              description="Send a real test event and inspect honest delivery counters."
              meta={
                testFeedback ? (
                  <span
                    role="status"
                    className={
                      testFeedback.isError
                        ? "inline-flex items-center gap-1.5 text-[11px] text-[var(--destructive-text)]"
                        : "inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]"
                    }
                  >
                    {testFeedback.isError ? (
                      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--success)]" aria-hidden="true" />
                    )}
                    <span>
                      {testFeedback.channel === "web" ? "Web test: " : "Mobile test: "}
                      {testFeedback.message}
                    </span>
                  </span>
                ) : null
              }
              actions={
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={testBusy !== null}
                    onClick={() => void handleTestNotification("web")}
                  >
                    {testBusy === "web" ? "Sending…" : "Send Web Test"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={testBusy !== null}
                    onClick={() => void handleTestNotification("mobile")}
                  >
                    {testBusy === "mobile" ? "Sending…" : "Send Mobile Test"}
                  </Button>
                </div>
              }
            />
          </>
        ) : null}
      </SettingsGroup>

      {/* Unpair this device confirmation dialog */}
      <Dialog
        open={unpairDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setUnpairDialogOpen(false);
            setUnpairError(null);
          }
        }}
      >
        <DialogContent
          title="Unpair this device?"
          onClose={() => {
            setUnpairDialogOpen(false);
            setUnpairError(null);
          }}
        >
          <DialogDescription>
            {`"${pairedDeviceName}" will immediately lose API and WebSocket access and you will be returned to the pairing screen.`}
          </DialogDescription>
          {unpairError ? (
            <Alert variant="destructive" className="mt-3">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{unpairError}</span>
            </Alert>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setUnpairDialogOpen(false);
                setUnpairError(null);
              }}
              disabled={unpairBusy}
            >
              Cancel
            </Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              disabled={unpairBusy}
              onClick={() => void handleConfirmUnpair()}
            >
              {unpairBusy ? "Unpairing…" : "Unpair Device"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Revoke confirmation dialog */}
      <Dialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRevokeTarget(null);
            setRevokeError(null);
          }
        }}
      >
        <DialogContent
          title="Revoke paired device?"
          onClose={() => {
            setRevokeTarget(null);
            setRevokeError(null);
          }}
        >
          <DialogDescription>
            {revokeTarget
              ? `"${revokeTarget.name}" will immediately lose API and WebSocket access and its push subscriptions will be deleted.`
              : ""}
          </DialogDescription>
          {revokeError ? (
            <Alert variant="destructive" className="mt-3">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{revokeError}</span>
            </Alert>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setRevokeTarget(null);
                setRevokeError(null);
              }}
              disabled={revokeBusy}
            >
              Cancel
            </Button>
            <Button
              variant="destructiveSolid"
              size="sm"
              disabled={revokeBusy}
              onClick={() => void handleConfirmRevoke()}
            >
              {revokeBusy ? "Revoking…" : "Revoke Device"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
