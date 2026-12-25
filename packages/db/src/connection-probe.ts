import type {
  DbConnectionEngine,
  DbTestResult,
} from "@noodlecup/domain";
import { inspectSqliteSchema, runSqliteReadonlyQuery, validateReadonlySql, clampReadonlyLimit } from "./readonly.js";

/** Subset of `DbConnectionRecord` needed to probe a database. */
export interface DbConnectionTarget {
  engine: DbConnectionEngine;
  host?: string | null;
  port?: number | null;
  databaseName?: string | null;
  filePath?: string | null;
  sslMode?: string | null;
}

export interface DbProbeOptions {
  /** Resolved `db:<id>:dsn` secret value (never persisted/logged). */
  secretValue?: string | null;
}

export interface DbColumnInfo {
  name: string;
  type: string;
  notNull?: boolean;
  primaryKey?: boolean;
}

export interface DbTableInfo {
  name: string;
  columns: DbColumnInfo[];
  indexes: string[];
}

export type DbProbeStatus = "connected" | "driver_not_installed" | "error";

export interface DbSchemaResult {
  ok: boolean;
  engine: DbConnectionEngine;
  status: DbProbeStatus;
  tables: DbTableInfo[];
  error: string | null;
  latencyMs: number;
}

export interface DbQueryResult {
  ok: boolean;
  engine: DbConnectionEngine;
  status: DbProbeStatus;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  truncated: boolean;
  error: string | null;
  latencyMs: number;
}

function isMissingModuleError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return true;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /cannot find (package|module)/i.test(msg);
}

/**
 * Optionally loads an external DB driver. Uses a variable specifier so
 * TypeScript does not require the optional package to be installed. Missing
 * modules return `null` (callers map this to honest `driver_not_installed`).
 */
async function loadOptionalDriver(specifier: string): Promise<any | null> {
  try {
    return await import(specifier);
  } catch (err) {
    if (isMissingModuleError(err)) return null;
    throw err;
  }
}

