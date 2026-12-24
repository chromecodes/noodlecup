import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import {
  checkEnvKeys,
  DevtoolsMcpHandler,
  parseCheckErrors,
} from "./devtools-mcp-server.js";
import { detectSecretInText } from "./memory-guard.js";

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
});
