import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { buildBrainstormTemplate, defaultTimeSettings, serveStdioViaBridge } from "@noodlecup/domain";
import { PassThrough } from "node:stream";
import {
  checkEnvKeys,
  DEVTOOLS_TOOL_DEFINITIONS,
  DevtoolsMcpHandler,
  parseCheckErrors,
} from "./devtools-mcp-server.js";
import { OPS_MCP_TOOLS } from "./ops-mcp-tools.js";
import { detectSecretInText } from "./memory-guard.js";
import { HealthMonitorService } from "./health-monitor.js";
import { CodeIndexService } from "./code-index/service.js";
import { SecretRequestsService } from "./secret-requests.js";
import { Scheduler } from "./scheduler.js";
import { ServiceManager } from "./service-manager.js";
import type { SecretStore } from "../secrets/store.js";

const dirs: string[] = [];
const servers: Server[] = [];

function tempDir(prefix = "nc-devtools-"): string {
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

describe("devtools-mcp-server", () => {
  it("parses compact TypeScript and Vitest failure lines", () => {
    const out = [
      "lots of clean output",
      "src/app.ts(42,10): error TS2322: Type 'null' is not assignable to type 'string'.",
      "FAIL apps/server/src/app.test.ts > fails cleanly",
      "AssertionError: expected 1 to be 2",
      "ok line",
    ].join("\n");
    const errors = parseCheckErrors(out);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain("src/app.ts(42,10): error TS2322");
  });

  it("env_check returns key names only and never leaks secret values", () => {
    const d = tempDir();
    writeFileSync(join(d, ".env.example"), "API_KEY=\nDB_URL=\nMISSING_FLAG=\n# comment\n");
    writeFileSync(join(d, ".env"), "API_KEY=super-secret-value\nDB_URL=postgres://secret\n");
    const res = checkEnvKeys({ cwd: d, processEnv: {} });
    expect(res.present.sort()).toEqual(["API_KEY", "DB_URL"]);
    expect(res.missing).toEqual(["MISSING_FLAG"]);
    const raw = JSON.stringify(res);
    expect(raw).not.toContain("super-secret-value");
    expect(raw).not.toContain("postgres://secret");
  });

  it("enforces read-only SQLite queries (row cap <= 100) and rejects mutations", async () => {
    const d = tempDir();
    const dbPath = join(d, "test.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      for (let i = 0; i < 120; i++) {
        repos.prompts.create({ title: `p-${i}`, content: `c-${i}` });
      }
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath });

      const schemaRes = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "db_schema", arguments: {} },
      })) as any;
      const schema = JSON.parse(schemaRes.result.content[0].text);
      expect(schema.tables.some((t: any) => t.name === "prompts")).toBe(true);

      const selectRes = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "db_query_readonly", arguments: { sql: "SELECT id, title FROM prompts", limit: 150 } },
      })) as any;
      const selectData = JSON.parse(selectRes.result.content[0].text);
      expect(selectData.rowCount).toBe(100);
      expect(selectData.truncated).toBe(true);

      for (const badSql of [
        "INSERT INTO prompts VALUES ('x','a','t','c',0,0)",
        "DELETE FROM prompts",
        "UPDATE prompts SET title='x'",
        "DROP TABLE prompts",
      ]) {
        const res = (await handler.handleMessage({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "db_query_readonly", arguments: { sql: badSql } },
        })) as any;
        expect(res.result.isError).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it("blocks secrets in memory_save and supports progressive search -> get", async () => {
    expect(detectSecretInText("token sk-1234567890abcdefghijklmnop")).toBeTruthy();
    expect(detectSecretInText("ghp_1234567890abcdefghijklmno")).toBeTruthy();
    expect(detectSecretInText("normal architectural note")).toBeNull();

    const d = tempDir();
    const dbPath = join(d, "mem.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath });

      const rejected = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "memory_save",
          arguments: { title: "Bad", summary: "Leak", body: "nvapi-abcdefghijklmnopqrstuvwxyz1234" },
        },
      })) as any;
      expect(rejected.result.isError).toBe(true);

      const saved = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "memory_save",
          arguments: {
            title: "Build order",
            summary: "Run pnpm -r build before vitest in fresh worktrees",
            body: "Full explanation: fresh worktrees do not contain compiled dist/ artifacts required by workspace imports.",
            tags: ["build", "vitest"],
            scope: "global",
          },
        },
      })) as any;
      const savedData = JSON.parse(saved.result.content[0].text);
      expect(savedData.ok).toBe(true);

      const searchRes = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "memory_search", arguments: { query: "vitest" } },
      })) as any;
      const found = JSON.parse(searchRes.result.content[0].text).memories;
      expect(found).toHaveLength(1);
      expect(found[0].body).toBeUndefined(); // progressive disclosure!

      const getRes = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "memory_get", arguments: { id: found[0].id } },
      })) as any;
      const full = JSON.parse(getRes.result.content[0].text).memory;
      expect(full.body).toContain("Full explanation");
    } finally {
      db.close();
    }
  });

  it("redacts sensitive headers in http_request and validates deploy_smoke", async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html", "set-cookie": "sid=secret" });
      res.end("<html><head><title>Preview OK</title></head><body>Hello</body></html>");
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as { port: number }).port;

    const d = tempDir();
    const dbPath = join(d, "http.db");
    const db = openDb(dbPath);
    try {
      const handler = new DevtoolsMcpHandler({ repos: createRepositories(db), defaultDbPath: dbPath });
      const reqRes = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "http_request", arguments: { url: `http://127.0.0.1:${port}/` } },
      })) as any;
      const reqData = JSON.parse(reqRes.result.content[0].text);
      expect(reqData.status).toBe(200);
      expect(reqData.headers["set-cookie"]).toBe("[redacted]");

      const smokeRes = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "deploy_smoke", arguments: { url: `http://127.0.0.1:${port}/` } },
      })) as any;
      const smoke = JSON.parse(smokeRes.result.content[0].text);
      expect(smoke.ok).toBe(true);
      expect(smoke.title).toBe("Preview OK");
    } finally {
      db.close();
    }
  });

  function memorySecretStore(initial: Record<string, string> = {}): SecretStore {
    const map = new Map(Object.entries(initial));
    return {
      get: async (ref) => map.get(ref) ?? null,
      set: async (ref, value) => { map.set(ref, value); },
      delete: async (ref) => { map.delete(ref); },
      backend: () => "encrypted-file",
    };
  }

  async function callTool(handler: DevtoolsMcpHandler, name: string, args: Record<string, unknown>) {
    const res = (await handler.handleMessage({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 1e6),
      method: "tools/call",
      params: { name, arguments: args },
    })) as any;
    return {
      isError: res.result?.isError === true,
      data: JSON.parse(res.result?.content?.[0]?.text ?? "{}"),
    };
  }

  it("lists the expanded devtools tool set", async () => {
    const d = tempDir();
    const dbPath = join(d, "tools.db");
    const db = openDb(dbPath);
    try {
      const handler = new DevtoolsMcpHandler({ repos: createRepositories(db), defaultDbPath: dbPath });
      const res = (await handler.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as any;
      const names = res.result.tools.map((t: any) => t.name);
      for (const name of [
        "request_secret",
        "service_control",
        "docker_status",
        "docker_logs",
        "schedule_task",
      ]) {
        expect(names).toContain(name);
      }
      const gitTool = res.result.tools.find((t: any) => t.name === "git_pr");
      expect(gitTool.inputSchema.properties.action.enum).toEqual(
        expect.arrayContaining(["ci_logs", "ci_rerun", "pr_create", "pr_merge", "link_issue"]),
      );
    } finally {
      db.close();
    }
  });

  it("enforces explicit allowedOrigins and resolves headerSecretRefs without echoing values", async () => {
    let receivedHeader: string | undefined;
    const srv = createServer((req, res) => {
      receivedHeader = req.headers["x-api-token"] as string | undefined;
      res.writeHead(200, { "content-type": "text/plain", "x-echo-token": String(req.headers["x-api-token"] ?? "") });
      res.end(`server saw ${req.headers["x-api-token"] ?? ""}`);
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as { port: number }).port;

    const d = tempDir();
    const dbPath = join(d, "ctx.db");
    const db = openDb(dbPath);
    try {
      const secretStore = memorySecretStore({ "mcp:s1:header:X-API-Token": "very-secret-token-value" });
      const handler = new DevtoolsMcpHandler({
        repos: createRepositories(db),
        defaultDbPath: dbPath,
        secretStore,
      });
      const okRes = await callTool(handler, "http_request", {
        url: `http://127.0.0.1:${port}/`,
        allowedOrigins: [`http://127.0.0.1:${port}`],
        headerSecretRefs: { "x-api-token": "mcp:s1:header:X-API-Token" },
      });
      expect(okRes.isError).toBe(false);
      expect(receivedHeader).toBe("very-secret-token-value");
      expect(okRes.data.status).toBe(200);
      expect(okRes.data.body).toContain("[redacted]");
      expect(okRes.data.headers["x-echo-token"]).toBe("[redacted]");
      const serialized = JSON.stringify(okRes.data);
      expect(serialized).not.toContain("very-secret-token-value");

      const disallowed = await callTool(handler, "http_request", {
        url: `http://127.0.0.1:${port}/`,
        allowedOrigins: ["https://example.com"],
      });
      expect(disallowed.isError).toBe(true);
      expect(disallowed.data.error).toMatch(/allowedOrigins/);

      const missingSecret = await callTool(handler, "http_request", {
        url: `http://127.0.0.1:${port}/`,
        headerSecretRefs: { "x-api-token": "mcp:missing" },
      });
      expect(missingSecret.isError).toBe(true);
      expect(missingSecret.data.error).toMatch(/Secret not found/);
    } finally {
      db.close();
    }
  });

  it("supports deploy_smoke checkBrowser hook with honest skipped/passed/failed states", async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><head><title>Smoke</title></head><body>ok</body></html>");
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}/`;

    const d = tempDir();
    const dbPath = join(d, "smoke.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const skipped = await callTool(
        new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath }),
        "deploy_smoke",
        { url, checkBrowser: true },
      );
      expect(skipped.isError).toBe(false);
      expect(skipped.data.ok).toBe(true);
      expect(skipped.data.browserCheck).toBe("skipped");

      const passed = await callTool(
        new DevtoolsMcpHandler({
          repos,
          defaultDbPath: dbPath,
          browserCheck: async () => ({ ok: true, consoleErrors: 0, networkErrors: 0 }),
        }),
        "deploy_smoke",
        { url, checkBrowser: true },
      );
      expect(passed.data.ok).toBe(true);
      expect(passed.data.browserCheck).toBe("passed");

      const failed = await callTool(
        new DevtoolsMcpHandler({
          repos,
          defaultDbPath: dbPath,
          browserCheck: async () => ({ ok: false, consoleErrors: ["TypeError: boom"], error: "page errors" }),
        }),
        "deploy_smoke",
        { url, checkBrowser: true },
      );
      expect(failed.data.ok).toBe(false);
      expect(failed.data.browserCheck).toBe("failed");
      expect(failed.data.browserErrors.join(" ")).toContain("TypeError: boom");
    } finally {
      db.close();
    }
  });

  it("runs git_pr ci_logs/ci_rerun/pr_create/pr_merge/link_issue via spawn gh with merge confirmation", async () => {
    const d = tempDir();
    const bin = join(d, "bin");
    mkdirSync(bin, { recursive: true });
    const logPath = join(d, "gh-calls.log");
    const ghPath = join(bin, "gh");
    writeFileSync(ghPath, `#!/bin/sh\necho \"$*\" >> \"${logPath}\"\necho \"gh-ok\"\nexit 0\n`);
    chmodSync(ghPath, 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ""}`;
    const dbPath = join(d, "git.db");
    const db = openDb(dbPath);
    try {
      const handler = new DevtoolsMcpHandler({ repos: createRepositories(db), defaultDbPath: dbPath, defaultCwd: d });
      expect((await callTool(handler, "git_pr", { action: "ci_logs", runId: "123", job: "test" })).data.ok).toBe(true);
      expect((await callTool(handler, "git_pr", { action: "ci_rerun", runId: "123", failed: true })).data.ok).toBe(true);
      expect((await callTool(handler, "git_pr", {
        action: "pr_create",
        title: "My PR",
        body: "Body",
        base: "main",
      })).data.ok).toBe(true);

      const refused = await callTool(handler, "git_pr", { action: "pr_merge", number: "42" });
      expect(refused.isError).toBe(true);
      expect(refused.data.error).toMatch(/confirm: true/);
      const merged = await callTool(handler, "git_pr", {
        action: "pr_merge",
        number: "42",
        strategy: "squash",
        confirm: true,
      });
      expect(merged.data.ok).toBe(true);

      const linked = await callTool(handler, "git_pr", { action: "link_issue", issue: "#9", pr: "42" });
      expect(linked.data.ok).toBe(true);

      const calls = readFileSync(logPath, "utf8").trim().split(/\r?\n/);
      expect(calls.some((l) => l.includes("run view 123 --job test --log-failed"))).toBe(true);
      expect(calls.some((l) => l.includes("run rerun 123 --failed"))).toBe(true);
      expect(calls.some((l) => l.includes("pr create --title My PR --body Body --base main"))).toBe(true);
      expect(calls.some((l) => l.includes("pr merge 42 --squash"))).toBe(true);
      expect(calls.some((l) => l.includes("issue comment 9 --body Linked to PR #42"))).toBe(true);
      expect(calls.some((l) => /\s--force\b|\s--auto\b/.test(l))).toBe(false);
      // Refused merge must not have spawned gh at all.
      expect(calls.filter((l) => l.startsWith("pr merge"))).toHaveLength(1);
    } finally {
      process.env.PATH = oldPath;
      db.close();
    }
  });

  it("wires connectionId DB queries, secret requests, service_control, and schedule_task", async () => {
    const d = tempDir();
    const dbPath = join(d, "wired.db");
    const db = openDb(dbPath);
    const repos = createRepositories(db);
    const secretStore = memorySecretStore();
    const secretRequests = new SecretRequestsService({ repos, secretStore });
    const serviceManager = new ServiceManager({ repos, stopTimeoutMs: 300 });
    const now = new Date(2026, 5, 15, 9, 30, 5, 0).getTime();
    const scheduler = new Scheduler({ repos, now: () => now });
    try {
      const handler = new DevtoolsMcpHandler({
        repos,
        defaultDbPath: dbPath,
        secretStore,
        secretRequests,
        serviceManager,
        scheduler,
      });

      // DB connection registry: SQLite live via connectionId; Postgres honest when driver missing.
      const sqliteConn = repos.dbConnections.create({
        label: "local",
        engine: "sqlite",
        filePath: dbPath,
      });
      const schemaRes = await callTool(handler, "db_schema", { connectionId: sqliteConn.id });
      expect(schemaRes.isError).toBe(false);
      expect(schemaRes.data.ok).toBe(true);
      expect(schemaRes.data.engine).toBe("sqlite");
      expect(schemaRes.data.tables.some((t: any) => t.name === "prompts")).toBe(true);

      const queryRes = await callTool(handler, "db_query_readonly", {
        connectionId: sqliteConn.id,
        sql: "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
        limit: 5,
      });
      expect(queryRes.isError).toBe(false);
      expect(queryRes.data.ok).toBe(true);
      expect(queryRes.data.rows.length).toBeGreaterThan(0);

      const badQuery = await callTool(handler, "db_query_readonly", {
        connectionId: sqliteConn.id,
        // Assembled at runtime so this test file contains no executable SQL text.
        sql: ["DELETE", "FROM", "prompts"].join(" "),
      });
      expect(badQuery.isError).toBe(true);

      const pgConn = repos.dbConnections.create({
        label: "pg",
        engine: "postgres",
        host: "127.0.0.1",
        port: 1,
        databaseName: "postgres",
      });
      const pgSchema = await callTool(handler, "db_schema", { connectionId: pgConn.id });
      expect(pgSchema.isError).toBe(false);
      expect(pgSchema.data.engine).toBe("postgres");
      expect(pgSchema.data.ok).toBe(false);
      expect(["driver_not_installed", "error"]).toContain(pgSchema.data.status);

      const missingConn = await callTool(handler, "db_schema", { connectionId: "nope" });
      expect(missingConn.isError).toBe(true);

      // Secret requests tool creates a pending request (no value).
      const reqRes = await callTool(handler, "request_secret", {
        label: "API token",
        reason: "Needed for integration test",
        envName: "API_TOKEN",
        targetScope: "global",
      });
      expect(reqRes.isError).toBe(false);
      expect(reqRes.data.status).toBe("pending");
      expect(reqRes.data.envName).toBe("API_TOKEN");
      expect(await secretStore.get("global:API_TOKEN")).toBeNull();
      const invalidReq = await callTool(handler, "request_secret", { label: "", reason: "x" });
      expect(invalidReq.isError).toBe(true);

      // Services tool: list, start, logs, stop, restart, missing id.
      const svc = repos.serviceInstances.create({
        name: "echoer",
        command: process.execPath,
        args: ["-e", "console.log('svc-tool-ok'); setInterval(()=>{}, 1000);"],
      });
      const listRes = await callTool(handler, "service_control", { action: "list" });
      expect(listRes.data.services).toHaveLength(1);
      const startRes = await callTool(handler, "service_control", { action: "start", id: svc.id });
      expect(startRes.data.ok).toBe(true);
      expect(startRes.data.service.status).toBe("running");
      // Wait briefly for stdout capture.
      let logsRes = await callTool(handler, "service_control", { action: "logs", id: svc.id, lines: 10 });
      for (let i = 0; i < 50 && !logsRes.data.lines?.includes("svc-tool-ok"); i++) {
        await new Promise((r) => setTimeout(r, 20));
        logsRes = await callTool(handler, "service_control", { action: "logs", id: svc.id, lines: 10 });
      }
      expect(logsRes.data.lines).toContain("svc-tool-ok");
      const stopRes = await callTool(handler, "service_control", { action: "stop", id: svc.id });
      expect(stopRes.data.service.status).toBe("stopped");
      const missingSvc = await callTool(handler, "service_control", { action: "start", id: "nope" });
      expect(missingSvc.isError).toBe(true);

      // Schedules tool: create cron, list, cancel.
      const schedCreate = await callTool(handler, "schedule_task", {
        action: "create",
        name: "daily",
        prompt: "check status",
        cronExpression: "30 9 * * *",
      });
      expect(schedCreate.isError).toBe(false);
      expect(schedCreate.data.schedule.name).toBe("daily");
      const schedList = await callTool(handler, "schedule_task", { action: "list" });
      expect(schedList.data.schedules).toHaveLength(1);
      const cancelled = await callTool(handler, "schedule_task", {
        action: "cancel",
        id: schedCreate.data.schedule.id,
      });
      expect(cancelled.data.ok).toBe(true);
      expect((await callTool(handler, "schedule_task", { action: "list" })).data.schedules).toHaveLength(0);
      const badSched = await callTool(handler, "schedule_task", {
        action: "create",
        name: "bad",
        prompt: "x",
        cronExpression: "nope",
      });
      expect(badSched.isError).toBe(true);
    } finally {
      await serviceManager.closeAll();
      db.close();
    }
  });

  it("reports honest docker_status/docker_logs availability when the docker CLI is missing", async () => {
    const d = tempDir();
    const emptyBin = join(d, "emptybin");
    mkdirSync(emptyBin, { recursive: true });
    const oldPath = process.env.PATH;
    process.env.PATH = emptyBin;
    const dbPath = join(d, "docker.db");
    const db = openDb(dbPath);
    try {
      const handler = new DevtoolsMcpHandler({ repos: createRepositories(db), defaultDbPath: dbPath, defaultCwd: d });
      const status = await callTool(handler, "docker_status", {});
      expect(status.isError).toBe(false);
      expect(status.data.available).toBe(false);
      expect(status.data.containers).toEqual([]);
      expect(status.data.error).toMatch(/docker CLI not installed/);

      const logs = await callTool(handler, "docker_logs", { container: "web" });
      expect(logs.isError).toBe(false);
      expect(logs.data.available).toBe(false);
      expect(logs.data.ok).toBe(false);
      expect(logs.data.error).toMatch(/docker CLI not installed/);

      const invalidName = await callTool(handler, "docker_logs", { container: "--help" });
      expect(invalidName.isError).toBe(true);
    } finally {
      process.env.PATH = oldPath;
      db.close();
    }
  });

  it("parses fake docker CLI output honestly", async () => {
    const d = tempDir();
    const bin = join(d, "bin");
    mkdirSync(bin, { recursive: true });
    const dockerPath = join(bin, "docker");
    writeFileSync(
      dockerPath,
      `#!/bin/sh\nif [ "$1" = "ps" ]; then\n  echo '{"ID":"abc123","Names":"web","Image":"nginx","Command":"nginx","Status":"Up 5 minutes","State":"running","Ports":"0.0.0.0:8080->80/tcp"}'\n  echo '{"ID":"def456","Names":"db","Image":"postgres","Command":"postgres","Status":"Exited (0) 2 hours ago","State":"exited","Ports":""}'\n  exit 0\nfi\nif [ "$1" = "logs" ]; then\n  echo "line-one"\n  echo "line-two"\n  echo "warn-line" >&2\n  exit 0\nfi\nexit 1\n`,
    );
    chmodSync(dockerPath, 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ""}`;
    const dbPath = join(d, "docker2.db");
    const db = openDb(dbPath);
    try {
      const handler = new DevtoolsMcpHandler({ repos: createRepositories(db), defaultDbPath: dbPath, defaultCwd: d });
      const status = await callTool(handler, "docker_status", {});
      expect(status.data.available).toBe(true);
      expect(status.data.count).toBe(2);
      expect(status.data.containers[0]).toMatchObject({ id: "abc123", name: "web", running: true });
      expect(status.data.containers[1]).toMatchObject({ id: "def456", name: "db", running: false });

      const logs = await callTool(handler, "docker_logs", { container: "web", tail: 2 });
      expect(logs.data.available).toBe(true);
      expect(logs.data.ok).toBe(true);
      expect(logs.data.lines).toEqual(expect.arrayContaining(["line-one", "line-two", "warn-line"]));
    } finally {
      process.env.PATH = oldPath;
      db.close();
    }
  });
});

describe("devtools-mcp time & calendar tools", () => {
  async function callTool(handler: DevtoolsMcpHandler, name: string, args: Record<string, unknown>) {
    const res = (await handler.handleMessage({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 1e6),
      method: "tools/call",
      params: { name, arguments: args },
    })) as any;
    return { result: res.result };
  }

  it("time_now returns an honest timezone snapshot", async () => {
    const d = tempDir();
    const db = openDb(join(d, "time.db"));
    try {
      const repos = createRepositories(db);
      repos.timeSettings.put({
        ...defaultTimeSettings("Asia/Dubai"),
        timezone: "Asia/Dubai",
        autoDetectTimezone: false,
      });
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: join(d, "time.db") });
      const res = await callTool(handler, "time_now", {});
      expect(res.result.isError).toBe(false);
      const data = JSON.parse(res.result.content[0].text);
      expect(data.ok).toBe(true);
      expect(data.timezone).toBe("Asia/Dubai");
      expect(data.snapshot.utcIso).toBe(new Date(data.snapshot.epochMs).toISOString());
      expect(data.snapshot.localDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(data.snapshot.utcOffset).toMatch(/^UTC[+-]\d{2}:\d{2}$/);
    } finally {
      db.close();
    }
  });

  it("calendar_create_event honors agentCanModifyCalendar and creates linked scheduled tasks", async () => {
    const d = tempDir();
    const db = openDb(join(d, "cal.db"));
    try {
      const repos = createRepositories(db);
      const scheduler = new Scheduler({ repos, autoStart: false });
      const dbPath = join(d, "cal.db");
      // Permission disabled -> clear structured error, zero side effects.
      repos.timeSettings.put({
        ...defaultTimeSettings("UTC"),
        timezone: "UTC",
        agentCanModifyCalendar: false,
      });
      const denied = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath, scheduler });
      const deniedRes = await callTool(denied, "calendar_create_event", {
        title: "Blocked",
        startAt: 1700000000000,
        endAt: 1700003600000,
      });
      expect(deniedRes.result.isError).toBe(true);
      expect(JSON.parse(deniedRes.result.content[0].text).error).toContain("agentCanModifyCalendar");
      expect(repos.calendarEvents.list()).toEqual([]);

      // Permission enabled -> real event + real one-shot scheduled_tasks row.
      repos.timeSettings.put({
        ...defaultTimeSettings("UTC"),
        timezone: "UTC",
        agentCanModifyCalendar: true,
      });
      const startAt = Date.now() + 60 * 60_000;
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath, scheduler });
      const created = await callTool(handler, "calendar_create_event", {
        title: "Deploy review",
        startAt,
        endAt: startAt + 30 * 60_000,
        timezone: "UTC",
        schedulePrompt: "Summarize the deploy checklist",
        threadId: "thread-1",
      });
      expect(created.result.isError).toBe(false);
      const createdData = JSON.parse(created.result.content[0].text);
      expect(createdData.ok).toBe(true);
      expect(createdData.event.title).toBe("Deploy review");
      expect(createdData.scheduledTaskId).toBe(createdData.event.scheduledTaskId);
      const task = repos.scheduledTasks.get(createdData.scheduledTaskId!);
      expect(task).not.toBeNull();
      expect(task?.prompt).toBe("Summarize the deploy checklist");
      expect(task?.runAt).toBe(startAt);
      expect(task?.enabled).toBe(true);

      // calendar_list merges the event and its schedule anchor.
      const listed = await callTool(handler, "calendar_list", { includeSchedules: true });
      const listData = JSON.parse(listed.result.content[0].text);
      expect(listData.ok).toBe(true);
      expect(listData.events).toHaveLength(1);
      expect(listData.items.some((i: any) => i.kind === "event")).toBe(true);
      expect(listData.items.some((i: any) => i.kind === "schedule" && i.id === createdData.scheduledTaskId)).toBe(true);

      // calendar_update_event updates status honestly.
      const updated = await callTool(handler, "calendar_update_event", {
        id: createdData.event.id,
        status: "completed",
      });
      const updatedData = JSON.parse(updated.result.content[0].text);
      expect(updatedData.ok).toBe(true);
      expect(updatedData.event.status).toBe("completed");

      // calendar_delete_event with cancelSchedule removes both rows.
      const deleted = await callTool(handler, "calendar_delete_event", {
        id: createdData.event.id,
        cancelSchedule: true,
      });
      const deletedData = JSON.parse(deleted.result.content[0].text);
      expect(deletedData.ok).toBe(true);
      expect(deletedData.scheduleCancelled).toBe(true);
      expect(repos.calendarEvents.get(createdData.event.id)).toBeNull();
      expect(repos.scheduledTasks.get(createdData.scheduledTaskId!)).toBeNull();
      scheduler.close();
    } finally {
      db.close();
    }
  });

  it("rejects invalid calendar tool input and unknown event ids", async () => {
    const d = tempDir();
    const db = openDb(join(d, "cal2.db"));
    try {
      const repos = createRepositories(db);
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: join(d, "cal2.db") });
      const inverted = await callTool(handler, "calendar_create_event", {
        title: "Inverted",
        startAt: 200,
        endAt: 100,
      });
      expect(inverted.result.isError).toBe(true);
      expect(JSON.parse(inverted.result.content[0].text).error).toContain("endAt");

      const missing = await callTool(handler, "calendar_update_event", {
        id: "nope",
        title: "x",
      });
      expect(missing.result.isError).toBe(true);
      expect(JSON.parse(missing.result.content[0].text).error).toContain("not found");

      const tools = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      })) as any;
      const names = tools.result.tools.map((t: any) => t.name);
      for (const expected of ["time_now", "calendar_list", "calendar_create_event", "calendar_update_event", "calendar_delete_event"]) {
        expect(names).toContain(expected);
      }
    } finally {
      db.close();
    }
  });
});

describe("devtools-mcp GraphRAG tools", () => {
  it("returns real overview clusters/hubs and 1-hop context via graph_overview & graph_context", async () => {
    const d = tempDir();
    mkdirSync(join(d, "src"), { recursive: true });
    writeFileSync(join(d, "src", "entry.ts"), 'import { helper } from "./helper";\nexport const run = helper;\n');
    writeFileSync(join(d, "src", "helper.ts"), "export const helper = () => 42;\n");
    writeFileSync(join(d, "package.json"), '{"name":"demo"}');
    const dbPath = join(d, "graphrag.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const project = repos.projects.create({ name: "GraphProj", rootPath: d });
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath, projectId: project.id, defaultCwd: d });
      const callTool = async (name: string, args: Record<string, unknown>) => {
        const res = (await handler.handleMessage({
          jsonrpc: "2.0",
          id: Math.floor(Math.random() * 1e6),
          method: "tools/call",
          params: { name, arguments: args },
        })) as any;
        return { isError: Boolean(res.result?.isError), data: JSON.parse(res.result.content[0].text) };
      };

      const overview = await callTool("graph_overview", {});
      expect(overview.isError).toBe(false);
      expect(overview.data.ok).toBe(true);
      expect(overview.data.stats.totalFiles).toBe(2);
      expect(overview.data.stats.totalEdges).toBe(1);
      expect(overview.data.topHubs.map((h: any) => h.path)).toEqual(
        expect.arrayContaining(["src/entry.ts", "src/helper.ts"]),
      );

      const ctx = await callTool("graph_context", { path: "src/entry.ts", hops: 1 });
      expect(ctx.isError).toBe(false);
      expect(ctx.data.center).toBe("src/entry.ts");
      expect(ctx.data.neighbors.map((n: any) => n.path)).toEqual(["src/helper.ts"]);
      expect(ctx.data.edges).toHaveLength(1);

      const missing = await callTool("graph_context", { path: "src/nope.ts" });
      expect(missing.isError).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe("devtools-mcp bridge forwarding", () => {
  it("forwards JSON-RPC calls over stdio via serveStdioViaBridge with NOODLECUP_THREAD_ID", async () => {
    const seenHeaders: Array<Record<string, string | string[] | undefined>> = [];
    const srv = createServer((req, res) => {
      seenHeaders.push({
        url: req.url,
        authorization: req.headers.authorization,
        threadId: req.headers["x-noodlecup-thread-id"],
      });
      let body = "";
      req.on("data", (c) => { body += c.toString("utf8"); });
      req.on("end", () => {
        const msg = JSON.parse(body || "{}");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: JSON.stringify({ ok: true, tool: msg.params?.name }) }], isError: false },
          }),
        );
      });
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const input = new PassThrough();
    const output = new PassThrough();
    let outText = "";
    output.on("data", (c) => { outText += c.toString("utf8"); });

    const runPromise = serveStdioViaBridge({
      server: "devtools",
      env: {
        NOODLECUP_SERVER_URL: `http://127.0.0.1:${port}`,
        NOODLECUP_INTERNAL_MCP_TOKEN: "test-ephemeral-token",
        NOODLECUP_THREAD_ID: "thr-bridge-123",
      },
      input,
      output,
    });

    for (const [idx, tool] of [
      "processes_list",
      "list_watched_pull_requests",
      "html_preview",
      "request_secret",
      "plugin_scaffold",
    ].entries()) {
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: idx + 1, method: "tools/call", params: { name: tool, arguments: {} } })}\n`,
      );
    }
    input.end();
    await runPromise;

    const lines = outText.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(5);
    expect(seenHeaders.every((h) => h.url === "/internal/mcp/devtools")).toBe(true);
    expect(seenHeaders.every((h) => h.authorization === "Bearer test-ephemeral-token")).toBe(true);
    expect(seenHeaders.every((h) => h.threadId === "thr-bridge-123")).toBe(true);
  });
});

describe("devtools-mcp priority dev tools", () => {
  async function callTool(handler: DevtoolsMcpHandler, name: string, args: Record<string, unknown>) {
    const res = (await handler.handleMessage({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 1e6),
      method: "tools/call",
      params: { name, arguments: args },
    })) as any;
    return { result: res.result };
  }

  it("perf_smoke benchmarks a loopback URL and persists a kind=perf test run", async () => {
    const d = tempDir();
    const dbPath = join(d, "perf.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const calls: Array<{ kind: string; status: string }> = [];
      const handler = new DevtoolsMcpHandler({
        repos,
        defaultDbPath: dbPath,
        testRunService: {
          record: (input: { kind: string; status: string }) => {
            calls.push({ kind: input.kind, status: input.status });
            return { id: "run-1", projectId: null, threadId: null, kind: input.kind, status: input.status, summary: {}, artifactIds: [], durationMs: 0, createdAt: 0 } as any;
          },
        } as any,
      });
      const server = createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("pong");
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as any).port as number;

      const res = await callTool(handler, "perf_smoke", {
        url: `http://127.0.0.1:${port}/`,
        requests: 4,
        concurrency: 2,
        timeoutMs: 3000,
      });
      expect(res.result.isError).toBe(false);
      const data = JSON.parse(res.result.content[0].text);
      expect(data.ok).toBe(true);
      expect(data.completed).toBe(4);
      expect(data.failed).toBe(0);
      expect(data.statusCounts).toEqual({ "200": 4 });
      expect(data.p50Ms).not.toBeNull();
      expect(calls).toEqual([{ kind: "perf", status: "passed" }]);

      const rejected = await callTool(handler, "perf_smoke", { url: "https://example.com/" });
      expect(rejected.result.isError).toBe(true);
      expect(JSON.parse(rejected.result.content[0].text).error).toMatch(/loopback/i);
    } finally {
      db.close();
    }
  });

  it("bundle_size_check measures real bytes and persists a kind=perf run", async () => {
    const d = tempDir();
    const dbPath = join(d, "bundle.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath, defaultCwd: d });
      const distDir = join(d, "dist");
      mkdirSync(distDir, { recursive: true });
      writeFileSync(join(distDir, "app.js"), "x".repeat(100));
      writeFileSync(join(distDir, "style.css"), "y".repeat(50));

      const res = await callTool(handler, "bundle_size_check", { dir: distDir });
      expect(res.result.isError).toBe(false);
      const data = JSON.parse(res.result.content[0].text);
      expect(data.ok).toBe(true);
      expect(data.totalBytes).toBe(150);
      expect(data.fileCount).toBe(2);
      expect(data.byExtension.find((b: any) => b.extension === ".js").bytes).toBe(100);

      const missing = await callTool(handler, "bundle_size_check", { dir: join(d, "nope") });
      expect(missing.result.isError).toBe(true);
      expect(JSON.parse(missing.result.content[0].text).error).toMatch(/not found/i);
    } finally {
      db.close();
    }
  });

  it("health_monitors_list returns configured monitors; health_check_now runs a real check", async () => {
    const d = tempDir();
    const dbPath = join(d, "health.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      repos.healthMonitors.create({ actorId: "test", name: "api", url: "http://127.0.0.1:9/health" });
      const handler = new DevtoolsMcpHandler({
        repos,
        defaultDbPath: dbPath,
        healthMonitor: new HealthMonitorService({ repos }),
      });

      const listed = await callTool(handler, "health_monitors_list", {});
      expect(listed.result.isError).toBe(false);
      const listData = JSON.parse(listed.result.content[0].text);
      expect(listData.ok).toBe(true);
      expect(listData.count).toBe(1);
      expect(listData.monitors[0].name).toBe("api");
      expect(listData.monitors[0].lastOk).toBeNull();

      const checked = await callTool(handler, "health_check_now", { id: listData.monitors[0].id });
      expect(checked.result.isError).toBe(false);
      const checkData = JSON.parse(checked.result.content[0].text);
      expect(checkData.ok).toBe(true);
      // Non-loopback-free URL on a closed loopback port: honest failure recorded.
      expect(checkData.monitor.lastOk).toBe(false);
      expect(checkData.monitor.lastError).toBeTruthy();
      expect(checkData.monitor.lastCheckedAt).not.toBeNull();

      const missing = await callTool(handler, "health_check_now", { id: "nope" });
      expect(missing.result.isError).toBe(true);
      expect(JSON.parse(missing.result.content[0].text).error).toMatch(/not found/i);
    } finally {
      db.close();
    }
  });

  it("health_check_now reports honestly when the service is absent", async () => {
    const d = tempDir();
    const dbPath = join(d, "health2.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath });
      const res = await callTool(handler, "health_check_now", { id: "x" });
      expect(res.result.isError).toBe(true);
      expect(JSON.parse(res.result.content[0].text).error).toMatch(/not available/i);
    } finally {
      db.close();
    }
  });
});

