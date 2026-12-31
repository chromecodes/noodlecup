/**
 * Pure, React-free helpers for the in-app pairing QR scanner.
 * Safe to import in both browser and Node unit-test environments.
 *
 * Zero duplicated URL/code parsing: pairing-link validation reuses
 * `parsePairingInput()` (which delegates `#code=` extraction to
 * `parsePairCodeFromHash()` and origin normalization to
 * `normalizeServerBaseUrl()`), the `/pair` path policy reuses
 * `normalizePairPath()`, and the loopback-HTTP policy reuses the exported
 * `isInsecureRemoteContext()` so the loopback hostname set has a single
 * source of truth.
 *
 * `jsqr` is lazy-imported inside `decodeImageDataQr()` so it lands in its own
 * Vite chunk and never bloats the desktop main bundle.
 */

import { isInsecureRemoteContext, normalizePairPath } from "./mobile.js";
import { parsePairingInput } from "./mobileConnection.js";

/**
 * Pairing-secret shape guard for code-only scans. Server secrets are
 * `randomToken(24)` → 32-char base64url (`[A-Za-z0-9_-]`); the 24–128 bounds
 * reject junk words and 6-digit PINs (PINs stay manual-entry only).
 */
const PAIRING_CODE_SHAPE_RE = /^[A-Za-z0-9_-]{24,128}$/;

export interface ScannedPairingPayloadSuccess {
  ok: true;
  /** Host origin from the scanned link, or `null` for code-only (web/PWA) scans. */
  serverBaseUrl: string | null;
  code: string;
}

export interface ScannedPairingPayloadFailure {
  ok: false;
  /** Honest, human-readable reason. Never contains the scanned text. */
  error: string;
}

export type ScannedPairingPayload = ScannedPairingPayloadSuccess | ScannedPairingPayloadFailure;

export interface ResolveScannedPairingOptions {
  /**
   * Accept a bare pairing code (no URL) — meaningful only on web/PWA where the
   * current origin is the server. Pass `!isCapacitorNative()`: inside the APK a
   * code without a host is unpairable.
   */
  allowCodeOnly?: boolean;
}

/**
 * Resolve raw scanned QR text into a pairing payload.
 *
 * - Full pairing URLs (`https://host/pair#code=...`, loopback `http://...`) →
 *   `{ ok: true, serverBaseUrl, code }`.
 * - `?code=` search-param fallback when the hash carries no code.
 * - Non-http(s) schemes (`javascript:`, `data:`, ...), non-`/pair` paths,
 *   non-loopback plain HTTP, missing codes, and junk text → `{ ok: false, error }`.
 * - With `allowCodeOnly`, bare text matching the pairing-secret shape is
 *   accepted with `serverBaseUrl: null`.
 */
