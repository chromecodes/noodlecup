import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  MAX_READONLY_ROWS,
  clampReadonlyLimit,
  inspectDbConnectionSchema,
  inspectSqliteSchema,
  probeDbConnection,
  runDbConnectionReadonlyQuery,
  runSqliteReadonlyQuery,
  validateReadonlySql,
} from "./index.js";

describe("readonly SQL helpers", () => {
  it("accepts single SELECT/WITH/EXPLAIN/PRAGMA statements and strips trailing semicolons", () => {
    expect(validateReadonlySql("  SELECT 1  ")).toBe("SELECT 1");
    expect(validateReadonlySql("SELECT * FROM t;;")).toBe("SELECT * FROM t");
    expect(validateReadonlySql("WITH x AS (SELECT 1) SELECT * FROM x")).toContain("WITH x");
    expect(validateReadonlySql("EXPLAIN SELECT 1")).toBe("EXPLAIN SELECT 1");
    expect(validateReadonlySql("PRAGMA table_info(t)")).toBe("PRAGMA table_info(t)");
  });

  it("rejects mutating and multi-statement SQL", () => {
    expect(() => validateReadonlySql("")).toThrow(/required/);
    expect(() => validateReadonlySql("INSERT INTO t VALUES (1)")).toThrow(/read-only/);
    expect(() => validateReadonlySql("DELETE FROM t")).toThrow(/read-only/);
    expect(() => validateReadonlySql("DROP TABLE t")).toThrow(/read-only/);
    expect(() => validateReadonlySql("CREATE TABLE t (x)")).toThrow(/read-only/);
    expect(() => validateReadonlySql("SELECT 1; DELETE FROM t")).toThrow(/single read-only/);
    expect(() => validateReadonlySql("UPDATE t SET x=1")).toThrow(/read-only/);
    // Leading comments/whitespace cannot sneak a mutating statement through.
    expect(() => validateReadonlySql("/* hi */ DELETE FROM t")).toThrow(/read-only/);
  });

  it("clamps limits into 1..MAX_READONLY_ROWS", () => {
    expect(MAX_READONLY_ROWS).toBe(100);
    expect(clampReadonlyLimit()).toBe(100);
    expect(clampReadonlyLimit(NaN)).toBe(100);
    expect(clampReadonlyLimit(0)).toBe(1);
    expect(clampReadonlyLimit(-5)).toBe(1);
    expect(clampReadonlyLimit(10)).toBe(10);
    expect(clampReadonlyLimit(10_000)).toBe(100);
    expect(clampReadonlyLimit(2.9)).toBe(2);
  });
});