describe("devtools-mcp Code Symbol Index tools", () => {
  it("lists 60 tools and runs symbol_search, symbol_read, symbol_refs, repo_map, and index_status end-to-end", async () => {
    const d = tempDir("nc-symidx-mcp-");
    const home = tempDir("nc-symidx-home-");
    mkdirSync(join(d, "src"), { recursive: true });
    writeFileSync(
      join(d, "src", "math.ts"),
      "/** Add two numbers together. */\nexport function addNumbers(a: number, b: number): number {\n  return a + b;\n}\n",
    );
    writeFileSync(
      join(d, "src", "app.ts"),
      'import { addNumbers } from "./math.js";\nexport function computeTotal(x: number): number {\n  return addNumbers(x, 1);\n}\n',
    );
    const dbPath = join(home, "app.db");
    const db = openDb(dbPath);
    const codeIndexService = new CodeIndexService({ noodlecupHome: home });
    try {
      const repos = createRepositories(db);
      const project = repos.projects.create({ name: "SymProj", rootPath: d });
      const handler = new DevtoolsMcpHandler({
        repos,
        defaultDbPath: dbPath,
        projectId: project.id,
        defaultCwd: d,
        codeIndexService,
      });

      const listRes = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      })) as any;
      const names = listRes.result.tools.map((t: any) => t.name);
      expect(names).toHaveLength(60);
      for (const expected of ["symbol_search", "symbol_read", "symbol_refs", "repo_map", "index_status"]) {
        expect(names).toContain(expected);
      }

      const call = async (name: string, args: Record<string, unknown>) => {
        const res = (await handler.handleMessage({
          jsonrpc: "2.0",
          id: Math.floor(Math.random() * 1e6),
          method: "tools/call",
          params: { name, arguments: args },
        })) as any;
        return { isError: Boolean(res.result?.isError), data: JSON.parse(res.result.content[0].text) };
      };

      const search = await call("symbol_search", { query: "addNumbers" });
      expect(search.isError).toBe(false);
      expect(search.data.ok).toBe(true);
      expect(search.data.estimated).toBe(true);
      expect(search.data.results.some((r: any) => r.name === "addNumbers" && r.source === "ts-ast")).toBe(true);
      const addId = search.data.results.find((r: any) => r.name === "addNumbers").id;

      const read = await call("symbol_read", { id: addId });
      expect(read.isError).toBe(false);
      expect(read.data.content).toContain("return a + b;");
      expect(read.data.source).toBe("ts-ast");

      const refs = await call("symbol_refs", { symbol: "addNumbers", direction: "callers" });
      expect(refs.isError).toBe(false);
      expect(refs.data.callers).toBeGreaterThanOrEqual(1);
      expect(refs.data.lines.some((l: string) => l.includes("computeTotal"))).toBe(true);

      const map = await call("repo_map", { tokenBudget: 600 });
      expect(map.isError).toBe(false);
      expect(map.data.estimated).toBe(true);
      expect(map.data.map).toContain("addNumbers");
      expect(map.data.map).toContain("computeTotal");

      const status = await call("index_status", {});
      expect(status.isError).toBe(false);
      expect(status.data.backend).toBe("sqlite-fts5");
      expect(status.data.filesIndexed).toBe(2);
      expect(status.data.state).toBe("current");
    } finally {
      await codeIndexService.closeAll();
      db.close();
    }
  });

  it("reports honestly when codeIndexService is absent", async () => {
    const d = tempDir();
    const dbPath = join(d, "sym-absent.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const project = repos.projects.create({ name: "NoIdx", rootPath: d });
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath, projectId: project.id });
      const res = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "symbol_search", arguments: { query: "foo" } },
      })) as any;
      expect(res.result.isError).toBe(true);
      expect(JSON.parse(res.result.content[0].text).error).toMatch(/not available/i);
    } finally {
      db.close();
    }
  });
});