export function resolveScannedPairingPayload(
  rawText: string,
  options: ResolveScannedPairingOptions = {},
): ScannedPairingPayload {
  const { allowCodeOnly = false } = options;
  const trimmed = typeof rawText === "string" ? rawText.trim() : "";
  if (!trimmed) {
    return {
      ok: false,
      error: "This QR code is empty. Scan the pairing QR shown in desktop Settings → Mobile Connect.",
    };
  }

  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    parsedUrl = null;
  }

  if (!parsedUrl) {
    // Not a URL: only a well-shaped bare code is acceptable, and only when the
    // caller is on web/PWA where the current origin is the server.
    if (allowCodeOnly && PAIRING_CODE_SHAPE_RE.test(trimmed)) {
      return { ok: true, serverBaseUrl: null, code: trimmed };
    }
    return {
      ok: false,
      error: allowCodeOnly
        ? "This QR code is not a Noodlecup pairing code. Scan the QR code from desktop Settings → Mobile Connect."
        : "This QR code is not a pairing link. Scan the full QR code from desktop Settings → Mobile Connect on your desktop.",
    };
  }

  // Authoritative origin + `#code=` extraction (also rejects javascript:,
  // data:, ftp:, credentialed URLs, and malformed input).
  const parsed = parsePairingInput(trimmed);
  if (!parsed.serverBaseUrl) {
    return {
      ok: false,
      error: "This QR code is not a Noodlecup pairing link (only http and https links are supported).",
    };
  }

  // Scheme policy: HTTPS on any host; plain HTTP only on loopback. A scanned
  // remote http link is a MITM surface — the paste flow (with its existing
  // warning banner) remains the explicit LAN-http escape hatch.
  if (parsedUrl.protocol === "http:" && isInsecureRemoteContext(parsedUrl.protocol, parsedUrl.hostname)) {
    return {
      ok: false,
      error:
        "This pairing link uses plain HTTP on a remote host. For security, use an HTTPS link (for example via Tailscale), or paste the link manually into Host Server URL.",
    };
  }

  // Path policy: the desktop generator always emits `${origin}/pair#code=...`.
  if (!normalizePairPath(parsedUrl.pathname)) {
    return {
      ok: false,
      error:
        "This QR code does not point to a Noodlecup pairing page. Scan the QR code from desktop Settings → Mobile Connect.",
    };
  }

  let code = parsed.code;
  if (!code) {
    // Minimal `?code=` fallback (parsePairingInput has no query support).
    const queryCode = parsedUrl.searchParams.get("code");
    if (queryCode && queryCode.trim()) {
      code = queryCode.trim();
    }
  }
  if (!code) {
    return {
      ok: false,
      error: "This QR code is missing a pairing code. Regenerate it in desktop Settings → Mobile Connect and scan again.",
    };
  }

  return { ok: true, serverBaseUrl: parsed.serverBaseUrl, code };
}

/**
 * Minimal structural image source (works in Node tests without `ImageData`).
 */
export interface QrImageSource {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Decode a QR code from raw RGBA pixels using `jsqr` (lazy-imported so it
 * stays out of the main bundle chunk). Returns the decoded text, or `null`
 * when no QR code is present. Never throws for decode failures.
 */
export async function decodeImageDataQr(image: QrImageSource): Promise<string | null> {
  const mod = await import("jsqr");
  const jsQR = mod.default;
  if (typeof jsQR !== "function") return null;
  const result = jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" });
  return result?.data ?? null;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorConstructorLike {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
}

function getBarcodeDetectorConstructor(): BarcodeDetectorConstructorLike | null {
  const ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorConstructorLike }).BarcodeDetector;
  return typeof ctor === "function" ? ctor : null;
}

/**
 * True when the platform exposes a native `BarcodeDetector` (Chrome/Android).
 * Safari/Firefox lack it; callers then fall back to lazy `jsqr`.
 */
export function supportsNativeQrDetection(): boolean {
  return getBarcodeDetectorConstructor() !== null;
}

export interface NativeQrDetectionOutcome {
  /** First QR `rawValue` found, or `null` when the frame holds no QR code. */
  text: string | null;
  /**
   * True when the native detector errored — callers should permanently fall
   * back to `jsqr` for the session instead of retrying native detection.
   */
  failed: boolean;
}

export interface NativeQrDetector {
  detect(source: CanvasImageSource): Promise<NativeQrDetectionOutcome>;
}

/**
 * Create a native `qr_code` detector instance, or `null` when unsupported or
 * when construction fails. Once a `detect()` call throws, the instance stays
 * `failed: true` on every later call (no repeated native work) so callers
 * switch to `jsqr`.
 */
export function createNativeQrDetector(): NativeQrDetector | null {
  const ctor = getBarcodeDetectorConstructor();
  if (!ctor) return null;
  let detector: BarcodeDetectorLike | null = null;
  try {
    detector = new ctor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
  let broken = false;
  return {
    async detect(source: CanvasImageSource): Promise<NativeQrDetectionOutcome> {
      if (broken || !detector) return { text: null, failed: true };
      try {
        const codes = await detector.detect(source);
        return { text: codes[0]?.rawValue ?? null, failed: false };
      } catch {
        broken = true;
        return { text: null, failed: true };
      }
    },
  };
}