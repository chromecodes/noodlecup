import { clampReadonlyLimit, validateReadonlySql } from "./readonly.js";

export type ExternalReadonlyEngine = "postgres" | "mysql";
export type ExternalReadonlyDriver = "pg" | "mysql2";
export type ExternalReadonlyStatus = "connected" | "driver_not_installed" | "error";

/** Subset of connection metadata needed by the external adapter seam. */
export interface ExternalDbTarget {
  engine: ExternalReadonlyEngine;
  host?: string | null;
  port?: number | null;
  databaseName?: string | null;
  sslMode?: string | null;
}

export interface ExternalReadonlyOptions {
  /** Resolved DSN/password value (never logged or persisted). */
  secretValue?: string | null;
  limit?: number;
  timeoutMs?: number;
  /** Injectable driver modules for unit tests (replaces dynamic import). */
  drivers?: Partial<Record<ExternalReadonlyDriver, unknown>>;
  /** Injectable loader for tests that want to observe/mock dynamic import. */
  loadDriver?: (specifier: string) => Promise<unknown | null>;
}

export interface ExternalReadonlyResult {
  ok: boolean;
  engine: ExternalReadonlyEngine;
  driver: ExternalReadonlyDriver;
  status: ExternalReadonlyStatus;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  truncated: boolean;
  error: string | null;
  latencyMs: number;
}

export function isMissingModuleError(err: unknown): boolean {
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
export async function loadOptionalDriver(specifier: string): Promise<any | null> {
  try {
    return await import(specifier);
  } catch (err) {
    if (isMissingModuleError(err)) return null;
    throw err;
  }
}

/** Redact resolved secret values and credential-bearing DSNs from errors. */
export function sanitizeDbError(err: unknown, secretValue?: string | null): string {
  let msg = err instanceof Error ? err.message : String(err ?? "unknown database error");
  if (secretValue && secretValue.length > 0) {
    msg = msg.split(secretValue).join("***");
  }
  msg = msg.replace(/([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)[^@\s/]+@/gi, "$1***@");
  msg = msg.replace(/\bBearer\s+\S+/gi, "Bearer ***");
  msg = msg.replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, "***");
  return msg.slice(0, 500);
}

export function buildPgConfig(
  target: Pick<ExternalDbTarget, "host" | "port" | "databaseName" | "sslMode">,
  secretValue?: string | null,
): Record<string, unknown> {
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

export function buildMysqlConfig(
  target: Pick<ExternalDbTarget, "host" | "port" | "databaseName" | "sslMode">,
  secretValue?: string | null,
): Record<string, unknown> {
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

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 100;

function clampTimeout(timeoutMs?: number): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(timeoutMs)));
}

function driverForEngine(engine: ExternalReadonlyEngine): ExternalReadonlyDriver {
  return engine === "mysql" ? "mysql2" : "pg";
}

function latencySince(start: number): number {
  return Math.max(0, Date.now() - start);
}

function failedResult(
  engine: ExternalReadonlyEngine,
  driver: ExternalReadonlyDriver,
  status: ExternalReadonlyStatus,
  error: string,
  start: number,
): ExternalReadonlyResult {
  return {
    ok: false,
    engine,
    driver,
    status,
    rows: [],
    rowCount: 0,
    truncated: false,
    error,
    latencyMs: latencySince(start),
  };
}

function connectedResult(
  engine: ExternalReadonlyEngine,
  driver: ExternalReadonlyDriver,
  allRows: unknown,
  maxRows: number,
  start: number,
): ExternalReadonlyResult {
  const list = Array.isArray(allRows) ? (allRows as Array<Record<string, unknown>>) : [];
  const truncated = list.length > maxRows;
  const rows = truncated ? list.slice(0, maxRows) : list;
  return {
    ok: true,
    engine,
    driver,
    status: "connected",
    rows,
    rowCount: rows.length,
    truncated,
    error: null,
    latencyMs: latencySince(start),
  };
}

function wrapReadonlyQuery(sql: string, maxRows: number): string {
  return /^(SELECT|WITH)\b/i.test(sql)
    ? `SELECT * FROM (${sql}) AS _noodlecup_readonly LIMIT ${maxRows + 1}`
    : sql;
}

type ResolvedDriver =
  | { ok: true; mod: unknown }
  | { ok: false; status: "driver_not_installed" | "error"; error: string };

async function resolveDriver(
  driver: ExternalReadonlyDriver,
  opts: ExternalReadonlyOptions,
): Promise<ResolvedDriver> {
  if (opts.drivers && Object.prototype.hasOwnProperty.call(opts.drivers, driver)) {
    const injected = opts.drivers[driver];
    if (injected === null || injected === undefined) {
      return { ok: false, status: "driver_not_installed", error: missingDriverMessage(driver) };
    }
    return { ok: true, mod: injected };
  }
  const loader = opts.loadDriver ?? loadOptionalDriver;
  try {
    if (driver === "mysql2") {
      let mod = await loader("mysql2/promise");
      if (!mod) mod = await loader("mysql2");
      if (!mod) return { ok: false, status: "driver_not_installed", error: missingDriverMessage(driver) };
      return { ok: true, mod };
    }
    const mod = await loader("pg");
    if (!mod) return { ok: false, status: "driver_not_installed", error: missingDriverMessage(driver) };
    return { ok: true, mod };
  } catch (err) {
    return { ok: false, status: "error", error: sanitizeDbError(err, opts.secretValue) };
  }
}

