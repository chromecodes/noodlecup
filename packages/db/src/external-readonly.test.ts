import { describe, it, expect, vi } from "vitest";
import {
  buildMysqlConfig,
  buildPgConfig,
  isMissingModuleError,
  runExternalReadonlyQuery,
  sanitizeDbError,
} from "./external-readonly.js";

function makePgMock(opts: {
  rows?: Array<Record<string, unknown>>;
  failOnQuery?: Error;
  failOnConnect?: Error;
}) {
  const calls: Array<{ kind: string; sql?: string; cfg?: Record<string, unknown> }> = [];
  let cfgSeen: Record<string, unknown> | null = null;
  const instances: MockPgClient[] = [];
  class MockPgClient {
    constructor(cfg: Record<string, unknown>) {
      cfgSeen = cfg;
      calls.push({ kind: "constructor", cfg });
      instances.push(this);
    }
    async connect() {
      calls.push({ kind: "connect" });
      if (opts.failOnConnect) throw opts.failOnConnect;
    }
    async query(sql: string) {
      calls.push({ kind: "query", sql });
      if (/^SELECT \* FROM \(/.test(sql)) {
        if (opts.failOnQuery) throw opts.failOnQuery;
        return { rows: opts.rows ?? [] };
      }
      return { rows: [] };
    }
    async end() {
      calls.push({ kind: "end" });
    }
  }
  return { pg: { Client: MockPgClient }, calls, instances, get cfg() { return cfgSeen; } };
}

function makeMysqlMock(opts: { rows?: Array<Record<string, unknown>>; failOnQuery?: Error }) {
  const calls: Array<{ kind: string; sql?: string; cfg?: Record<string, unknown> }> = [];
  let cfgSeen: Record<string, unknown> | null = null;
  const conn = {
    async query(sql: string) {
      calls.push({ kind: "query", sql });
      if (/^SELECT \* FROM \(/.test(sql)) {
        if (opts.failOnQuery) throw opts.failOnQuery;
        return [opts.rows ?? [], []];
      }
      return [[], []];
    },
    async end() {
      calls.push({ kind: "end" });
    },
  };
  const mod = {
    async createConnection(cfg: Record<string, unknown>) {
      cfgSeen = cfg;
      calls.push({ kind: "constructor", cfg });
      return conn;
    },
  };
  return { mod, calls, get cfg() { return cfgSeen; } };
}

describe("external readonly helpers", () => {
  it("detects missing optional modules honestly", () => {
    expect(isMissingModuleError({ code: "ERR_MODULE_NOT_FOUND" })).toBe(true);
    expect(isMissingModuleError({ code: "MODULE_NOT_FOUND" })).toBe(true);
    expect(isMissingModuleError(new Error("Cannot find package 'pg'"))).toBe(true);
    expect(isMissingModuleError(new Error("permission denied"))).toBe(false);
  });

  it("sanitizes secrets, DSN credentials, Bearer tokens, and sk- keys from errors", () => {
    const secret = "hunter2-super-secret";
    const msg = sanitizeDbError(
      new Error(`auth failed ${secret} postgres://user:${secret}@db.local/app Authorization: Bearer abc.def.ghi sk-livekey123`),
      secret,
    );
    expect(msg).not.toContain(secret);
    expect(msg).not.toContain("abc.def.ghi");
    expect(msg).not.toContain("sk-livekey123");
    expect(msg).toContain("postgres://user:***@");
  });

  it("builds pg/mysql configs honoring sslMode and DSN secrets", () => {
    expect(
      buildPgConfig({ host: "db", port: 5433, databaseName: "app", sslMode: "verify-full" }, "pw"),
    ).toEqual({ host: "db", port: 5433, database: "app", password: "pw", ssl: { rejectUnauthorized: true } });
    expect(buildPgConfig({ sslMode: "disable" }, "postgres://u:p@h/db").ssl).toBe(false);
    expect(buildPgConfig({ sslMode: "disable" }, "postgres://u:p@h/db").connectionString).toBe(
      "postgres://u:p@h/db",
    );
    expect(buildPgConfig({}, "pw").port).toBe(5432);
    expect(buildMysqlConfig({ host: "m", databaseName: "app", sslMode: "require" }, "pw")).toEqual({
      host: "m",
      port: 3306,
      database: "app",
      password: "pw",
      ssl: { rejectUnauthorized: false },
    });
    expect(buildMysqlConfig({ sslMode: "disable" }, "mysql://u:p@h/db")).toEqual({
      uri: "mysql://u:p@h/db",
    });
  });
});

describe("runExternalReadonlyQuery — validation + honest driver status", () => {
  it("rejects mutating SQL before loading or touching any driver", async () => {
    const loadDriver = vi.fn(async () => ({ Client: class {} }));
    const drivers = { pg: { Client: class { constructor() { throw new Error("should not construct"); } } } };
    const res = await runExternalReadonlyQuery(
      { engine: "postgres" },
      "DELETE FROM users",
      { drivers, loadDriver },
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe("error");
    expect(res.driver).toBe("pg");
    expect(res.error).toMatch(/read-only/i);
    expect(loadDriver).not.toHaveBeenCalled();
    expect(res.rows).toEqual([]);
    expect(res.rowCount).toBe(0);
  });

  it("reports driver_not_installed for missing pg and mysql2 drivers", async () => {
    const pgRes = await runExternalReadonlyQuery({ engine: "postgres" }, "SELECT 1", {
      loadDriver: async () => null,
    });
    expect(pgRes).toMatchObject({
      ok: false,
      engine: "postgres",
      driver: "pg",
      status: "driver_not_installed",
      rows: [],
      rowCount: 0,
      truncated: false,
    });
    expect(pgRes.error).toMatch(/not installed/i);

    const myRes = await runExternalReadonlyQuery({ engine: "mysql" }, "SELECT 1", {
      loadDriver: async () => null,
    });
    expect(myRes).toMatchObject({
      ok: false,
      engine: "mysql",
      driver: "mysql2",
      status: "driver_not_installed",
    });
  });

  it("surfaces non-missing loader errors as sanitized errors", async () => {
    const secret = "topsecret";
    const res = await runExternalReadonlyQuery(
      { engine: "postgres" },
      "SELECT 1",
      {
        secretValue: secret,
        loadDriver: async () => {
          throw new Error(`loader boom ${secret}`);
        },
      },
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe("error");
    expect(res.error).toContain("loader boom");
    expect(res.error).not.toContain(secret);
  });
});

describe("runExternalReadonlyQuery — postgres mock", () => {
  it("uses a read-only transaction, timeout, wraps/caps rows at 100, and always rolls back + ends", async () => {
    const rows = Array.from({ length: 105 }, (_, i) => ({ id: i + 1 }));
    const mock = makePgMock({ rows });
    const res = await runExternalReadonlyQuery(
      { engine: "postgres", host: "db.local", databaseName: "app", sslMode: "verify-full" },
      "SELECT id FROM users",
      { drivers: { pg: mock.pg }, secretValue: "pgpass", timeoutMs: 2500 },
    );
    expect(res.ok).toBe(true);
    expect(res.status).toBe("connected");
    expect(res.driver).toBe("pg");
    expect(res.engine).toBe("postgres");
    expect(res.rows).toHaveLength(100);
    expect(res.rowCount).toBe(100);
    expect(res.truncated).toBe(true);
    expect(res.error).toBeNull();
    expect(mock.cfg).toMatchObject({
      host: "db.local",
      database: "app",
      password: "pgpass",
      statement_timeout: 2500,
      ssl: { rejectUnauthorized: true },
    });

    const sqls = mock.calls.filter((c) => c.kind === "query").map((c) => c.sql);
    expect(sqls[0]).toBe("BEGIN TRANSACTION READ ONLY");
    expect(sqls[1]).toBe("SET LOCAL statement_timeout = 2500");
    expect(sqls[2]).toBe(
      "SELECT * FROM (SELECT id FROM users) AS _noodlecup_readonly LIMIT 101",
    );
    expect(sqls[3]).toBe("ROLLBACK");
    expect(mock.calls.map((c) => c.kind)).toContain("connect");
    expect(mock.calls.at(-1)?.kind).toBe("end");
  });

  it("caps by caller limit and returns truncated=false when under the cap", async () => {
    const mock = makePgMock({ rows: [{ id: 1 }, { id: 2 }] });
    const res = await runExternalReadonlyQuery({ engine: "postgres" }, "SELECT id FROM t", {
      drivers: { pg: mock.pg },
      limit: 5,
    });
    expect(res.rows).toHaveLength(2);
    expect(res.truncated).toBe(false);
    const wrapped = mock.calls.find((c) => c.sql?.startsWith("SELECT * FROM ("))?.sql;
    expect(wrapped).toContain("LIMIT 6");
  });

  it("rolls back and ends even when the query fails, sanitizing the error", async () => {
    const mock = makePgMock({
      failOnQuery: new Error("boom postgres://u:supersecret@h/db"),
    });
    const res = await runExternalReadonlyQuery({ engine: "postgres" }, "SELECT 1", {
      drivers: { pg: mock.pg },
      secretValue: "supersecret",
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("error");
    expect(res.error).not.toContain("supersecret");
    expect(res.error).toContain("postgres://u:***@");
    const sqls = mock.calls.filter((c) => c.kind === "query").map((c) => c.sql);
    expect(sqls).toContain("ROLLBACK");
    expect(mock.calls.at(-1)?.kind).toBe("end");
  });
});

describe("runExternalReadonlyQuery — mysql mock", () => {
  it("sets MAX_EXECUTION_TIME + READ ONLY transaction, caps rows, and rolls back/ends", async () => {
    const rows = Array.from({ length: 103 }, (_, i) => ({ id: i }));
    const mock = makeMysqlMock({ rows });
    const res = await runExternalReadonlyQuery(
      { engine: "mysql", host: "mysql.local", databaseName: "app", sslMode: "verify-ca" },
      "WITH x AS (SELECT 1) SELECT * FROM x",
      { drivers: { mysql2: mock.mod }, secretValue: "mypw", timeoutMs: 1500 },
    );
    expect(res.ok).toBe(true);
    expect(res.status).toBe("connected");
    expect(res.driver).toBe("mysql2");
    expect(res.engine).toBe("mysql");
    expect(res.rows).toHaveLength(100);
    expect(res.truncated).toBe(true);
    expect(mock.cfg).toMatchObject({
      host: "mysql.local",
      database: "app",
      password: "mypw",
      ssl: { rejectUnauthorized: true },
    });
    const sqls = mock.calls.filter((c) => c.kind === "query").map((c) => c.sql);
    expect(sqls[0]).toBe("SET SESSION MAX_EXECUTION_TIME = 1500");
    expect(sqls[1]).toBe("SET TRANSACTION READ ONLY");
    expect(sqls[2]).toBe("START TRANSACTION");
    expect(sqls[3]).toBe(
      "SELECT * FROM (WITH x AS (SELECT 1) SELECT * FROM x) AS _noodlecup_readonly LIMIT 101",
    );
    expect(sqls[4]).toBe("ROLLBACK");
    expect(mock.calls.at(-1)?.kind).toBe("end");
  });

  it("rolls back and ends on mysql query errors", async () => {
    const mock = makeMysqlMock({ failOnQuery: new Error("mysql down") });
    const res = await runExternalReadonlyQuery({ engine: "mysql" }, "SELECT 1", {
      drivers: { mysql2: mock.mod },
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("error");
    expect(res.error).toContain("mysql down");
    const sqls = mock.calls.filter((c) => c.kind === "query").map((c) => c.sql);
    expect(sqls).toContain("ROLLBACK");
    expect(mock.calls.at(-1)?.kind).toBe("end");
  });
});
