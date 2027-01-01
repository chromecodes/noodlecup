import { describe, it, expect } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { createSecretStore } from "./secrets/store.js";
import { buildApp, type BuildAppOptions, type BuiltApp } from "./app.js";
import { HTTP_MCP_TOKEN_SECRET_REF } from "./runtime/mcp-http.js";
import {
  mcpOauthAccessTokenRef,
  mcpOauthClientSecretRef,
  mcpOauthExpiresAtRef,
  mcpOauthRefreshTokenRef,
} from "./runtime/mcp-gateway.js";

async function withBackend(
  fn: (ctx: {
    built: BuiltApp;
    repos: ReturnType<typeof createRepositories>;
    secretStore: Awaited<ReturnType<typeof createSecretStore>>;
    dir: string;
    db: ReturnType<typeof openDb>;
    base: string;
    j: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; text: string; headers: Headers }>;
  }) => Promise<void>,
  extra: Partial<BuildAppOptions> = {},
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nc-t8-"));
  const db = openDb(join(dir, "app.db"));
  const repos = createRepositories(db);
  const secretStore = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
  const built = await buildApp({
    repos,
    secretStore,
    noodlecupHome: dir,
    allowMock: true,
    sessionIdleMs: 0,
    ...extra,
  });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const addr = built.app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;
  const j = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON */
    }
    return { status: res.status, json, text, headers: res.headers };
  };
  try {
    await fn({ built, repos, secretStore, dir, db, base, j });
  } finally {
    await built.close().catch(() => {});
    try {
      db.close();
    } catch {
      /* already closed */
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function startTokenServer(): Promise<{
  url: string;
  requests: Array<{ body: URLSearchParams; contentType: string | undefined }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ body: URLSearchParams; contentType: string | undefined }> = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf8");
    });
    req.on("end", () => {
      const body = new URLSearchParams(raw);
      requests.push({ body, contentType: req.headers["content-type"] });
      if (body.get("code") === "bad-code" || body.get("refresh_token") === "bad-refresh") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: "ACCESS_TOKEN_SECRET_XYZ",
          refresh_token: "REFRESH_TOKEN_SECRET_XYZ",
          expires_in: 3600,
          token_type: "Bearer",
        }),
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}/token`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("Phase T8 waitlist routes", () => {
  it("normalizes emails, dedupes, validates input, and exposes loopback count", async () => {
    await withBackend(async ({ j, repos, built }) => {
      const first = await j("POST", "/api/waitlist", {
        email: "  Founder@Example.COM  ",
        source: "landing",
      });
      expect(first.status).toBe(200);
      expect(first.json).toEqual({ ok: true, duplicate: false });
      expect(repos.waitlist.getByEmail("founder@example.com")).toMatchObject({
        email: "founder@example.com",
        source: "landing",
      });

      const dup = await j("POST", "/api/waitlist", { email: "FOUNDER@example.com" });
      expect(dup.status).toBe(200);
      expect(dup.json).toEqual({ ok: true, duplicate: true });
      expect((await j("GET", "/api/waitlist/count")).json).toEqual({ count: 1 });

      expect((await j("POST", "/api/waitlist", {})).status).toBe(400);
      expect((await j("POST", "/api/waitlist", { email: "not-an-email" })).status).toBe(400);
      expect(
        (await j("POST", "/api/waitlist", { email: "a@b.co", source: "x".repeat(100) })).status,
      ).toBe(400);
      expect((await j("GET", "/api/waitlist/count")).json).toEqual({ count: 1 });

      // Non-loopback unauthenticated viewers are rejected by the global mobile auth guard (401).
      const denied = await built.app.inject({
        method: "GET",
        url: "/api/waitlist/count",
        remoteAddress: "10.20.30.40",
        headers: { host: "127.0.0.1:4317" },
      });
      expect(denied.statusCode).toBe(401);
      expect(denied.json()).toEqual({ statusCode: 401, error: "unauthorized" });
    });
  });

  it("rate-limits POST /api/waitlist to 10/min with Retry-After", async () => {
    await withBackend(async ({ j, repos }) => {
      for (let i = 0; i < 10; i++) {
        const res = await j("POST", "/api/waitlist", { email: `user${i}@example.com` });
        expect(res.status).toBe(200);
        expect(res.json.duplicate).toBe(false);
      }
      expect(repos.waitlist.count()).toBe(10);
      const limited = await j("POST", "/api/waitlist", { email: "overflow@example.com" });
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
      expect(limited.json).toEqual({ statusCode: 429, error: "too many requests" });
      expect(repos.waitlist.count()).toBe(10);
    });
  });
});

describe("Phase T8 admin DB routes", () => {
  it("serves real DB status/integrity, hot backups with safe permissions, pruning, and audit filters", async () => {
    await withBackend(async ({ j, repos, dir, built }) => {
      const status = await j("GET", "/api/admin/db/status");
      expect(status.status).toBe(200);
      expect(status.json).toMatchObject({
        engine: "sqlite",
        dbPath: join(dir, "app.db"),
        walMode: true,
        foreignKeys: true,
        secureDelete: true,
      });
      expect(status.json.sizeBytes).toBeGreaterThan(0);
      expect(status.json.appliedMigrations).toEqual([
        "001",
        "002",
        "003",
        "004",
        "005",
        "006",
        "007",
        "008",
        "009",
        "010",
        "011",
        "012",
        "013",
        "014",
        "015",
        "016",
        "017",
        "018",
        "019",
        "020",
        "021",
      ]);
      expect(status.json.tableCounts).toMatchObject({ audit_events: 0, waitlist_signups: 0 });

      const integrity = await j("POST", "/api/admin/db/integrity-check");
      expect(integrity.status).toBe(200);
      expect(integrity.json).toEqual({ ok: true, messages: ["ok"] });

      // Non-loopback unauthenticated callers are rejected by the global mobile auth guard (401).
      const remoteDenied = await built.app.inject({
        method: "GET",
        url: "/api/admin/db/status",
        remoteAddress: "192.168.50.9",
        headers: { host: "127.0.0.1:4317" },
      });
      expect(remoteDenied.statusCode).toBe(401);

      // Explicit filename backup: 0600 file inside 0700 backups dir.
      const backup1 = await j("POST", "/api/admin/db/backup", { filename: "snap-1.db" });
      expect(backup1.status).toBe(200);
      expect(backup1.json.ok).toBe(true);
      expect(backup1.json.path).toBe(join(dir, "backups", "snap-1.db"));
      expect(backup1.json.sizeBytes).toBeGreaterThan(0);
      expect(Number.isFinite(backup1.json.createdAt)).toBe(true);
      expect(existsSync(backup1.json.path)).toBe(true);
      expect(statSync(backup1.json.path).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, "backups")).mode & 0o777).toBe(0o700);

      // Overwrite refused unless explicitly requested.
      const refused = await j("POST", "/api/admin/db/backup", { filename: "snap-1.db" });
      expect(refused.status).toBe(409);
      const overwritten = await j("POST", "/api/admin/db/backup", {
        filename: "snap-1.db",
        overwrite: true,
      });
      expect(overwritten.status).toBe(200);
      expect(statSync(overwritten.json.path).mode & 0o777).toBe(0o600);

      // Default filename + traversal/invalid names rejected.
      const defaultBackup = await j("POST", "/api/admin/db/backup", {});
      expect(defaultBackup.status).toBe(200);
      expect(defaultBackup.json.path.startsWith(join(dir, "backups") + "/")).toBe(true);
      expect(defaultBackup.json.path.endsWith(".db")).toBe(true);
      for (const badName of ["../escape.db", "sub/dir.db", "..", ".hidden", "a\\b.db"]) {
        const bad = await j("POST", "/api/admin/db/backup", { filename: badName });
        expect(bad.status).toBe(400);
      }
      expect(existsSync(join(dir, "escape.db"))).toBe(false);

      // Audit trail captured every backup attempt (including errors), with no secrets.
      const backups = await j("GET", "/api/admin/audit?action=db.backup");
      expect(backups.status).toBe(200);
      expect(backups.json.length).toBeGreaterThanOrEqual(6);
      expect(backups.json.every((e: any) => e.action === "db.backup")).toBe(true);
      expect(backups.json.some((e: any) => e.outcome === "ok")).toBe(true);
      expect(backups.json.some((e: any) => e.outcome === "error")).toBe(true);
      const errorOnly = await j("GET", "/api/admin/audit?action=db.backup&outcome=error");
      expect(errorOnly.status).toBe(200);
      expect(errorOnly.json.length).toBeGreaterThanOrEqual(1);
      expect(errorOnly.json.every((e: any) => e.outcome === "error")).toBe(true);
      const limited = await j("GET", "/api/admin/audit?action=db.backup&limit=2");
      expect(limited.status).toBe(200);
      expect(limited.json).toHaveLength(2);
      const before = await j("GET", "/api/admin/audit?beforeCreatedAt=1");
      expect(before.status).toBe(200);
      expect(before.json).toEqual([]);
      expect((await j("GET", "/api/admin/audit?outcome=bogus")).status).toBe(400);
      expect((await j("GET", "/api/admin/audit?limit=abc")).status).toBe(400);

      // Prune retention tables: resolved secret requests + excess audit rows.
      const oldResolved = repos.secretRequests.create({
        label: "OLD_SECRET",
        reason: "test",
        targetScope: "global",
        envName: "OLD_SECRET",
      });
      repos.secretRequests.resolve(oldResolved.id, "fulfilled", Date.now() - 40 * 86_400_000);
      const oldPending = repos.secretRequests.create({
        label: "PENDING_SECRET",
        reason: "test",
        targetScope: "global",
        envName: "PENDING_SECRET",
      });
      const prune = await j("POST", "/api/admin/db/prune", {
        maxAuditRows: 2,
        maxResolvedSecretAgeDays: 30,
      });
      expect(prune.status).toBe(200);
      expect(prune.json.deletedAuditEvents).toBeGreaterThanOrEqual(1);
      expect(prune.json.deletedSecretRequests).toBe(1);
      expect(repos.secretRequests.get(oldResolved.id)).toBeNull();
      expect(repos.secretRequests.get(oldPending.id)).not.toBeNull();
      const pruneAudit = await j("GET", "/api/admin/audit?action=db.prune");
      expect(pruneAudit.status).toBe(200);
      expect(pruneAudit.json).toHaveLength(1);
      expect(pruneAudit.json[0]).toMatchObject({
        action: "db.prune",
        outcome: "ok",
        meta: { maxAuditRows: 2, deletedRequests: 1 },
      });
      expect((await j("POST", "/api/admin/db/prune", { maxAuditRows: -1 })).status).toBe(400);
    });
  });
});

describe("Phase T8 audit wiring + redaction", () => {
  it("audits secret fulfill/cancel, token rotate, lock force-release, SSH exec, and Tailscale serve without secrets", async () => {
    await withBackend(async ({ j, repos, secretStore, dir }) => {
      // Secret request fulfill + cancel.
      const req1 = await j("POST", "/api/secrets/requests", {
        label: "MY_API_KEY",
        reason: "needs key",
        envName: "MY_API_KEY",
        targetScope: "global",
      });
      expect(req1.status).toBe(201);
      const secretValue = "SUPER_SECRET_FULFILL_VALUE_123";
      const fulfilled = await j("POST", `/api/secrets/requests/${req1.json.id}/fulfill`, {
        value: secretValue,
      });
      expect(fulfilled.status).toBe(200);
      expect(await secretStore.get("global:MY_API_KEY")).toBe(secretValue);
      // Fulfilling the same request again is rejected and audited as an error.
      const again = await j("POST", `/api/secrets/requests/${req1.json.id}/fulfill`, {
        value: "other-secret-value",
      });
      expect(again.status).toBe(400);

      const req2 = await j("POST", "/api/secrets/requests", {
        label: "CANCEL_KEY",
        reason: "not needed",
        envName: "CANCEL_KEY",
        targetScope: "global",
      });
      const cancelled = await j("POST", `/api/secrets/requests/${req2.json.id}/cancel`);
      expect(cancelled.status).toBe(200);

      const fulfillAudit = await j("GET", "/api/admin/audit?action=secret.fulfill");
      expect(fulfillAudit.status).toBe(200);
      expect(fulfillAudit.json.map((e: any) => e.outcome)).toEqual(
        expect.arrayContaining(["ok", "error"]),
      );
      const okFulfill = fulfillAudit.json.find((e: any) => e.outcome === "ok");
      expect(okFulfill).toMatchObject({
        targetType: "secret_request",
        targetId: req1.json.id,
        meta: { label: "MY_API_KEY", envName: "MY_API_KEY", targetScope: "global" },
      });
      const cancelAudit = await j("GET", "/api/admin/audit?action=secret.cancel");
      expect(cancelAudit.json[0]).toMatchObject({
        outcome: "ok",
        targetId: req2.json.id,
        meta: { label: "CANCEL_KEY" },
      });
      expect(fulfillAudit.text).not.toContain(secretValue);
      expect(fulfillAudit.text).not.toContain("other-secret-value");

      // MCP HTTP token rotate: token returned once, never in audit.
      const rotated = await j("POST", "/api/mcp/expose/rotate-token");
      expect(rotated.status).toBe(200);
      const token = rotated.json.token as string;
      expect(token.length).toBeGreaterThan(10);
      expect(await secretStore.get(HTTP_MCP_TOKEN_SECRET_REF)).toBe(token);
      const rotateAudit = await j("GET", "/api/admin/audit?action=mcp.token.rotate");
      expect(rotateAudit.json).toHaveLength(1);
      expect(rotateAudit.json[0]).toMatchObject({
        action: "mcp.token.rotate",
        targetType: "http_mcp",
        outcome: "ok",
        meta: {},
      });
      expect(rotateAudit.text).not.toContain(token);
      expect(JSON.stringify(repos.auditEvents.list())).not.toContain(token);

      // Lock force-release (real lock via repositories).
      const project = repos.projects.create({ name: "Lock Project", rootPath: join(dir, "lockproj") });
      const profile = repos.profiles.create({
        harnessId: "mock",
        name: "Lock Profile",
        authMethod: "oauth_cli",
      });
      const ticket = repos.tickets.create({
        projectId: project.id,
        task: "hold lock",
        type: "task",
      });
      const acquired = repos.fileLocks.tryAcquire({
        projectId: project.id,
        ticketId: ticket.id,
        relPath: "src/index.ts",
        holderProfileId: profile.id,
        leaseExpiresAt: Date.now() + 60_000,
      });
      expect(acquired.acquired).toBe(true);
      const released = await j("POST", `/api/locks/${acquired.lock!.id}/force-release`);
      expect(released.status).toBe(200);
      expect(released.json.ok).toBe(true);
      const missingLock = await j("POST", "/api/locks/missing-lock/force-release");
      expect(missingLock.status).toBe(404);
      const lockAudit = await j("GET", "/api/admin/audit?action=lock.force_release");
      expect(lockAudit.json.map((e: any) => e.outcome)).toEqual(
        expect.arrayContaining(["ok", "error"]),
      );
      const okLock = lockAudit.json.find((e: any) => e.outcome === "ok");
      expect(okLock).toMatchObject({
        targetType: "file_lock",
        targetId: acquired.lock!.id,
        meta: { projectId: project.id, ticketId: ticket.id, relPath: "src/index.ts" },
      });

      // SSH exec + Tailscale serve with an empty PATH so no real CLI/network runs.
      const sshHost = await j("POST", "/api/connections/ssh", {
        label: "audit-host",
        hostname: "audit.example.com",
        user: "alice",
      });
      expect(sshHost.status).toBe(201);
      const emptyBin = join(dir, "empty-bin");
      mkdirSync(emptyBin, { recursive: true });
      const prevPath = process.env.PATH;
      process.env.PATH = emptyBin;
      try {
        const exec = await j("POST", `/api/connections/ssh/${sshHost.json.id}/exec`, {
          command: "uptime-secret-command",
        });
        expect(exec.status).toBe(200);
        expect(exec.json.ok).toBe(false);
        const serve = await j("POST", "/api/connections/tailscale/serve", {
          port: 4317,
          confirm: true,
        });
        expect(serve.status).toBe(200);
        expect(serve.json.ok).toBe(false);
        const off = await j("POST", "/api/connections/tailscale/serve/off");
        expect(off.status).toBe(200);
        expect(off.json.ok).toBe(false);
      } finally {
        process.env.PATH = prevPath;
      }
      const sshAudit = await j("GET", "/api/admin/audit?action=ssh.exec");
      expect(sshAudit.json).toHaveLength(1);
      expect(sshAudit.json[0]).toMatchObject({
        targetType: "ssh_host",
        targetId: sshHost.json.id,
        outcome: "error",
        meta: { label: "audit-host", hostname: "audit.example.com", timedOut: false },
      });
      expect(sshAudit.text).not.toContain("uptime-secret-command");
      const serveAudit = await j("GET", "/api/admin/audit?action=tailscale.serve.enable");
      expect(serveAudit.json).toHaveLength(1);
      expect(serveAudit.json[0]).toMatchObject({ outcome: "error", meta: { port: 4317 } });
      const offAudit = await j("GET", "/api/admin/audit?action=tailscale.serve.disable");
      expect(offAudit.json).toHaveLength(1);
      expect(offAudit.json[0].outcome).toBe("error");
    });
  });
});

describe("Phase T8 MCP OAuth PKCE routes", () => {
  it("runs start → state-checked callback → token storage → refresh metadata → disconnect with zero token leakage", async () => {
    const tokenServer = await startTokenServer();
    try {
      await withBackend(async ({ j, repos, secretStore, base }) => {
        const clientSecret = "oauth-client-secret-INTEGRATION";
        const created = await j("POST", "/api/mcp/servers", {
          name: "oauth-integration",
          transport: "http",
          url: "https://mcp.example/rpc",
          oauthClientId: "client-integration",
          oauthClientSecret: clientSecret,
          oauthScopes: ["read", "write"],
          oauthAuthUrl: "https://auth.example/authorize",
          oauthTokenUrl: tokenServer.url,
        });
        expect(created.status).toBe(201);
        const serverId = created.json.id as string;
        expect(created.text).not.toContain(clientSecret);

        // Missing server / missing config / unsafe URL are rejected.
        expect((await j("POST", "/api/mcp/servers/missing/oauth/start")).status).toBe(404);
        const noOauth = await j("POST", "/api/mcp/servers", {
          name: "no-oauth",
          transport: "http",
          url: "https://mcp.example/no-oauth",
        });
        expect((await j("POST", `/api/mcp/servers/${noOauth.json.id}/oauth/start`)).status).toBe(400);
        const unsafe = await j("POST", "/api/mcp/servers", {
          name: "unsafe-oauth",
          transport: "http",
          url: "https://mcp.example/unsafe",
          oauthClientId: "c",
          oauthAuthUrl: "http://evil.example/authorize",
          oauthTokenUrl: tokenServer.url,
        });
        expect((await j("POST", `/api/mcp/servers/${unsafe.json.id}/oauth/start`)).status).toBe(400);

        // Start: PKCE S256 + validated redirect URI.
        const start1 = await j("POST", `/api/mcp/servers/${serverId}/oauth/start`);
        expect(start1.status).toBe(200);
        const authUrl1 = new URL(start1.json.authUrl);
        const state1 = start1.json.state as string;
        expect(authUrl1.origin + authUrl1.pathname).toBe("https://auth.example/authorize");
        expect(authUrl1.searchParams.get("response_type")).toBe("code");
        expect(authUrl1.searchParams.get("client_id")).toBe("client-integration");
        expect(authUrl1.searchParams.get("redirect_uri")).toBe(`${base}/api/mcp/oauth/callback`);
        expect(authUrl1.searchParams.get("state")).toBe(state1);
        expect(authUrl1.searchParams.get("code_challenge_method")).toBe("S256");
        expect(authUrl1.searchParams.get("code_challenge")).toBeTruthy();
        expect(authUrl1.searchParams.get("scope")).toBe("read write");
        expect(JSON.stringify(start1.json)).not.toContain(clientSecret);
        expect(JSON.stringify(repos.auditEvents.list())).not.toContain(clientSecret);

        // Wrong state rejects and is audited as denied.
        const wrongState = await j(
          "GET",
          "/api/mcp/oauth/callback?state=wrong-state&code=CODE_SECRET_123",
        );
        expect(wrongState.status).toBe(400);
        expect(wrongState.json).toEqual({ statusCode: 400, error: "OAuth state mismatch" });
        expect(tokenServer.requests).toHaveLength(0);
        const deniedAudit = await j("GET", "/api/admin/audit?action=mcp.oauth.callback&outcome=denied");
        expect(deniedAudit.json.some((e: any) => e.meta?.reason === "mismatch")).toBe(true);

        // Successful callback (JSON): code exchanged with verifier + client_secret.
        const callback1 = await j(
          "GET",
          `/api/mcp/oauth/callback?state=${encodeURIComponent(state1)}&code=CODE_SECRET_123`,
        );
        expect(callback1.status).toBe(200);
        expect(callback1.json).toEqual({
          ok: true,
          serverId,
          oauthConnected: true,
          lastToolCount: null,
        });
        expect(callback1.text).not.toContain("ACCESS_TOKEN_SECRET_XYZ");
        expect(callback1.text).not.toContain("REFRESH_TOKEN_SECRET_XYZ");
        expect(callback1.text).not.toContain("CODE_SECRET_123");
        expect(callback1.text).not.toContain(clientSecret);

        expect(tokenServer.requests).toHaveLength(1);
        const tokenReq = tokenServer.requests[0]!;
        expect(tokenReq.contentType).toContain("application/x-www-form-urlencoded");
        expect(tokenReq.body.get("grant_type")).toBe("authorization_code");
        expect(tokenReq.body.get("code")).toBe("CODE_SECRET_123");
        expect(tokenReq.body.get("redirect_uri")).toBe(`${base}/api/mcp/oauth/callback`);
        expect(tokenReq.body.get("client_id")).toBe("client-integration");
        expect(tokenReq.body.get("client_secret")).toBe(clientSecret);
        const verifier = tokenReq.body.get("code_verifier") ?? "";
        expect(verifier.length).toBeGreaterThanOrEqual(43);

        // Tokens live only in SecretStore; server metadata reflects connected.
        const storedServer = repos.mcpServers.get(serverId)!;
        expect(storedServer.oauthConnected).toBe(true);
        expect(await secretStore.get(mcpOauthAccessTokenRef(serverId))).toBe("ACCESS_TOKEN_SECRET_XYZ");
        expect(await secretStore.get(mcpOauthRefreshTokenRef(serverId))).toBe("REFRESH_TOKEN_SECRET_XYZ");
        const expiresAtRaw = await secretStore.get(mcpOauthExpiresAtRef(serverId));
        expect(Number(expiresAtRaw)).toBeGreaterThan(Date.now());
        expect(await secretStore.get(mcpOauthClientSecretRef(serverId))).toBe(clientSecret);
        expect(JSON.stringify(storedServer)).not.toContain("ACCESS_TOKEN_SECRET_XYZ");
        expect(JSON.stringify(storedServer)).not.toContain("REFRESH_TOKEN_SECRET_XYZ");

        // State is one-use: replay is rejected and no second token request occurs.
        const replay = await j(
          "GET",
          `/api/mcp/oauth/callback?state=${encodeURIComponent(state1)}&code=CODE_SECRET_123`,
        );
        expect(replay.status).toBe(400);
        expect(tokenServer.requests).toHaveLength(1);

        // HTML confirmation flow uses Accept negotiation and leaks no tokens.
        const start2 = await j("POST", `/api/mcp/servers/${serverId}/oauth/start`);
        const htmlRes = await fetch(
          `${base}/api/mcp/oauth/callback?state=${encodeURIComponent(start2.json.state)}&code=CODE_SECRET_HTML`,
          { headers: { accept: "text/html" } },
        );
        expect(htmlRes.status).toBe(200);
        expect(htmlRes.headers.get("content-type")).toContain("text/html");
        const htmlText = await htmlRes.text();
        expect(htmlText).toContain("OAuth connected");
        expect(htmlText).not.toContain("ACCESS_TOKEN_SECRET_XYZ");
        expect(htmlText).not.toContain("REFRESH_TOKEN_SECRET_XYZ");
        expect(htmlText).not.toContain("CODE_SECRET_HTML");
        expect(tokenServer.requests).toHaveLength(2);

        // Provider error callback + missing code consume state.
        const start3 = await j("POST", `/api/mcp/servers/${serverId}/oauth/start`);
        const errorCb = await j(
          "GET",
          `/api/mcp/oauth/callback?state=${encodeURIComponent(start3.json.state)}&error=access_denied`,
        );
        expect(errorCb.status).toBe(400);
        expect(errorCb.json.error).toBe("OAuth authorization was denied");
        expect(tokenServer.requests).toHaveLength(2);

        const start4 = await j("POST", `/api/mcp/servers/${serverId}/oauth/start`);
        const missingCode = await j(
          "GET",
          `/api/mcp/oauth/callback?state=${encodeURIComponent(start4.json.state)}`,
        );
        expect(missingCode.status).toBe(400);
        expect(missingCode.json.error).toBe("missing authorization code");

        // Token endpoint failure is audited as error and leaks no provider body.
        const start5 = await j("POST", `/api/mcp/servers/${serverId}/oauth/start`);
        const badExchange = await j(
          "GET",
          `/api/mcp/oauth/callback?state=${encodeURIComponent(start5.json.state)}&code=bad-code`,
        );
        expect(badExchange.status).toBe(400);
        expect(badExchange.json.error).toContain("invalid_grant");
        expect(badExchange.json.error).not.toContain("ACCESS_TOKEN_SECRET_XYZ");
        expect(tokenServer.requests).toHaveLength(3);

        // Audit trail: start/callback/disconnect events exist and contain zero tokens/secrets.
        const allAudit = await j("GET", "/api/admin/audit");
        expect(allAudit.status).toBe(200);
        const actions = allAudit.json.map((e: any) => e.action);
        expect(actions).toEqual(
          expect.arrayContaining(["mcp.oauth.start", "mcp.oauth.callback"]),
        );
        const okCallback = allAudit.json.find(
          (e: any) => e.action === "mcp.oauth.callback" && e.outcome === "ok",
        );
        expect(okCallback).toMatchObject({
          targetType: "mcp_server",
          targetId: serverId,
          meta: { serverName: "oauth-integration", refreshIssued: true },
        });
        for (const forbidden of [
          "ACCESS_TOKEN_SECRET_XYZ",
          "REFRESH_TOKEN_SECRET_XYZ",
          "CODE_SECRET_123",
          "CODE_SECRET_HTML",
          clientSecret,
          verifier,
        ]) {
          expect(allAudit.text).not.toContain(forbidden);
          expect(JSON.stringify(repos.auditEvents.list())).not.toContain(forbidden);
        }
        const listServers = await j("GET", "/api/mcp/servers");
        expect(listServers.text).not.toContain("ACCESS_TOKEN_SECRET_XYZ");
        expect(listServers.text).not.toContain("REFRESH_TOKEN_SECRET_XYZ");
        expect(listServers.text).not.toContain(clientSecret);

        // Disconnect clears all OAuth secret refs and audits the event.
        const disconnected = await j("DELETE", `/api/mcp/servers/${serverId}/oauth`);
        expect(disconnected.status).toBe(200);
        expect(disconnected.json.ok).toBe(true);
        expect(disconnected.json.oauthConnected).toBe(false);
        expect(await secretStore.get(mcpOauthClientSecretRef(serverId))).toBeNull();
        expect(await secretStore.get(mcpOauthAccessTokenRef(serverId))).toBeNull();
        expect(await secretStore.get(mcpOauthRefreshTokenRef(serverId))).toBeNull();
        expect(await secretStore.get(mcpOauthExpiresAtRef(serverId))).toBeNull();
        const disconnectAudit = await j("GET", "/api/admin/audit?action=mcp.oauth.disconnect");
        expect(disconnectAudit.json).toHaveLength(1);
        expect(disconnectAudit.json[0]).toMatchObject({
          outcome: "ok",
          targetId: serverId,
          meta: { serverName: "oauth-integration" },
        });
      });
    } finally {
      await tokenServer.close();
    }
  });
});

describe("Phase T8 security headers + host/origin guards on the live app", () => {
  it("adds security headers to API responses and blocks cross-origin mutations / bad hosts", async () => {
    await withBackend(async ({ built, base, repos }) => {
      const health = await fetch(`${base}/api/health`);
      expect(health.status).toBe(200);
      expect(health.headers.get("x-content-type-options")).toBe("nosniff");
      expect(health.headers.get("x-frame-options")).toBe("DENY");
      expect(health.headers.get("referrer-policy")).toBe("no-referrer");
      expect(health.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(health.headers.get("cache-control")).toBe("no-store");

      const crossOrigin = await fetch(`${base}/api/waitlist`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://evil.example" },
        body: JSON.stringify({ email: "victim@example.com" }),
      });
      expect(crossOrigin.status).toBe(403);
      expect(await crossOrigin.json()).toEqual({
        statusCode: 403,
        error: "cross-origin request rejected",
      });
      expect(repos.waitlist.count()).toBe(0);

      const badHost = await built.app.inject({
        method: "GET",
        url: "/api/health",
        headers: { host: "evil.example" },
      });
      expect(badHost.statusCode).toBe(403);
      expect(badHost.json()).toEqual({ statusCode: 403, error: "forbidden host" });

      const tailscaleHost = await built.app.inject({
        method: "GET",
        url: "/api/health",
        headers: { host: "box.tailnet.ts.net" },
      });
      expect(tailscaleHost.statusCode).toBe(200);
      expect(tailscaleHost.headers["x-content-type-options"]).toBe("nosniff");
    });
  });
});

describe("Priority dev tools: health monitors, perf smoke, bundle size", () => {
  it("CRUDs health monitors, runs an honest loopback check, and lists with real state", async () => {
    await withBackend(async ({ built, j, repos, dir }) => {
      const created = await j("POST", "/api/health-monitors", {
        name: "self health",
        url: "https://example.com/health",
        expectedStatus: 200,
        intervalMs: 60_000,
      });
      expect(created.status).toBe(201);
      expect(created.json.lastOk).toBeNull();
      expect(created.json.lastCheckedAt).toBeNull();
      const id = created.json.id as string;

      const listed = await j("GET", "/api/health-monitors");
      expect(listed.status).toBe(200);
      expect(listed.json).toHaveLength(1);
      expect(listed.json[0].name).toBe("self health");

      const patched = await j("PATCH", `/api/health-monitors/${id}`, { enabled: false, expectedStatus: 204 });
      expect(patched.status).toBe(200);
      expect(patched.json.enabled).toBe(false);
      expect(patched.json.expectedStatus).toBe(204);

      const check = await j("POST", `/api/health-monitors/${id}/check`);
      expect(check.status).toBe(200);
      expect(check.json.lastOk).toBe(false);
      expect(check.json.lastStatus).toBeNull();
      expect(String(check.json.lastError)).toMatch(/loopback/i);
      expect(check.json.lastCheckedAt).not.toBeNull();
      const persisted = repos.healthMonitors.get(id);
      expect(persisted?.lastOk).toBe(false);

      const invalidPatch = await j("PATCH", `/api/health-monitors/${id}`, {});
      expect(invalidPatch.status).toBe(400);
      const missingPatch = await j("PATCH", "/api/health-monitors/no-such-id", { enabled: true });
      expect(missingPatch.status).toBe(404);

      const deleted = await j("DELETE", `/api/health-monitors/${id}`);
      expect(deleted.status).toBe(200);
      expect(repos.healthMonitors.get(id)).toBeNull();
      const missingDelete = await j("DELETE", `/api/health-monitors/${id}`);
      expect(missingDelete.status).toBe(404);
      void built;
      void dir;
    });
  });

  it("runs a real perf smoke against its own loopback server and persists a kind=perf run", async () => {
    await withBackend(async ({ base, j, repos }) => {
      const res = await j("POST", "/api/test-runs/perf-smoke", {
        url: `${base}/api/health`,
        requests: 4,
        concurrency: 2,
        timeoutMs: 5000,
      });
      expect(res.status).toBe(201);
      expect(res.json.result.completed).toBe(4);
      expect(res.json.result.failed).toBe(0);
      expect(res.json.result.statusCounts).toEqual({ "200": 4 });
      expect(res.json.result.p50Ms).not.toBeNull();
      expect(res.json.run.kind).toBe("perf");
      expect(res.json.run.status).toBe("passed");
      expect(repos.testRuns.list({ kind: "perf" })).toHaveLength(1);

      const rejected = await j("POST", "/api/test-runs/perf-smoke", { url: "https://example.com/" });
      expect(rejected.status).toBe(400);
      expect(rejected.json.error).toMatch(/loopback/i);
    });
  });

  it("measures bundle sizes only inside the project root and persists a kind=perf run", async () => {
    await withBackend(async ({ j, repos, dir }) => {
      const project = repos.projects.create({ name: "BundleProj", rootPath: dir });
      const distDir = join(dir, "dist");
      mkdirSync(distDir, { recursive: true });
      writeFileSync(join(distDir, "app.js"), "x".repeat(128));

      const ok = await j("POST", "/api/test-runs/bundle-size", {
        projectId: project.id,
        dir: distDir,
      });
      expect(ok.status).toBe(201);
      expect(ok.json.result.totalBytes).toBe(128);
      expect(ok.json.result.fileCount).toBe(1);
      expect(ok.json.run.kind).toBe("perf");

      const traversal = await j("POST", "/api/test-runs/bundle-size", {
        projectId: project.id,
        dir: join(dir, ".."),
      });
      expect(traversal.status).toBe(400);
      expect(traversal.json.error).toMatch(/contained/i);

      const noProject = await j("POST", "/api/test-runs/bundle-size", { projectId: "gone", dir: distDir });
      expect(noProject.status).toBe(404);
    });
  });
});