describe("SQLite schema + readonly query", () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "noodlecup-readonly-"));
    dbPath = join(dir, "probe.db");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);");
    db.exec("CREATE INDEX idx_items_name ON items(name);");
    const ins = db.prepare("INSERT INTO items (name) VALUES (?)");
    for (let i = 0; i < 150; i++) ins.run(`item-${i}`);
    db.close();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("inspects tables, columns, and indexes", () => {
    const schema = inspectSqliteSchema(dbPath);
    const items = schema.tables.find((t) => t.name === "items");
    expect(items).toBeTruthy();
    expect(items!.columns.map((c) => c.name)).toEqual(["id", "name"]);
    expect(items!.columns[0]!.primaryKey).toBe(true);
    expect(items!.columns[1]!.notNull).toBe(true);
    expect(items!.indexes).toContain("idx_items_name");
  });

  it("caps rows and reports truncation", () => {
    const r = runSqliteReadonlyQuery(dbPath, "SELECT id, name FROM items ORDER BY id", 10);
    expect(r.rowCount).toBe(10);
    expect(r.truncated).toBe(true);
    expect(r.rows).toHaveLength(10);

    const all = runSqliteReadonlyQuery(dbPath, "SELECT id FROM items ORDER BY id");
    expect(all.rowCount).toBe(MAX_READONLY_ROWS);
    expect(all.truncated).toBe(true);
  });

  it("rejects mutating SQL and never modifies the file", () => {
    expect(() => runSqliteReadonlyQuery(dbPath, "DELETE FROM items")).toThrow(/read-only/);
    const check = new DatabaseSync(dbPath, { readOnly: true });
    const count = check.prepare("SELECT COUNT(*) AS c FROM items").get() as { c: number };
    check.close();
    expect(count.c).toBe(150);
  });

  it("probeDbConnection probes SQLite live and returns DbTestResult", async () => {
    const result = await probeDbConnection({ engine: "sqlite", filePath: dbPath });
    expect(result.ok).toBe(true);
    expect(result.status).toBe("connected");
    expect(result.engine).toBe("sqlite");
    expect(result.tables).toContain("items");
    expect(result.error).toBeNull();
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("probeDbConnection reports sqlite errors honestly", async () => {
    const missing = await probeDbConnection({ engine: "sqlite", filePath: join(dir, "nope.db") });
    expect(missing.ok).toBe(false);
    expect(missing.status).toBe("error");
    expect(missing.error).toBeTruthy();
    const noPath = await probeDbConnection({ engine: "sqlite", filePath: null });
    expect(noPath.ok).toBe(false);
    expect(noPath.error).toMatch(/filePath/);
  });

  it("inspectDbConnectionSchema returns table structures for SQLite", async () => {
    const schema = await inspectDbConnectionSchema({ engine: "sqlite", filePath: dbPath });
    expect(schema.ok).toBe(true);
    const items = schema.tables.find((t) => t.name === "items");
    expect(items?.columns.map((c) => c.name)).toEqual(["id", "name"]);
    expect(items?.indexes).toContain("idx_items_name");
  });

  it("runDbConnectionReadonlyQuery runs validated SQLite queries and rejects mutation", async () => {
    const ok = await runDbConnectionReadonlyQuery(
      { engine: "sqlite", filePath: dbPath },
      "SELECT name FROM items ORDER BY id",
      { limit: 3 },
    );
    expect(ok.ok).toBe(true);
    expect(ok.status).toBe("connected");
    expect(ok.rows).toEqual([{ name: "item-0" }, { name: "item-1" }, { name: "item-2" }]);
    expect(ok.rowCount).toBe(3);
    expect(ok.truncated).toBe(true);

    const bad = await runDbConnectionReadonlyQuery(
      { engine: "sqlite", filePath: dbPath },
      "DROP TABLE items",
    );
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe("error");
    expect(bad.error).toMatch(/read-only/);
    expect(bad.rows).toEqual([]);
  });

  it("Postgres/MySQL report driver_not_installed (driver absent) or a real connection error (driver present) — never fake success", async () => {
    const pgProbe = await probeDbConnection({ engine: "postgres", host: "127.0.0.1", port: 5432, databaseName: "x" });
    expect(pgProbe.engine).toBe("postgres");
    if (pgProbe.status !== "connected") {
      expect(pgProbe.ok).toBe(false);
      if (pgProbe.status === "driver_not_installed") {
        expect(pgProbe.error).toMatch(/not installed/);
      } else {
        // pg is installed: the failure is a REAL connection/auth error.
        expect(pgProbe.status).toBe("error");
        expect(pgProbe.error).toBeTruthy();
      }
    }

    const mysqlProbe = await probeDbConnection({ engine: "mysql", host: "127.0.0.1", port: 3306, databaseName: "x" });
    expect(mysqlProbe.engine).toBe("mysql");
    if (mysqlProbe.status !== "connected") {
      expect(mysqlProbe.ok).toBe(false);
      if (mysqlProbe.status === "driver_not_installed") {
        expect(mysqlProbe.error).toMatch(/not installed/);
      } else {
        expect(mysqlProbe.status).toBe("error");
        expect(mysqlProbe.error).toBeTruthy();
      }
    }

    const pgQuery = await runDbConnectionReadonlyQuery({ engine: "postgres" }, "SELECT 1");
    if (pgQuery.status !== "connected") {
      expect(pgQuery.ok).toBe(false);
      expect(pgQuery.status === "driver_not_installed" || pgQuery.status === "error").toBe(true);
      expect(pgQuery.error).toBeTruthy();
    }
    const mysqlQuery = await runDbConnectionReadonlyQuery({ engine: "mysql" }, "SELECT 1");
    if (mysqlQuery.status !== "connected") {
      expect(mysqlQuery.ok).toBe(false);
      expect(mysqlQuery.status === "driver_not_installed" || mysqlQuery.status === "error").toBe(true);
    }
  });
});
