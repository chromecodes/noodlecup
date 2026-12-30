import { validateOauthUrl, type OauthFetch } from "./mcp-oauth.js";

/**
 * Pure, SSRF-safe OAuth 2.0 discovery, Dynamic Client Registration (RFC 7591),
 * and best-effort revocation (RFC 7009) client for external MCP servers.
 *
 * Security invariants:
 * - Every discovered or caller-supplied endpoint passes `validateOauthUrl`
 *   (`https://` only, or loopback `http://`; zero embedded credentials).
 * - Never logs or embeds raw access tokens, refresh tokens, or client secrets
 *   in returned error strings.
 */

const DEFAULT_TIMEOUT_MS = 10_000;

export interface DiscoveredOauthMetadata {
  issuer: string | null;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  revocationEndpoint: string | null;
  resourceUrl: string | null;
  scopesSupported: string[];
  supportsPkceS256: boolean;
}

export type DiscoverOauthResult =
  | { ok: true; metadata: DiscoveredOauthMetadata }
  | {
      ok: false;
      reason:
        | "invalid_server_url"
        | "no_metadata_found"
        | "invalid_endpoint_url"
        | "network_error";
      error: string;
    };

export interface DynamicClientRegistrationResult {
  ok: true;
  clientId: string;
  clientSecret: string | null;
  scopes: string[];
}

export type DcrOutcome =
  | DynamicClientRegistrationResult
  | {
      ok: false;
      reason: "invalid_registration_url" | "confidential_required" | "rejected" | "network_error";
      error: string;
    };

export interface DiscoveryOptions {
  fetchImpl?: OauthFetch;
  timeoutMs?: number;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()))];
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * Parse `resource_metadata="..."` from a `WWW-Authenticate` Bearer challenge header
 * (RFC 9728 §5.1). Returns `null` when absent or malformed.
 */
export function parseWwwAuthenticateResourceMetadata(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /\bresource_metadata\s*=\s*(?:"([^"]+)"|([^\s,]+))/i.exec(header);
  const candidate = (match?.[1] ?? match?.[2] ?? "").trim();
  return candidate.length > 0 ? candidate : null;
}

async function fetchJsonSafe(
  url: string,
  fetchImpl: OauthFetch,
  timeoutMs: number,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status?: number }> {
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, status: res.status };
    const json: unknown = await res.json();
    if (!isObject(json)) return { ok: false, status: res.status };
    return { ok: true, data: json };
  } catch {
    return { ok: false };
  }
}

function protectedResourceCandidates(serverUrl: URL, fromHeader: string | null): string[] {
  const out: string[] = [];
  if (fromHeader) out.push(fromHeader);
  const origin = serverUrl.origin;
  const trimmedPath = serverUrl.pathname.replace(/\/+$/, "");
  if (trimmedPath && trimmedPath !== "/") {
    out.push(`${origin}/.well-known/oauth-protected-resource${trimmedPath}`);
  }
  out.push(`${origin}/.well-known/oauth-protected-resource`);
  return [...new Set(out)];
}

function authServerMetadataCandidates(issuerOrOrigin: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(issuerOrOrigin);
  } catch {
    return [];
  }
  const origin = parsed.origin;
  const trimmedPath = parsed.pathname.replace(/\/+$/, "");
  const out: string[] = [];
  if (trimmedPath && trimmedPath !== "/") {
    out.push(`${origin}/.well-known/oauth-authorization-server${trimmedPath}`);
    out.push(`${origin}/.well-known/openid-configuration${trimmedPath}`);
    out.push(`${origin}${trimmedPath}/.well-known/openid-configuration`);
  }
  out.push(`${origin}/.well-known/oauth-authorization-server`);
  out.push(`${origin}/.well-known/openid-configuration`);
  return [...new Set(out)];
}

/**
 * Discover OAuth 2.0 endpoints for a remote HTTP MCP server using RFC 9728
 * (Protected Resource Metadata) and RFC 8414 / OIDC Discovery.
 */
