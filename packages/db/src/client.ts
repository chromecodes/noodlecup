import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATION_001_SQL, MIGRATION_002_SQL } from "./migrations.js";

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

export function migrate(db: SqliteDb): void {
  db.exec(MIGRATION_001_SQL);
  db.exec(MIGRATION_002_SQL);
}
