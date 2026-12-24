import { DatabaseSync } from "node:sqlite";

const MAX_READONLY_ROWS = 100;
const MUTATING_SQL_RE =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|VACUUM|REINDEX|ATTACH|DETACH|GRANT|REVOKE)\b/i;

export interface SqliteTableSchema {
  name: string;
  columns: Array<{ name: string; type: string; notNull: boolean; primaryKey: boolean }>;
  indexes: string[];
}

/** Read-only SQLite schema inspector (tables, columns, indexes). */
export function inspectSqliteSchema(dbPath: string): { tables: SqliteTableSchema[] } {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON;");
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all() as Array<{ name: string }>;
    const tables: SqliteTableSchema[] = [];
    for (const t of tableRows) {
      const safeName = t.name.replace(/"/g, '""');
      const cols = db.prepare(`PRAGMA table_info("${safeName}")`).all() as Array<{
        name: string;
        type: string;
        notnull: number;
        pk: number;
      }>;
      const idxs = db.prepare(`PRAGMA index_list("${safeName}")`).all() as Array<{ name: string }>;
      tables.push({
        name: t.name,
        columns: cols.map((c) => ({
          name: c.name,
          type: c.type,
          notNull: Number(c.notnull) !== 0,
          primaryKey: Number(c.pk) !== 0,
        })),
        indexes: idxs.map((i) => i.name),
      });
    }
    return { tables };
  } finally {
    try { db.close(); } catch { /* noop */ }
  }
}

/**
 * Executes a strict read-only SQLite query (`readOnly: true` + `PRAGMA query_only = ON`).
 * Rejects mutating keywords and caps returned rows at `<= 100`.
 */
export function runSqliteReadonlyQuery(
  dbPath: string,
  sql: string,
  limit = MAX_READONLY_ROWS,
): { rows: Array<Record<string, unknown>>; rowCount: number; truncated: boolean } {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (!trimmed) throw new Error("SQL query is required");
  if (trimmed.includes(";")) throw new Error("Only a single read-only statement is allowed");
  if (!/^(SELECT|WITH|EXPLAIN|PRAGMA)\b/i.test(trimmed)) {
    throw new Error("Only SELECT/WITH/EXPLAIN/PRAGMA read-only queries are allowed");
  }
  if (MUTATING_SQL_RE.test(trimmed)) {
    throw new Error("Mutating SQL statements are rejected in read-only mode");
  }
  const maxRows = Math.min(MAX_READONLY_ROWS, Math.max(1, Math.floor(limit)));
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON;");
    const allRows = db.prepare(trimmed).all() as Array<Record<string, unknown>>;
    const truncated = allRows.length > maxRows;
    const rows = truncated ? allRows.slice(0, maxRows) : allRows;
    return { rows, rowCount: rows.length, truncated };
  } finally {
    try { db.close(); } catch { /* noop */ }
  }
}