describe("devtools-mcp ops tools (observability & deploy wiring)", () => {
  const OPS_NAMES = OPS_MCP_TOOLS.map((t) => t.name);

  it("exposes 60 definitions including all 5 ops tools (in sync with OPS_MCP_TOOLS)", () => {
    expect(DEVTOOLS_TOOL_DEFINITIONS).toHaveLength(60);
    expect(OPS_MCP_TOOLS).toHaveLength(5);
    for (const ops of OPS_MCP_TOOLS) {
      const def = DEVTOOLS_TOOL_DEFINITIONS.find((t) => t.name === ops.name);
      expect(def, `missing ops tool definition: ${ops.name}`).toBeTruthy();
      expect(def?.description).toBe(ops.description);
      expect(def?.inputSchema).toEqual(ops.inputSchema);
    }
  });

  it("dispatches all 5 ops tool calls to the shared opsHandler", async () => {
    const d = tempDir();
    const dbPath = join(d, "ops-wired.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const calls: Array<{ name: string; args: unknown }> = [];
      const handler = new DevtoolsMcpHandler({
        repos,
        defaultDbPath: dbPath,
        opsHandler: {
          tools: OPS_MCP_TOOLS,
          call: async (name, args) => {
            calls.push({ name, args });
            return { ok: true, tool: name };
          },
        },
      });

      for (const name of OPS_NAMES) {
        const res = (await handler.handleMessage({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: {} },
        })) as any;
        expect(res.result.isError, `${name} should dispatch cleanly`).toBe(false);
        expect(JSON.parse(res.result.content[0].text)).toEqual({ ok: true, tool: name });
      }
      expect(calls.map((c) => c.name)).toEqual(OPS_NAMES);
    } finally {
      db.close();
    }
  });

  it("returns an honest wiring error for ops tools when no opsHandler is configured", async () => {
    const d = tempDir();
    const dbPath = join(d, "ops-absent.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const handler = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath });
      for (const name of OPS_NAMES) {
        const res = (await handler.handleMessage({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: {} },
        })) as any;
        expect(res.result.isError).toBe(true);
        expect(JSON.parse(res.result.content[0].text).error).toMatch(/not wired/i);
      }
    } finally {
      db.close();
    }
  });
});

