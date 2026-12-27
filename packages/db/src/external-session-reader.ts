import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/**
 * Read-only scanner for external harness SQLite stores (Old Session
 * Importer, docs/session-import-blueprint.md §1.2).
 *
 * HARD INVARIANTS:
 * - Every connection opens with `{ readOnly: true }` — no writes, no WAL
 *   mutation, no schema changes, ever.
 * - Only the `session_v2` / `session_message` / `session_part` tables are
 *   queried. Credential-shaped tables (`account`, `credential`, `kv`,
 *   `env_secret`, …) are never opened or referenced.
 * - Schema differences degrade to honest empty results (or an `error`
 *   string), never a crash.
 *
 * ALL SQLite access for this feature lives here (AGENTS.md Rule 2).
 */

/** Normalized session metadata shared by every import source. */
export interface ExternalSessionMeta {
  source: "opencode";
  id: string;
  title: string | null;
  /** Working directory recorded by OpenCode (honest; null when absent). */
  directory: string | null;
  model: string | null;
  costUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Epoch milliseconds; null when the source lacks a real value. */
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number;
}

/** One normalized conversation turn read from an external store. */
export interface ImportedTurn {
  role: "user" | "assistant";
  text: string;
  /** Epoch ms from the source; null when absent (never fabricated). */
  createdAt: number | null;
  model: string | null;
  /** Real per-message usage; every missing field stays null. */
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  /** Tool parts attached to this message (name + state summary only). */
  tools: Array<{ id: string; name: string }>;
}

interface OpenCodeScanOptions {
  limit?: number;
}

function openReadOnly(dbPath: string): DatabaseSync {
  // readOnly guarantees SQLite never writes to (or WAL-checkpoints) the file.
  return new DatabaseSync(dbPath, { readOnly: true });
}

function tableNames(db: DatabaseSync): Set<string> {
  const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function hasAllColumns(db: DatabaseSync, table: string, columns: readonly string[]): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  const present = new Set(rows.map((r) => r.name));
  return columns.every((c) => present.has(c));
}

