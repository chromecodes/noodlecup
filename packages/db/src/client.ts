import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATION_001_SQL } from "./migrations.js";

export type SqliteDb = DatabaseSync;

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

export function migrate(db: SqliteDb): void {
  db.exec(MIGRATION_001_SQL);
  // Covers databases created before the columns were added to MIGRATION_001.
  ensureThreadColumns(db);
}
