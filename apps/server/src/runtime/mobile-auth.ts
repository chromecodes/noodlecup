/**
 * Mobile Connect v2 authentication, pairing, WS ticket, and proxy-spoof guards.
 *
 * Security invariants:
 * - Only SHA-256 hashes of pairing codes, PINs, device tokens, and WS tickets
 *   are stored; plaintext values are returned once at creation/exchange time.
 * - Requests carrying Tailscale or forwarding headers (or when
 *   `NOODLECUP_TAILSCALE_SERVE=1`) are treated as remote unless
 *   `NOODLECUP_TRUST_PROXY=1` explicitly opts in, in which case the first
 *   `X-Forwarded-For` IP decides (never trusting spoofed headers on non-loopback
 *   sockets or Tailscale-injected headers).
 * - Desktop/admin operations require a direct loopback request with no device
 *   credential attached.
 */

import { createHash, randomBytes, randomInt } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { Repositories } from "@noodlecup/db";
import type {
  PairedDevice,
  PairingTokenCreateResult,
  PairExchangeResult,
  WsTicketResult,
} from "@noodlecup/domain";
import { isLoopbackRemoteAddress } from "./extension-bridge-hub.js";
import { isLoopbackHostname, SlidingWindowRateLimiter } from "../security/http-guards.js";

export const DEVICE_COOKIE_NAME = "noodlecup_device";
export const PAIRING_TTL_MS = 5 * 60_000;
export const WS_TICKET_TTL_MS = 30_000;
export const DEVICE_REVOKED_CLOSE_CODE = 4001;
export const PAIR_RATE_LIMIT = { limit: 5, windowMs: 60_000 } as const;
export const PAIR_LOCKOUT_MAX_FAILURES = 10;
export const PAIR_LOCKOUT_WINDOW_MS = 15 * 60_000;

const DEVICE_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
const MAX_GUARD_ENTRIES = 2000;

export type HeaderMap =
  | IncomingHttpHeaders
  | Record<string, string | string[] | undefined>;

export interface MobileRequestLike {
  headers: HeaderMap;
  socketRemoteAddress?: string | null | undefined;
}

export interface MobileSocketHandle {
  close(code?: number, reason?: string): void;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function randomSixDigitPin(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

function parseBoolEnv(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined) return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return defaultValue;
  if (normalized === "0" || normalized === "off" || normalized === "false" || normalized === "no") {
    return false;
  }
  if (normalized === "1" || normalized === "on" || normalized === "true" || normalized === "yes") {
    return true;
  }
  return defaultValue;
}

export function mobileAuthEnabledDefault(): boolean {
  return parseBoolEnv(process.env.NOODLECUP_MOBILE_AUTH, true);
}

export function requireAuthLocalDefault(): boolean {
  return parseBoolEnv(process.env.NOODLECUP_REQUIRE_AUTH_LOCAL, false);
}

export function trustProxyDefault(): boolean {
  return parseBoolEnv(process.env.NOODLECUP_TRUST_PROXY, false);
}

/** Refuse binding to a non-loopback host or enabling Tailscale Serve when mobile auth is disabled. */
export function assertBindAllowed(host: string, mobileAuthEnabled: boolean): void {
  if (!mobileAuthEnabled && (!isLoopbackHostname(host) || process.env.NOODLECUP_TAILSCALE_SERVE === "1")) {
    throw new Error(
      `Refusing to expose server (HOST="${host}", NOODLECUP_TAILSCALE_SERVE="${process.env.NOODLECUP_TAILSCALE_SERVE ?? ""}") while NOODLECUP_MOBILE_AUTH is disabled.`,
    );
  }
}

function getHeaderValues(headers: HeaderMap, targetName: string): string[] {
  const lowerTarget = targetName.toLowerCase();
  const values: string[] = [];
  for (const [key, raw] of Object.entries(headers)) {
    if (key.toLowerCase() !== lowerTarget || raw === undefined) continue;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const trimmed = String(item).trim();
        if (trimmed) values.push(trimmed);
      }
    } else {
      const trimmed = String(raw).trim();
      if (trimmed) values.push(trimmed);
    }
  }
  return values;
}

