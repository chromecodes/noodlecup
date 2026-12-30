/**
 * Pure runtime seam for standalone Android APK (Capacitor) connectivity.
 * Zero `@capacitor/*` imports — detects native shell via `globalThis.Capacitor`.
 * On web / PWA / Electron (`isCapacitorNative() === false`), every helper is a
 * pass-through so same-origin cookie auth and URLs remain 100% unchanged.
 */

import { parsePairCodeFromHash } from "./mobile.js";

export const NATIVE_SERVER_URL_KEY = "nc_native_server_url";
export const NATIVE_DEVICE_TOKEN_KEY = "nc_native_device_token";

interface CapacitorGlobal {
  Capacitor?: {
    isNativePlatform?: () => boolean;
  };
}

export interface ParsedPairingInput {
  serverBaseUrl: string | null;
  code: string | null;
  pin: string | null;
}

const SIX_DIGIT_PIN_RE = /^\d{6}$/;

/**
 * True when executing inside a Capacitor native shell (e.g. Android APK).
 */
export function isCapacitorNative(): boolean {
  const cap = (globalThis as CapacitorGlobal).Capacitor;
  if (!cap || typeof cap.isNativePlatform !== "function") return false;
  try {
    return cap.isNativePlatform() === true;
  } catch {
    return false;
  }
}

/**
 * Validate and normalize a host server URL to its bare `http(s)` origin
 * (no trailing slash, path, query, fragment, or embedded credentials).
 * Returns `null` for empty, invalid, or non-http(s) inputs.
 */
export function normalizeServerBaseUrl(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname || parsed.origin === "null") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Parse a user-supplied pairing input:
 * - Full QR link (`https://host.ts.net/pair#code=...`) → `{ serverBaseUrl, code, pin: null }`
 * - Valid `http(s)` origin URL without `#code=` → `{ serverBaseUrl, code: null, pin: null }`
 * - Non-http(s) URI scheme (e.g. `javascript:`) → all `null` (rejected)
 * - 6-digit PIN → `{ serverBaseUrl: null, code: null, pin }`
 * - Any other non-empty text → treated as raw pairing code
 */
export function parsePairingInput(raw: string): ParsedPairingInput {
  if (typeof raw !== "string") {
    return { serverBaseUrl: null, code: null, pin: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { serverBaseUrl: null, code: null, pin: null };
  }

  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    parsedUrl = null;
  }

  if (parsedUrl) {
    const origin = normalizeServerBaseUrl(trimmed);
    if (!origin) {
      // Reject non-http(s) URI schemes (javascript:, data:, ftp:, etc.) or credentialed URLs.
      return { serverBaseUrl: null, code: null, pin: null };
    }
    const code = parsePairCodeFromHash(parsedUrl.hash);
    return {
      serverBaseUrl: origin,
      code: code || null,
      pin: null,
    };
  }

  if (SIX_DIGIT_PIN_RE.test(trimmed)) {
    return { serverBaseUrl: null, code: null, pin: trimmed };
  }

  return { serverBaseUrl: null, code: trimmed, pin: null };
}

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/**
 * Read the saved native host server origin, re-validated on read.
 */
export function getNativeServerUrl(): string | null {
  const raw = readStorage(NATIVE_SERVER_URL_KEY);
  return raw ? normalizeServerBaseUrl(raw) : null;
}

/**
 * Read the saved native opaque device Bearer token.
 */
export function getNativeDeviceToken(): string | null {
  const raw = readStorage(NATIVE_DEVICE_TOKEN_KEY)?.trim();
  return raw ? raw : null;
}

/**
 * Persist a validated host server origin and opaque device token for Capacitor native mode.
 */
export function saveNativeConnection(serverBaseUrl: string, deviceToken: string): void {
  const normalizedUrl = normalizeServerBaseUrl(serverBaseUrl);
  if (!normalizedUrl) {
    throw new Error("Invalid host server URL.");
  }
  const trimmedToken = deviceToken.trim();
  if (!trimmedToken) {
    throw new Error("Device token is required.");
  }
  try {
    globalThis.localStorage.setItem(NATIVE_SERVER_URL_KEY, normalizedUrl);
    globalThis.localStorage.setItem(NATIVE_DEVICE_TOKEN_KEY, trimmedToken);
  } catch {
    /* ignore storage failures (private mode / quota) */
  }
}

/**
 * Remove the stored native host server URL and device token.
 */
export function clearNativeConnection(): void {
  try {
    globalThis.localStorage.removeItem(NATIVE_SERVER_URL_KEY);
    globalThis.localStorage.removeItem(NATIVE_DEVICE_TOKEN_KEY);
  } catch {
    /* ignore storage failures */
  }
}

/**
 * True when both a valid host server URL and device token are stored locally.
 */
export function hasNativeConnection(): boolean {
  return Boolean(getNativeServerUrl() && getNativeDeviceToken());
}

/**
 * Prefix a relative API path with an explicit base URL override, or with the
 * stored native host server URL when running inside Capacitor.
 * Leaves `path` untouched on web / PWA / Electron.
 */
export function resolveApiUrl(path: string, baseUrlOverride?: string | null): string {
  if (baseUrlOverride !== undefined && baseUrlOverride !== null && baseUrlOverride !== "") {
    const normalized = normalizeServerBaseUrl(baseUrlOverride);
    if (normalized) return `${normalized}${path}`;
  }
  if (isCapacitorNative()) {
    const stored = getNativeServerUrl();
    if (stored) return `${stored}${path}`;
  }
  return path;
}

/**
 * Return `Authorization: Bearer <token>` ONLY when running inside Capacitor
 * native mode with a stored device token. Always `{}` on web / PWA / Electron.
 */
export function getNativeAuthHeaders(): Record<string, string> {
  if (!isCapacitorNative()) return {};
  const token = getNativeDeviceToken();
  if (!token) return {};
  return { Authorization: `Bearer ${token}` };
}

/**
 * Build a WebSocket `/ws` URL for a given `http(s)` server origin (or same-origin
 * `location` when `baseUrl` is `null`), optionally attaching a single-use `?ticket=`.
 */
export function buildWsUrlForBase(baseUrl: string | null, ticket?: string | null): string {
  let wsOrigin: string;
  if (baseUrl !== null) {
    const normalized = normalizeServerBaseUrl(baseUrl);
    if (!normalized) {
      throw new Error("Invalid WebSocket server URL.");
    }
    const parsed = new URL(normalized);
    const proto = parsed.protocol === "https:" ? "wss:" : "ws:";
    wsOrigin = `${proto}//${parsed.host}`;
  } else {
    const loc = globalThis.location;
    const proto = loc.protocol === "https:" ? "wss:" : "ws:";
    wsOrigin = `${proto}//${loc.host}`;
  }
  const cleanTicket = ticket?.trim();
  return cleanTicket
    ? `${wsOrigin}/ws?ticket=${encodeURIComponent(cleanTicket)}`
    : `${wsOrigin}/ws`;
}
