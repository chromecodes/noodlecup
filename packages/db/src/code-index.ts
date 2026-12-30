/**
 * Per-project Code Symbol Index backend (blueprint
 * docs/code-symbol-index-mcp-blueprint.md §4): disposable SQLite WAL database
 * at `<NOODLECUP_HOME>/indexes/<safeProjectId>.db` — completely isolated from
 * `noodlecup.db` (zero write contention, instant delete/rebuild, zero main-DB
 * migration changes).
 *
 * All SQL lives here (zero SQL outside `packages/db/`). Schema versioning via
 * `code_index_meta` wipes and rebuilds the disposable index on incompatible
 * upgrades instead of failing. FTS5 (unicode61) provides BM25 identifier
 * search; the optional trigram table covers short-substring queries. Search
 * provenance is honest: exact > fts(bm25) > trigram, with real distinct-match
 * counts and an explicit truncated flag.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SqliteDb } from "./client.js";
import {
  CODE_INDEX_SCHEMA_VERSION,
  splitIdentifierTokens,
  type CodeEdgeKind,
  type CodeEdgeRecord,
  type CodeIndexBackend,
  type CodeIndexFileUpsert,
  type CodeRepoMapRow,
  type CodeSymbolKind,
  type CodeSymbolRecord,
} from "@noodlecup/domain";

export const CODE_INDEX_META_SCHEMA_VERSION_KEY = "schema_version";
export const CODE_INDEX_META_LAST_ERROR_KEY = "last_error";
export const CODE_INDEX_META_SKIPPED_COUNT_KEY = "skipped_count";
/** Union candidate cap before ranking — beyond this the result is honestly flagged truncated. */
export const CODE_INDEX_SEARCH_CANDIDATE_CAP = 2000;

const CODE_INDEX_DDL = `
CREATE TABLE IF NOT EXISTS code_index_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS code_files (
  path TEXT PRIMARY KEY,
  language TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  indexed_at INTEGER NOT NULL,
  parse_error TEXT
);
CREATE TABLE IF NOT EXISTS code_symbols (
  id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL REFERENCES code_files(path) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_tokens TEXT NOT NULL,
  qualified_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  exported INTEGER NOT NULL DEFAULT 0,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  byte_start INTEGER NOT NULL,
  byte_end INTEGER NOT NULL,
  signature TEXT NOT NULL,
  doc_summary TEXT,
  parent_id TEXT,
  source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_code_symbols_name ON code_symbols(name);
CREATE INDEX IF NOT EXISTS idx_code_symbols_kind_exp ON code_symbols(kind, exported);
CREATE INDEX IF NOT EXISTS idx_code_symbols_file ON code_symbols(file_path);
CREATE TABLE IF NOT EXISTS code_edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_id TEXT NOT NULL REFERENCES code_symbols(id) ON DELETE CASCADE,
  to_name TEXT NOT NULL,
  to_symbol_id TEXT,
  kind TEXT NOT NULL,
  confidence TEXT NOT NULL,
  file_path TEXT NOT NULL REFERENCES code_files(path) ON DELETE CASCADE,
  line INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_code_edges_from ON code_edges(from_id);
CREATE INDEX IF NOT EXISTS idx_code_edges_to_name ON code_edges(to_name);
CREATE INDEX IF NOT EXISTS idx_code_edges_to_id ON code_edges(to_symbol_id);
CREATE INDEX IF NOT EXISTS idx_code_edges_file ON code_edges(file_path);
CREATE VIRTUAL TABLE IF NOT EXISTS code_symbols_fts USING fts5(
  symbol_id UNINDEXED, name, name_tokens, qualified_name, signature, doc_summary, file_path,
  tokenize='unicode61'
);
CREATE VIRTUAL TABLE IF NOT EXISTS code_symbols_trigram USING fts5(
  symbol_id UNINDEXED, name, qualified_name, file_path,
  tokenize='trigram'
);
`;

const CODE_INDEX_TABLES = [
  "code_symbols_fts",
  "code_symbols_trigram",
  "code_edges",
  "code_symbols",
  "code_files",
  "code_index_meta",
] as const;