function hasTailscaleHeader(headers: HeaderMap): boolean {
  for (const [key, raw] of Object.entries(headers)) {
    if (!key.toLowerCase().startsWith("tailscale-") || raw === undefined) continue;
    if (Array.isArray(raw)) {
      if (raw.some((v) => String(v).trim().length > 0)) return true;
    } else if (String(raw).trim().length > 0) {
      return true;
    }
  }
  return false;
}

function hasForwardingHeader(headers: HeaderMap): boolean {
  for (const [key, raw] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (
      lower !== "forwarded" &&
      lower !== "x-forwarded-for" &&
      lower !== "x-forwarded-proto" &&
      lower !== "x-forwarded-host" &&
      lower !== "x-real-ip"
    ) {
      continue;
    }
    if (raw === undefined) continue;
    if (Array.isArray(raw)) {
      if (raw.some((v) => String(v).trim().length > 0)) return true;
    } else if (String(raw).trim().length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Extract the proxy-appended client IP (rightmost entry of `X-Forwarded-For`).
 * Standard appending reverse proxies (Caddy, nginx, Envoy) append the peer IP
 * at the end; reading the leftmost entry lets attackers spoof `127.0.0.1`.
 */
function lastForwardedForIp(headers: HeaderMap): string | null {
  const values = getHeaderValues(headers, "x-forwarded-for");
  if (values.length === 0) return null;
  const parts = values
    .flatMap((v) => v.split(","))
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return parts.length > 0 ? parts[parts.length - 1]! : null;
}

/**
 * Derive a client identifier for rate limiting/lockout without collapsing all
 * remote callers behind a loopback proxy into one shared `127.0.0.1` bucket.
 */
export function resolveClientIp(req: MobileRequestLike, trustProxy = false): string {
  const remoteAddr = req.socketRemoteAddress?.trim();
  if (remoteAddr && !isLoopbackRemoteAddress(remoteAddr)) return remoteAddr;
  const tsUser = getHeaderValues(req.headers, "tailscale-user-login")[0];
  const fwd = lastForwardedForIp(req.headers);
  if (trustProxy && fwd) return fwd;
  if (fwd) return `proxy:${fwd}`;
  if (tsUser) return `ts:${tsUser.toLowerCase()}`;
  return remoteAddr || "unknown";
}

/** True when the socket is encrypted or forwarding headers indicate HTTPS. */
export function isHttpsRequest(headers: HeaderMap, encrypted = false): boolean {
  if (encrypted) return true;
  const xfpValues = getHeaderValues(headers, "x-forwarded-proto");
  for (const raw of xfpValues) {
    const first = raw.split(",")[0]?.trim().toLowerCase();
    if (first === "https") return true;
  }
  const forwardedValues = getHeaderValues(headers, "forwarded");
  for (const raw of forwardedValues) {
    if (/\bproto\s*=\s*"?https"?/i.test(raw)) return true;
  }
  return false;
}

/**
 * Determine whether a request originates remotely (requires device auth).
 *
 * When `trustProxy` is `false` (default), any Tailscale/forwarding header,
 * `NOODLECUP_TAILSCALE_SERVE=1`, or non-loopback socket remote address marks
 * the request remote so headers can never spoof a loopback bypass.
 *
 * When `socketRemoteAddress` is `undefined` or `null` (e.g. Fastify
 * `app.inject()`), the socket itself is treated as loopback unless
 * forwarding/Tailscale headers or `NOODLECUP_TAILSCALE_SERVE=1` are present.
 */
export function isRemoteRequest(
  req: MobileRequestLike,
  opts: { trustProxy?: boolean } = {},
): boolean {
  const trustProxy = opts.trustProxy === true;
  const remoteAddr = req.socketRemoteAddress?.trim();

  if (remoteAddr && !isLoopbackRemoteAddress(remoteAddr)) {
    return true;
  }
  if (process.env.NOODLECUP_TAILSCALE_SERVE === "1") {
    return true;
  }
  if (hasTailscaleHeader(req.headers)) {
    return true;
  }
  if (trustProxy) {
    const clientIp = lastForwardedForIp(req.headers);
    if (clientIp !== null) {
      return !isLoopbackRemoteAddress(clientIp);
    }
    return hasForwardingHeader(req.headers);
  }
  return hasForwardingHeader(req.headers);
}

/** Extract a paired device token from `Authorization: Bearer` or device cookie. */
export function extractDeviceToken(headers: HeaderMap): string | null {
  const authValues = getHeaderValues(headers, "authorization");
  for (const auth of authValues) {
    const match = /^bearer\s+(\S+)$/i.exec(auth);
    if (match?.[1]) return match[1];
  }
  const cookieValues = getHeaderValues(headers, "cookie");
  for (const header of cookieValues) {
    for (const part of header.split(";")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 0) continue;
      const name = trimmed.slice(0, eq).trim();
      if (name !== DEVICE_COOKIE_NAME) continue;
      const rawValue = trimmed.slice(eq + 1).trim();
      if (!rawValue) return null;
      try {
        const decoded = decodeURIComponent(rawValue);
        return decoded.length > 0 ? decoded : null;
      } catch {
        return rawValue;
      }
    }
  }
  return null;
}

/** Safely extract `?ticket=` from a raw request URL. */
export function extractWsTicket(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl, "http://localhost");
    const ticket = parsed.searchParams.get("ticket")?.trim() ?? "";
    return ticket.length > 0 ? ticket : null;
  } catch {
    return null;
  }
}

