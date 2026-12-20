import { DatabaseSync } from "node:sqlite";
import { MIGRATION_001_SQL } from "./migrations.js";

export type SqliteDb = DatabaseSync;

export function openDb(path: string): SqliteDb {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

export function migrate(db: SqliteDb): void {
  db.exec(MIGRATION_001_SQL);
}