export interface OpenCodeIndexDbOptions {
  /** Disable the optional trigram substring table (default: enabled). */
  trigramEnabled?: boolean;
}

export interface CodeIndexFileMeta {
  path: string;
  language: string;
  sizeBytes: number;
  mtimeMs: number;
  contentHash: string;
  indexedAt: number;
}

/** LIKE pattern escape for path prefixes (% _ \ are literal). */
export function likeEscapePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Build a safe FTS5 MATCH query (quoted prefix ORs) from raw user text. */
export function buildFtsMatchQuery(query: string): string {
  const tokens = splitIdentifierTokens(query)
    .split(" ")
    .filter((t) => t.length > 0 && /^[\p{L}\p{N}_]+$/u.test(t))
    .map((t) => `"${t}"*`);
  return tokens.join(" OR ");
}

/** Raw query quoted for trigram MATCH (requires ≥ 3 chars to match anything). */
export function buildTrigramMatchQuery(query: string): string | null {
  const trimmed = query.trim();
  if ([...trimmed].length < 3) return null;
  return `"${trimmed.replace(/"/g, '""')}"`;
}

function escapeLikeLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

/**
 * Synchronous per-project index repository implementing the backend-agnostic
 * `CodeIndexBackend` contract. All writes go through batched transactions;
 * FTS tables are synced explicitly inside the same transaction.
 */
export class CodeIndexRepository implements CodeIndexBackend {
  readonly backendId = "sqlite-fts5" as const;
  readonly db: SqliteDb;
  private readonly trigramEnabled: boolean;

  constructor(db: SqliteDb, opts: OpenCodeIndexDbOptions = {}) {
    this.db = db;
    this.trigramEnabled = opts.trigramEnabled !== false;
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 5000;");
    this.ensureSchema();
  }

  // -- schema lifecycle -----------------------------------------------------

  private ensureSchema(): void {
    this.db.exec(CODE_INDEX_DDL);
    const stored = this.getMeta(CODE_INDEX_META_SCHEMA_VERSION_KEY);
    if (stored !== null && stored !== CODE_INDEX_SCHEMA_VERSION) {
      // Incompatible schema upgrade: the index is disposable — wipe and rebuild.
      this.reset();
      return;
    }
    this.setMeta(CODE_INDEX_META_SCHEMA_VERSION_KEY, CODE_INDEX_SCHEMA_VERSION);
  }

  reset(): void {
    for (const table of CODE_INDEX_TABLES) {
      this.db.exec(`DROP TABLE IF EXISTS ${table};`);
    }
    this.db.exec(CODE_INDEX_DDL);
    this.setMeta(CODE_INDEX_META_SCHEMA_VERSION_KEY, CODE_INDEX_SCHEMA_VERSION);
  }

  // -- meta -----------------------------------------------------------------

