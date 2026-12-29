import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import type { McpServerRecord } from "@noodlecup/domain";
import { createRepositories, openDb } from "@noodlecup/db";
import type { SecretStore } from "../secrets/store.js";
import {
  McpGateway,
  mcpOauthAccessTokenRef,
  mcpOauthClientSecretRef,
  mcpOauthExpiresAtRef,
  mcpOauthRefreshTokenRef,
} from "./mcp-gateway.js";
import {
  McpOauthStateStore,
  OAUTH_STATE_TTL_MS,
  exchangeMcpOauthCode,
  generateOauthState,
  generatePkcePair,
  parseStoredExpiresAt,
  refreshMcpOauthToken,
  renderOauthCallbackHtml,
  shouldRefreshOauthToken,
  startMcpOauthFlow,
  timingSafeStateEqual,
  validateOauthUrl,
} from "./mcp-oauth.js";

class MemorySecretStore implements SecretStore {
  readonly values = new Map<string, string>();
  async get(ref: string): Promise<string | null> {
    return this.values.get(ref) ?? null;
  }
  async set(ref: string, value: string): Promise<void> {
    this.values.set(ref, value);
  }
  async delete(ref: string): Promise<void> {
    this.values.delete(ref);
  }
  backend(): "keychain" | "encrypted-file" {
    return "encrypted-file";
  }
}

