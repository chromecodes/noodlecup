import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { McpServerRecord } from "@noodlecup/domain";
import type { SecretStore } from "../secrets/store.js";
import { isLoopbackHostname } from "../security/http-guards.js";
import {
  mcpOauthAccessTokenRef,
  mcpOauthClientSecretRef,
  mcpOauthExpiresAtRef,
  mcpOauthRefreshTokenRef,
} from "./mcp-gateway.js";

/** Pending OAuth state lifetime (10 minutes, one-use). */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;
/** Refresh tokens that expire within this window before use. */
export const OAUTH_EXPIRY_SKEW_MS = 60_000;
const DEFAULT_TOKEN_TIMEOUT_MS = 15_000;

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
}

/** CSPRNG PKCE verifier (43 chars base64url from 32 bytes) + S256 challenge. */
export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge, codeChallengeMethod: "S256" };
}

/** CSPRNG opaque OAuth `state` value. */
export function generateOauthState(): string {
  return randomBytes(24).toString("base64url");
}

export type OauthUrlValidation =
  | { ok: true; url: URL }
  | { ok: false; error: string };

/**
 * OAuth URLs must be `https://` or loopback `http://` only (no embedded
 * credentials). Used for authorization + token endpoints and redirect URIs.
 */
export function validateOauthUrl(raw: string): OauthUrlValidation {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, error: "OAuth URL is required" };
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: "invalid OAuth URL" };
  }
  if (url.username || url.password) {
    return { ok: false, error: "OAuth URL must not contain credentials" };
  }
  if (url.protocol === "https:") {
    return { ok: true, url };
  }
  if (url.protocol === "http:") {
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (isLoopbackHostname(hostname)) return { ok: true, url };
    return { ok: false, error: "OAuth URL must use https (or http on loopback)" };
  }
  return { ok: false, error: "OAuth URL must use https (or http on loopback)" };
}

export interface OauthStateEntry {
  state: string;
  serverId: string;
  codeVerifier: string;
  redirectUri: string;
  tokenUrl: string;
  createdAt: number;
  expiresAt: number;
}

export type OauthStateConsumeResult =
  | { ok: true; entry: OauthStateEntry }
  | { ok: false; reason: "missing" | "mismatch" | "expired" };

export interface OauthStateStoreOptions {
  ttlMs?: number;
  now?: () => number;
  maxEntries?: number;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Constant-time comparison of two state strings via fixed-length SHA-256 digests. */
export function timingSafeStateEqual(a: string, b: string): boolean {
  const da = sha256(a);
  const db = sha256(b);
  return timingSafeEqual(da, db);
}

/**
 * Transient in-memory store for pending OAuth flows. Entries are keyed by
 * server + state and consumed exactly once; expired entries are pruned lazily.
 */
export class McpOauthStateStore {
  private readonly entries = new Map<string, OauthStateEntry>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(opts: OauthStateStoreOptions = {}) {
    this.ttlMs = opts.ttlMs ?? OAUTH_STATE_TTL_MS;
    this.now = opts.now ?? (() => Date.now());
    this.maxEntries = opts.maxEntries ?? 256;
  }

