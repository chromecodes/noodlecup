import type {
  NetworkInfo,
  NotificationLevel,
  NotificationSettings,
  PairedDevice,
  PairExchangeResult,
  PairingTokenCreateResult,
  PatchNotificationSettingsInput,
  PushPlatform,
  PushPublicKeyResult,
  PushSubscriptionInput,
  ThreadRecord,
  WsTicketResult,
} from "@noodlecup/domain";
import { ApiError } from "../api.js";
import { detectPushPlatform, urlBase64ToUint8Array } from "./mobile.js";
import { getNativeAuthHeaders, resolveApiUrl } from "./mobileConnection.js";

const DEVICE_ID_STORAGE_KEY = "noodlecup:mobile-device-id";
const DEVICE_NAME_STORAGE_KEY = "noodlecup:mobile-device-name";

/** Minimal Navigator Badging API surface not included in TS DOM lib. */
interface BadgeNavigator {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

async function mobileReq<T>(
  method: string,
  path: string,
  body?: unknown,
  baseUrlOverride?: string | null,
): Promise<T> {
  const headers: Record<string, string> = {
    ...getNativeAuthHeaders(),
    ...(body !== undefined ? { "content-type": "application/json" } : {}),
  };
  const res = await fetch(resolveApiUrl(path, baseUrlOverride), {
    method,
    credentials: "same-origin",
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, `${method} ${path}`, text, json);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Extract a concise, user-safe message from an API or unknown error. */
export function formatMobileApiError(err: unknown, fallback = "Request failed"): string {
  if (err instanceof ApiError) {
    const fromJson =
      (typeof err.json?.error === "string" && err.json.error.trim()) ||
      (typeof err.json?.message === "string" && err.json.message.trim());
    if (fromJson) return fromJson;
    if (err.bodyText.trim()) return err.bodyText.trim().slice(0, 200);
    return `${fallback} (${err.status})`;
  }
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return fallback;
}

export const mobileApi = {
  networkInfo: () => mobileReq<NetworkInfo>("GET", "/api/mobile/network-info"),

  createPairing: (baseUrl?: string) => {
    const trimmed = baseUrl?.trim();
    return mobileReq<PairingTokenCreateResult>(
      "POST",
      "/api/mobile/pairing",
      trimmed ? { baseUrl: trimmed } : {},
    );
  },

  pair: (input: { code?: string; pin?: string; deviceName: string }, baseUrl?: string | null) =>
    mobileReq<PairExchangeResult>("POST", "/api/mobile/pair", input, baseUrl),

  unpair: () => mobileReq<{ ok: true }>("POST", "/api/mobile/unpair", {}),

  listDevices: () => mobileReq<PairedDevice[]>("GET", "/api/mobile/devices"),

  revokeDevice: (id: string) =>
    mobileReq<{ ok: true }>("DELETE", `/api/mobile/devices/${encodeURIComponent(id)}`),

  createWsTicket: () => mobileReq<WsTicketResult>("POST", "/api/mobile/ws-ticket", {}),

  pushPublicKey: () => mobileReq<PushPublicKeyResult>("GET", "/api/mobile/push/public-key"),

  pushSubscribe: (input: PushSubscriptionInput) =>
    mobileReq<{ ok: true }>("POST", "/api/mobile/push/subscribe", input),

  pushUnsubscribe: (endpoint: string) =>
    mobileReq<{ ok: true }>("DELETE", "/api/mobile/push/subscribe", { endpoint }),

  getNotificationSettings: () =>
    mobileReq<NotificationSettings>("GET", "/api/notifications/settings"),

  patchNotificationSettings: (patch: PatchNotificationSettingsInput) =>
    mobileReq<NotificationSettings>("PATCH", "/api/notifications/settings", patch),

  patchThreadNotifications: (threadId: string, level: NotificationLevel) =>
    mobileReq<ThreadRecord>(
      "PATCH",
      `/api/threads/${encodeURIComponent(threadId)}/notifications`,
      { level },
    ),

  markThreadRead: (threadId: string) =>
    mobileReq<{ ok: true; readAt: number }>(
      "POST",
      `/api/threads/${encodeURIComponent(threadId)}/read`,
      {},
    ),

  recordActivity: (channel: "desktop" | "mobile") =>
    mobileReq<{ ok: true }>("POST", "/api/notifications/activity", { channel }),

  testNotification: (channel: "web" | "mobile") =>
    mobileReq<{ sent: number; pruned: number; failed: number }>(
      "POST",
      "/api/notifications/test",
      { channel },
    ),
};

// ---- Local paired-device metadata (never stores the auth token) ----

export function savePairedDeviceMeta(deviceId: string, deviceName: string): void {
  try {
    globalThis.localStorage.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
    globalThis.localStorage.setItem(DEVICE_NAME_STORAGE_KEY, deviceName);
  } catch {
    /* ignore storage failures (private mode / quota) */
  }
}

export function readPairedDeviceMeta(): { deviceId: string | null; deviceName: string | null } {
  try {
    return {
      deviceId: globalThis.localStorage.getItem(DEVICE_ID_STORAGE_KEY),
      deviceName: globalThis.localStorage.getItem(DEVICE_NAME_STORAGE_KEY),
    };
  } catch {
    return { deviceId: null, deviceName: null };
  }
}

export function clearPairedDeviceMeta(): void {
  try {
    globalThis.localStorage.removeItem(DEVICE_ID_STORAGE_KEY);
    globalThis.localStorage.removeItem(DEVICE_NAME_STORAGE_KEY);
  } catch {
    /* ignore storage failures */
  }
}

// ---- Web Push browser helpers (call ONLY from explicit click handlers) ----

export function isWebPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    typeof window.Notification !== "undefined"
  );
}

/** Register `/sw.js` at root scope; returns `null` when unsupported. */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  return navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

/** Return the active Web Push subscription if already subscribed, else `null`. */
export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration?.pushManager) return null;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/**
 * Subscribe this device to Web Push.
 * MUST be invoked directly inside a user gesture handler (button click / toggle):
 * calls `Notification.requestPermission()` synchronously before any other await
 * so iOS Safari preserves transient user activation.
 */