function makeServer(over: Partial<McpServerRecord> = {}): McpServerRecord {
  return {
    id: "srv1",
    actorId: "local-user",
    name: "Demo MCP",
    transport: "http",
    command: null,
    args: [],
    url: "https://mcp.example/rpc",
    envNames: [],
    enabled: true,
    scope: "global",
    projectId: null,
    builtinId: null,
    headerNames: [],
    oauthClientId: "client-1",
    oauthScopes: ["read", "write"],
    oauthAuthUrl: "https://auth.example/authorize",
    oauthTokenUrl: "https://auth.example/token",
    oauthConnected: false,
    oauthIssuer: null,
    oauthRegistrationUrl: null,
    oauthRevocationUrl: null,
    oauthResourceUrl: null,
    oauthLastError: null,
    oauthLastTestedAt: null,
    lastToolCount: null,
    allowedTools: null,
    deniedTools: [],
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("PKCE + state helpers", () => {
  it("generates S256 PKCE verifier/challenge pairs and opaque state values", () => {
    const pair = generatePkcePair();
    expect(pair.codeChallengeMethod).toBe("S256");
    expect(pair.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(pair.codeVerifier).toMatch(/^[A-Za-z0-9_-]+$/);
    const expected = createHash("sha256").update(pair.codeVerifier).digest("base64url");
    expect(pair.codeChallenge).toBe(expected);
    expect(pair.codeChallenge).not.toBe(pair.codeVerifier);
    expect(generatePkcePair().codeVerifier).not.toBe(pair.codeVerifier);

    const s1 = generateOauthState();
    const s2 = generateOauthState();
    expect(s1).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(s1).not.toBe(s2);
    expect(timingSafeStateEqual(s1, s1)).toBe(true);
    expect(timingSafeStateEqual(s1, s2)).toBe(false);
  });

  it("accepts only https or loopback http OAuth URLs without credentials", () => {
    expect(validateOauthUrl("https://auth.example/authorize").ok).toBe(true);
    expect(validateOauthUrl("http://127.0.0.1:4317/api/mcp/oauth/callback").ok).toBe(true);
    expect(validateOauthUrl("http://localhost:9000/cb").ok).toBe(true);
    expect(validateOauthUrl("http://[::1]:4317/cb").ok).toBe(true);
    expect(validateOauthUrl("http://auth.example/authorize").ok).toBe(false);
    expect(validateOauthUrl("https://user:pass@auth.example/authorize").ok).toBe(false);
    expect(validateOauthUrl("http://user:pass@127.0.0.1/cb").ok).toBe(false);
    expect(validateOauthUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateOauthUrl("not a url").ok).toBe(false);
    expect(validateOauthUrl("").ok).toBe(false);
  });
});

describe("McpOauthStateStore", () => {
  it("stores one-use entries with 10-minute TTL and rejects mismatch/missing/expired", () => {
    let now = 1_000_000;
    const store = new McpOauthStateStore({ now: () => now });
    expect(OAUTH_STATE_TTL_MS).toBe(10 * 60_000);
    const entry = store.create({
      serverId: "s1",
      codeVerifier: "verifier",
      redirectUri: "http://127.0.0.1:4317/cb",
      tokenUrl: "https://auth.example/token",
    });
    expect(entry.expiresAt).toBe(now + OAUTH_STATE_TTL_MS);
    expect(store.size()).toBe(1);
    expect(store.hasPending("s1")).toBe(true);

    expect(store.consume(undefined)).toEqual({ ok: false, reason: "missing" });
    expect(store.consume("")).toEqual({ ok: false, reason: "missing" });
    expect(store.consume("not-the-state")).toEqual({ ok: false, reason: "mismatch" });

    const ok = store.consume(entry.state);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.entry.codeVerifier).toBe("verifier");
    // One-use: replaying the same state is rejected.
    expect(store.consume(entry.state)).toEqual({ ok: false, reason: "mismatch" });
    expect(store.size()).toBe(0);

    const expiring = store.create({
      serverId: "s2",
      codeVerifier: "v2",
      redirectUri: "http://127.0.0.1:4317/cb",
      tokenUrl: "https://auth.example/token",
    });
    now += OAUTH_STATE_TTL_MS;
    expect(store.consume(expiring.state)).toEqual({ ok: false, reason: "expired" });
    expect(store.size()).toBe(0);
  });

  it("replaces pending state per server and checks serverId match when supplied", () => {
    const store = new McpOauthStateStore();
    const first = store.create({
      serverId: "s1",
      codeVerifier: "v1",
      redirectUri: "http://127.0.0.1:4317/cb",
      tokenUrl: "https://auth.example/token",
    });
    const second = store.create({
      serverId: "s1",
      codeVerifier: "v2",
      redirectUri: "http://127.0.0.1:4317/cb",
      tokenUrl: "https://auth.example/token",
    });
    expect(store.size()).toBe(1);
    expect(store.consume(first.state)).toEqual({ ok: false, reason: "mismatch" });
    const wrongServer = store.consume(second.state, { serverId: "other" });
    expect(wrongServer).toEqual({ ok: false, reason: "mismatch" });

    const third = store.create({
      serverId: "s3",
      codeVerifier: "v3",
      redirectUri: "http://127.0.0.1:4317/cb",
      tokenUrl: "https://auth.example/token",
    });
    expect(store.consume(third.state, { serverId: "s3" }).ok).toBe(true);
    store.clear();
    expect(store.size()).toBe(0);
  });
});

describe("startMcpOauthFlow", () => {
  it("builds an authorization URL with PKCE S256 params and stores the verifier transiently", () => {
    const store = new McpOauthStateStore();
    const server = makeServer({ oauthAuthUrl: "https://auth.example/authorize?prompt=consent" });
    const redirectUri = "http://127.0.0.1:4317/api/mcp/oauth/callback";
    const res = startMcpOauthFlow(server, store, { redirectUri });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const url = new URL(res.authUrl);
    expect(url.origin + url.pathname).toBe("https://auth.example/authorize");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(url.searchParams.get("redirect_uri")).toBe(redirectUri);
    expect(url.searchParams.get("state")).toBe(res.state);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("read write");
    expect(url.searchParams.get("client_secret")).toBeNull();
    expect(res.authUrl).not.toContain("client_secret");
    expect(store.hasPending("srv1")).toBe(true);

    const consumed = store.consume(res.state);
    expect(consumed.ok).toBe(true);
    if (!consumed.ok) return;
    expect(createHash("sha256").update(consumed.entry.codeVerifier).digest("base64url")).toBe(
      url.searchParams.get("code_challenge"),
    );
  });

  it("rejects missing or unsafe OAuth configuration", () => {
    const store = new McpOauthStateStore();
    const redirectUri = "http://127.0.0.1:4317/api/mcp/oauth/callback";
    expect(startMcpOauthFlow(makeServer({ oauthAuthUrl: null }), store, { redirectUri })).toMatchObject({
      ok: false,
      statusCode: 400,
    });
    expect(startMcpOauthFlow(makeServer({ oauthClientId: null }), store, { redirectUri })).toMatchObject({
      ok: false,
      statusCode: 400,
    });
    expect(
      startMcpOauthFlow(makeServer({ oauthAuthUrl: "http://evil.example/authorize" }), store, {
        redirectUri,
      }),
    ).toMatchObject({ ok: false, statusCode: 400 });
    expect(
      startMcpOauthFlow(makeServer({ oauthTokenUrl: "http://evil.example/token" }), store, {
        redirectUri,
      }),
    ).toMatchObject({ ok: false, statusCode: 400 });
    expect(
      startMcpOauthFlow(makeServer(), store, { redirectUri: "http://evil.example/cb" }),
    ).toMatchObject({ ok: false, statusCode: 400 });
    expect(store.size()).toBe(0);
  });
});

describe("exchangeMcpOauthCode", () => {
  it("posts code_verifier + optional client_secret and writes tokens only to SecretStore", async () => {
    const store = new MemorySecretStore();
    await store.set(mcpOauthClientSecretRef("srv1"), "client-secret-value");
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return jsonResponse({
        access_token: "access-token-value",
        refresh_token: "refresh-token-value",
        expires_in: 3600,
        token_type: "Bearer",
      });
    }) as unknown as typeof fetch;
    const fixedNow = 1_700_000_000_000;
    const res = await exchangeMcpOauthCode(
      makeServer(),
      {
        code: "auth-code-123",
        redirectUri: "http://127.0.0.1:4317/api/mcp/oauth/callback",
        codeVerifier: "verifier-abc",
      },
      store,
      { fetchImpl, now: () => fixedNow },
    );
    expect(res).toEqual({
      ok: true,
      expiresAt: fixedNow + 3_600_000,
      hasRefreshToken: true,
    });
    expect(JSON.stringify(res)).not.toContain("access-token-value");
    expect(JSON.stringify(res)).not.toContain("refresh-token-value");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://auth.example/token");
    expect(calls[0]!.init?.method).toBe("POST");
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const body = new URLSearchParams(String(calls[0]!.init?.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("auth-code-123");
    expect(body.get("redirect_uri")).toBe("http://127.0.0.1:4317/api/mcp/oauth/callback");
    expect(body.get("code_verifier")).toBe("verifier-abc");
    expect(body.get("client_id")).toBe("client-1");
    expect(body.get("client_secret")).toBe("client-secret-value");

    expect(store.values.get(mcpOauthAccessTokenRef("srv1"))).toBe("access-token-value");
    expect(store.values.get(mcpOauthRefreshTokenRef("srv1"))).toBe("refresh-token-value");
    expect(store.values.get(mcpOauthExpiresAtRef("srv1"))).toBe(String(fixedNow + 3_600_000));
    expect(store.values.get(mcpOauthClientSecretRef("srv1"))).toBe("client-secret-value");
  });

  it("returns sanitized errors without storing tokens or leaking response bodies", async () => {
    const store = new MemorySecretStore();
    const fetchImpl = (async () =>
      jsonResponse({ error: "invalid_grant", error_description: "bad code access-token-leak" }, 400)) as unknown as typeof fetch;
    const res = await exchangeMcpOauthCode(
      makeServer(),
      { code: "c", redirectUri: "http://127.0.0.1:4317/cb", codeVerifier: "v" },
      store,
      { fetchImpl, now: () => 1000 },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("invalid_grant");
      expect(res.error).not.toContain("access-token-leak");
    }
    expect(store.values.size).toBe(0);
  });

  it("rejects unsafe token URLs before calling fetch and handles missing access_token", async () => {
    const store = new MemorySecretStore();
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const unsafe = await exchangeMcpOauthCode(
      makeServer({ oauthTokenUrl: "http://evil.example/token" }),
      { code: "c", redirectUri: "http://127.0.0.1:4317/cb", codeVerifier: "v" },
      store,
      { fetchImpl },
    );
    expect(unsafe.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();

    let calls = 0;
    const missingTokenFetch = (async () => {
      calls++;
      return jsonResponse({ token_type: "Bearer" });
    }) as unknown as typeof fetch;
    const res = await exchangeMcpOauthCode(
      makeServer(),
      { code: "c", redirectUri: "http://127.0.0.1:4317/cb", codeVerifier: "v" },
      store,
      { fetchImpl: missingTokenFetch },
    );
    expect(res.ok).toBe(false);
    expect(calls).toBe(1);
    expect(store.values.size).toBe(0);
  });

  it("omits client_secret when none is stored and drops stale refresh/expiry", async () => {
    const store = new MemorySecretStore();
    await store.set(mcpOauthRefreshTokenRef("srv1"), "stale-refresh");
    await store.set(mcpOauthExpiresAtRef("srv1"), "123");
    let bodySeen: URLSearchParams | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodySeen = new URLSearchParams(String(init?.body));
      return jsonResponse({ access_token: "only-access" });
    }) as unknown as typeof fetch;
    const res = await exchangeMcpOauthCode(
      makeServer(),
      { code: "c", redirectUri: "http://127.0.0.1:4317/cb", codeVerifier: "v" },
      store,
      { fetchImpl, now: () => 1000 },
    );
    expect(res).toEqual({ ok: true, expiresAt: null, hasRefreshToken: false });
    expect(bodySeen!.get("client_secret")).toBeNull();
    expect(store.values.get(mcpOauthAccessTokenRef("srv1"))).toBe("only-access");
    expect(store.values.has(mcpOauthRefreshTokenRef("srv1"))).toBe(false);
    expect(store.values.has(mcpOauthExpiresAtRef("srv1"))).toBe(false);
  });
});

describe("refreshMcpOauthToken", () => {
  it("detects expiry within the 60s skew and refreshes with the stored refresh token", async () => {
    const store = new MemorySecretStore();
    const server = makeServer();
    const now = 1_700_000_000_000;
    await store.set(mcpOauthAccessTokenRef("srv1"), "old-access");
    await store.set(mcpOauthRefreshTokenRef("srv1"), "old-refresh");
    await store.set(mcpOauthExpiresAtRef("srv1"), String(now + 30_000));
    expect(shouldRefreshOauthToken(now + 30_000, now)).toBe(true);
    expect(shouldRefreshOauthToken(now + 120_000, now)).toBe(false);
    expect(shouldRefreshOauthToken(null, now)).toBe(false);
    expect(parseStoredExpiresAt(String(now))).toBe(now);
    expect(parseStoredExpiresAt("nope")).toBeNull();
    expect(parseStoredExpiresAt(null)).toBeNull();

    let bodySeen: URLSearchParams | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodySeen = new URLSearchParams(String(init?.body));
      return jsonResponse({
        access_token: "new-access",
        refresh_token: "new-refresh",
        expires_in: 7200,
      });
    }) as unknown as typeof fetch;
    const res = await refreshMcpOauthToken(server, store, { fetchImpl, now: () => now });
    expect(res).toEqual({ ok: true, refreshed: true, expiresAt: now + 7_200_000 });
    expect(bodySeen!.get("grant_type")).toBe("refresh_token");
    expect(bodySeen!.get("refresh_token")).toBe("old-refresh");
    expect(bodySeen!.get("client_id")).toBe("client-1");
    expect(store.values.get(mcpOauthAccessTokenRef("srv1"))).toBe("new-access");
    expect(store.values.get(mcpOauthRefreshTokenRef("srv1"))).toBe("new-refresh");
    expect(store.values.get(mcpOauthExpiresAtRef("srv1"))).toBe(String(now + 7_200_000));
  });

  it("skips fresh tokens and missing refresh tokens, and supports force + token rotation preservation", async () => {
    const store = new MemorySecretStore();
    const server = makeServer();
    const now = 1_700_000_000_000;
    await store.set(mcpOauthAccessTokenRef("srv1"), "fresh-access");
    await store.set(mcpOauthExpiresAtRef("srv1"), String(now + 10 * 60_000));
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await refreshMcpOauthToken(server, store, { fetchImpl, now: () => now })).toEqual({
      ok: true,
      refreshed: false,
      reason: "fresh",
    });
    expect(fetchImpl).not.toHaveBeenCalled();

    // Expired but no refresh token → honest skip.
    await store.set(mcpOauthExpiresAtRef("srv1"), String(now - 1));
    expect(await refreshMcpOauthToken(server, store, { fetchImpl, now: () => now })).toEqual({
      ok: true,
      refreshed: false,
      reason: "no_refresh_token",
    });
    expect(fetchImpl).not.toHaveBeenCalled();

    // Force refresh even while "fresh"; response omits refresh_token → preserve old one.
    await store.set(mcpOauthRefreshTokenRef("srv1"), "keep-refresh");
    await store.set(mcpOauthExpiresAtRef("srv1"), String(now + 10 * 60_000));
    const rotateFetch = (async () =>
      jsonResponse({ access_token: "forced-access", expires_in: 300 })) as unknown as typeof fetch;
    const forced = await refreshMcpOauthToken(server, store, {
      fetchImpl: rotateFetch,
      now: () => now,
      force: true,
    });
    expect(forced).toEqual({ ok: true, refreshed: true, expiresAt: now + 300_000 });
    expect(store.values.get(mcpOauthAccessTokenRef("srv1"))).toBe("forced-access");
    expect(store.values.get(mcpOauthRefreshTokenRef("srv1"))).toBe("keep-refresh");

    // Failure keeps existing tokens intact.
    await store.set(mcpOauthExpiresAtRef("srv1"), String(now - 5));
    const failing = (async () => jsonResponse({ error: "invalid_grant" }, 400)) as unknown as typeof fetch;
    const failed = await refreshMcpOauthToken(server, store, { fetchImpl: failing, now: () => now });
    expect(failed.ok).toBe(false);
    expect(store.values.get(mcpOauthAccessTokenRef("srv1"))).toBe("forced-access");
    expect(store.values.get(mcpOauthRefreshTokenRef("srv1"))).toBe("keep-refresh");
  });
});