  create(input: { serverId: string; codeVerifier: string; redirectUri: string; tokenUrl: string }): OauthStateEntry {
    const ts = this.now();
    this.prune(ts);
    // One pending flow per server keeps the map bounded and avoids stale state reuse.
    for (const [key, entry] of this.entries) {
      if (entry.serverId === input.serverId) this.entries.delete(key);
    }
    const entry: OauthStateEntry = {
      state: generateOauthState(),
      serverId: input.serverId,
      codeVerifier: input.codeVerifier,
      redirectUri: input.redirectUri,
      tokenUrl: input.tokenUrl,
      createdAt: ts,
      expiresAt: ts + this.ttlMs,
    };
    this.entries.set(entry.state, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return entry;
  }

  consume(
    inputState: string | undefined | null,
    opts: { serverId?: string; now?: number } = {},
  ): OauthStateConsumeResult {
    const ts = opts.now ?? this.now();
    if (typeof inputState !== "string" || inputState.length === 0) {
      return { ok: false, reason: "missing" };
    }
    let matchedKey: string | null = null;
    let matched: OauthStateEntry | null = null;
    for (const [key, entry] of this.entries) {
      // Compare every candidate in constant time (no early exit on match).
      if (timingSafeStateEqual(inputState, entry.state)) {
        matchedKey = key;
        matched = entry;
      }
    }
    if (matchedKey === null || matched === null) {
      return { ok: false, reason: "mismatch" };
    }
    // One-use: always delete once matched, including expired entries.
    this.entries.delete(matchedKey);
    if (ts >= matched.expiresAt) {
      return { ok: false, reason: "expired" };
    }
    if (opts.serverId !== undefined && matched.serverId !== opts.serverId) {
      return { ok: false, reason: "mismatch" };
    }
    return { ok: true, entry: matched };
  }

  hasPending(serverId: string): boolean {
    for (const entry of this.entries.values()) {
      if (entry.serverId === serverId) return true;
    }
    return false;
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }

  private prune(nowMs: number): void {
    for (const [key, entry] of this.entries) {
      if (nowMs >= entry.expiresAt) this.entries.delete(key);
    }
  }
}

export type McpOauthStartResult =
  | { ok: true; authUrl: string; state: string }
  | { ok: false; statusCode: number; error: string };

/**
 * Build the authorization URL for a server's OAuth 2.0 PKCE flow and remember
 * the verifier transiently in the state store. Never returns or logs secrets.
 */
export function startMcpOauthFlow(
  server: McpServerRecord,
  stateStore: McpOauthStateStore,
  opts: { redirectUri: string; now?: number },
): McpOauthStartResult {
  const clientId = server.oauthClientId?.trim() ?? "";
  if (!server.oauthAuthUrl || !server.oauthTokenUrl) {
    return { ok: false, statusCode: 400, error: "MCP server OAuth endpoints are not configured" };
  }
  if (!clientId) {
    return { ok: false, statusCode: 400, error: "MCP server oauthClientId is not configured" };
  }
  const authCheck = validateOauthUrl(server.oauthAuthUrl);
  if (!authCheck.ok) {
    return { ok: false, statusCode: 400, error: `invalid OAuth authorization URL: ${authCheck.error}` };
  }
  const tokenCheck = validateOauthUrl(server.oauthTokenUrl);
  if (!tokenCheck.ok) {
    return { ok: false, statusCode: 400, error: `invalid OAuth token URL: ${tokenCheck.error}` };
  }
  const redirectCheck = validateOauthUrl(opts.redirectUri);
  if (!redirectCheck.ok) {
    return { ok: false, statusCode: 400, error: `invalid OAuth redirect URI: ${redirectCheck.error}` };
  }

  const pkce = generatePkcePair();
  const entry = stateStore.create({
    serverId: server.id,
    codeVerifier: pkce.codeVerifier,
    redirectUri: redirectCheck.url.toString(),
    tokenUrl: tokenCheck.url.toString(),
  });

  const authUrl = new URL(authCheck.url.toString());
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectCheck.url.toString());
  authUrl.searchParams.set("state", entry.state);
  authUrl.searchParams.set("code_challenge", pkce.codeChallenge);
  authUrl.searchParams.set("code_challenge_method", pkce.codeChallengeMethod);
  if (server.oauthScopes.length > 0) {
    authUrl.searchParams.set("scope", server.oauthScopes.join(" "));
  }
  if (server.oauthResourceUrl && validateOauthUrl(server.oauthResourceUrl).ok) {
    // RFC 8707 resource indicator required by several remote MCP OAuth servers.
    authUrl.searchParams.set("resource", server.oauthResourceUrl);
  }
  return { ok: true, authUrl: authUrl.toString(), state: entry.state };
}

export type OauthFetch = typeof fetch;

export interface OauthTokenRequestOptions {
  fetchImpl?: OauthFetch;
  timeoutMs?: number;
  now?: () => number;
}

type TokenResponseBody = {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  token_type?: unknown;
  scope?: unknown;
  error?: unknown;
  error_description?: unknown;
};

export type OauthExchangeResult =
  | { ok: true; expiresAt: number | null; hasRefreshToken: boolean }
  | { ok: false; error: string };

export type OauthRefreshResult =
  | { ok: true; refreshed: true; expiresAt: number | null }
  | { ok: true; refreshed: false; reason: "fresh" | "no_refresh_token" }
  | { ok: false; error: string };

function parseExpiresIn(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  // Cap absurd lifetimes at 10 years to avoid overflow.
  return Math.min(Math.floor(n), 10 * 365 * 24 * 60 * 60);
}

export function parseStoredExpiresAt(raw: string | null): number | null {
  if (raw === null || raw.trim().length === 0) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** True when a token is already expired or expires inside the refresh skew. */
export function shouldRefreshOauthToken(
  expiresAt: number | null,
  now: number = Date.now(),
  skewMs: number = OAUTH_EXPIRY_SKEW_MS,
): boolean {
  if (expiresAt === null) return false;
  return expiresAt <= now + skewMs;
}

async function postTokenRequest(
  tokenUrl: string,
  body: URLSearchParams,
  opts: OauthTokenRequestOptions,
): Promise<{ ok: true; body: TokenResponseBody } | { ok: false; error: string }> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "fetch is not available for OAuth token exchange" };
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TOKEN_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
      signal: controller.signal,
    });
    let parsed: TokenResponseBody = {};
    try {
      const text = await res.text();
      const json = text ? JSON.parse(text) : {};
      if (json && typeof json === "object" && !Array.isArray(json)) parsed = json as TokenResponseBody;
    } catch {
      return { ok: false, error: `OAuth token endpoint returned unreadable response (HTTP ${res.status})` };
    }
    if (!res.ok || typeof parsed.error === "string") {
      const code =
        typeof parsed.error === "string" && parsed.error.trim()
          ? `: ${parsed.error.trim().slice(0, 80)}`
          : "";
      return { ok: false, error: `OAuth token request failed (HTTP ${res.status})${code}` };
    }
    return { ok: true, body: parsed };
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError";
    return { ok: false, error: aborted ? "OAuth token request timed out" : "OAuth token request failed" };
  } finally {
    clearTimeout(timer);
  }
}