  setMeta(key: string, value: string): void {
    this.db
      .prepare(`INSERT INTO code_index_meta (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(key, value);
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare(`SELECT value FROM code_index_meta WHERE key = ?`).get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  // -- writes ---------------------------------------------------------------

  /** Insert/replace one file batch inside a single transaction (50 files/tx by default upstream). */
  upsertFiles(files: readonly CodeIndexFileUpsert[]): void {
    if (files.length === 0) return;
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const delFile = this.db.prepare(`DELETE FROM code_files WHERE path = ?`);
      const delFts = this.db.prepare(`DELETE FROM code_symbols_fts WHERE file_path = ?`);
      const delTrigram = this.db.prepare(`DELETE FROM code_symbols_trigram WHERE file_path = ?`);
      const clearStaleRefs = this.db.prepare(
        `UPDATE code_edges SET to_symbol_id = NULL
         WHERE to_symbol_id IN (SELECT id FROM code_symbols WHERE file_path = ?)`,
      );
      const insFile = this.db.prepare(
        `INSERT INTO code_files (path, language, size_bytes, mtime_ms, content_hash, indexed_at, parse_error)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insSymbol = this.db.prepare(
        `INSERT INTO code_symbols (id, file_path, name, name_tokens, qualified_name, kind, exported,
                                   start_line, end_line, byte_start, byte_end, signature, doc_summary, parent_id, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insFts = this.db.prepare(
        `INSERT INTO code_symbols_fts (symbol_id, name, name_tokens, qualified_name, signature, doc_summary, file_path)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insTrigram = this.db.prepare(
        `INSERT INTO code_symbols_trigram (symbol_id, name, qualified_name, file_path)
         VALUES (?, ?, ?, ?)`,
      );
      const insEdge = this.db.prepare(
        `INSERT INTO code_edges (from_id, to_name, to_symbol_id, kind, confidence, file_path, line)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );

      // Pass 1: upsert files, symbols, and FTS rows so cross-file edges in the
      // same batch resolve regardless of alphabetical file order.
      const pendingEdges: Array<{ file: CodeIndexFileUpsert; sameFile: Map<string, string> }> = [];
      for (const file of files) {
        // Clear dangling refs to this file's previous symbols before cascade delete.
        clearStaleRefs.run(file.path);
        delFts.run(file.path);
        if (this.trigramEnabled) delTrigram.run(file.path);
        delFile.run(file.path);
        insFile.run(file.path, file.language, file.sizeBytes, file.mtimeMs, file.contentHash, now, file.parseError);
        const sameFile = new Map<string, string>();
        for (const s of file.symbols) {
          sameFile.set(s.qualifiedName, s.id);
          if (!sameFile.has(s.name)) sameFile.set(s.name, s.id);
        }
        for (const s of file.symbols) {
          insSymbol.run(
            s.id,
            file.path,
            s.name,
            splitIdentifierTokens(s.name),
            s.qualifiedName,
            s.kind,
            s.exported ? 1 : 0,
            s.startLine,
            s.endLine,
            s.byteStart,
            s.byteEnd,
            s.signature,
            s.docSummary,
            s.parentId,
            s.source,
          );
          insFts.run(s.id, s.name, splitIdentifierTokens(s.name), s.qualifiedName, s.signature, s.docSummary ?? "", file.path);
          if (this.trigramEnabled) {
            insTrigram.run(s.id, s.name, s.qualifiedName, file.path);
          }
        }
        if (file.edges.length > 0) pendingEdges.push({ file, sameFile });
      }
      // Pass 2: insert edges now that every symbol in the batch is visible.
      for (const { file, sameFile } of pendingEdges) {
        for (const e of file.edges) {
          insEdge.run(
            e.fromId,
            e.toName,
            e.toSymbolId ?? this.resolveTarget(e.toName, file.path, sameFile),
            e.kind,
            e.confidence,
            file.path,
            e.line,
          );
        }
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      try { this.db.exec("ROLLBACK;"); } catch { /* no active transaction */ }
      throw err;
    }
  }

  /** Best-effort edge target resolution: same-file (qualified, then bare), else unique global name. */
  private resolveTarget(toName: string, filePath: string, sameFile: Map<string, string>): string | null {
    const local = sameFile.get(toName);
    if (local) return local;
    const rows = this.db
      .prepare(`SELECT id FROM code_symbols WHERE name = ? LIMIT 2`)
      .all(toName) as Array<{ id: string }>;
    if (rows.length === 1) return rows[0]!.id;
    // Ambiguous or missing: also try a unique same-file qualified suffix match.
    const suffix = this.db
      .prepare(
        `SELECT id FROM code_symbols WHERE file_path = ? AND qualified_name LIKE '%' || ? ESCAPE '\\' LIMIT 2`,
      )
      .all(filePath, escapeLikeLiteral(toName)) as Array<{ id: string }>;
    if (suffix.length === 1) return suffix[0]!.id;
    return null;
  }

  /** Update staleness bookkeeping when mtime/size changed but the content hash did not. */
  touchFile(path: string, mtimeMs: number, sizeBytes: number): void {
    this.db.prepare(`UPDATE code_files SET mtime_ms = ?, size_bytes = ? WHERE path = ?`).run(mtimeMs, sizeBytes, path);
  }

  /** Delete removed files (cascades symbols/edges; FTS rows are synced explicitly). */
  deleteFiles(paths: readonly string[]): void {
    if (paths.length === 0) return;
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const delFile = this.db.prepare(`DELETE FROM code_files WHERE path = ?`);
      const delFts = this.db.prepare(`DELETE FROM code_symbols_fts WHERE file_path = ?`);
      const delTrigram = this.db.prepare(`DELETE FROM code_symbols_trigram WHERE file_path = ?`);
      const clearStaleRefs = this.db.prepare(
        `UPDATE code_edges SET to_symbol_id = NULL
         WHERE to_symbol_id IN (SELECT id FROM code_symbols WHERE file_path = ?)`,
      );
      for (const path of paths) {
        clearStaleRefs.run(path);
        delFts.run(path);
        if (this.trigramEnabled) delTrigram.run(path);
        delFile.run(path);
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      try { this.db.exec("ROLLBACK;"); } catch { /* no active transaction */ }
      throw err;
    }
  }

  getFileMeta(path: string): CodeIndexFileMeta | null {
    const row = this.db
      .prepare(`SELECT path, language, size_bytes, mtime_ms, content_hash, indexed_at FROM code_files WHERE path = ?`)
      .get(path) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      path: String(row.path),
      language: String(row.language),
      sizeBytes: Number(row.size_bytes),
      mtimeMs: Number(row.mtime_ms),
      contentHash: String(row.content_hash),
      indexedAt: Number(row.indexed_at),
    };
  }

  listFiles(): CodeIndexFileMeta[] {
    const rows = this.db
      .prepare(`SELECT path, language, size_bytes, mtime_ms, content_hash, indexed_at FROM code_files`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      path: String(r.path),
      language: String(r.language),
      sizeBytes: Number(r.size_bytes),
      mtimeMs: Number(r.mtime_ms),
      contentHash: String(r.content_hash),
      indexedAt: Number(r.indexed_at),
    }));
  }

  // -- search ---------------------------------------------------------------

  searchSymbols(opts: {
    query: string;
    kind?: CodeSymbolKind;
    language?: string;
    pathPrefix?: string;
    exportedOnly?: boolean;
    limit: number;
    trigramEnabled: boolean;
  }): { matches: CodeSymbolRecord[]; totalMatches: number; truncated: boolean } {
    const limit = Math.max(1, Math.min(50, Math.floor(opts.limit)));
    const filters = this.filterSql(opts);
    const ids = new Map<string, number>();

    // 1) Exact identifier match (strongest signal).
    for (const row of this.db
      .prepare(
        `SELECT s.id FROM code_symbols s ${filters.joins} WHERE s.name = ?${filters.sql}`,
      )
      .all(opts.query, ...filters.params) as Array<{ id: string }>) {
      ids.set(row.id, 1000);
    }

    // 2) FTS5 BM25 over identifier tokens / qualified name / signature / doc.
    const ftsQuery = buildFtsMatchQuery(opts.query);
    if (ftsQuery) {
      const rows = this.db
        .prepare(
          `SELECT s.id, bm25(code_symbols_fts) AS score FROM code_symbols_fts f
           JOIN code_symbols s ON s.id = f.symbol_id ${filters.joins}
           WHERE code_symbols_fts MATCH ?${filters.sql}
           ORDER BY score LIMIT ?`,
        )
        .all(ftsQuery, ...filters.params, CODE_INDEX_SEARCH_CANDIDATE_CAP) as Array<{ id: string; score: number }>;
      rows.forEach((r, i) => {
        if (!ids.has(r.id)) ids.set(r.id, 500 - i);
      });
    }

    // 3) Trigram substring fallback (≥ 3 chars, optional table).
    if (opts.trigramEnabled && this.trigramEnabled) {
      const trigramQuery = buildTrigramMatchQuery(opts.query);
      if (trigramQuery) {
        const rows = this.db
          .prepare(
            `SELECT s.id FROM code_symbols_trigram t
             JOIN code_symbols s ON s.id = t.symbol_id ${filters.joins}
             WHERE code_symbols_trigram MATCH ?${filters.sql}
             LIMIT ?`,
          )
          .all(trigramQuery, ...filters.params, CODE_INDEX_SEARCH_CANDIDATE_CAP) as Array<{ id: string }>;
        for (const r of rows) {
          if (!ids.has(r.id)) ids.set(r.id, 10);
        }
      }
    }

    const ranked = [...ids.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit);
    const matches = this.getSymbolsByIds(ranked.map(([id]) => id));
    // Preserve rank order.
    const byId = new Map(matches.map((m) => [m.id, m]));
    const ordered = ranked.map(([id]) => byId.get(id)).filter((m): m is CodeSymbolRecord => m !== undefined);
    return {
      matches: ordered,
      totalMatches: ids.size,
      truncated: ids.size > ranked.length || ids.size >= CODE_INDEX_SEARCH_CANDIDATE_CAP,
    };
  }

  private filterSql(opts: { kind?: CodeSymbolKind; language?: string; pathPrefix?: string; exportedOnly?: boolean }): {
    joins: string;
    sql: string;
    params: SQLInputValue[];
  } {
    let sql = "";
    const params: SQLInputValue[] = [];
    if (opts.kind) {
      sql += ` AND s.kind = ?`;
      params.push(opts.kind);
    }
    if (opts.language) {
      sql += ` AND s.file_path IN (SELECT path FROM code_files WHERE language = ?)`;
      params.push(opts.language);
    }
    if (opts.pathPrefix) {
      sql += ` AND s.file_path LIKE ? ESCAPE '\\'`;
      params.push(`${likeEscapePrefix(opts.pathPrefix)}%`);
    }
    if (opts.exportedOnly) {
      sql += ` AND s.exported = 1`;
    }
    return { joins: "", sql, params };
  }

  private getSymbolsByIds(ids: readonly string[]): CodeSymbolRecord[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT * FROM code_symbols WHERE id IN (${placeholders})`)
      .all(...ids) as Array<Record<string, unknown>>;
    return rows.map(mapSymbolRow);
  }

  getSymbol(id: string): CodeSymbolRecord | null {
    const row = this.db.prepare(`SELECT * FROM code_symbols WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapSymbolRow(row) : null;
  }

  getSymbolByName(name: string, filePath?: string): CodeSymbolRecord | null {
    if (filePath) {
      const row = this.db
        .prepare(`SELECT * FROM code_symbols WHERE file_path = ? AND (name = ? OR qualified_name = ?) LIMIT 1`)
        .get(filePath, name, name) as Record<string, unknown> | undefined;
      if (row) return mapSymbolRow(row);
    }
    // Unique global name wins; ambiguity returns null (honest, caller disambiguates).
    const rows = this.db
      .prepare(`SELECT * FROM code_symbols WHERE name = ? OR qualified_name = ? LIMIT 2`)
      .all(name, name) as Array<Record<string, unknown>>;
    return rows.length === 1 ? mapSymbolRow(rows[0]!) : null;
  }

  // -- edges ----------------------------------------------------------------

  edgesFrom(symbolIds: readonly string[]): CodeEdgeRecord[] {
    if (symbolIds.length === 0) return [];
    const placeholders = symbolIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT * FROM code_edges WHERE from_id IN (${placeholders})`)
      .all(...symbolIds) as Array<Record<string, unknown>>;
    return rows.map(mapEdgeRow);
  }

  edgesTo(symbolIds: readonly string[], names: readonly string[] = []): CodeEdgeRecord[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (symbolIds.length > 0) {
      clauses.push(`to_symbol_id IN (${symbolIds.map(() => "?").join(", ")})`);
      params.push(...symbolIds);
    }
    if (names.length > 0) {
      clauses.push(`to_name IN (${names.map(() => "?").join(", ")})`);
      params.push(...names);
    }
    if (clauses.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT * FROM code_edges WHERE ${clauses.join(" OR ")}`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(mapEdgeRow);
  }

  // -- repo map -------------------------------------------------------------

  repoMapRows(opts: { pathPrefix?: string; limit: number }): CodeRepoMapRow[] {
    const limit = Math.max(1, Math.floor(opts.limit));
    const where = opts.pathPrefix
      ? `WHERE s.file_path LIKE ? ESCAPE '\\'`
      : "";
    const params = opts.pathPrefix ? [`${likeEscapePrefix(opts.pathPrefix)}%`] : [];
    const rows = this.db
      .prepare(
        `SELECT s.id, s.file_path, s.name, s.kind, s.exported, s.start_line, s.end_line,
                s.signature, s.doc_summary, s.source,
                (SELECT COUNT(*) FROM code_edges e WHERE e.to_symbol_id = s.id) AS in_degree
         FROM code_symbols s ${where}
         ORDER BY in_degree DESC, s.exported DESC, (s.doc_summary IS NOT NULL) DESC, s.name ASC
         LIMIT ?`,
      )
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      filePath: String(r.file_path),
      id: String(r.id),
      name: String(r.name),
      kind: String(r.kind) as CodeSymbolKind,
      exported: Number(r.exported) === 1,
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      signature: String(r.signature),
      docSummary: r.doc_summary === null || r.doc_summary === undefined ? null : String(r.doc_summary),
      source: String(r.source) as CodeRepoMapRow["source"],
      inDegree: Number(r.in_degree),
    }));
  }

  // -- stats ----------------------------------------------------------------

  getStats(): {
    filesIndexed: number;
    symbolsCount: number;
    edgesCount: number;
    languages: string[];
    lastIndexedAt: number | null;
    lastError: string | null;
    skippedCount: number;
  } {
    const count = (table: "code_files" | "code_symbols" | "code_edges"): number => {
      const row = this.db.prepare(`SELECT COUNT(*) AS v FROM ${table}`).get() as { v: number } | undefined;
      return row ? Number(row.v) : 0;
    };
    const filesIndexed = count("code_files");
    const symbolsCount = count("code_symbols");
    const edgesCount = count("code_edges");
    const lastRow = this.db.prepare(`SELECT MAX(indexed_at) AS v FROM code_files`).get() as { v: number | null } | undefined;
    const lastIndexedAt = lastRow?.v === null || lastRow?.v === undefined ? null : Number(lastRow.v);
    const languages = (
      this.db.prepare(`SELECT DISTINCT language FROM code_files ORDER BY language`).all() as Array<{
        language: string;
      }>
    ).map((r) => r.language);
    const lastErrorRaw = this.getMeta(CODE_INDEX_META_LAST_ERROR_KEY);
    const skippedRaw = this.getMeta(CODE_INDEX_META_SKIPPED_COUNT_KEY);
    return {
      filesIndexed,
      symbolsCount,
      edgesCount,
      languages,
      lastIndexedAt: lastIndexedAt === null ? null : Number(lastIndexedAt),
      lastError: lastErrorRaw,
      skippedCount: skippedRaw === null ? 0 : Number(skippedRaw) || 0,
    };
  }

  close(): void {
    this.db.close();
  }
}

function mapSymbolRow(r: Record<string, unknown>): CodeSymbolRecord {
  return {
    id: String(r.id),
    filePath: String(r.file_path),
    name: String(r.name),
    nameTokens: String(r.name_tokens),
    qualifiedName: String(r.qualified_name),
    kind: String(r.kind) as CodeSymbolKind,
    exported: Number(r.exported) === 1,
    startLine: Number(r.start_line),
    endLine: Number(r.end_line),
    byteStart: Number(r.byte_start),
    byteEnd: Number(r.byte_end),
    signature: String(r.signature),
    docSummary: r.doc_summary === null || r.doc_summary === undefined ? null : String(r.doc_summary),
    parentId: r.parent_id === null || r.parent_id === undefined ? null : String(r.parent_id),
    source: String(r.source) as CodeSymbolRecord["source"],
  };
}

function mapEdgeRow(r: Record<string, unknown>): CodeEdgeRecord {
  return {
    id: Number(r.id),
    fromId: String(r.from_id),
    toName: String(r.to_name),
    toSymbolId: r.to_symbol_id === null || r.to_symbol_id === undefined ? null : String(r.to_symbol_id),
    kind: String(r.kind) as CodeEdgeKind,
    confidence: String(r.confidence) as CodeEdgeRecord["confidence"],
    filePath: String(r.file_path),
    line: Number(r.line),
  };
}

/** Open (creating parent dirs) the per-project index database at `dbPath`. */
export function openCodeIndexDb(dbPath: string, opts: OpenCodeIndexDbOptions = {}): CodeIndexRepository {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    return new CodeIndexRepository(db, opts);
  } catch (err) {
    try { db.close(); } catch { /* noop */ }
    throw err;
  }
}