function sanitizeDbError(err: unknown, secretValue?: string | null): string {
  let msg = err instanceof Error ? err.message : String(err ?? "unknown database error");
  if (secretValue && secretValue.length > 0) {
    msg = msg.split(secretValue).join("***");
  }
  msg = msg.replace(/([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)[^@\s/]+@/gi, "$1***@");
  return msg.slice(0, 500);
}

function emptySchema(engine: DbConnectionEngine, status: DbProbeStatus, error: string | null, start: number): DbSchemaResult {
  return { ok: false, engine, status, tables: [], error, latencyMs: Math.max(0, Date.now() - start) };
}

function buildPgConfig(target: DbConnectionTarget, secretValue?: string | null): Record<string, unknown> {
  const cfg: Record<string, unknown> = {};
  if (target.host) cfg.host = target.host;
  if (typeof target.port === "number") cfg.port = target.port;
  else cfg.port = 5432;
  if (target.databaseName) cfg.database = target.databaseName;
  if (secretValue) {
    if (/^postgres(ql)?:\/\//i.test(secretValue)) cfg.connectionString = secretValue;
    else cfg.password = secretValue;
  }
  const sslMode = (target.sslMode ?? "").toLowerCase();
  if (sslMode) {
    if (sslMode === "disable" || sslMode === "allow" || sslMode === "prefer") cfg.ssl = false;
    else cfg.ssl = { rejectUnauthorized: sslMode === "verify-full" || sslMode === "verify-ca" };
  }
  return cfg;
}

function buildMysqlConfig(target: DbConnectionTarget, secretValue?: string | null): Record<string, unknown> {
  const cfg: Record<string, unknown> = {};
  if (secretValue && /^mysql:\/\//i.test(secretValue)) {
    cfg.uri = secretValue;
  } else {
    if (target.host) cfg.host = target.host;
    cfg.port = typeof target.port === "number" ? target.port : 3306;
    if (target.databaseName) cfg.database = target.databaseName;
    if (secretValue) cfg.password = secretValue;
  }
  const sslMode = (target.sslMode ?? "").toLowerCase();
  if (sslMode && sslMode !== "disable") {
    cfg.ssl = { rejectUnauthorized: sslMode === "verify-full" || sslMode === "verify-ca" };
  }
  return cfg;
}

async function inspectSqlite(target: DbConnectionTarget, start: number): Promise<DbSchemaResult> {
  if (!target.filePath) return emptySchema("sqlite", "error", "SQLite filePath is required", start);
  try {
    const schema = inspectSqliteSchema(target.filePath);
    return {
      ok: true,
      engine: "sqlite",
      status: "connected",
      tables: schema.tables.map((t) => ({
        name: t.name,
        columns: t.columns.map((c) => ({
          name: c.name,
          type: c.type,
          notNull: c.notNull,
          primaryKey: c.primaryKey,
        })),
        indexes: t.indexes,
      })),
      error: null,
      latencyMs: Math.max(0, Date.now() - start),
    };
  } catch (err) {
    return emptySchema("sqlite", "error", sanitizeDbError(err), start);
  }
}

async function inspectPostgres(target: DbConnectionTarget, opts: DbProbeOptions, start: number): Promise<DbSchemaResult> {
  let pg: any | null;
  try {
    pg = await loadOptionalDriver("pg");
  } catch (err) {
    return emptySchema("postgres", "error", sanitizeDbError(err, opts.secretValue), start);
  }
  if (!pg) return emptySchema("postgres", "driver_not_installed", "PostgreSQL driver \"pg\" is not installed", start);
  const Client = pg.Client ?? pg.default?.Client;
  if (typeof Client !== "function") {
    return emptySchema("postgres", "driver_not_installed", "PostgreSQL driver \"pg\" does not expose Client", start);
  }
  const client = new Client(buildPgConfig(target, opts.secretValue));
  try {
    await client.connect();
    const tablesRes = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name ASC",
    );
    const tables: DbTableInfo[] = [];
    for (const row of tablesRes.rows as Array<{ table_name: string }>) {
      const name = String(row.table_name);
      const colsRes = await client.query(
        "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position ASC",
        [name],
      );
      const idxRes = await client.query(
        "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 ORDER BY indexname ASC",
        [name],
      );
      tables.push({
        name,
        columns: (colsRes.rows as Array<{ column_name: string; data_type: string; is_nullable: string }>).map((c) => ({
          name: String(c.column_name),
          type: String(c.data_type),
          notNull: String(c.is_nullable).toUpperCase() === "NO",
        })),
        indexes: (idxRes.rows as Array<{ indexname: string }>).map((i) => String(i.indexname)),
      });
    }
    return {
      ok: true,
      engine: "postgres",
      status: "connected",
      tables,
      error: null,
      latencyMs: Math.max(0, Date.now() - start),
    };
  } catch (err) {
    return emptySchema("postgres", "error", sanitizeDbError(err, opts.secretValue), start);
  } finally {
    try { await client.end(); } catch { /* noop */ }
  }
}

async function inspectMysql(target: DbConnectionTarget, opts: DbProbeOptions, start: number): Promise<DbSchemaResult> {
  let mod: any | null;
  try {
    mod = await loadOptionalDriver("mysql2/promise");
    if (!mod) mod = await loadOptionalDriver("mysql2");
  } catch (err) {
    return emptySchema("mysql", "error", sanitizeDbError(err, opts.secretValue), start);
  }
  if (!mod) return emptySchema("mysql", "driver_not_installed", "MySQL driver \"mysql2\" is not installed", start);
  const createConnection = mod.createConnection ?? mod.default?.createConnection ?? mod.default;
  if (typeof createConnection !== "function") {
    return emptySchema("mysql", "driver_not_installed", "MySQL driver \"mysql2\" does not expose createConnection", start);
  }
  let conn: any | null = null;
  try {
    conn = await createConnection(buildMysqlConfig(target, opts.secretValue));
    const [tableRows] = await conn.query(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name ASC",
    );
    const tables: DbTableInfo[] = [];
    for (const row of (tableRows ?? []) as Array<{ name?: string; TABLE_NAME?: string }>) {
      const name = String(row.name ?? row.TABLE_NAME ?? "");
      if (!name) continue;
      const [colRows] = await conn.query(
        "SELECT column_name AS name, column_type AS type, is_nullable AS isNullable, column_key AS columnKey FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position ASC",
        [name],
      );
      const [idxRows] = await conn.query(
        "SELECT DISTINCT index_name AS name FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? ORDER BY index_name ASC",
        [name],
      );
      tables.push({
        name,
        columns: ((colRows ?? []) as Array<Record<string, unknown>>).map((c) => ({
          name: String(c.name ?? c.COLUMN_NAME ?? c.column_name ?? ""),
          type: String(c.type ?? c.COLUMN_TYPE ?? c.column_type ?? ""),
          notNull: String(c.isNullable ?? c.IS_NULLABLE ?? "").toUpperCase() === "NO",
          primaryKey: String(c.columnKey ?? c.COLUMN_KEY ?? "").toUpperCase() === "PRI",
        })),
        indexes: ((idxRows ?? []) as Array<Record<string, unknown>>)
          .map((i) => String(i.name ?? i.INDEX_NAME ?? i.index_name ?? ""))
          .filter((n) => n.length > 0),
      });
    }
    return {
      ok: true,
      engine: "mysql",
      status: "connected",
      tables,
      error: null,
      latencyMs: Math.max(0, Date.now() - start),
    };
  } catch (err) {
    return emptySchema("mysql", "error", sanitizeDbError(err, opts.secretValue), start);
  } finally {
    try { await conn?.end(); } catch { /* noop */ }
  }
}

/**
 * Inspector for a registered DB connection. SQLite is live via read-only
 * `DatabaseSync`; Postgres/MySQL use optional `pg`/`mysql2` drivers and return
 * honest `driver_not_installed` when unavailable.
 */
export async function inspectDbConnectionSchema(
  target: DbConnectionTarget,
  opts: DbProbeOptions = {},
): Promise<DbSchemaResult> {
  const start = Date.now();
  if (target.engine === "sqlite") return inspectSqlite(target, start);
  if (target.engine === "postgres") return inspectPostgres(target, opts, start);
  if (target.engine === "mysql") return inspectMysql(target, opts, start);
  return emptySchema(target.engine, "error", "Unsupported database engine", start);
}

/** Probe a connection and return the public `DbTestResult` shape. */
export async function probeDbConnection(
  target: DbConnectionTarget,
  opts: DbProbeOptions = {},
): Promise<DbTestResult> {
  const schema = await inspectDbConnectionSchema(target, opts);
  return {
    ok: schema.status === "connected",
    engine: target.engine,
    status: schema.status,
    ...(schema.status === "connected" ? { tables: schema.tables.map((t) => t.name) } : {}),
    error: schema.error,
    latencyMs: schema.latencyMs,
  };
}

function emptyQuery(engine: DbConnectionEngine, status: DbProbeStatus, error: string | null, start: number): DbQueryResult {
  return {
    ok: false,
    engine,
    status,
    rows: [],
    rowCount: 0,
    truncated: false,
    error,
    latencyMs: Math.max(0, Date.now() - start),
  };
}

async function querySqlite(
  target: DbConnectionTarget,
  sql: string,
  limit: number | undefined,
  start: number,
): Promise<DbQueryResult> {
  if (!target.filePath) return emptyQuery("sqlite", "error", "SQLite filePath is required", start);
  try {
    const r = runSqliteReadonlyQuery(target.filePath, sql, limit);
    return {
      ok: true,
      engine: "sqlite",
      status: "connected",
      rows: r.rows,
      rowCount: r.rowCount,
      truncated: r.truncated,
      error: null,
      latencyMs: Math.max(0, Date.now() - start),
    };
  } catch (err) {
    return emptyQuery("sqlite", "error", sanitizeDbError(err), start);
  }
}

async function queryPostgres(
  target: DbConnectionTarget,
  sql: string,
  limit: number | undefined,
  opts: DbProbeOptions,
  start: number,
): Promise<DbQueryResult> {
  let pg: any | null;
  try {
    pg = await loadOptionalDriver("pg");
  } catch (err) {
    return emptyQuery("postgres", "error", sanitizeDbError(err, opts.secretValue), start);
  }
  if (!pg) return emptyQuery("postgres", "driver_not_installed", "PostgreSQL driver \"pg\" is not installed", start);
  const Client = pg.Client ?? pg.default?.Client;
  if (typeof Client !== "function") {
    return emptyQuery("postgres", "driver_not_installed", "PostgreSQL driver \"pg\" does not expose Client", start);
  }
  const maxRows = clampReadonlyLimit(limit);
  const client = new Client(buildPgConfig(target, opts.secretValue));
  try {
    await client.connect();
    await client.query("BEGIN TRANSACTION READ ONLY");
    try {
      const wrapped = /^(SELECT|WITH)\b/i.test(sql)
        ? `SELECT * FROM (${sql}) AS _noodlecup_readonly LIMIT ${maxRows + 1}`
        : sql;
      const res = await client.query(wrapped);
      const allRows = (res.rows ?? []) as Array<Record<string, unknown>>;
      const truncated = allRows.length > maxRows;
      const rows = truncated ? allRows.slice(0, maxRows) : allRows;
      return {
        ok: true,
        engine: "postgres",
        status: "connected",
        rows,
        rowCount: rows.length,
        truncated,
        error: null,
        latencyMs: Math.max(0, Date.now() - start),
      };
    } finally {
      try { await client.query("ROLLBACK"); } catch { /* noop */ }
    }
  } catch (err) {
    return emptyQuery("postgres", "error", sanitizeDbError(err, opts.secretValue), start);
  } finally {
    try { await client.end(); } catch { /* noop */ }
  }
}

async function queryMysql(
  target: DbConnectionTarget,
  sql: string,
  limit: number | undefined,
  opts: DbProbeOptions,
  start: number,
): Promise<DbQueryResult> {
  let mod: any | null;
  try {
    mod = await loadOptionalDriver("mysql2/promise");
    if (!mod) mod = await loadOptionalDriver("mysql2");
  } catch (err) {
    return emptyQuery("mysql", "error", sanitizeDbError(err, opts.secretValue), start);
  }
  if (!mod) return emptyQuery("mysql", "driver_not_installed", "MySQL driver \"mysql2\" is not installed", start);
  const createConnection = mod.createConnection ?? mod.default?.createConnection ?? mod.default;
  if (typeof createConnection !== "function") {
    return emptyQuery("mysql", "driver_not_installed", "MySQL driver \"mysql2\" does not expose createConnection", start);
  }
  const maxRows = clampReadonlyLimit(limit);
  let conn: any | null = null;
  try {
    conn = await createConnection(buildMysqlConfig(target, opts.secretValue));
    await conn.query("START TRANSACTION READ ONLY");
    try {
      const wrapped = /^(SELECT|WITH)\b/i.test(sql)
        ? `SELECT * FROM (${sql}) AS _noodlecup_readonly LIMIT ${maxRows + 1}`
        : sql;
      const [result] = await conn.query(wrapped);
      const allRows = (Array.isArray(result) ? result : []) as Array<Record<string, unknown>>;
      const truncated = allRows.length > maxRows;
      const rows = truncated ? allRows.slice(0, maxRows) : allRows;
      return {
        ok: true,
        engine: "mysql",
        status: "connected",
        rows,
        rowCount: rows.length,
        truncated,
        error: null,
        latencyMs: Math.max(0, Date.now() - start),
      };
    } finally {
      try { await conn.query("ROLLBACK"); } catch { /* noop */ }
    }
  } catch (err) {
    return emptyQuery("mysql", "error", sanitizeDbError(err, opts.secretValue), start);
  } finally {
    try { await conn?.end(); } catch { /* noop */ }
  }
}

/**
 * Runs a single validated read-only query against a registered DB connection.
 * Mutating SQL is rejected before any connection is opened. Rows are capped at
 * `MAX_READONLY_ROWS` (100). Postgres/MySQL use read-only transactions and
 * honest `driver_not_installed` when the optional driver is absent.
 */
export async function runDbConnectionReadonlyQuery(
  target: DbConnectionTarget,
  sql: string,
  opts: DbProbeOptions & { limit?: number } = {},
): Promise<DbQueryResult> {
  const start = Date.now();
  let validated: string;
  try {
    validated = validateReadonlySql(sql);
  } catch (err) {
    return emptyQuery(target.engine, "error", sanitizeDbError(err), start);
  }
  if (target.engine === "sqlite") return querySqlite(target, validated, opts.limit, start);
  if (target.engine === "postgres") return queryPostgres(target, validated, opts.limit, opts, start);
  if (target.engine === "mysql") return queryMysql(target, validated, opts.limit, opts, start);
  return emptyQuery(target.engine, "error", "Unsupported database engine", start);
}
