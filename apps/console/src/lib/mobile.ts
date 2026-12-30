/**
 * Pure, React-free helpers for Noodlecup Mobile Connect v2.
 * Safe to import in both browser and Node unit-test environments.
 */

import { isApplePushEndpoint, type PushPlatform } from "@noodlecup/domain";
export { isApplePushEndpoint, type PushPlatform };

export const MOBILE_BREAKPOINT_PX = 768;

export interface MobileThreadLike {
  id: string;
  status: string;
  updatedAt: number;
  archivedAt?: number | null;
}

export interface MobileInboxGroups<T extends MobileThreadLike = MobileThreadLike> {
  needsApproval: T[];
  running: T[];
  error: T[];
  recent: T[];
}

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const PAIR_PATH_RE = /^\/pair\/?$/;
const THREAD_PATH_RE = /^\/threads\/([^/]+)\/?$/;

/**
 * Determine whether the responsive mobile shell should render.
 * `?view=mobile` forces it on; `?view=desktop` forces it off; otherwise `< 768px`.
 */
export function shouldUseMobileShell(widthPx: number, search = ""): boolean {
  if (search) {
    const view = new URLSearchParams(search).get("view");
    if (view === "mobile") return true;
    if (view === "desktop") return false;
  }
  return widthPx < MOBILE_BREAKPOINT_PX;
}

/**
 * Extract and safely decode `#code=...` from a URL hash fragment.
 * Returns `""` when missing, empty, or containing malformed percent encoding.
 */
export function parsePairCodeFromHash(hash: string): string {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return "";
  for (const part of raw.split("&")) {
    if (!part) continue;
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx);
    if (key !== "code") continue;
    const value = part.slice(eqIdx + 1);
    if (!value) return "";
    try {
      return decodeURIComponent(value).trim();
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * True when served over a non-HTTPS protocol on a non-loopback host
 * (where Web Push, Service Workers, and Secure cookies are unavailable).
 */
export function isInsecureRemoteContext(protocol: string, hostname: string): boolean {
  const proto = protocol.trim().toLowerCase();
  if (proto === "https:" || proto === "https") return false;
  const host = hostname.trim().toLowerCase();
  return !LOOPBACK_HOSTNAMES.has(host);
}

/**
 * Detect iOS / iPadOS user agents (including iPadOS 13+ reporting Macintosh
 * with multi-touch when `maxTouchPoints` is supplied).
 */
export function isIosUserAgent(ua: string, maxTouchPoints?: number): boolean {
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  return /Macintosh/i.test(ua) && (maxTouchPoints ?? 0) > 1;
}

/**
 * True when running inside an installed standalone PWA display mode.
 */
export function isStandaloneDisplay(
  matchMediaStandalone: boolean,
  navigatorStandalone?: boolean,
): boolean {
  return Boolean(matchMediaStandalone || navigatorStandalone);
}

/**
 * Classify client platform for push subscription routing (Apple vs non-Apple).
 * Checks iOS and Android before desktop because their UAs contain desktop tokens.
 */
export function detectPushPlatform(ua: string, maxTouchPoints?: number): PushPlatform {
  if (isIosUserAgent(ua, maxTouchPoints)) return "ios";
  if (/Android/i.test(ua)) return "android";
  if (/Windows|Macintosh|Mac OS X|Linux|CrOS|X11/i.test(ua)) return "desktop";
  return "other";
}

/**
 * True when running on iOS/iPadOS outside standalone Home Screen display mode
 * (where Web Push is unavailable until added to Home Screen).
 */
export function isIosNotStandalone(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!isIosUserAgent(navigator.userAgent, navigator.maxTouchPoints)) return false;
  const matchStandalone =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(display-mode: standalone)").matches
      : false;
  const navStandalone = (navigator as Navigator & { standalone?: boolean }).standalone;
  return !isStandaloneDisplay(matchStandalone, navStandalone);
}

/**
 * Convert a base64url VAPID public key into a `Uint8Array<ArrayBuffer>` safe
 * for `PushManager.subscribe({ applicationServerKey })`.
 */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const trimmed = base64String.trim().replace(/=+$/, "");
  const padding = "=".repeat((4 - (trimmed.length % 4)) % 4);
  const base64 = (trimmed + padding).replace(/-/g, "+").replace(/_/g, "/");
  const decoded = globalThis.atob(base64);
  const buffer = new ArrayBuffer(decoded.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < decoded.length; i += 1) {
    bytes[i] = decoded.charCodeAt(i);
  }
  return bytes;
}

function compareByUpdatedDesc<T extends MobileThreadLike>(a: T, b: T): number {
  return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
}

/**
 * Group non-archived threads for the mobile inbox by attention priority:
 * `needsApproval -> running -> error -> recent`, each sorted newest `updatedAt` first.
 */
export function groupThreadsForMobileInbox<T extends MobileThreadLike>(
  threads: readonly T[],
  pendingPermissionThreadIds: ReadonlySet<string>,
): MobileInboxGroups<T> {
  const needsApproval: T[] = [];
  const running: T[] = [];
  const error: T[] = [];
  const recent: T[] = [];

  for (const thread of threads) {
    if (thread.archivedAt != null) continue;
    if (pendingPermissionThreadIds.has(thread.id)) {
      needsApproval.push(thread);
    } else if (thread.status === "running") {
      running.push(thread);
    } else if (thread.status === "error") {
      error.push(thread);
    } else {
      recent.push(thread);
    }
  }

  needsApproval.sort(compareByUpdatedDesc);
  running.sort(compareByUpdatedDesc);
  error.sort(compareByUpdatedDesc);
  recent.sort(compareByUpdatedDesc);

  return { needsApproval, running, error, recent };
}

/**
 * Format a last-seen timestamp as compact relative age (`Never`, `Just now`, `Xm ago`, `Xh ago`, `Xd ago`).
 */
export function formatRelativeSeen(ts: number | null | undefined, nowMs: number = Date.now()): string {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return "Never";
  const diffMs = Math.max(0, nowMs - ts);
  if (diffMs < 60_000) return "Just now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/**
 * Format a pairing TTL countdown as `M:SS`, clamping at `0:00`.
 */
export function formatCountdown(expiresAt: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(expiresAt)) return "0:00";
  const remainingSec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/**
 * True when `pathname` is `/pair` or `/pair/`.
 */
export function normalizePairPath(pathname: string): boolean {
  return PAIR_PATH_RE.test(pathname);
}

/**
 * Extract the decoded thread ID from `/threads/:id` (with optional trailing slash).
 * Returns `null` when the path does not match or has malformed percent encoding.
 */
export function extractThreadIdFromPath(pathname: string): string | null {
  const match = THREAD_PATH_RE.exec(pathname);
  const rawId = match?.[1];
  if (!rawId) return null;
  try {
    const decoded = decodeURIComponent(rawId);
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Validate and normalize an internal relative navigation URL (e.g. from
 * Service Worker `nc_navigate` messages). Allows only same-origin relative
 * paths starting with a single `/` (never `//` or `/\`), returning normalized
 * `pathname + search` or `null` when invalid.
 */
export function sanitizeInternalNavUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  if (/[\u0000-\u001f\u007f\\]/.test(rawUrl)) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith("/")) return null;
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
  try {
    const parsed = new URL(trimmed, "http://noodlecup.local");
    if (parsed.origin !== "http://noodlecup.local") return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}