export async function subscribeCurrentDeviceToWebPush(): Promise<{
  endpoint: string;
  platform: PushPlatform;
}> {
  if (!isWebPushSupported()) {
    throw new Error("Web Push is not supported in this browser or context.");
  }

  // First async step MUST be permission prompt to satisfy iOS user-gesture rules.
  const permission =
    window.Notification.permission === "granted"
      ? "granted"
      : await window.Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "Notifications are blocked in browser settings."
        : "Notification permission was not granted.",
    );
  }

  const registered = await registerServiceWorker();
  if (!registered) {
    throw new Error("Service workers are unavailable in this browser.");
  }
  const ready = await navigator.serviceWorker.ready;
  const { publicKey } = await mobileApi.pushPublicKey();

  let subscription = await ready.pushManager.getSubscription();
  if (!subscription) {
    subscription = await ready.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!p256dh || !auth) {
    throw new Error("Browser returned an incomplete push subscription.");
  }

  const platform = detectPushPlatform(navigator.userAgent, navigator.maxTouchPoints);
  await mobileApi.pushSubscribe({
    endpoint: subscription.endpoint,
    keys: { p256dh, auth },
    platform,
  });

  return { endpoint: subscription.endpoint, platform };
}

/** Unsubscribe this browser from Web Push and remove its endpoint server-side. */
export async function unsubscribeCurrentDeviceFromWebPush(): Promise<void> {
  const subscription = await getCurrentPushSubscription();
  if (!subscription) return;
  try {
    await mobileApi.pushUnsubscribe(subscription.endpoint);
  } finally {
    await subscription.unsubscribe().catch(() => false);
  }
}

/** Safely update or clear the installed PWA app badge count. */
export function updateAppBadge(unreadCount: number): void {
  if (typeof navigator === "undefined") return;
  const nav = navigator as BadgeNavigator;
  const count = Number.isFinite(unreadCount) ? Math.max(0, Math.floor(unreadCount)) : 0;
  try {
    if (count > 0 && typeof nav.setAppBadge === "function") {
      void nav.setAppBadge(count).catch(() => {});
    } else if (count === 0 && typeof nav.clearAppBadge === "function") {
      void nav.clearAppBadge().catch(() => {});
    }
  } catch {
    /* ignore unsupported/disallowed badge calls */
  }
}

/** Forward a notification dismiss request to the active Service Worker controller. */
export function postServiceWorkerDismiss(tag: string): void {
  if (!tag || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    navigator.serviceWorker.controller?.postMessage({ type: "dismiss", tag });
  } catch {
    /* ignore SW messaging errors */
  }
}
