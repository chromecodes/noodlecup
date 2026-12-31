import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { createSecretStore } from "../secrets/store.js";
import {
  BUILTIN_BROWSER_MCP_ID,
  BUILTIN_ORCHESTRATION_MCP_ID,
  defaultBrowserMcpCliPath,
  defaultOrchestrationMcpCliPath,
  McpGateway,
  mcpEnvSecretRef,
  mcpHeaderSecretRef,
  mcpOauthAccessTokenRef,
  mcpOauthClientSecretRef,
} from "./mcp-gateway.js";

const dirs: string[] = [];
const servers: Server[] = [];

function tempDir(prefix = "nc-gw-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("McpGateway", () => {
  it("merges built-in, global, and project-scoped servers, respects toggles, skips missing CLIs, and never writes secret values to disk", async () => {
    const d = tempDir();
    const db = openDb(join(d, "app.db"));
    try {
      const repos = createRepositories(db);
      const ss = await createSecretStore({ backend: "encrypted-file", homeDir: d });
      const browserCli = join(d, "browser-cli.js");
      writeFileSync(browserCli, "#!/usr/bin/env node\n");
      const missingOrchCli = join(d, "missing-orch.js");

      const projA = repos.projects.create({ name: "A", rootPath: join(d, "a") });
      const projB = repos.projects.create({ name: "B", rootPath: join(d, "b") });
      const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: d });
      const thrA = repos.threads.create({ projectId: projA.id, profileId: prof.id });
      const thrB = repos.threads.create({ projectId: projB.id, profileId: prof.id });

      const gw = new McpGateway(repos, ss, {
        home: d,
        dbPath: join(d, "app.db"),
        browserMcp: { enabled: true, cliPath: browserCli },
        orchestrationMcp: { enabled: true, cliPath: missingOrchCli },
        devtoolsMcp: { enabled: false },
      });

      const globalSrv = repos.mcpServers.create({
        name: "global-stdio",
        transport: "stdio",
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        envNames: ["MY_API_SECRET"],
        scope: "global",
      });
      await gw.saveEnvSecrets(globalSrv.id, { MY_API_SECRET: "super-secret-value-123" });

      repos.mcpServers.create({
        name: "proj-a-http",
        transport: "http",
        url: "http://127.0.0.1:9999/mcp",
        scope: "project",
        projectId: projA.id,
      });
      repos.mcpServers.create({
        name: "disabled-global",
        transport: "http",
        url: "http://127.0.0.1:9998/mcp",
        enabled: false,
        scope: "global",
      });

      // Thread A gets browser + global-stdio + proj-a-http (missing orch CLI omitted; disabled omitted).
      const builtA = gw.buildSessionConfig(thrA);
      expect(builtA.mcpConfigPath).toBeTruthy();
      expect(builtA.serverNames.sort()).toEqual(["global-stdio", BUILTIN_BROWSER_MCP_ID, "proj-a-http"]);
      expect(lstatSync(builtA.mcpConfigPath!).mode & 0o777).toBe(0o600);
      const rawJson = readFileSync(builtA.mcpConfigPath!, "utf8");
      expect(rawJson).not.toContain("super-secret-value-123");
      const parsedA = JSON.parse(rawJson);
      expect(parsedA.mcpServers["global-stdio"].env).toEqual({ MY_API_SECRET: "${MY_API_SECRET}" });

      // Secrets resolve strictly in memory for child env injection.
      const envSecrets = await gw.resolveEnvSecretsForThread(thrA);
      expect(envSecrets).toEqual({ MY_API_SECRET: "super-secret-value-123" });
      expect(await ss.get(mcpEnvSecretRef(globalSrv.id, "MY_API_SECRET"))).toBe("super-secret-value-123");

      // Thread B does NOT see project A's server.
      const builtB = gw.buildSessionConfig(thrB);
      expect(builtB.serverNames.sort()).toEqual(["global-stdio", BUILTIN_BROWSER_MCP_ID]);

      // Toggling built-in browser OFF persists in DB and removes it from config.
      const toggled = gw.setBuiltinEnabled(BUILTIN_BROWSER_MCP_ID, false);
      expect(toggled?.enabled).toBe(false);
      const builtAfterToggle = gw.buildSessionConfig(thrB);
      expect(builtAfterToggle.serverNames).toEqual(["global-stdio"]);
    } finally {
      db.close();
    }
  });

  it("discovers real tools from @noodlecup/browser and orchestration/mcp-server.ts", async () => {
    const d = tempDir();
    const dbPath = join(d, "app.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const ss = await createSecretStore({ backend: "encrypted-file", homeDir: d });
      const gw = new McpGateway(repos, ss, {
        home: d,
        dbPath,
        browserMcp: { enabled: true, cliPath: defaultBrowserMcpCliPath() },
        orchestrationMcp: { enabled: true, cliPath: defaultOrchestrationMcpCliPath() },
        testTimeoutMs: 10_000,
      });

      const browserRes = await gw.testServer(BUILTIN_BROWSER_MCP_ID);
      expect(browserRes.ok).toBe(true);
      expect(browserRes.toolCount).toBeGreaterThanOrEqual(20);
      expect(browserRes.tools.map((t) => t.name)).toContain("browser_snapshot");
      expect(browserRes.tools.map((t) => t.name)).toContain("web_search");

      const orchRes = await gw.testServer(BUILTIN_ORCHESTRATION_MCP_ID);
      expect(orchRes.ok).toBe(true);
      expect(orchRes.toolCount).toBe(10);
      expect(orchRes.tools.map((t) => t.name).sort()).toEqual([
        "delegate_task",
        "lock_acquire",
        "lock_edit_temp",
        "lock_read",
        "lock_release",
        "spawn_subagent",
        "subagent_cancel",
        "subagent_list",
        "subagent_status",
        "worktree_handoff",
      ]);
    } finally {
      db.close();
    }
  });

  it("probes HTTP MCP servers (JSON and SSE responses) honestly", async () => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c.toString("utf8"); });
      req.on("end", () => {
        const msg = JSON.parse(body || "{}");
        if (msg.method === "initialize") {
          res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05" } }));
        } else if (msg.method === "tools/list") {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end(`data: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping_remote", description: "Remote ping" }] } })}\n\n`);
        } else {
          res.writeHead(404);
          res.end();
        }
      });
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const d = tempDir();
    const db = openDb(join(d, "app.db"));
    try {
      const repos = createRepositories(db);
      const ss = await createSecretStore({ backend: "encrypted-file", homeDir: d });
      const gw = new McpGateway(repos, ss, { home: d, dbPath: join(d, "app.db") });
      const created = repos.mcpServers.create({
        name: "http-probe",
        transport: "http",
        url: `http://127.0.0.1:${port}/mcp`,
      });
      const res = await gw.testServer(created.id);
      expect(res.ok).toBe(true);
      expect(res.toolCount).toBe(1);
      expect(res.tools).toEqual([{ name: "ping_remote", description: "Remote ping" }]);
    } finally {
      db.close();
    }
  });

  it("handles HTTP header/OAuth secrets as env placeholders only and filters probe tools", async () => {
    const seen: Array<Record<string, string | string[] | undefined>> = [];
    const srv = createServer((req, res) => {
      seen.push({ authorization: req.headers.authorization, "x-api-key": req.headers["x-api-key"] });
      let body = "";
      req.on("data", (c) => { body += c.toString("utf8"); });
      req.on("end", () => {
        const msg = JSON.parse(body || "{}");
        if (msg.method === "initialize") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05" } }));
        } else if (msg.method === "tools/list") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { tools: [{ name: "keep" }, { name: "deny" }, { name: "other" }] },
          }));
        } else {
          res.writeHead(404);
          res.end();
        }
      });
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const d = tempDir();
    const db = openDb(join(d, "app.db"));
    try {
      const repos = createRepositories(db);
      const ss = await createSecretStore({ backend: "encrypted-file", homeDir: d });
      const proj = repos.projects.create({ name: "P", rootPath: join(d, "p") });
      const prof = repos.profiles.create({ harnessId: "mock", name: "m", authMethod: "api_key", credentialDir: d });
      const thr = repos.threads.create({ projectId: proj.id, profileId: prof.id });
      const gw = new McpGateway(repos, ss, {
        home: d,
        dbPath: join(d, "app.db"),
        browserMcp: { enabled: false },
        orchestrationMcp: { enabled: false },
        devtoolsMcp: { enabled: false },
      });
      const created = repos.mcpServers.create({
        name: "secure-http",
        transport: "http",
        url: `http://127.0.0.1:${port}/mcp`,
        headerNames: ["Authorization", "X-Api-Key"],
        allowedTools: ["keep", "deny"],
        deniedTools: ["deny"],
      });
      await gw.saveHeaderSecrets(created.id, {
        Authorization: "Bearer header-secret-value",
        "X-Api-Key": "api-key-secret-value",
      });

      const built = gw.buildSessionConfig(thr);
      const parsed = JSON.parse(readFileSync(built.mcpConfigPath!, "utf8"));
      expect(parsed.mcpServers["secure-http"].headers).toEqual({
        Authorization: "${Authorization}",
        "X-Api-Key": "${X-Api-Key}",
      });
      const raw = readFileSync(built.mcpConfigPath!, "utf8");
      expect(raw).not.toContain("header-secret-value");
      expect(raw).not.toContain("api-key-secret-value");

      const envSecrets = await gw.resolveEnvSecretsForThread(thr);
      expect(envSecrets).toEqual({
        Authorization: "Bearer header-secret-value",
        "X-Api-Key": "api-key-secret-value",
      });
      expect(await ss.get(mcpHeaderSecretRef(created.id, "X-Api-Key"))).toBe("api-key-secret-value");

      const probe = await gw.testServer(created.id);
      expect(probe.ok).toBe(true);
      expect(probe.toolCount).toBe(1);
      expect(probe.tools).toEqual([{ name: "keep" }]);
      expect(seen[0]?.authorization).toBe("Bearer header-secret-value");
      expect(seen[0]?.["x-api-key"]).toBe("api-key-secret-value");

      // OAuth access token resolves as a bearer header only when no explicit Authorization header exists.
      const oauthSrv = repos.mcpServers.create({
        name: "oauth-http",
        transport: "http",
        url: `http://127.0.0.1:${port}/oauth`,
        oauthConnected: true,
        headerNames: [],
      });
      await ss.set(mcpOauthAccessTokenRef(oauthSrv.id), "oauth-token-value");
      const oauthHeaders = await gw.resolveHeaderSecrets(oauthSrv);
      expect(oauthHeaders).toEqual({ Authorization: "Bearer oauth-token-value" });

      await gw.saveOauthClientSecret(created.id, "client-secret-value");
      expect(await ss.get(mcpOauthClientSecretRef(created.id))).toBe("client-secret-value");
      await gw.deleteOauthSecrets(created.id);
      expect(await ss.get(mcpOauthClientSecretRef(created.id))).toBeNull();
      expect(await ss.get(mcpOauthAccessTokenRef(created.id))).toBeNull();

      await gw.deleteHeaderSecrets(created.id, created.headerNames);
      expect(await ss.get(mcpHeaderSecretRef(created.id, "Authorization"))).toBeNull();
      expect(await ss.get(mcpHeaderSecretRef(created.id, "X-Api-Key"))).toBeNull();
    } finally {
      db.close();
    }
  });

  it("disambiguates colliding HTTP header secrets, avoids double Bearer, warns on unauthed OAuth, and wires Playwright CDP", async () => {
    const dir = tempDir("nc-mcp-fixes-");
    const db = openDb(join(dir, "app.db"));
    try {
      const repos = createRepositories(db);
      const ss = await createSecretStore({ backend: "encrypted-file", homeDir: dir });
      const proj = repos.projects.create({ name: "p", rootPath: join(dir, "p") });
      const prof = repos.profiles.create({ harnessId: "opencode", name: "oc", authMethod: "api_key", credentialDir: dir });
      const thr = repos.threads.create({ projectId: proj.id, profileId: prof.id });

      let cdpUrl: string | null = "http://localhost:51234";
      const gw = new McpGateway(repos, ss, {
        home: dir,
        dbPath: join(dir, "app.db"),
        browserMcp: { enabled: false },
        devtoolsMcp: { enabled: false },
        orchestrationMcp: { enabled: false },
        getDesktopCdpUrl: () => cdpUrl,
      });

      const srvA = repos.mcpServers.create({
        name: "github",
        transport: "http",
        url: "https://example.com/github",
        headerNames: ["Authorization"],
      });
      await gw.saveHeaderSecrets(srvA.id, { Authorization: "Bearer gh-token" });

      const srvB = repos.mcpServers.create({
        name: "notion",
        transport: "http",
        url: "https://example.com/notion",
        oauthConnected: true,
        headerNames: [],
      });
      await ss.set(mcpOauthAccessTokenRef(srvB.id), "notion-oauth-token");

      repos.mcpServers.create({
        name: "unauthed-oauth",
        transport: "http",
        url: "https://example.com/pending",
        oauthConnected: false,
        oauthAuthUrl: "https://example.com/oauth/authorize",
        headerNames: [],
      });

      repos.mcpServers.create({
        name: "playwright",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@playwright/mcp@latest"],
      });

      const built = gw.buildSessionConfig(thr);
      const parsed = JSON.parse(readFileSync(built.mcpConfigPath!, "utf8"));
      const envSecrets = await gw.resolveEnvSecretsForThread(thr);

      // Colliding Authorization headers get unique deterministic env keys.
      const ghPlaceholder = parsed.mcpServers.github.headers.Authorization as string;
      const notionPlaceholder = parsed.mcpServers.notion.headers.Authorization as string;
      expect(ghPlaceholder).not.toBe(notionPlaceholder);
      expect(ghPlaceholder.startsWith("Bearer ")).toBe(false);
      expect(notionPlaceholder.startsWith("Bearer ")).toBe(false);
      const ghKey = ghPlaceholder.slice(2, -1);
      const notionKey = notionPlaceholder.slice(2, -1);
      expect(envSecrets[ghKey]).toBe("Bearer gh-token");
      expect(envSecrets[notionKey]).toBe("Bearer notion-oauth-token");

      // Non-secret diagnostic warning for pending OAuth server.
      expect(built.warnings.some((w) => w.includes("unauthed-oauth") && w.includes("OAuth"))).toBe(true);
      expect(built.warnings.join(" ")).not.toContain("notion-oauth-token");

      // Playwright MCP wired to loopback CDP endpoint.
      expect(parsed.mcpServers.playwright.args).toEqual([
        "-y",
        "@playwright/mcp@latest",
        "--cdp-endpoint",
        "http://127.0.0.1:51234",
      ]);

      // Without desktop CDP, Playwright falls back to --headless.
      cdpUrl = null;
      const headlessBuilt = gw.buildSessionConfig(thr);
      const headlessParsed = JSON.parse(readFileSync(headlessBuilt.mcpConfigPath!, "utf8"));
      expect(headlessParsed.mcpServers.playwright.args).toEqual([
        "-y",
        "@playwright/mcp@latest",
        "--headless",
      ]);
    } finally {
      db.close();
    }
  });
});