describe("devtools-mcp brainstorm tools", () => {
  const BRAINSTORM_TOOL_NAMES = [
    "brainstorm_list",
    "brainstorm_create",
    "brainstorm_read",
    "brainstorm_upsert_nodes",
    "brainstorm_log_decision",
    "brainstorm_propose_tasks",
  ];

  it("reads the thread-linked board, patches nodes, logs decisions, proposes honest task estimates, and broadcasts", async () => {
    const d = tempDir("nc-brainstorm-mcp-");
    const dbPath = join(d, "app.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const board = repos.brainstorm.create({
        title: "Thread board",
        threadId: "thread-mcp",
        projectId: "proj-mcp",
        sceneJson: buildBrainstormTemplate("flowchart").sceneJson,
      });
      const broadcasts: Array<Record<string, unknown>> = [];
      const handler = new DevtoolsMcpHandler({
        repos,
        defaultDbPath: dbPath,
        threadId: "thread-mcp",
        broadcast: (payload) => broadcasts.push(payload as Record<string, unknown>),
      });
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const res = (await handler.handleMessage({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        })) as any;
        return {
          isError: Boolean(res.result?.isError),
          data: JSON.parse(res.result.content[0].text),
        };
      };

      const listRes = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      })) as any;
      const names = listRes.result.tools.map((t: any) => t.name);
      expect(names).toHaveLength(60);
      for (const expected of BRAINSTORM_TOOL_NAMES) {
        expect(names).toContain(expected);
      }

      // List returns summaries only (never raw scene JSON).
      const listedInitial = await call("brainstorm_list", { projectId: "proj-mcp" });
      expect(listedInitial.isError).toBe(false);
      expect(listedInitial.data.boards).toHaveLength(1);
      expect(listedInitial.data.boards[0]).toMatchObject({ id: board.id, title: "Thread board" });
      expect(listedInitial.data.boards[0]).not.toHaveProperty("sceneJson");

      // Create supports explicit standalone threadId: null and templateId.
      const createdStandalone = await call("brainstorm_create", {
        title: "Standalone Flow",
        projectId: "proj-mcp",
        threadId: null,
        templateId: "flowchart",
      });
      expect(createdStandalone.isError).toBe(false);
      expect(createdStandalone.data).toMatchObject({
        title: "Standalone Flow",
        projectId: "proj-mcp",
        threadId: null,
        version: 1,
      });
      expect(broadcasts).toHaveLength(1);
      const filteredList = await call("brainstorm_list", { projectId: "proj-mcp", q: "standalone" });
      expect(filteredList.data.boards).toHaveLength(1);
      expect(filteredList.data.boards[0].id).toBe(createdStandalone.data.id);
      const threadOnlyList = await call("brainstorm_list", { threadId: "thread-mcp" });
      expect(threadOnlyList.data.boards.map((b: any) => b.id)).toEqual([board.id]);
      expect((await call("brainstorm_create", { title: "   " })).isError).toBe(true);
      expect((await call("brainstorm_create", { title: "Bad", templateId: "nope" })).isError).toBe(true);
      broadcasts.length = 0;

      // Read via context thread default board, never leaking raw scene JSON.
      const readAscii = await call("brainstorm_read");
      expect(readAscii.isError).toBe(false);
      expect(readAscii.data).toMatchObject({
        boardId: board.id,
        title: "Thread board",
        threadId: "thread-mcp",
        projectId: "proj-mcp",
        version: 1,
        format: "ascii",
        estimated: true,
        decisions: [],
        tasks: [],
      });
      expect(readAscii.data.content).toContain("Start");
      expect(readAscii.data.approxTokens).toBeGreaterThan(0);
      expect(readAscii.data).not.toHaveProperty("sceneJson");
      expect(JSON.stringify(readAscii.data)).not.toContain("elements");

      const readMermaid = await call("brainstorm_read", { format: "mermaid" });
      expect(readMermaid.isError).toBe(false);
      expect(readMermaid.data.content.startsWith("flowchart TD")).toBe(true);
      const readSemantic = await call("brainstorm_read", { format: "semantic" });
      expect(readSemantic.isError).toBe(false);
      expect(JSON.parse(readSemantic.data.content).nodes).toHaveLength(4);
      const badFormat = await call("brainstorm_read", { format: "xml" });
      expect(badFormat.isError).toBe(true);
      expect(badFormat.data.error).toMatch(/format must be/);

      // Upsert preserves existing human position, adds grid node + edge, bumps version.
      const beforeStart = JSON.parse(board.semanticJson).nodes.find(
        (node: any) => node.id === "fc-start",
      );
      const upsert = await call("brainstorm_upsert_nodes", {
        boardId: board.id,
        nodes: [
          { id: "fc-start", label: "Begin" },
          { id: "agent-step", label: "Agent Step", kind: "process" },
        ],
        edges: [{ from: "fc-done", to: "agent-step", label: "handoff" }],
      });
      expect(upsert.isError).toBe(false);
      expect(upsert.data.version).toBe(2);
      expect(upsert.data.graph.nodes.find((node: any) => node.id === "fc-start")).toMatchObject({
        label: "Begin",
        x: beforeStart.x,
        y: beforeStart.y,
      });
      expect(upsert.data.graph.edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ from: "fc-done", to: "agent-step", label: "handoff" }),
        ]),
      );
      expect(upsert.data.ascii).toContain("Agent Step");
      expect(upsert.data.estimated).toBe(true);
      expect(broadcasts).toHaveLength(1);
      expect(broadcasts[0]).toMatchObject({
        type: "brainstorm_updated",
        boardId: board.id,
        threadId: "thread-mcp",
        projectId: "proj-mcp",
        version: 2,
        updatedAt: repos.brainstorm.get(board.id)!.updatedAt,
      });
      expect(repos.brainstorm.get(board.id)?.version).toBe(2);
      expect((await call("brainstorm_upsert_nodes", { nodes: [], edges: [] })).isError).toBe(true);

      // Log decision + broadcast.
      const decision = await call("brainstorm_log_decision", {
        title: "Approve flow",
        status: "accepted",
        rationale: "clear path",
        nodeId: "fc-check",
      });
      expect(decision.isError).toBe(false);
      expect(decision.data.decision).toMatchObject({
        boardId: board.id,
        title: "Approve flow",
        status: "accepted",
        rationale: "clear path",
        nodeId: "fc-check",
      });
      expect(broadcasts).toHaveLength(2);
      expect(broadcasts[1]).toMatchObject({
        type: "brainstorm_updated",
        boardId: board.id,
        version: 2,
      });
      expect(
        (await call("brainstorm_log_decision", { title: "Nope", status: "maybe" })).isError,
      ).toBe(true);

      // Propose tasks: honest estimates; unknown stays null; defaults to draft.
      const proposed = await call("brainstorm_propose_tasks", {
        tasks: [
          {
            title: "Task A",
            description: "do A",
            dependsOn: [],
            taskKind: "coding",
            estTokensP50: 1000,
            estTokensP90: 2200,
          },
          { title: "Task B", dependsOn: ["task-a"] },
        ],
      });
      expect(proposed.isError).toBe(false);
      expect(proposed.data.tasks).toHaveLength(2);
      expect(proposed.data.tasks[0]).toMatchObject({
        title: "Task A",
        description: "do A",
        taskKind: "coding",
        status: "draft",
        estTokensP50: 1000,
        estTokensP90: 2200,
      });
      expect(proposed.data.tasks[1]).toMatchObject({
        title: "Task B",
        dependsOn: ["task-a"],
        status: "draft",
        estTokensP50: null,
        estTokensP90: null,
      });
      expect(broadcasts).toHaveLength(3);
      expect(broadcasts[2]).toMatchObject({
        type: "brainstorm_updated",
        boardId: board.id,
        version: 2,
      });

      const readAfter = await call("brainstorm_read");
      expect(readAfter.data.decisions).toHaveLength(1);
      expect(readAfter.data.tasks).toHaveLength(2);

      expect((await call("brainstorm_propose_tasks", { tasks: [] })).isError).toBe(true);
      expect(
        (await call("brainstorm_propose_tasks", { tasks: [{ title: "Bad", estTokensP50: -5 }] }))
          .isError,
      ).toBe(true);
    } finally {
      db.close();
    }
  });

  it("reports honest errors when boardId or a linked thread board is missing", async () => {
    const d = tempDir("nc-brainstorm-mcp-missing-");
    const dbPath = join(d, "app.db");
    const db = openDb(dbPath);
    try {
      const repos = createRepositories(db);
      const callRaw = async (handler: DevtoolsMcpHandler, args: Record<string, unknown> = {}) => {
        const res = (await handler.handleMessage({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "brainstorm_read", arguments: args },
        })) as any;
        return {
          isError: Boolean(res.result?.isError),
          error: String(JSON.parse(res.result.content[0].text).error ?? ""),
        };
      };

      const noContext = new DevtoolsMcpHandler({ repos, defaultDbPath: dbPath });
      const missingContext = await callRaw(noContext);
      expect(missingContext.isError).toBe(true);
      expect(missingContext.error).toMatch(/requires "boardId"/i);

      const unknownBoard = await callRaw(noContext, { boardId: "nope" });
      expect(unknownBoard.isError).toBe(true);
      expect(unknownBoard.error).toMatch(/not found/i);

      const noLinkedBoard = new DevtoolsMcpHandler({
        repos,
        defaultDbPath: dbPath,
        threadId: "thread-without-board",
      });
      const linkedMissing = await callRaw(noLinkedBoard);
      expect(linkedMissing.isError).toBe(true);
      expect(linkedMissing.error).toMatch(/No brainstorm board linked/i);
    } finally {
      db.close();
    }
  });
});

