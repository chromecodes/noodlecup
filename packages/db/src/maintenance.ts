import { chmodSync, existsSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { SqliteDb } from "./client.js";

/**
 * Static allowlist of known tables. Diagnostics only ever count tables from
 * this list — table names are never user-interpolated.
 */
export const DB_STATUS_TABLE_ALLOWLIST: readonly string[] = [
  "projects",
  "profiles",
  "threads",
  "thread_events",
  "thread_sessions",
  "browser_recipes",
  "notes",
  "tickets",
  "ticket_steps",
  "file_locks",
  "handovers",
  "prompts",
  "thread_attachments",
  "thread_queue",
  "mcp_servers",
  "project_memories",
  "ssh_hosts",
  "db_connections",
  "service_instances",
  "scheduled_tasks",
  "secret_requests",
  "schema_migrations",
  "audit_events",
  "waitlist_signups",
  "mesh_settings",
  "mesh_nodes",
  "mcp_oauth_clients",
  "mcp_oauth_tokens",
  "pr_watches",
  "installed_plugins",
  "plugin_marketplaces",
  "thread_mcp_overrides",
  "api_collections",
  "api_requests",
  "test_runs",
  "paired_devices",
  "pairing_tokens",
  "push_subscriptions",
  "notification_settings",
  "model_ratings",
  "brainstorm_boards",
  "brainstorm_decisions",
  "brainstorm_tasks",
  "relay_config",
  "relay_devices",
  "relay_pairing_tokens",
];

export interface DbStatus {
  engine: "sqlite";
  dbPath: string | null;
  sizeBytes: number;
  walMode: boolean;
  foreignKeys: boolean;
  secureDelete: boolean;
  appliedMigrations: string[];
  tableCounts: Record<string, number>;
}

export interface DbIntegrityResult {
  ok: boolean;
  messages: string[];
}

export interface DbBackupOptions {
  overwrite?: boolean;
}

export interface DbBackupResult {
  ok: true;
  path: string;
  sizeBytes: number;
  createdAt: number;
}

export interface PruneRetentionOptions {
  maxAuditRows?: number;
  maxAuditAgeDays?: number;
  maxResolvedSecretAgeDays?: number;
  /** Injectable clock (tests). */
  now?: number;
}

export interface PruneRetentionResult {
  deletedAuditEvents: number;
  deletedSecretRequests: number;
}

const DAY_MS = 86_400_000;

/**
 * Apply and verify safe SQLite pragmas on open. WAL + foreign keys +
 * busy_timeout + secure_delete. Safe to call repeatedly (idempotent).
 */
export function applySqliteHardeningPragmas(db: SqliteDb): void {
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA secure_delete = ON;");
}

/** Flush WAL frames into the main database file (callers handle failures). */
export function checkpointSqliteWal(db: SqliteDb): void {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
}

/** Resolve the on-disk path for a DatabaseSync handle (`null` for `:memory:`). */
export function dbLocationPath(db: SqliteDb): string | null {
  const locator = (db as unknown as { location?: () => unknown }).location;
  if (typeof locator !== "function") return null;
  try {
    const value = locator.call(db);
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function pragmaValue(db: SqliteDb, pragma: "journal_mode" | "foreign_keys" | "secure_delete"): unknown {
  const row = db.prepare(`PRAGMA ${pragma}`).get() as Record<string, unknown> | undefined;
  if (!row) return undefined;
  const keys = Object.keys(row);
  return keys.length > 0 ? row[keys[0]!] : undefined;
}

/**
 * Real SQLite diagnostics: file size, pragma state, recorded migration
 * versions, and `COUNT(*)` for allowlisted tables that actually exist.
 */
export function getDbStatus(db: SqliteDb, dbPath?: string | null): DbStatus {
  const resolvedPath = dbPath !== undefined ? dbPath : dbLocationPath(db);
  let sizeBytes = 0;
  if (resolvedPath && existsSync(resolvedPath)) {
    try {
      sizeBytes = statSync(resolvedPath).size;
    } catch {
      sizeBytes = 0;
    }
  }
  const walMode = String(pragmaValue(db, "journal_mode") ?? "").toLowerCase() === "wal";
  const foreignKeys = Number(pragmaValue(db, "foreign_keys") ?? 0) === 1;
  const secureDelete = Number(pragmaValue(db, "secure_delete") ?? 0) === 1;

  let appliedMigrations: string[] = [];
  try {
    const rows = db
      .prepare(`SELECT version FROM schema_migrations ORDER BY version ASC`)
      .all() as Array<{ version?: unknown }>;
    appliedMigrations = rows.map((r) => String(r.version ?? "")).filter((v) => v.length > 0);
  } catch {
    appliedMigrations = [];
  }

  const existingRows = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
    .all() as Array<{ name?: unknown }>;
  const existing = new Set(existingRows.map((r) => String(r.name ?? "")));
  const tableCounts: Record<string, number> = {};
  for (const table of DB_STATUS_TABLE_ALLOWLIST) {
    if (!existing.has(table)) continue;
    const row = db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c?: unknown } | undefined;
    tableCounts[table] = Number(row?.c ?? 0);
  }

  return {
    engine: "sqlite",
    dbPath: resolvedPath,
    sizeBytes,
    walMode,
    foreignKeys,
    secureDelete,
    appliedMigrations,
    tableCounts,
  };
}

/** Run `PRAGMA integrity_check` and report the real messages. */
export function runDbIntegrityCheck(db: SqliteDb): DbIntegrityResult {
  const rows = db.prepare(`PRAGMA integrity_check`).all() as Array<Record<string, unknown>>;
  const messages = rows.map((row) => String(Object.values(row)[0] ?? ""));
  return {
    ok: messages.length > 0 && messages.every((m) => m.toLowerCase() === "ok"),
    messages,
  };
}

/**
 * Hot SQLite backup via `VACUUM INTO ?` (parameterized destination).
 * Refuses to overwrite an existing file unless `overwrite: true`, creates
 * missing parent directories with mode `0o700`, and chmods the result `0o600`.
 */
export function backupSqliteDb(db: SqliteDb, destPath: string, opts: DbBackupOptions = {}): DbBackupResult {
  if (typeof destPath !== "string" || destPath.trim().length === 0) {
    throw new Error("Backup destination path is required");
  }
  if (destPath.includes("\u0000")) {
    throw new Error("Invalid backup destination path");
  }
  const dest = resolve(destPath);
  const livePath = dbLocationPath(db);
  if (livePath && resolve(livePath) === dest) {
    throw new Error("Backup destination must differ from the live database path");
  }
  if (existsSync(dest)) {
    const info = statSync(dest);
    if (info.isDirectory()) {
      throw new Error("Backup destination must be a file path");
    }
    if (opts.overwrite !== true) {
      throw new Error("Backup destination already exists");
    }
    unlinkSync(dest);
  }
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  try {
    db.prepare(`VACUUM INTO ?`).run(dest);
    chmodSync(dest, 0o600);
    const sizeBytes = statSync(dest).size;
    return { ok: true, path: dest, sizeBytes, createdAt: Date.now() };
  } catch (err) {
    try {
      if (existsSync(dest)) unlinkSync(dest);
    } catch {
      /* best-effort cleanup */
    }
    throw err;
  }
}

function isFiniteNonNegative(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Prune retention tables:
 * - `audit_events` older than `maxAuditAgeDays`, then beyond the newest `maxAuditRows`
 * - resolved (`fulfilled`/`cancelled`) `secret_requests` older than `maxResolvedSecretAgeDays`
 */
export function pruneRetentionTables(
  db: SqliteDb,
  opts: PruneRetentionOptions = {},
): PruneRetentionResult {
  const ts = opts.now ?? Date.now();
  let deletedAuditEvents = 0;

  if (isFiniteNonNegative(opts.maxAuditAgeDays)) {
    const cutoff = ts - Math.floor(opts.maxAuditAgeDays * DAY_MS);
    const r = db.prepare(`DELETE FROM audit_events WHERE created_at < ?`).run(cutoff);
    deletedAuditEvents += Number(r.changes ?? 0);
  }
  if (isFiniteNonNegative(opts.maxAuditRows)) {
    const keep = Math.floor(opts.maxAuditRows);
    const r = db
      .prepare(
        `DELETE FROM audit_events
         WHERE id NOT IN (
           SELECT id FROM audit_events ORDER BY created_at DESC, id DESC LIMIT ?
         )`,
      )
      .run(keep);
    deletedAuditEvents += Number(r.changes ?? 0);
  }

  let deletedSecretRequests = 0;
  if (isFiniteNonNegative(opts.maxResolvedSecretAgeDays)) {
    const cutoff = ts - Math.floor(opts.maxResolvedSecretAgeDays * DAY_MS);
    const r = db
      .prepare(
        `DELETE FROM secret_requests
         WHERE status IN ('fulfilled','cancelled') AND resolved_at IS NOT NULL AND resolved_at < ?`,
      )
      .run(cutoff);
    deletedSecretRequests = Number(r.changes ?? 0);
  }

  return { deletedAuditEvents, deletedSecretRequests };
}