/** Only the pairing exchange endpoint is public under `/api/mobile/*`. */
export function isPublicMobilePath(pathname: string): boolean {
  return pathname === "/api/mobile/pair";
}

export function buildDeviceCookieHeader(token: string, secure: boolean): string {
  const base = `${DEVICE_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SEC}`;
  return secure ? `${base}; Secure` : base;
}

export function buildClearDeviceCookieHeader(secure: boolean): string {
  const base = `${DEVICE_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
  return secure ? `${base}; Secure` : base;
}

interface FailureState {
  failures: number[];
  lockedUntil: number;
}

export interface FailureGuardOptions {
  maxFailures?: number;
  windowMs?: number;
  lockoutMs?: number;
  now?: () => number;
}

/**
 * Failure-lockout tracker for `/api/mobile/pair`, designed to compose with
 * the shared `SlidingWindowRateLimiter` (5 attempts / 60s / IP).
 */
export class PairFailureGuard {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly lockoutMs: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, FailureState>();

  constructor(opts: FailureGuardOptions = {}) {
    this.maxFailures = Math.max(1, Math.floor(opts.maxFailures ?? PAIR_LOCKOUT_MAX_FAILURES));
    this.windowMs = Math.max(1, Math.floor(opts.windowMs ?? PAIR_LOCKOUT_WINDOW_MS));
    this.lockoutMs = Math.max(1, Math.floor(opts.lockoutMs ?? PAIR_LOCKOUT_WINDOW_MS));
    this.now = opts.now ?? Date.now;
  }

  checkLocked(key: string): { locked: boolean; retryAfterSec: number } {
    const ts = this.now();
    const state = this.entries.get(key);
    if (!state) return { locked: false, retryAfterSec: 0 };
    if (state.lockedUntil > ts) {
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil((state.lockedUntil - ts) / 1000)),
      };
    }
    if (state.lockedUntil > 0 && state.lockedUntil <= ts) {
      state.lockedUntil = 0;
    }
    return { locked: false, retryAfterSec: 0 };
  }

  recordFailure(key: string): { locked: boolean; retryAfterSec: number } {
    const ts = this.now();
    const existing = this.entries.get(key) ?? { failures: [], lockedUntil: 0 };
    if (existing.lockedUntil > ts) {
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil((existing.lockedUntil - ts) / 1000)),
      };
    }
    const cutoff = ts - this.windowMs;
    const recent = existing.failures.filter((f) => f > cutoff);
    recent.push(ts);
    if (recent.length >= this.maxFailures) {
      existing.failures = [];
      existing.lockedUntil = ts + this.lockoutMs;
      this.entries.set(key, existing);
      this.pruneIfNeeded(ts);
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil(this.lockoutMs / 1000)),
      };
    }
    existing.failures = recent;
    existing.lockedUntil = 0;
    this.entries.set(key, existing);
    this.pruneIfNeeded(ts);
    return { locked: false, retryAfterSec: 0 };
  }

  reset(key: string): void {
    this.entries.delete(key);
  }

  /** Clear every lockout entry (e.g. when a fresh relay QR pairing is issued). */
  clearAll(): void {
    this.entries.clear();
  }

  private pruneIfNeeded(nowMs: number): void {
    if (this.entries.size <= MAX_GUARD_ENTRIES) return;
    const cutoff = nowMs - this.windowMs;
    for (const [k, state] of this.entries) {
      const locked = state.lockedUntil > nowMs;
      const hasRecent = state.failures.some((f) => f > cutoff);
      if (!locked && !hasRecent) this.entries.delete(k);
    }
  }
}

interface WsTicketEntry {
  deviceId: string | null;
  actorId: string;
  expiresAt: number;
}

export interface WsTicketStoreOptions {
  ttlMs?: number;
  now?: () => number;
}

/** Single-use, in-memory WebSocket ticket store storing only SHA-256 digests. */
export class WsTicketStore {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly tickets = new Map<string, WsTicketEntry>();

  constructor(opts: WsTicketStoreOptions = {}) {
    this.ttlMs = Math.max(1, Math.floor(opts.ttlMs ?? WS_TICKET_TTL_MS));
    this.now = opts.now ?? Date.now;
  }

  issue(deviceId: string | null, actorId = "local-user"): WsTicketResult {
    const ts = this.now();
    this.pruneExpired(ts);
    const ticket = randomToken(24);
    const expiresAt = ts + this.ttlMs;
    this.tickets.set(sha256Hex(ticket), { deviceId, actorId, expiresAt });
    return { ticket, expiresAt };
  }

  consume(ticket: string): { deviceId: string | null; actorId: string } | null {
    const ts = this.now();
    const hash = sha256Hex(ticket);
    const entry = this.tickets.get(hash);
    // Delete immediately before validity checks to guarantee single-use semantics.
    this.tickets.delete(hash);
    this.pruneExpired(ts);
    if (!entry || entry.expiresAt <= ts) return null;
    return { deviceId: entry.deviceId, actorId: entry.actorId };
  }

  size(): number {
    return this.tickets.size;
  }

  private pruneExpired(nowMs: number): void {
    for (const [hash, entry] of this.tickets) {
      if (entry.expiresAt <= nowMs) this.tickets.delete(hash);
    }
  }
}

export interface MobileAuthServiceOptions {
  repos: Repositories;
  rateLimiter?: SlidingWindowRateLimiter;
  failureGuard?: PairFailureGuard;
  ticketStore?: WsTicketStore;
  mobileAuthEnabled?: boolean;
  requireAuthLocal?: boolean;
  trustProxy?: boolean;
  pairingTtlMs?: number;
  now?: () => number;
}

export type PairExchangeOutcome =
  | { ok: true; result: PairExchangeResult }
  | { ok: false; statusCode: 400 | 401 | 429; error: string; retryAfterSec?: number };

export type WsAuthOutcome =
  | { ok: true; deviceId: string | null; actorId: string; device: PairedDevice | null }
  | { ok: false; statusCode: 401; error: string };

export class MobileAuthService {
  readonly enabled: boolean;
  readonly requireAuthLocal: boolean;
  readonly trustProxy: boolean;
  readonly rateLimiter: SlidingWindowRateLimiter;
  readonly failureGuard: PairFailureGuard;
  readonly ticketStore: WsTicketStore;
  private readonly repos: Repositories;
  private readonly pairingTtlMs: number;
  private readonly now: () => number;
  private readonly deviceSockets = new Map<string, Set<MobileSocketHandle>>();

  constructor(opts: MobileAuthServiceOptions) {
    this.repos = opts.repos;
    this.now = opts.now ?? Date.now;
    this.enabled = opts.mobileAuthEnabled ?? mobileAuthEnabledDefault();
    this.requireAuthLocal = opts.requireAuthLocal ?? requireAuthLocalDefault();
    this.trustProxy = opts.trustProxy ?? trustProxyDefault();
    this.pairingTtlMs = Math.max(1, Math.floor(opts.pairingTtlMs ?? PAIRING_TTL_MS));
    this.rateLimiter = opts.rateLimiter ?? new SlidingWindowRateLimiter();
    this.failureGuard = opts.failureGuard ?? new PairFailureGuard({ now: this.now });
    this.ticketStore = opts.ticketStore ?? new WsTicketStore({ now: this.now });
  }

  isRemote(req: MobileRequestLike): boolean {
    return isRemoteRequest(req, { trustProxy: this.trustProxy });
  }

  /**
   * True only for direct loopback callers with no paired device credential.
   * Remote proxied callers and device-token callers are denied admin routes.
   */
  isDesktopAllowed(req: MobileRequestLike): boolean {
    if (this.isRemote(req)) return false;
    return extractDeviceToken(req.headers) === null;
  }

  authenticateHeaders(headers: HeaderMap): PairedDevice | null {
    const token = extractDeviceToken(headers);
    if (!token) return null;
    const device = this.repos.pairedDevices.findActiveByTokenHash(sha256Hex(token));
    if (!device) return null;
    const ts = this.now();
    try {
      this.repos.pairedDevices.touchLastSeen(device.id, ts);
    } catch {
      /* best-effort activity timestamp */
    }
    return { ...device, lastSeenAt: ts };
  }

  /** Authenticate a `/ws` upgrade request via ticket, Bearer, or device cookie. */
  authenticateWs(req: MobileRequestLike & { url?: string | undefined }): WsAuthOutcome {
    const ticket = extractWsTicket(req.url);
    if (ticket) {
      const consumed = this.ticketStore.consume(ticket);
      if (consumed) {
        if (consumed.deviceId !== null) {
          const device = this.repos.pairedDevices.getById(consumed.deviceId);
          if (device && device.revokedAt === null) {
            return { ok: true, deviceId: device.id, actorId: device.actorId, device };
          }
          // Ticket referenced a revoked or deleted device — reject.
          return { ok: false, statusCode: 401, error: "unauthorized" };
        }
        return { ok: true, deviceId: null, actorId: consumed.actorId, device: null };
      }
      // Invalid/expired ticket on a remote/auth-required connection fails closed.
      if (this.enabled && (this.isRemote(req) || this.requireAuthLocal)) {
        return { ok: false, statusCode: 401, error: "invalid or expired ws ticket" };
      }
    }

    const device = this.authenticateHeaders(req.headers);
    if (device) {
      return { ok: true, deviceId: device.id, actorId: device.actorId, device };
    }
    if (this.enabled && (this.isRemote(req) || this.requireAuthLocal)) {
      return { ok: false, statusCode: 401, error: "unauthorized" };
    }
    return { ok: true, deviceId: null, actorId: "local-user", device: null };
  }

  /** Create a single-use QR pairing secret (>=128-bit) + 6-digit PIN. */
  createPairing(baseUrl: string, actorId = "local-user"): PairingTokenCreateResult {
    let parsed: URL;
    try {
      parsed = new URL(baseUrl.trim());
    } catch {
      throw new Error("baseUrl must be a valid http or https URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("baseUrl must use http or https protocol");
    }
    const origin = parsed.origin.replace(/\/+$/, "");
    const ts = this.now();
    this.repos.pairingTokens.purgeExpired(ts);

    // 24 bytes = 192 bits of CSPRNG entropy.
    const secret = randomToken(24);
    const pin = randomSixDigitPin();
    const expiresAt = ts + this.pairingTtlMs;
    const record = this.repos.pairingTokens.create({
      actorId,
      codeHash: sha256Hex(secret),
      pinHash: sha256Hex(pin),
      expiresAt,
      now: ts,
    });
    return {
      pairingId: record.id,
      qrUrl: `${origin}/pair#code=${secret}`,
      pin,
      expiresAt,
    };
  }

  /** Exchange a one-time QR secret or 6-digit PIN for a revocable device token. */
  exchangePairing(
    input: { code?: string | undefined; pin?: string | undefined; deviceName: string },
    clientIp: string,
  ): PairExchangeOutcome {
    const ts = this.now();
    const rateDecision = this.rateLimiter.consume(
      `mobile-pair:${clientIp}`,
      PAIR_RATE_LIMIT,
      ts,
    );
    if (!rateDecision.allowed) {
      return {
        ok: false,
        statusCode: 429,
        error: "too many pairing attempts",
        retryAfterSec: rateDecision.retryAfterSec,
      };
    }
    const lock = this.failureGuard.checkLocked(clientIp);
    if (lock.locked) {
      return {
        ok: false,
        statusCode: 429,
        error: "pairing temporarily locked due to repeated failures",
        retryAfterSec: lock.retryAfterSec,
      };
    }

    const deviceName = input.deviceName.trim();
    if (!deviceName) {
      return { ok: false, statusCode: 400, error: "deviceName is required" };
    }
    const code = input.code?.trim() ?? "";
    const pin = input.pin?.trim() ?? "";
    if (!code && !pin) {
      return { ok: false, statusCode: 400, error: "either code or pin is required" };
    }

    const consumed = code
      ? this.repos.pairingTokens.consumeByCodeHash(sha256Hex(code), ts)
      : this.repos.pairingTokens.consumeByPinHash(sha256Hex(pin), ts);

    if (!consumed) {
      const fail = this.failureGuard.recordFailure(clientIp);
      if (fail.locked) {
        return {
          ok: false,
          statusCode: 429,
          error: "pairing temporarily locked due to repeated failures",
          retryAfterSec: fail.retryAfterSec,
        };
      }
      return { ok: false, statusCode: 401, error: "invalid or expired pairing code" };
    }

    this.failureGuard.reset(clientIp);
    // 32 bytes = 256 bits of CSPRNG entropy.
    const token = randomToken(32);
    const device = this.repos.pairedDevices.create({
      actorId: consumed.actorId,
      name: deviceName,
      tokenHash: sha256Hex(token),
      now: ts,
    });
    return {
      ok: true,
      result: {
        deviceId: device.id,
        deviceName: device.name,
        token,
      },
    };
  }

  registerDeviceSocket(deviceId: string, ws: MobileSocketHandle): void {
    let set = this.deviceSockets.get(deviceId);
    if (!set) {
      set = new Set();
      this.deviceSockets.set(deviceId, set);
    }
    set.add(ws);
  }

  unregisterDeviceSocket(deviceId: string, ws: MobileSocketHandle): void {
    const set = this.deviceSockets.get(deviceId);
    if (!set) return;
    set.delete(ws);
    if (set.size === 0) this.deviceSockets.delete(deviceId);
  }

  /** Close all active WebSocket connections owned by `deviceId`. */
  disconnectDevice(deviceId: string): number {
    const set = this.deviceSockets.get(deviceId);
    if (!set) return 0;
    this.deviceSockets.delete(deviceId);
    let closed = 0;
    for (const ws of set) {
      try {
        ws.close(DEVICE_REVOKED_CLOSE_CODE, "device revoked");
        closed += 1;
      } catch {
        /* socket already closed */
      }
    }
    return closed;
  }

  /** Revoke a device in DB, purge its push subscriptions, and drop live sockets. */
  revokeDevice(deviceId: string): {
    revoked: boolean;
    closedSockets: number;
    deletedSubscriptions: number;
  } {
    const revoked = this.repos.pairedDevices.revoke(deviceId, this.now());
    const deletedSubscriptions = this.repos.pushSubscriptions.deleteByDevice(deviceId);
    const closedSockets = this.disconnectDevice(deviceId);
    return { revoked, closedSockets, deletedSubscriptions };
  }
}