async function storeTokenPayload(
  serverId: string,
  body: TokenResponseBody,
  secretStore: SecretStore,
  opts: { nowMs: number; preserveRefreshToken: boolean },
): Promise<OauthExchangeResult> {
  const accessToken = typeof body.access_token === "string" ? body.access_token : "";
  if (!accessToken) return { ok: false, error: "OAuth token response missing access_token" };
  const refreshToken = typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : null;
  const expiresInSec = parseExpiresIn(body.expires_in);
  const expiresAt = expiresInSec !== null ? opts.nowMs + expiresInSec * 1000 : null;

  await secretStore.set(mcpOauthAccessTokenRef(serverId), accessToken);
  if (refreshToken !== null) {
    await secretStore.set(mcpOauthRefreshTokenRef(serverId), refreshToken);
  } else if (!opts.preserveRefreshToken) {
    await secretStore.delete(mcpOauthRefreshTokenRef(serverId)).catch(() => {});
  }
  if (expiresAt !== null) {
    await secretStore.set(mcpOauthExpiresAtRef(serverId), String(expiresAt));
  } else {
    // Unknown lifetime: drop any stale expiry so the gateway does not treat a
    // freshly refreshed token as immediately expired.
    await secretStore.delete(mcpOauthExpiresAtRef(serverId)).catch(() => {});
  }
  return { ok: true, expiresAt, hasRefreshToken: refreshToken !== null };
}

export interface OauthExchangeParams {
  code: string;
  redirectUri: string;
  codeVerifier: string;
}

/**
 * Exchange an authorization code (+ PKCE verifier and optional stored client
 * secret) for tokens. All tokens are written only to `SecretStore`; the
 * returned summary never contains token material.
 */