describe("renderOauthCallbackHtml + deleteOauthSecrets", () => {
  it("renders static escaped HTML with zero token/query interpolation", () => {
    const ok = renderOauthCallbackHtml({ ok: true, serverName: "<script>alert(1)</script>" });
    expect(ok).toContain("OAuth connected");
    expect(ok).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(ok).not.toContain("<script>");
    expect(ok).not.toContain("access_token");
    const plainOk = renderOauthCallbackHtml({ ok: true, serverName: "Demo" });
    expect(plainOk).toContain("Demo is connected");
    const fail = renderOauthCallbackHtml({ ok: false });
    expect(fail).toContain("OAuth failed");
    expect(fail).toContain("could not be completed");
  });

  it("deleteOauthSecrets removes client secret, access/refresh tokens, and expiry", async () => {
    const db = openDb(":memory:");
    try {
      const repos = createRepositories(db);
      const store = new MemorySecretStore();
      const gateway = new McpGateway(repos, store, { home: "/tmp/noodlecup-test-home" });
      await store.set(mcpOauthClientSecretRef("srv1"), "cs");
      await store.set(mcpOauthAccessTokenRef("srv1"), "at");
      await store.set(mcpOauthRefreshTokenRef("srv1"), "rt");
      await store.set(mcpOauthExpiresAtRef("srv1"), "999");
      await gateway.deleteOauthSecrets("srv1");
      expect(store.values.size).toBe(0);
    } finally {
      db.close();
    }
  });

  it("gateway invokes oauthRefresh before resolving the bearer token and tolerates refresh failures", async () => {
    const db = openDb(":memory:");
    try {
      const repos = createRepositories(db);
      const store = new MemorySecretStore();
      const srv = repos.mcpServers.create({
        name: "refresh-http",
        transport: "http",
        url: "https://mcp.example/rpc",
        oauthConnected: true,
        headerNames: [],
      });
      await store.set(mcpOauthAccessTokenRef(srv.id), "old-token");
      let mode: "throw" | "refresh" = "throw";
      const calls: string[] = [];
      const gateway = new McpGateway(repos, store, {
        home: "/tmp/noodlecup-test-home",
        oauthRefresh: async (server) => {
          calls.push(server.id);
          if (mode === "throw") throw new Error("refresh failed");
          await store.set(mcpOauthAccessTokenRef(server.id), "new-token");
        },
      });
      expect(await gateway.resolveHeaderSecrets(srv)).toEqual({ Authorization: "Bearer old-token" });
      mode = "refresh";
      expect(await gateway.resolveHeaderSecrets(srv)).toEqual({ Authorization: "Bearer new-token" });
      expect(calls).toEqual([srv.id, srv.id]);
    } finally {
      db.close();
    }
  });
});
