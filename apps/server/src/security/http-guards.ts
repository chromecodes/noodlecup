import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isLoopbackRemoteAddress } from "../runtime/extension-bridge-hub.js";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const WAITLIST_RATE_LIMIT = 10;

/**
 * Exact native Capacitor WebView origins, auto-allowed when Mobile Connect
 * (`MobileAuthService.enabled`) is on — no manual `NOODLECUP_ALLOWED_ORIGINS`
 * needed. `https://localhost` is the Android scheme (`androidScheme: "https"`
 * in apps/mobile/capacitor.config.ts); `capacitor://localhost` is the iOS
 * WKWebView scheme. Only ever matched as exact allowlist entries — never
 * wildcarded.
 */
export const NATIVE_MOBILE_ORIGINS = ["https://localhost", "capacitor://localhost"] as const;

/** True for loopback hostnames (`localhost`, `*.localhost`, `127.x`, `::1`). */
export function isLoopbackHostname(hostname: string): boolean {
  if (typeof hostname !== "string") return false;
  let h = hostname.trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (!h) return false;
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  return isLoopbackRemoteAddress(h);
}

/**
 * Parse a Host header (or allowlist host entry) into `{ hostname, port }`.
 * Returns null for malformed/ambiguous values.
 */
export function parseHostHeader(raw: string): { hostname: string; port: string | null } | null {
  const trimmed = String(raw ?? "").trim().toLowerCase();
  if (!trimmed || /[\s/@?#\\]/.test(trimmed)) return null;
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end < 0) return null;
    const hostname = trimmed.slice(1, end);
    if (!hostname) return null;
    const rest = trimmed.slice(end + 1);
    if (!rest) return { hostname, port: null };
    if (!/^:\d{1,5}$/.test(rest)) return null;
    const port = Number(rest.slice(1));
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { hostname, port: String(port) };
  }
  const firstColon = trimmed.indexOf(":");
  const lastColon = trimmed.lastIndexOf(":");
  if (firstColon !== -1 && firstColon !== lastColon) return null; // unbracketed IPv6
  if (lastColon !== -1) {
    const hostname = trimmed.slice(0, lastColon);
    const portRaw = trimmed.slice(lastColon + 1);
    if (!hostname || !/^\d{1,5}$/.test(portRaw)) return null;
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { hostname, port: String(port) };
  }
  return { hostname: trimmed, port: null };
}