export async function exchangeMcpOauthCode(
  server: McpServerRecord,
  params: OauthExchangeParams,
  secretStore: SecretStore,
  opts: OauthTokenRequestOptions = {},
): Promise<OauthExchangeResult> {
  const tokenCheck = validateOauthUrl(server.oauthTokenUrl ?? "");
  if (!tokenCheck.ok) return { ok: false, error: `invalid OAuth token URL: ${tokenCheck.error}` };
  if (!params.code) return { ok: false, error: "missing authorization code" };
  if (!params.codeVerifier) return { ok: false, error: "missing PKCE code verifier" };
  const redirectCheck = validateOauthUrl(params.redirectUri);
  if (!redirectCheck.ok) return { ok: false, error: `invalid OAuth redirect URI: ${redirectCheck.error}` };

  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", params.code);
  body.set("redirect_uri", redirectCheck.url.toString());
  body.set("code_verifier", params.codeVerifier);
  if (server.oauthClientId) body.set("client_id", server.oauthClientId);
  const clientSecret = await secretStore.get(mcpOauthClientSecretRef(server.id));
  if (clientSecret) body.set("client_secret", clientSecret);

  const res = await postTokenRequest(tokenCheck.url.toString(), body, opts);
  if (!res.ok) return { ok: false, error: res.error };
  return storeTokenPayload(server.id, res.body, secretStore, {
    nowMs: (opts.now ?? Date.now)(),
    preserveRefreshToken: false,
  });
}

/**
 * Refresh an OAuth access token when it is expired/near expiry (or `force`).
 * Skips quietly when no refresh token exists or the token is still fresh.
 */
export async function refreshMcpOauthToken(
  server: McpServerRecord,
  secretStore: SecretStore,
  opts: OauthTokenRequestOptions & { force?: boolean } = {},
): Promise<OauthRefreshResult> {
  const nowMs = (opts.now ?? Date.now)();
  if (!opts.force) {
    const storedExpiresAt = parseStoredExpiresAt(await secretStore.get(mcpOauthExpiresAtRef(server.id)));
    if (!shouldRefreshOauthToken(storedExpiresAt, nowMs, OAUTH_EXPIRY_SKEW_MS)) {
      return { ok: true, refreshed: false, reason: "fresh" };
    }
  }
  const refreshToken = await secretStore.get(mcpOauthRefreshTokenRef(server.id));
  if (!refreshToken) return { ok: true, refreshed: false, reason: "no_refresh_token" };
  if (!server.oauthTokenUrl) return { ok: false, error: "MCP server oauthTokenUrl is not configured" };
  const tokenCheck = validateOauthUrl(server.oauthTokenUrl);
  if (!tokenCheck.ok) return { ok: false, error: `invalid OAuth token URL: ${tokenCheck.error}` };

  const body = new URLSearchParams();
  body.set("grant_type", "refresh_token");
  body.set("refresh_token", refreshToken);
  if (server.oauthClientId) body.set("client_id", server.oauthClientId);
  const clientSecret = await secretStore.get(mcpOauthClientSecretRef(server.id));
  if (clientSecret) body.set("client_secret", clientSecret);

  const res = await postTokenRequest(tokenCheck.url.toString(), body, opts);
  if (!res.ok) return { ok: false, error: res.error };
  const stored = await storeTokenPayload(server.id, res.body, secretStore, {
    nowMs,
    preserveRefreshToken: true,
  });
  if (!stored.ok) return stored;
  return { ok: true, refreshed: true, expiresAt: stored.expiresAt };
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Minimal static callback confirmation page. Never interpolates query params,
 * tokens, or error details; only an escaped server name and static copy.
 */
export function renderOauthCallbackHtml(opts: { ok: boolean; serverName?: string | null }): string {
  const name = opts.serverName ? escapeHtml(opts.serverName.trim().slice(0, 120)) : "";
  const title = opts.ok ? "OAuth connected" : "OAuth failed";
  const detail = opts.ok
    ? `${name ? `${name} is` : "The MCP server is"} connected. You can close this window.`
    : "The OAuth callback could not be completed. Return to Noodlecup and try again.";
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${title}</title></head>` +
    `<body style="font-family:system-ui,sans-serif;background:#09090b;color:#fafafa;padding:2rem">` +
    `<h1 style="font-size:1.25rem">${title}</h1><p>${detail}</p></body></html>`
  );
}