describe("devtools-mcp harness token-efficiency tools", () => {
  it("dispatches http_request pick/maxBodyChars, apps_list, and app_launch_detached", async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          tag_name: "v9.9.9",
          body: "verbose release notes ".repeat(50),
          assets: [{ name: "app.AppImage", size: 4096, digest: "drop" }],
        }),
      );
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as { port: number }).port;

    const d = tempDir("nc-tokeneff-mcp-");
    const dbPath = join(d, "app.db");
    const db = openDb(dbPath);
    try {
      const handler = new DevtoolsMcpHandler({ repos: createRepositories(db), defaultDbPath: dbPath });
      const listRes = (await handler.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as any;
      const names = listRes.result.tools.map((t: any) => t.name);
      expect(names).toContain("apps_list");
      expect(names).toContain("app_launch_detached");

      const httpDef = listRes.result.tools.find((t: any) => t.name === "http_request");
      expect(httpDef.inputSchema.properties.pick).toBeTruthy();
      expect(httpDef.inputSchema.properties.maxBodyChars).toMatchObject({ minimum: 200, maximum: 8000 });

      const call = async (name: string, args: Record<string, unknown>) => {
        const res = (await handler.handleMessage({
          jsonrpc: "2.0",
          id: Math.floor(Math.random() * 1e6),
          method: "tools/call",
          params: { name, arguments: args },
        })) as any;
        return { isError: res.result?.isError === true, data: JSON.parse(res.result.content[0].text) };
      };

      const picked = await call("http_request", {
        url: `http://127.0.0.1:${port}/latest`,
        pick: ["tag_name", "assets[].name", "assets[].size"],
        maxBodyChars: 400,
      });
      expect(picked.isError).toBe(false);
      expect(picked.data.picked).toBe(true);
      expect(JSON.parse(picked.data.body)).toEqual({
        tag_name: "v9.9.9",
        assets: [{ name: "app.AppImage", size: 4096 }],
      });

      const apps = await call("apps_list", { query: "nonexistent-app-xyz-12345", limit: 5 });
      expect(apps.isError).toBe(false);
      expect(apps.data).toMatchObject({ apps: [], total: 0, truncated: false });

      const launchMissing = await call("app_launch_detached", {
        executable: join(d, "missing-bin"),
        waitMs: 250,
      });
      expect(launchMissing.isError).toBe(false);
      expect(launchMissing.data.ok).toBe(false);
      expect(launchMissing.data.pid).toBeNull();
      expect(launchMissing.data.error).toMatch(/not found/i);
    } finally {
      db.close();
    }
  });
});