/** Parse comma-separated allowlist values (trimmed, non-empty). */
export function parseAllowedHosts(raw: string | undefined): string[] {
  return String(raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

/** Normalize an origin for comparison (trimmed, lowercase, no trailing slash). */
export function normalizeOrigin(raw: string): string {
  return raw.trim().toLowerCase().replace(/\/+$/, "");
}

/** Parse comma-separated allowed origins from env/config. */
export function parseOriginList(raw: string | undefined): string[] {
  return String(raw ?? "")
    .split(",")
    .map((s) => normalizeOrigin(s))
    .filter((s) => s.length > 0);
}

/**
 * DNS-rebinding Host guard: allow loopback hosts, Tailscale MagicDNS
 * (`*.ts.net`), explicit allowlist entries, or a missing Host header
 * (non-browser clients / Fastify inject).
 */
export function isHostHeaderAllowed(
  hostHeader: string | undefined | null,
  opts: { allowedHosts?: readonly string[] } = {},
): boolean {
  if (hostHeader === undefined || hostHeader === null) return true;
  const raw = String(hostHeader).trim();
  if (!raw) return true;
  const parsed = parseHostHeader(raw);
  if (!parsed) return false;
  if (isLoopbackHostname(parsed.hostname)) return true;
  if (parsed.hostname.endsWith(".ts.net") && parsed.hostname.length > ".ts.net".length) return true;
  const normalizedRaw = raw.toLowerCase();
  for (const entry of opts.allowedHosts ?? []) {
    const allowed = entry.trim().toLowerCase();
    if (!allowed) continue;
    if (allowed === normalizedRaw) return true;
    if (allowed.startsWith("*.")) {
      const suffix = allowed.slice(1); // ".example.com"
      if (
        suffix.length > 1 &&
        parsed.hostname.endsWith(suffix) &&
        parsed.hostname.length > suffix.length
      ) {
        return true;
      }
      continue;
    }
    const allowedParsed = parseHostHeader(allowed);
    if (!allowedParsed) continue;
    if (allowedParsed.hostname !== parsed.hostname) continue;
    if (allowedParsed.port === null || allowedParsed.port === parsed.port) return true;
  }
  return false;
}

function matchesAllowedOrigin(
  url: URL,
  normalized: string,
  allowedOrigins: readonly string[],
): boolean {
  for (const allowed of allowedOrigins) {
    const normalizedAllowed = normalizeOrigin(allowed);
    if (!normalizedAllowed || normalizedAllowed === "*") continue;
    if (normalizedAllowed === normalized) return true;
    if (normalizedAllowed.includes("://*.")) {
      const match = /^(https?):\/\/\*\.([^/:]+)(?::(\d{1,5}))?$/.exec(normalizedAllowed);
      if (match) {
        const scheme = `${match[1]}:`;
        const baseDomain = match[2]!;
        const requiredPort = match[3];
        const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
        if (url.protocol !== scheme) continue;
        if (!host.endsWith(`.${baseDomain}`) || host.length <= baseDomain.length + 1) continue;
        if (requiredPort !== undefined) {
          if (url.port !== requiredPort) continue;
        } else {
          const defaultPort = scheme === "https:" ? "443" : "80";
          if (url.port !== "" && url.port !== defaultPort) continue;
        }
        return true;
      }
    }
  }
  return false;
}

/**
 * True when the origin matches an allowlist entry LITERALLY (no wildcards).
 * Exact entries are honored for any scheme so the Capacitor WebView origins
 * (`capacitor://localhost`, whose `URL.origin` is `null` in Node) receive
 * scoped CORS reflection; wildcard (`*.`) entries keep matching http(s) only.
 */
function isExactAllowlistedOrigin(
  normalized: string,
  canonical: string | null,
  allowedOrigins: readonly string[],
): boolean {
  for (const allowed of allowedOrigins) {
    const normalizedAllowed = normalizeOrigin(allowed);
    if (!normalizedAllowed || normalizedAllowed === "*") continue;
    if (normalizedAllowed === normalized) return true;
    if (canonical !== null && normalizedAllowed === canonical) return true;
  }
  return false;
}

/**
 * Return the normalized Origin header ONLY when it matches an explicit entry
 * in `allowedOrigins` (exact entries for any scheme, wildcards for http(s)).
 * Never returns `*`, `null`, or `file://`.
 */
export function isExplicitlyAllowedOrigin(
  origin: string | undefined | null,
  allowedOrigins: readonly string[],
): string | null {
  if (origin === undefined || origin === null || allowedOrigins.length === 0) return null;
  const trimmed = String(origin).trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "null" || lower.startsWith("file://")) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;

  const normalized = normalizeOrigin(trimmed);
  // Opaque origins (e.g. `capacitor://localhost`) serialize as the STRING "null";
  // treat those as “no canonical” and fall back to the raw normalized origin.
  const canonical =
    typeof url.origin === "string" && url.origin !== "null" ? normalizeOrigin(url.origin) : null;
  if (isExactAllowlistedOrigin(normalized, canonical, allowedOrigins)) {
    return canonical ?? normalized;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (
    !matchesAllowedOrigin(url, normalized, allowedOrigins) &&
    !(canonical !== null && matchesAllowedOrigin(url, canonical, allowedOrigins))
  ) {
    return null;
  }
  return canonical ?? normalized;
}

/**
 * CSRF Origin guard for mutating requests: absent Origin is allowed; same
 * origin (matching Host header), loopback dev console ports 5173/4317,
 * Electron `file://`/`null`, and explicit allowlist origins are allowed.
 */
export function isOriginAllowed(
  origin: string | undefined | null,
  opts: { hostHeader?: string | null; allowedOrigins?: readonly string[] } = {},
): boolean {
  if (origin === undefined || origin === null) return true;
  const trimmed = String(origin).trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (lower === "null" || lower.startsWith("file://")) return true;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }

  const normalized = normalizeOrigin(trimmed);
  // Opaque origins serialize as the STRING "null" — never a usable canonical.
  const canonical =
    typeof url.origin === "string" && url.origin !== "null" ? normalizeOrigin(url.origin) : null;
  // Exact allowlist entries pass for any scheme (Capacitor WebView origins
  // such as `capacitor://localhost`); this also covers the `/ws` upgrade.
  if (isExactAllowlistedOrigin(normalized, canonical, opts.allowedOrigins ?? [])) {
    return true;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return false;

  if (matchesAllowedOrigin(url, normalized, opts.allowedOrigins ?? [])) {
    return true;
  }

  const originHostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const explicitPort = url.port;
  if (isLoopbackHostname(originHostname) && (explicitPort === "5173" || explicitPort === "4317")) {
    return true;
  }

  if (opts.hostHeader) {
    const parsedHost = parseHostHeader(opts.hostHeader);
    if (parsedHost && parsedHost.hostname === originHostname) {
      const originPort = explicitPort || (url.protocol === "https:" ? "443" : "80");
      if (parsedHost.port !== null) return originPort === parsedHost.port;
      // HTTPS reverse proxy (Tailscale serve) forwards Host without a port.
      return originPort === "80" || originPort === "443";
    }
  }
  return false;
}

/**
 * True when the Host guard should be enforced. Bound loopback (127.x,
 * localhost, ::1), Unix sockets, and pre-listen/inject (address unavailable)
 * all enforce; a wildcard/LAN bind does not.
 */
export function isLoopbackListenAddress(address: unknown): boolean {
  if (address === null || address === undefined) return true;
  if (typeof address === "string") return true;
  const addr = (address as { address?: unknown }).address;
  if (typeof addr !== "string" || addr.trim().length === 0) return true;
  return isLoopbackHostname(addr.trim());
}

/** `SAMEORIGIN` only for explicitly allowed preview paths; `DENY` otherwise. */
export function frameOptionForPath(pathWithQuery: string): "DENY" | "SAMEORIGIN" {
  const raw = String(pathWithQuery ?? "/");
  const q = raw.indexOf("?");
  const path = q >= 0 ? raw.slice(0, q) : raw;
  return /(^|\/)preview(\/|$)/i.test(path) || /^\/api\/artifacts\/[^/]+\/?$/i.test(path)
    ? "SAMEORIGIN"
    : "DENY";
}

/** Security headers applied to every response by the `onSend` hook. */
export function securityHeadersForPath(pathWithQuery: string): Record<string, string> {
  const raw = String(pathWithQuery ?? "/");
  const q = raw.indexOf("?");
  const path = q >= 0 ? raw.slice(0, q) : raw;
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": frameOptionForPath(path),
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (path === "/mcp" || path.startsWith("/api/")) {
    headers["Cache-Control"] = "no-store";
  }
  return headers;
}

export interface RateLimitRule {
  bucket: string;
  limit: number;
  windowMs: number;
  test: (method: string, path: string) => boolean;
}

export const DEFAULT_RATE_LIMIT_RULES: readonly RateLimitRule[] = [
  {
    bucket: "waitlist",
    limit: WAITLIST_RATE_LIMIT,
    windowMs: 60_000,
    test: (method, path) => method === "POST" && path === "/api/waitlist",
  },
  {
    bucket: "secrets",
    limit: 60,
    windowMs: 60_000,
    test: (_method, path) => path === "/api/secrets" || path.startsWith("/api/secrets/"),
  },
  {
    bucket: "mcp-token",
    limit: 5,
    windowMs: 60_000,
    test: (method, path) => method === "POST" && path === "/api/mcp/expose/rotate-token",
  },
  {
    bucket: "ssh-exec",
    limit: 20,
    windowMs: 60_000,
    test: (method, path) => method === "POST" && /^\/api\/connections\/ssh\/[^/]+\/exec$/.test(path),
  },
  {
    bucket: "mcp-http",
    limit: 60,
    windowMs: 60_000,
    test: (_method, path) => path === "/mcp",
  },
];

export function matchRateLimitRule(
  method: string,
  path: string,
  rules: readonly RateLimitRule[] = DEFAULT_RATE_LIMIT_RULES,
): RateLimitRule | null {
  const upper = method.toUpperCase();
  for (const rule of rules) {
    if (rule.test(upper, path)) return rule;
  }
  return null;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/** In-memory sliding-window rate limiter keyed by bucket + client IP. */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  consume(
    key: string,
    rule: { limit: number; windowMs: number },
    nowMs: number = Date.now(),
  ): RateLimitDecision {
    const limit = Math.max(1, Math.floor(rule.limit));
    const windowMs = Math.max(1, Math.floor(rule.windowMs));
    const windowStart = nowMs - windowMs;
    const existing = this.hits.get(key) ?? [];
    const recent = existing.filter((ts) => ts > windowStart);
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? nowMs;
      const retryMs = Math.max(0, oldest + windowMs - nowMs);
      return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
    }
    recent.push(nowMs);
    this.hits.set(key, recent);
    this.pruneIfNeeded(nowMs);
    return { allowed: true, remaining: Math.max(0, limit - recent.length), retryAfterSec: 0 };
  }

  reset(): void {
    this.hits.clear();
  }

  /** Clear only buckets whose key starts with `prefix` (e.g. `relay-handshake:`). */
  resetPrefix(prefix: string): void {
    for (const key of this.hits.keys()) {
      if (key.startsWith(prefix)) this.hits.delete(key);
    }
  }

  size(): number {
    return this.hits.size;
  }

  private pruneIfNeeded(nowMs: number): void {
    if (this.hits.size <= 2000) return;
    const cutoff = nowMs - 10 * 60_000;
    for (const [key, timestamps] of this.hits) {
      const last = timestamps[timestamps.length - 1];
      if (last === undefined || last < cutoff) this.hits.delete(key);
    }
  }
}

export interface HttpGuardsOptions {
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  /** Dynamic allowlist sources evaluated per request (e.g. mesh settings). */
  getAllowedHosts?: () => readonly string[] | undefined;
  getAllowedOrigins?: () => readonly string[] | undefined;
  rateLimiter?: SlidingWindowRateLimiter;
  rules?: readonly RateLimitRule[];
  /** Override Host-guard activation (tests). */
  enforceHostGuard?: () => boolean;
  /** Injectable clock for rate-limit tests. */
  now?: () => number;
  /** Injectable listen-address lookup (tests). */
  getListenAddress?: () => unknown;
}

function requestPath(req: FastifyRequest): string {
  const rawUrl = req.raw.url ?? req.url ?? "/";
  const q = rawUrl.indexOf("?");
  return q >= 0 ? rawUrl.slice(0, q) : rawUrl;
}

function appendVaryOrigin(reply: FastifyReply): void {
  const existing = reply.getHeader("vary");
  if (!existing) {
    reply.header("Vary", "Origin");
    return;
  }
  const values = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  const tokens = values
    .flatMap((v) => v.split(","))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  if (!tokens.includes("origin")) {
    reply.header("Vary", [...values, "Origin"].join(", "));
  }
}

function denyHost(reply: FastifyReply) {
  return reply.code(403).send({ statusCode: 403, error: "forbidden host" });
}

function denyOrigin(reply: FastifyReply) {
  return reply.code(403).send({ statusCode: 403, error: "cross-origin request rejected" });
}

/**
 * Install security headers (`onSend`), Host / DNS-rebinding guard, Origin /
 * CSRF guard, and sliding-window rate limits (`onRequest`). Returns the
 * limiter instance for tests/diagnostics.
 */
export function installHttpGuards(
  app: FastifyInstance,
  opts: HttpGuardsOptions = {},
): SlidingWindowRateLimiter {
  const allowedHosts = opts.allowedHosts ?? parseAllowedHosts(process.env.NOODLECUP_ALLOWED_HOSTS);
  const allowedOrigins = opts.allowedOrigins ?? parseOriginList(process.env.NOODLECUP_ALLOWED_ORIGINS);
  const limiter = opts.rateLimiter ?? new SlidingWindowRateLimiter();
  const rules = opts.rules ?? DEFAULT_RATE_LIMIT_RULES;
  const getListenAddress = opts.getListenAddress ?? (() => app.server.address());
  const enforceHost = opts.enforceHostGuard ?? (() => isLoopbackListenAddress(getListenAddress()));

  app.addHook("onRequest", async (req, reply) => {
    const method = req.method.toUpperCase();
    const path = requestPath(req);
    const hostHeader = typeof req.headers.host === "string" ? req.headers.host : undefined;
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const activeHosts = [...allowedHosts, ...(opts.getAllowedHosts?.() ?? [])];
    const activeOrigins = [...allowedOrigins, ...(opts.getAllowedOrigins?.() ?? [])];

    if (enforceHost() && !isHostHeaderAllowed(hostHeader, { allowedHosts: activeHosts })) {
      return denyHost(reply);
    }
    if (method === "OPTIONS") {
      const matchedOrigin = isExplicitlyAllowedOrigin(origin, activeOrigins);
      if (matchedOrigin) {
        reply.header("Access-Control-Allow-Origin", matchedOrigin);
        reply.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
        reply.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
        reply.header("Access-Control-Allow-Credentials", "true");
        reply.header("Access-Control-Max-Age", "600");
        appendVaryOrigin(reply);
        return reply.code(204).send();
      }
    }
    if (MUTATING_METHODS.has(method)) {
      if (
        !isOriginAllowed(origin, {
          ...(hostHeader !== undefined ? { hostHeader } : {}),
          allowedOrigins: activeOrigins,
        })
      ) {
        return denyOrigin(reply);
      }
    }
    const rule = matchRateLimitRule(method, path, rules);
    if (rule) {
      const ip = req.ip || req.socket?.remoteAddress || "unknown";
      const decision = limiter.consume(`${rule.bucket}:${ip}`, rule, opts.now ? opts.now() : undefined);
      if (!decision.allowed) {
        reply.header("Retry-After", String(decision.retryAfterSec));
        return reply.code(429).send({ statusCode: 429, error: "too many requests" });
      }
    }
    return undefined;
  });

  app.addHook("onSend", async (req, reply, payload) => {
    const headers = securityHeadersForPath(requestPath(req));
    for (const [name, value] of Object.entries(headers)) {
      reply.header(name, value);
    }
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const activeOrigins = [...allowedOrigins, ...(opts.getAllowedOrigins?.() ?? [])];
    const matchedOrigin = isExplicitlyAllowedOrigin(origin, activeOrigins);
    if (matchedOrigin) {
      reply.header("Access-Control-Allow-Origin", matchedOrigin);
      reply.header("Access-Control-Allow-Credentials", "true");
      appendVaryOrigin(reply);
    }
    return payload;
  });

  return limiter;
}
