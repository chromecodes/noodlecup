import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applySqliteHardeningPragmas } from "./maintenance.js";
import {
  MIGRATION_001_SQL,
  MIGRATION_002_SQL,
  MIGRATION_003_SQL,
  MIGRATION_004_SQL,
  MIGRATION_005_SQL,
  MIGRATION_006_SQL,
  MIGRATION_007_SQL,
  MIGRATION_008_SQL,
  MIGRATION_009_SQL,
  MIGRATION_010_SQL,
  MIGRATION_011_SQL,
  MIGRATION_012_SQL,
  MIGRATION_013_SQL,
  MIGRATION_014_SQL,
  MIGRATION_015_SQL,
  MIGRATION_016_SQL,
  MIGRATION_017_SQL,
  MIGRATION_018_SQL,
  MIGRATION_019_SQL,
  MIGRATION_020_SQL,
  MIGRATION_021_SQL,
} from "./migrations.js";

export type SqliteDb = DatabaseSync;

/** Ordered migration versions recorded in `schema_migrations`. */
export const MIGRATION_VERSIONS = [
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
] as const;

/**
 * Record applied migration versions idempotently (`INSERT OR IGNORE`).
 * Existing rows keep their original `applied_at` timestamp.
 */
export function recordMigrationVersions(
  db: SqliteDb,
  versions: readonly string[] = MIGRATION_VERSIONS,
  appliedAt: number = Date.now(),
): void {
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)`,
  );
  for (const version of versions) {
    stmt.run(version, appliedAt);
  }
}

/**
 * Columns added after the initial release (topbar-removal blueprint §4).
 * Declared as data so the ensure step below stays idempotent: databases that
 * already carry these columns (fresh installs via MIGRATION_001, or a parallel
 * migration such as the `mobile` branch's Migration 002) are left untouched.
 */
export const THREADS_ADDED_COLUMNS: ReadonlyArray<{ name: string; ddl: string }> = [
  { name: "pinned_at", ddl: "INTEGER" },
  { name: "archived_at", ddl: "INTEGER" },
  { name: "last_read_at", ddl: "INTEGER" },
  { name: "notification_level", ddl: "TEXT NOT NULL DEFAULT 'inherit'" },
  { name: "snoozed_until", ddl: "INTEGER" },
  { name: "settled_at", ddl: "INTEGER" },
  { name: "auto_resume_at", ddl: "INTEGER" },
  { name: "auto_resume_cancelled", ddl: "INTEGER NOT NULL DEFAULT 0" },
  { name: "workspace_mode", ddl: "TEXT NOT NULL DEFAULT 'shared'" },
  { name: "parent_thread_id", ddl: "TEXT NULL REFERENCES threads(id)" },
  { name: "fork_source_json", ddl: "TEXT NULL" },
  { name: "import_key", ddl: "TEXT NULL" },
  { name: "visibility", ddl: "TEXT NOT NULL DEFAULT 'visible'" },
  { name: "notify_parent", ddl: "TEXT NOT NULL DEFAULT 'off'" },
  { name: "origin_kind", ddl: "TEXT NULL" },
];

/** Add a column only when `PRAGMA table_info` reports it missing (idempotent). */
export function ensureColumn(db: SqliteDb, table: string, column: string, ddl: string): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!rows.some((r) => r.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

/** Idempotently ensure every post-release `threads` column exists. */
export function ensureThreadColumns(db: SqliteDb): void {
  for (const col of THREADS_ADDED_COLUMNS) ensureColumn(db, "threads", col.name, col.ddl);
}

/**
 * Columns added to `mcp_servers` for Phase T4-T7 (headers, OAuth metadata,
 * per-tool allow/deny filters). Key names/metadata only — never secret values.
 */
export const MCP_SERVER_ADDED_COLUMNS: ReadonlyArray<{ name: string; ddl: string }> = [
  { name: "header_names_json", ddl: "TEXT NOT NULL DEFAULT '[]'" },
  { name: "oauth_client_id", ddl: "TEXT" },
  { name: "oauth_scopes_json", ddl: "TEXT NOT NULL DEFAULT '[]'" },
  { name: "oauth_auth_url", ddl: "TEXT" },
  { name: "oauth_token_url", ddl: "TEXT" },
  { name: "oauth_connected", ddl: "INTEGER NOT NULL DEFAULT 0" },
  { name: "allowed_tools_json", ddl: "TEXT" },
  { name: "denied_tools_json", ddl: "TEXT NOT NULL DEFAULT '[]'" },
  { name: "oauth_issuer", ddl: "TEXT" },
  { name: "oauth_registration_url", ddl: "TEXT" },
  { name: "oauth_revocation_url", ddl: "TEXT" },
  { name: "oauth_resource_url", ddl: "TEXT" },
  { name: "oauth_last_error", ddl: "TEXT" },
  { name: "oauth_last_tested_at", ddl: "INTEGER" },
  { name: "last_tool_count", ddl: "INTEGER" },
];

/** Idempotently ensure every post-release `mcp_servers` column exists. */
export function ensureMcpServerColumns(db: SqliteDb): void {
  for (const col of MCP_SERVER_ADDED_COLUMNS) ensureColumn(db, "mcp_servers", col.name, col.ddl);
}

export function openDb(path: string): SqliteDb {
  if (path && path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  applySqliteHardeningPragmas(db);
  migrate(db);
  return db;
}

interface ThreadColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: unknown;
  pk: number;
}

function threadColumns(db: SqliteDb): ThreadColumnInfo[] {
  return db.prepare(`PRAGMA table_info(threads)`).all() as unknown as ThreadColumnInfo[];
}

/** True when the legacy `threads.project_id NOT NULL` constraint is still in place. */
function threadsProjectIdIsNotNull(db: SqliteDb): boolean {
  const projectId = threadColumns(db).find((c) => c.name === "project_id");
  return Boolean(projectId) && Number(projectId!.notnull) === 1;
}

function threadsHasBranchName(db: SqliteDb): boolean {
  return threadColumns(db).some((c) => c.name === "branch_name");
}

/**
 * Rebuild `threads` with a nullable `project_id` + new `branch_name` column,
 * copying every existing row verbatim. Runs as one transaction with foreign
 * keys disabled around the table swap (the pragma is a no-op inside a
 * transaction), then re-enables and verifies them — zero data loss, and
 * `thread_events` references keep pointing at the rebuilt table.
 */
function rebuildThreadsTable(db: SqliteDb): void {
  db.exec("PRAGMA foreign_keys = OFF;");
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.exec(`
      CREATE TABLE threads_new (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        project_id TEXT NULL REFERENCES projects(id),
        profile_id TEXT NOT NULL REFERENCES profiles(id),
        title TEXT NOT NULL,
        harness_session_id TEXT,
        model TEXT,
        effort TEXT,
        branch_name TEXT,
        permission_mode TEXT NOT NULL,
        status TEXT NOT NULL,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO threads_new (id, actor_id, project_id, profile_id, title, harness_session_id, model, effort, branch_name, permission_mode, status, last_error, created_at, updated_at)
        SELECT id, actor_id, project_id, profile_id, title, harness_session_id, model, effort, NULL, permission_mode, status, last_error, created_at, updated_at
        FROM threads;
      DROP TABLE threads;
      ALTER TABLE threads_new RENAME TO threads;
      CREATE INDEX IF NOT EXISTS idx_threads_project ON threads(project_id);
    `);
    db.exec("COMMIT;");
  } catch (e) {
    try { db.exec("ROLLBACK;"); } catch { /* no active transaction */ }
    db.exec("PRAGMA foreign_keys = ON;");
    throw e;
  }
  db.exec("PRAGMA foreign_keys = ON;");
  // Verify the swap: no dangling references and the schema converged.
  const violations = db.prepare(`PRAGMA foreign_key_check`).all();
  if (violations.length > 0) {
    throw new Error("threads upgrade failed: foreign key violations after rebuild");
  }
  if (threadsProjectIdIsNotNull(db) || !threadsHasBranchName(db)) {
    throw new Error("threads upgrade failed: schema did not converge");
  }
}

/**
 * Idempotent post-creation upgrades. Fresh databases already converge via
 * MIGRATION_001_SQL; legacy databases (threads.project_id NOT NULL, no
 * branch_name) are upgraded here on every open until they match.
 */
export function migrate(db: SqliteDb): void {
  db.exec(MIGRATION_001_SQL);
  db.exec(MIGRATION_002_SQL);
  db.exec(MIGRATION_003_SQL);
  db.exec(MIGRATION_004_SQL);
  db.exec(MIGRATION_005_SQL);
  db.exec(MIGRATION_006_SQL);
  db.exec(MIGRATION_007_SQL);
  db.exec(MIGRATION_008_SQL);
  db.exec(MIGRATION_009_SQL);
  db.exec(MIGRATION_010_SQL);
  db.exec(MIGRATION_011_SQL);
  ensureMcpServerColumns(db);
  if (threadsProjectIdIsNotNull(db)) {
    rebuildThreadsTable(db);
  } else if (!threadsHasBranchName(db)) {
    db.exec(`ALTER TABLE threads ADD COLUMN branch_name TEXT;`);
  }
  // Covers both rebuilt legacy tables and fresh databases missing post-v1 columns.
  ensureThreadColumns(db);
  // Indexes over the newly ensured fork-import columns.
  db.exec(MIGRATION_012_SQL);
  // Persistent harness update notices (Settings → Updates).
  db.exec(MIGRATION_013_SQL);
  // Time & Date settings singleton + calendar events (time-date-calendar blueprint §4).
  db.exec(MIGRATION_014_SQL);
  // Fork-safe thread-native subagent indexes (columns ensured above).
  db.exec(MIGRATION_015_SQL);
  // App Connect MCP OAuth metadata index (columns ensured above).
  db.exec(MIGRATION_016_SQL);
  // Endpoint health monitors (priority-dev-tools blueprint D3).
  db.exec(MIGRATION_017_SQL);
  // Mobile Connect v2 tables and indexes (mobile-connect-blueprint §3).
  db.exec(MIGRATION_018_SQL);
  // Thread task-completion ratings (thread-rating-feedback-loop-blueprint §2).
  db.exec(MIGRATION_019_SQL);
  // Brainstorm dual-surface boards, decisions, and task DAG.
  db.exec(MIGRATION_020_SQL);
  // Noodlecup Mobile v2 E2EE relay config/devices/pairing tokens.
  db.exec(MIGRATION_021_SQL);
  // Diagnostics + upgrade tracking (idempotent across reopens).
  recordMigrationVersions(db);
}
