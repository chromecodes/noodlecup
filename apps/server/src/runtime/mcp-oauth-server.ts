import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Repositories } from "@noodlecup/db";
import type {
  McpOauthClientRecord,
  McpOauthTokenRecord,
  OauthClientRegistrationInput,
} from "@noodlecup/domain";

export const OAUTH_ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
export const OAUTH_REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const OAUTH_AUTH_CODE_TTL_MS = 60 * 1000; // 60 seconds
export const DEFAULT_OAUTH_SCOPES = ["mcp"] as const;

export interface McpOAuthServerOptions {
  repos: Repositories;
  now?: () => number;
  /** Override the public issuer base URL (tests / reverse proxy). */
  baseUrl?: string;
}

export interface OAuthTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface OAuthErrorBody {
  error: string;
  error_description: string;
}

export type OAuthTokenResult =
  | { status: 200; body: OAuthTokenResponse }
  | { status: 400; body: OAuthErrorBody };

export interface AuthCodeEntry {
  code: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  codeChallenge: string;
  expiresAt: number;
}

export interface MintedAuthCode {
  code: string;
  expiresAt: number;
}

export function hashOAuthToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isSafePkceChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9_-]{43,128}$/.test(challenge);
}

/** Verify a PKCE `S256` code verifier against a stored challenge. */
export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  if (!isSafePkceChallenge(challenge)) return false;
  const computed = createHash("sha256").update(verifier, "utf8").digest("base64url");
  const a = Buffer.from(computed, "utf8");
  const b = Buffer.from(challenge, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Dynamic client registration redirect URIs must be absolute credentials-free
 * http(s) URLs; plain HTTP is permitted only for loopback redirects.
 */
export function isValidOAuthRedirectUri(raw: string): boolean {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  if (url.hash) return false;
  if (url.protocol === "http:") {
    const h = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const loopback = h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost");
    if (!loopback) return false;
  }
  return true;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface ConsentRenderParams {
  clientName: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}

/** Minimal self-contained consent page (inline CSS/JS-free, all values escaped). */
export function renderOAuthConsentHtml(params: ConsentRenderParams): string {
  const hidden = (name: string, value: string) =>
    `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorize ${escapeHtml(params.clientName)}</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; background: #0b0b0c; color: #f4f4f5; }
  main { max-width: 480px; margin: 8vh auto; padding: 24px; border: 1px solid #27272a; border-radius: 12px; background: #18181b; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { color: #a1a1aa; font-size: 14px; line-height: 1.5; }
  code { background: #27272a; padding: 2px 6px; border-radius: 4px; }
  ul { padding-left: 20px; color: #d4d4d8; font-size: 14px; }
  .actions { display: flex; gap: 12px; margin-top: 20px; }
  button { flex: 1; padding: 10px 14px; border-radius: 8px; border: 1px solid #3f3f46; font-size: 14px; cursor: pointer; }
  button[value="approve"] { background: #fafafa; color: #09090b; border-color: #fafafa; }
  button[value="deny"] { background: #27272a; color: #f4f4f5; }
</style>
</head>
<body>
<main>
  <h1>Authorize ${escapeHtml(params.clientName)}</h1>
  <p><code>${escapeHtml(params.clientId)}</code> is requesting access to the Noodlecup MCP endpoint on your behalf.</p>
  <p>Requested scopes:</p>
  <ul>${params.scopes.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>
  <p>Redirect URI: <code>${escapeHtml(params.redirectUri)}</code></p>
  <form method="post" action="/oauth/authorize">
    ${hidden("response_type", "code")}
    ${hidden("client_id", params.clientId)}
    ${hidden("redirect_uri", params.redirectUri)}
    ${hidden("scope", params.scopes.join(" "))}
    ${hidden("state", params.state)}
    ${hidden("code_challenge", params.codeChallenge)}
    ${hidden("code_challenge_method", params.codeChallengeMethod)}
    <div class="actions">
      <button type="submit" name="decision" value="approve">Approve</button>
      <button type="submit" name="decision" value="deny">Deny</button>
    </div>
  </form>
</main>
</body>
</html>`;
}

/** Parse an `application/x-www-form-urlencoded` body (string or pre-parsed map). */
export function parseFormBody(body: unknown): URLSearchParams {
  if (typeof body === "string") return new URLSearchParams(body);
  if (body && typeof body === "object") {
    const out = new URLSearchParams();
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
      if (typeof v === "string") out.set(k, v);
      else if (Array.isArray(v)) for (const item of v) if (typeof item === "string") out.append(k, item);
    }
    return out;
  }
  return new URLSearchParams();
}

export function appendOAuthRedirect(
  redirectUri: string,
  params: Record<string, string | undefined>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return url.toString();
}

/**
 * Minimal, dependency-free OAuth 2.0 authorization server for `/mcp`:
 * dynamic client registration, PKCE S256 authorization-code flow with consent,
 * refresh-token rotation, and opaque access tokens stored ONLY as SHA-256
 * hashes in SQLite. Raw tokens are returned once and never logged.
 */
export class McpOAuthServer {
  private readonly repos: Repositories;
  private readonly now: () => number;
  private readonly baseUrl: string | undefined;
  private readonly authCodes = new Map<string, AuthCodeEntry>();

  constructor(opts: McpOAuthServerOptions) {
    this.repos = opts.repos;
    this.now = opts.now ?? (() => Date.now());
    this.baseUrl = opts.baseUrl?.replace(/\/+$/, "");
  }

  defaultScopes(): string[] {
    return [...DEFAULT_OAUTH_SCOPES];
  }

  /** Remove expired in-memory authorization codes (called opportunistically). */
  private pruneAuthCodes(): void {
    const nowMs = this.now();
    for (const [code, entry] of this.authCodes) {
      if (entry.expiresAt <= nowMs) this.authCodes.delete(code);
    }
  }

  protectedResourceMetadata(baseUrl: string): Record<string, unknown> {
    const issuer = baseUrl.replace(/\/+$/, "");
    return {
      resource: `${issuer}/mcp`,
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      scopes_supported: this.defaultScopes(),
    };
  }

  authorizationServerMetadata(baseUrl: string): Record<string, unknown> {
    const issuer = baseUrl.replace(/\/+$/, "");
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: this.defaultScopes(),
    };
  }

  resolveBaseUrl(requestBaseUrl?: string): string {
    if (this.baseUrl) return this.baseUrl;
    if (requestBaseUrl && /^https?:\/\//i.test(requestBaseUrl)) return requestBaseUrl.replace(/\/+$/, "");
    return "http://127.0.0.1:4317";
  }

  registerClient(
    input: OauthClientRegistrationInput,
    baseUrl: string,
  ): { status: 200 | 201; body: Record<string, unknown> } | { status: 400; body: OAuthErrorBody } {
    const redirectUris = input.redirect_uris.map((u) => u.trim());
    if (redirectUris.length === 0 || redirectUris.some((u) => !isValidOAuthRedirectUri(u))) {
      return {
        status: 400,
        body: { error: "invalid_redirect_uri", error_description: "redirect_uris must be https or loopback http URLs" },
      };
    }
    const name = (input.client_name ?? input.name ?? "MCP client").trim().slice(0, 120) || "MCP client";
    const scopes =
      input.scopes && input.scopes.length > 0
        ? [...new Set(input.scopes.map((s) => s.trim()).filter(Boolean))].slice(0, 20)
        : this.defaultScopes();
    const client = this.repos.mcpOauthClients.create({ name, redirectUris, scopes });
    const issuer = this.resolveBaseUrl(baseUrl);
    return {
      status: 201,
      body: {
        client_id: client.id,
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        client_id_issued_at: Math.floor(client.createdAt / 1000),
        scope: client.scopes.join(" "),
        issuer,
      },
    };
  }

  classifyClient(client: McpOauthClientRecord | null): string | null {
    if (!client) return "invalid_client";
    if (client.revokedAt !== null) return "client_revoked";
    return null;
  }

  validateAuthorizeParams(params: URLSearchParams):
    | {
        ok: true;
        client: McpOauthClientRecord;
        redirectUri: string;
        scopes: string[];
        state: string;
        codeChallenge: string;
        codeChallengeMethod: "S256";
      }
    | { ok: false; statusCode: number; error: string; errorDescription: string; redirectUri?: string; state?: string } {
    const clientId = params.get("client_id") ?? "";
    const redirectUri = params.get("redirect_uri") ?? "";
    const responseType = params.get("response_type") ?? "";
    const state = params.get("state") ?? "";
    const codeChallenge = params.get("code_challenge") ?? "";
    const codeChallengeMethod = params.get("code_challenge_method") ?? "";
    const client = this.repos.mcpOauthClients.get(clientId);
    const clientErr = this.classifyClient(client);
    if (!client || clientErr) {
      return {
        ok: false,
        statusCode: 400,
        error: "invalid_client",
        errorDescription: clientErr === "client_revoked" ? "OAuth client has been revoked" : "Unknown OAuth client",
      };
    }
    if (!client.redirectUris.includes(redirectUri)) {
      return {
        ok: false,
        statusCode: 400,
        error: "invalid_request",
        errorDescription: "redirect_uri is not registered for this client",
      };
    }
    const errorRedirect = (code: string, description: string) => ({
      ok: false as const,
      statusCode: 400,
      error: code,
      errorDescription: description,
      redirectUri,
      state,
    });
    if (responseType !== "code") {
      return errorRedirect("unsupported_response_type", "response_type must be code");
    }
    if (codeChallengeMethod !== "S256") {
      return errorRedirect("invalid_request", "code_challenge_method must be S256");
    }
    if (!isSafePkceChallenge(codeChallenge)) {
      return errorRedirect("invalid_request", "valid S256 code_challenge is required");
    }
    const requested = (params.get("scope") ?? "")
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const scopes =
      requested.length > 0
        ? requested
        : client.scopes.length > 0
          ? [...client.scopes]
          : this.defaultScopes();
    if (client.scopes.length > 0 && scopes.some((s) => !client.scopes.includes(s))) {
      return errorRedirect("invalid_scope", "Requested scope is not allowed for this client");
    }
    return {
      ok: true,
      client,
      redirectUri,
      scopes,
      state,
      codeChallenge,
      codeChallengeMethod: "S256",
    };
  }

  /** Mint a single-use authorization code after consent approval. */
  mintAuthorizationCode(input: {
    clientId: string;
    redirectUri: string;
    scopes: string[];
    codeChallenge: string;
  }): MintedAuthCode {
    this.pruneAuthCodes();
    const code = `oac_${randomBytes(32).toString("base64url")}`;
    const expiresAt = this.now() + OAUTH_AUTH_CODE_TTL_MS;
    this.authCodes.set(code, {
      code,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      scopes: [...input.scopes],
      codeChallenge: input.codeChallenge,
      expiresAt,
    });
    return { code, expiresAt };
  }

  private issueTokenPair(clientId: string, scopes: string[]): OAuthTokenResponse {
    const nowMs = this.now();
    const accessToken = `oat_${randomBytes(32).toString("base64url")}`;
    const refreshToken = `ort_${randomBytes(32).toString("base64url")}`;
    this.repos.mcpOauthTokens.create({
      clientId,
      tokenHash: hashOAuthToken(accessToken),
      kind: "access",
      scopes,
      expiresAt: nowMs + OAUTH_ACCESS_TOKEN_TTL_MS,
    });
    this.repos.mcpOauthTokens.create({
      clientId,
      tokenHash: hashOAuthToken(refreshToken),
      kind: "refresh",
      scopes,
      expiresAt: nowMs + OAUTH_REFRESH_TOKEN_TTL_MS,
    });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: Math.floor(OAUTH_ACCESS_TOKEN_TTL_MS / 1000),
      refresh_token: refreshToken,
      scope: scopes.join(" "),
    };
  }

  exchangeToken(body: unknown): OAuthTokenResult {
    const form = body instanceof URLSearchParams ? body : parseFormBody(body);
    const grantType = form.get("grant_type") ?? "";
    if (grantType === "authorization_code") {
      const code = form.get("code") ?? "";
      const clientId = form.get("client_id") ?? "";
      const redirectUri = form.get("redirect_uri") ?? "";
      const verifier = form.get("code_verifier") ?? "";
      const entry = this.authCodes.get(code);
      // Authorization codes are single-use: remove before any validation.
      if (entry) this.authCodes.delete(code);
      const invalid = (description: string): OAuthTokenResult => ({
        status: 400,
        body: { error: "invalid_grant", error_description: description },
      });
      if (!entry) return invalid("Invalid or already used authorization code");
      if (entry.expiresAt <= this.now()) return invalid("Authorization code expired");
      if (!clientId || entry.clientId !== clientId) return invalid("client_id does not match authorization code");
      const client = this.repos.mcpOauthClients.get(clientId);
      const clientErr = this.classifyClient(client);
      if (!client || clientErr) return invalid(clientErr === "client_revoked" ? "OAuth client has been revoked" : "Invalid OAuth client");
      if (entry.redirectUri !== redirectUri) return invalid("redirect_uri mismatch");
      if (!verifyPkceS256(verifier, entry.codeChallenge)) return invalid("Invalid PKCE code_verifier");
      return { status: 200, body: this.issueTokenPair(clientId, entry.scopes) };
    }
    if (grantType === "refresh_token") {
      const refreshToken = form.get("refresh_token") ?? "";
      const clientId = form.get("client_id") ?? "";
      const invalid = (description: string): OAuthTokenResult => ({
        status: 400,
        body: { error: "invalid_grant", error_description: description },
      });
      if (!refreshToken) return invalid("refresh_token is required");
      const tokenHash = hashOAuthToken(refreshToken);
      const existing = this.repos.mcpOauthTokens.getByHash(tokenHash);
      if (!existing || existing.kind !== "refresh") return invalid("Invalid refresh token");
      if (existing.revokedAt !== null) return invalid("Refresh token has been revoked");
      if (existing.expiresAt <= this.now()) return invalid("Refresh token expired");
      if (clientId && existing.clientId !== clientId) return invalid("client_id mismatch");
      const client = this.repos.mcpOauthClients.get(existing.clientId);
      const clientErr = this.classifyClient(client);
      if (!client || clientErr) return invalid(clientErr === "client_revoked" ? "OAuth client has been revoked" : "Invalid OAuth client");
      // Rotation: revoke the old refresh token before issuing a fresh pair.
      this.repos.mcpOauthTokens.revokeByHash(tokenHash);
      return { status: 200, body: this.issueTokenPair(existing.clientId, existing.scopes) };
    }
    return {
      status: 400,
      body: { error: "unsupported_grant_type", error_description: "grant_type must be authorization_code or refresh_token" },
    };
  }

  /** Validate an opaque Bearer access token (hash lookup; constant-time aware). */
  verifyAccessToken(
    rawToken: string,
  ):
    | { ok: true; client: McpOauthClientRecord; token: McpOauthTokenRecord }
    | { ok: false; reason: "invalid_token" | "expired" | "revoked" | "client_revoked" } {
    if (typeof rawToken !== "string" || rawToken.length < 16 || rawToken.length > 512) {
      return { ok: false, reason: "invalid_token" };
    }
    const token = this.repos.mcpOauthTokens.getByHash(hashOAuthToken(rawToken));
    if (!token || token.kind !== "access") return { ok: false, reason: "invalid_token" };
    if (token.revokedAt !== null) return { ok: false, reason: "revoked" };
    if (token.expiresAt <= this.now()) return { ok: false, reason: "expired" };
    const client = this.repos.mcpOauthClients.get(token.clientId);
    if (!client) return { ok: false, reason: "invalid_token" };
    if (client.revokedAt !== null) return { ok: false, reason: "client_revoked" };
    return { ok: true, client, token };
  }

  listClients(): McpOauthClientRecord[] {
    return this.repos.mcpOauthClients.list();
  }

  revokeClient(id: string): { client: McpOauthClientRecord; revokedTokens: number } | null {
    const existing = this.repos.mcpOauthClients.get(id);
    if (!existing) return null;
    const client = this.repos.mcpOauthClients.revoke(id);
    if (!client) return null;
    const revokedTokens = this.repos.mcpOauthTokens.revokeByClient(id);
    for (const [code, entry] of this.authCodes) {
      if (entry.clientId === id) this.authCodes.delete(code);
    }
    return { client, revokedTokens };
  }
}