function safeJson(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Scan OpenCode `session_v2` rows (newest first). Returns `[]` when the file
 * is missing or the schema differs from the verified layout.
 */
export function scanOpencodeSessions(dbPath: string, opts: OpenCodeScanOptions = {}): ExternalSessionMeta[] {
  if (!dbPath || !existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("session_v2") || !tables.has("session_message")) return [];
    if (!hasAllColumns(db, "session_v2", ["id", "title", "time_created", "time_updated"])) return [];
    const limit = Math.max(1, Math.min(opts.limit ?? 200, 2000));
    const countCols = hasAllColumns(db, "session_v2", ["tokens_input", "tokens_output", "cost", "model", "directory"])
      ? `, directory, model, cost, tokens_input, tokens_output`
      : ``;
    const rows = db
      .prepare(
        `SELECT id, title, time_created, time_updated${countCols} FROM session_v2 ORDER BY time_updated DESC LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    let msgCounts: Map<string, number> = new Map();
    if (tables.has("session_message") && hasAllColumns(db, "session_message", ["session_id"])) {
      msgCounts = new Map(
        (db.prepare(`SELECT session_id, COUNT(*) AS c FROM session_message GROUP BY session_id`).all() as Array<{
          session_id: string;
          c: number;
        }>).map((r) => [r.session_id, Number(r.c)]),
      );
    }
    return rows.map((r) => ({
      source: "opencode" as const,
      id: String(r.id),
      title: typeof r.title === "string" && r.title.trim() ? r.title : null,
      directory: typeof r.directory === "string" && r.directory ? r.directory : null,
      model: typeof r.model === "string" && r.model ? r.model : null,
      costUsd: numOrNull(r.cost),
      inputTokens: numOrNull(r.tokens_input),
      outputTokens: numOrNull(r.tokens_output),
      createdAt: numOrNull(r.time_created),
      updatedAt: numOrNull(r.time_updated),
      messageCount: msgCounts.get(String(r.id)) ?? 0,
    }));
  } catch {
    // Honest degradation: unreadable/foreign schema → no sessions.
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

export interface SyntheticOpencodeFixtureOptions {
  sessionId?: string;
  title?: string | null;
  directory?: string;
  model?: string | null;
  userText?: string;
  createdAt?: number;
  updatedAt?: number;
}

/**
 * Write a synthetic OpenCode-shaped SQLite database for unit tests ONLY
 * (fixtures live here so raw SQL never leaves `packages/db`). The result is
 * read back exclusively through the read-only reader APIs above.
 */
export function writeSyntheticOpencodeDb(dbPath: string, opts: SyntheticOpencodeFixtureOptions = {}): void {
  const sessionId = opts.sessionId ?? "ses_synth";
  const createdAt = opts.createdAt ?? 5000;
  const updatedAt = opts.updatedAt ?? 6000;
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, directory text NOT NULL, title text, model text, cost real DEFAULT 0 NOT NULL, tokens_input integer DEFAULT 0 NOT NULL, tokens_output integer DEFAULT 0 NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL);
      CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
      CREATE TABLE session_part (message_id text NOT NULL, ordinal integer NOT NULL, session_id text NOT NULL, type text NOT NULL, data text NOT NULL, PRIMARY KEY (message_id, ordinal));
    `);
    db.prepare(`INSERT INTO session_v2 (id, project_id, directory, title, model, cost, tokens_input, tokens_output, time_created, time_updated) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(sessionId, "p1", opts.directory ?? "/tmp/synth", opts.title ?? "Synthetic session", opts.model ?? null, 0, 0, 0, createdAt, updatedAt);
    db.prepare(`INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?,?,?,?,?,?,?)`)
      .run(`msg_${sessionId}_1`, sessionId, "user", 1, createdAt, createdAt, JSON.stringify({ time: { created: createdAt }, text: opts.userText ?? "hello", files: [], agents: [] }));
  } finally {
    db.close();
  }
}

/**
 * Read one OpenCode session's user/assistant turns (chronological). Text is
 * assembled from `session_part` rows when present, falling back to the
 * message `data.text` for user messages. Returns `[]` for unknown sessions,
 * a missing DB, or a mismatched schema.
 */
export function readOpencodeSessionMessages(dbPath: string, sessionId: string): ImportedTurn[] {
  if (!dbPath || !sessionId || !existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("session_v2") || !tables.has("session_message") || !tables.has("session_part")) return [];
    if (!hasAllColumns(db, "session_message", ["id", "session_id", "type", "seq", "time_created", "data"])) return [];
    const session = db.prepare(`SELECT model FROM session_v2 WHERE id=?`).get(sessionId) as
      | { model?: unknown }
      | undefined;
    const sessionModel = session && typeof session.model === "string" && session.model ? session.model : null;
    const messages = db
      .prepare(
        `SELECT id, type, time_created, data FROM session_message WHERE session_id=? AND type IN ('user','assistant') ORDER BY seq ASC`,
      )
      .all(sessionId) as Array<{ id: string; type: string; time_created: unknown; data: string }>;
    const partsByMessage = new Map<string, Array<{ type: string; data: string; ordinal: number }>>();
    if (hasAllColumns(db, "session_part", ["message_id", "ordinal", "type", "data"])) {
      const parts = db
        .prepare(`SELECT message_id, ordinal, type, data FROM session_part WHERE session_id=? ORDER BY message_id, ordinal ASC`)
        .all(sessionId) as Array<{ message_id: string; ordinal: number; type: string; data: string }>;
      for (const p of parts) {
        const list = partsByMessage.get(p.message_id) ?? [];
        list.push(p);
        partsByMessage.set(p.message_id, list);
      }
    }
    const turns: ImportedTurn[] = [];
    for (const m of messages) {
      const data = safeJson(m.data);
      const time = (data.time ?? {}) as Record<string, unknown>;
      const createdAt = numOrNull(time.created) ?? numOrNull(m.time_created);
      if (m.type === "user") {
        const text = typeof data.text === "string" ? data.text : "";
        if (text.trim().length > 0) {
          turns.push({ role: "user", text, createdAt, model: null, inputTokens: null, outputTokens: null, costUsd: null, tools: [] });
        }
        continue;
      }
      // Assistant: prefer ordered text parts; fall back to nothing when empty.
      const parts = partsByMessage.get(m.id) ?? [];
      const textParts: string[] = [];
      const tools: Array<{ id: string; name: string }> = [];
      for (const p of parts) {
        const pd = safeJson(p.data);
        if (p.type === "text" && typeof pd.text === "string") textParts.push(pd.text);
        if (p.type === "tool") {
          const id = typeof pd.id === "string" ? pd.id : "";
          const name = typeof pd.name === "string" ? pd.name : "tool";
          if (id) tools.push({ id, name });
        }
      }
      const modelData = data.model as Record<string, unknown> | undefined;
      const model =
        modelData && typeof modelData.id === "string" && modelData.id
          ? modelData.id
          : sessionModel;
      const tokens = (data.tokens ?? {}) as Record<string, unknown>;
      const cost = numOrNull(data.cost);
      turns.push({
        role: "assistant",
        text: textParts.join(""),
        createdAt,
        model,
        inputTokens: numOrNull(tokens.input),
        outputTokens: numOrNull(tokens.output),
        costUsd: cost !== null && cost > 0 ? cost : null,
        tools,
      });
    }
    return turns;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}
