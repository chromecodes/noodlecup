import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATION_001_SQL } from "./migrations.js";

export type SqliteDb = DatabaseSync;

export function openDb(path: string): SqliteDb {
  if (path && path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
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
  if (threadsProjectIdIsNotNull(db)) {
    rebuildThreadsTable(db);
    return;
  }
  if (!threadsHasBranchName(db)) {
    db.exec(`ALTER TABLE threads ADD COLUMN branch_name TEXT;`);
  }
}