export async function discoverMcpOauthMetadata(
  serverUrlRaw: string,
  opts: DiscoveryOptions = {},
): Promise<DiscoverOauthResult> {
  const serverCheck = validateOauthUrl(serverUrlRaw);
  if (!serverCheck.ok) {
    return { ok: false, reason: "invalid_server_url", error: serverCheck.error };
  }
  const serverUrl = serverCheck.url;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // 1. Optional unauthenticated probe to read `WWW-Authenticate: Bearer resource_metadata=...`
  let headerMetaUrl: string | null = null;
  try {
    const probe = await fetchImpl(serverUrl.toString(), {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "noodlecup", version: "0.1.0" } } }),
      signal: AbortSignal.timeout(Math.min(timeoutMs, 5_000)),
    });
    const wwwAuth = probe.headers.get("www-authenticate");
    const parsedHeader = parseWwwAuthenticateResourceMetadata(wwwAuth);
    if (parsedHeader && validateOauthUrl(parsedHeader).ok) {
      headerMetaUrl = parsedHeader;
    }
  } catch {
    // Probe is best-effort; continue to well-known URLs.
  }

  // 2. Try RFC 9728 Protected Resource Metadata
  let authServers: string[] = [];
  let resourceUrl: string | null = null;
  let resourceScopes: string[] = [];

  for (const candidate of protectedResourceCandidates(serverUrl, headerMetaUrl)) {
    if (!validateOauthUrl(candidate).ok) continue;
    const res = await fetchJsonSafe(candidate, fetchImpl, timeoutMs);
    if (!res.ok) continue;
    const servers = asStringArray(res.data.authorization_servers);
    if (servers.length > 0) {
      authServers = servers.filter((u) => validateOauthUrl(u).ok);
    }
    resourceUrl = asString(res.data.resource) ?? serverUrl.toString();
    resourceScopes = asStringArray(res.data.scopes_supported);
    if (authServers.length > 0) break;
  }

  // Fallback: try server origin directly as authorization server.
  if (authServers.length === 0) {
    authServers = [serverUrl.origin];
  }

  // 3. Try RFC 8414 / OIDC authorization server metadata
  for (const issuerCandidate of authServers) {
    for (const metaUrl of authServerMetadataCandidates(issuerCandidate)) {
      if (!validateOauthUrl(metaUrl).ok) continue;
      const res = await fetchJsonSafe(metaUrl, fetchImpl, timeoutMs);
      if (!res.ok) continue;
      const authorizationEndpoint = asString(res.data.authorization_endpoint);
      const tokenEndpoint = asString(res.data.token_endpoint);
      if (!authorizationEndpoint || !tokenEndpoint) continue;

      if (!validateOauthUrl(authorizationEndpoint).ok) {
        return {
          ok: false,
          reason: "invalid_endpoint_url",
          error: "Discovered authorization endpoint failed URL validation",
        };
      }
      if (!validateOauthUrl(tokenEndpoint).ok) {
        return {
          ok: false,
          reason: "invalid_endpoint_url",
          error: "Discovered token endpoint failed URL validation",
        };
      }

      const rawReg = asString(res.data.registration_endpoint);
      const registrationEndpoint = rawReg && validateOauthUrl(rawReg).ok ? rawReg : null;
      const rawRev = asString(res.data.revocation_endpoint);
      const revocationEndpoint = rawRev && validateOauthUrl(rawRev).ok ? rawRev : null;
      const methods = asStringArray(res.data.code_challenge_methods_supported);
      const supportsPkceS256 = methods.length === 0 || methods.includes("S256");
      const scopesSupported =
        resourceScopes.length > 0 ? resourceScopes : asStringArray(res.data.scopes_supported);

      return {
        ok: true,
        metadata: {
          issuer: asString(res.data.issuer) ?? issuerCandidate,
          authorizationEndpoint,
          tokenEndpoint,
          registrationEndpoint,
          revocationEndpoint,
          resourceUrl: resourceUrl ?? serverUrl.toString(),
          scopesSupported,
          supportsPkceS256,
        },
      };
    }
  }

  return {
    ok: false,
    reason: "no_metadata_found",
    error: "Could not discover OAuth metadata for this MCP server. Enter the OAuth Client ID and endpoints manually or use an API key header.",
  };
}

/**
 * Register a public PKCE OAuth client via RFC 7591 Dynamic Client Registration.
 * Returns `clientSecret` strictly for immediate write into `SecretStore`.
 */
export async function registerDynamicOauthClient(
  registrationUrl: string,
  input: { redirectUri: string; clientName?: string; scopes?: string[] },
  opts: DiscoveryOptions = {},
): Promise<DcrOutcome> {
  const regCheck = validateOauthUrl(registrationUrl);
  if (!regCheck.ok) {
    return { ok: false, reason: "invalid_registration_url", error: regCheck.error };
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const body: Record<string, unknown> = {
    client_name: input.clientName ?? "Noodlecup",
    redirect_uris: [input.redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  if (input.scopes && input.scopes.length > 0) {
    body.scope = input.scopes.join(" ");
  }
  try {
    const res = await fetchImpl(regCheck.url.toString(), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      const json: unknown = text ? JSON.parse(text) : {};
      if (isObject(json)) parsed = json;
    } catch {
      parsed = {};
    }
    if (!res.ok) {
      const errCode = asString(parsed.error);
      if (res.status === 400 && errCode && /auth_method|client_secret/i.test(errCode)) {
        return {
          ok: false,
          reason: "confidential_required",
          error: "Provider requires a pre-registered OAuth Client ID and Secret.",
        };
      }
      return {
        ok: false,
        reason: "rejected",
        error: asString(parsed.error_description) ?? errCode ?? `Dynamic client registration failed (HTTP ${res.status})`,
      };
    }
    const clientId = asString(parsed.client_id);
    if (!clientId) {
      return { ok: false, reason: "rejected", error: "Dynamic client registration response missing client_id" };
    }
    const scopeStr = asString(parsed.scope);
    const scopes = scopeStr ? scopeStr.split(/\s+/).filter(Boolean) : [];
    return {
      ok: true,
      clientId,
      clientSecret: asString(parsed.client_secret),
      scopes,
    };
  } catch (e) {
    return {
      ok: false,
      reason: "network_error",
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Best-effort RFC 7009 token revocation. Never throws; returns `true` only when
 * the remote revocation endpoint confirmed HTTP 2xx.
 */
export async function revokeMcpOauthToken(
  revocationUrl: string,
  input: { token: string; tokenTypeHint?: "access_token" | "refresh_token"; clientId?: string | null; clientSecret?: string | null },
  opts: DiscoveryOptions = {},
): Promise<boolean> {
  if (!input.token) return false;
  const check = validateOauthUrl(revocationUrl);
  if (!check.ok) return false;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const form = new URLSearchParams();
  form.set("token", input.token);
  if (input.tokenTypeHint) form.set("token_type_hint", input.tokenTypeHint);
  if (input.clientId) form.set("client_id", input.clientId);
  if (input.clientSecret) form.set("client_secret", input.clientSecret);
  try {
    const res = await fetchImpl(check.url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}