function missingDriverMessage(driver: ExternalReadonlyDriver): string {
  return driver === "pg"
    ? 'PostgreSQL driver "pg" is not installed'
    : 'MySQL driver "mysql2" is not installed';
}

async function runPostgresQuery(
  target: ExternalDbTarget,
  sql: string,
  opts: ExternalReadonlyOptions,
  start: number,
): Promise<ExternalReadonlyResult> {
  const engine: ExternalReadonlyEngine = "postgres";
  const driver: ExternalReadonlyDriver = "pg";
  const resolved = await resolveDriver(driver, opts);
  if (!resolved.ok) {
    return failedResult(engine, driver, resolved.status, resolved.error, start);
  }
  const pg = resolved.mod as any;
  const Client = pg.Client ?? pg.default?.Client;
  if (typeof Client !== "function") {
    return failedResult(
      engine,
      driver,
      "driver_not_installed",
      'PostgreSQL driver "pg" does not expose Client',
      start,
    );
  }
  const maxRows = clampReadonlyLimit(opts.limit);
  const timeoutMs = clampTimeout(opts.timeoutMs);
  const client = new Client({ ...buildPgConfig(target, opts.secretValue), statement_timeout: timeoutMs });
  try {
    await client.connect();
    await client.query("BEGIN TRANSACTION READ ONLY");
    try {
      await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
      const wrapped = wrapReadonlyQuery(sql, maxRows);
      const res = await client.query(wrapped);
      return connectedResult(engine, driver, res?.rows, maxRows, start);
    } finally {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* transaction may already be aborted/closed */
      }
    }
  } catch (err) {
    return failedResult(engine, driver, "error", sanitizeDbError(err, opts.secretValue), start);
  } finally {
    try {
      await client.end();
    } catch {
      /* connection may already be closed */
    }
  }
}

async function runMysqlQuery(
  target: ExternalDbTarget,
  sql: string,
  opts: ExternalReadonlyOptions,
  start: number,
): Promise<ExternalReadonlyResult> {
  const engine: ExternalReadonlyEngine = "mysql";
  const driver: ExternalReadonlyDriver = "mysql2";
  const resolved = await resolveDriver(driver, opts);
  if (!resolved.ok) {
    return failedResult(engine, driver, resolved.status, resolved.error, start);
  }
  const mod = resolved.mod as any;
  const createConnection = mod.createConnection ?? mod.default?.createConnection ?? mod.default;
  if (typeof createConnection !== "function") {
    return failedResult(
      engine,
      driver,
      "driver_not_installed",
      'MySQL driver "mysql2" does not expose createConnection',
      start,
    );
  }
  const maxRows = clampReadonlyLimit(opts.limit);
  const timeoutMs = clampTimeout(opts.timeoutMs);
  let conn: any | null = null;
  try {
    conn = await createConnection(buildMysqlConfig(target, opts.secretValue));
    await conn.query(`SET SESSION MAX_EXECUTION_TIME = ${timeoutMs}`);
    await conn.query("SET TRANSACTION READ ONLY");
    await conn.query("START TRANSACTION");
    try {
      const wrapped = wrapReadonlyQuery(sql, maxRows);
      const [result] = await conn.query(wrapped);
      return connectedResult(engine, driver, result, maxRows, start);
    } finally {
      try {
        await conn.query("ROLLBACK");
      } catch {
        /* transaction may already be aborted/closed */
      }
    }
  } catch (err) {
    return failedResult(engine, driver, "error", sanitizeDbError(err, opts.secretValue), start);
  } finally {
    try {
      await conn?.end();
    } catch {
      /* connection may already be closed */
    }
  }
}

/**
 * Validated read-only query seam for Postgres/MySQL. Rejects mutating SQL
 * before touching any driver/connection; opens a read-only transaction with a
 * bounded query timeout; caps rows at `MAX_READONLY_ROWS` (100); always rolls
 * back and closes; reports honest `driver_not_installed` when `pg`/`mysql2`
 * are absent.
 */
export async function runExternalReadonlyQuery(
  target: ExternalDbTarget,
  sql: string,
  opts: ExternalReadonlyOptions = {},
): Promise<ExternalReadonlyResult> {
  const start = Date.now();
  const engine = target.engine;
  const driver = driverForEngine(engine);
  let validated: string;
  try {
    validated = validateReadonlySql(sql);
  } catch (err) {
    return failedResult(engine, driver, "error", sanitizeDbError(err), start);
  }
  if (engine === "postgres") return runPostgresQuery(target, validated, opts, start);
  if (engine === "mysql") return runMysqlQuery(target, validated, opts, start);
  return failedResult(engine, driver, "error", "Unsupported database engine", start);
}
