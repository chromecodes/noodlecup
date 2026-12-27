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
  /** Session-level reasoning/cache totals (null when columns absent/unreported). */
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /** Epoch milliseconds; null when the source lacks a real value. */
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number;
}

/** Ordered `session_part` row attached to an OpenCode message (JSON capped field-by-field). */
export interface ExternalOpencodePart {
  ordinal: number;
  type: string;
  data: string;
}

/** One OpenCode `session_message` row of any type with ordered parts (transcript view). */
export interface ExternalOpencodeMessage {
  id: string;
  type: string;
  seq: number;
  timeCreated: number | null;
  data: string;
  parts: ExternalOpencodePart[];
}

export interface ExternalOpencodeTranscript {
  sessionModel: string | null;
  messages: ExternalOpencodeMessage[];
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
  /** Real per-message reasoning/cache tokens; null when unreported. */
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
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
    // Reasoning/cache columns exist only in newer OpenCode schemas — read
    // them when present, otherwise the fields honestly stay null.
    const tokenDetailCols = hasAllColumns(db, "session_v2", ["tokens_reasoning", "tokens_cache_read", "tokens_cache_write"])
      ? `, tokens_reasoning, tokens_cache_read, tokens_cache_write`
      : ``;
    const rows = db
      .prepare(
        `SELECT id, title, time_created, time_updated${countCols}${tokenDetailCols} FROM session_v2 ORDER BY time_updated DESC LIMIT ?`,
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
      reasoningTokens: numOrNull(r.tokens_reasoning),
      cacheReadTokens: numOrNull(r.tokens_cache_read),
      cacheWriteTokens: numOrNull(r.tokens_cache_write),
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

export interface SyntheticOpencodeTranscriptPart {
  ordinal?: number;
  type: string;
  data: Record<string, unknown> | string;
}

export interface SyntheticOpencodeTranscriptMessage {
  id: string;
  type: string;
  seq?: number;
  timeCreated?: number;
  timeUpdated?: number;
  data: Record<string, unknown> | string;
  parts?: SyntheticOpencodeTranscriptPart[];
}

export interface SyntheticOpencodeFixtureOptions {
  sessionId?: string;
  title?: string | null;
  directory?: string;
  model?: string | null;
  userText?: string;
  createdAt?: number;
  updatedAt?: number;
  /** Session-level totals written to `session_v2` (0 when omitted). */
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /**
   * When provided, one assistant message with real per-message
   * `data.tokens` (including `reasoning` + `cache.read/write`) is inserted.
   */
  assistantTokens?: {
    input: number;
    output: number;
    reasoning?: number;
    cacheRead?: number;
    cacheWrite?: number;
    costUsd?: number;
  } | null;
  /**
   * When provided, these messages (and optional ordered parts) replace the
   * default user/assistant fixture rows. Covers every real OpenCode message
   * type and part shape for transcript/event-stream tests.
   */
  transcript?: SyntheticOpencodeTranscriptMessage[];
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
      CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, directory text NOT NULL, title text, model text, cost real DEFAULT 0 NOT NULL, tokens_input integer DEFAULT 0 NOT NULL, tokens_output integer DEFAULT 0 NOT NULL, tokens_reasoning integer DEFAULT 0 NOT NULL, tokens_cache_read integer DEFAULT 0 NOT NULL, tokens_cache_write integer DEFAULT 0 NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL);
      CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
      CREATE TABLE session_part (message_id text NOT NULL, ordinal integer NOT NULL, session_id text NOT NULL, type text NOT NULL, data text NOT NULL, PRIMARY KEY (message_id, ordinal));
    `);
    db.prepare(`INSERT INTO session_v2 (id, project_id, directory, title, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        sessionId, "p1", opts.directory ?? "/tmp/synth", opts.title ?? "Synthetic session", opts.model ?? null,
        opts.costUsd ?? 0, opts.inputTokens ?? 0, opts.outputTokens ?? 0,
        opts.reasoningTokens ?? 0, opts.cacheReadTokens ?? 0, opts.cacheWriteTokens ?? 0,
        createdAt, updatedAt,
      );
    const insMsg = db.prepare(`INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?,?,?,?,?,?,?)`);
    const insPart = db.prepare(`INSERT INTO session_part (message_id, ordinal, session_id, type, data) VALUES (?,?,?,?,?)`);
    if (opts.transcript && opts.transcript.length > 0) {
      opts.transcript.forEach((msg, index) => {
        const timeCreated = msg.timeCreated ?? createdAt;
        const timeUpdated = msg.timeUpdated ?? timeCreated;
        const seq = msg.seq ?? index + 1;
        insMsg.run(
          msg.id,
          sessionId,
          msg.type,
          seq,
          timeCreated,
          timeUpdated,
          typeof msg.data === "string" ? msg.data : JSON.stringify(msg.data),
        );
        (msg.parts ?? []).forEach((part, partIndex) => {
          insPart.run(
            msg.id,
            part.ordinal ?? partIndex,
            sessionId,
            part.type,
            typeof part.data === "string" ? part.data : JSON.stringify(part.data),
          );
        });
      });
    } else {
      insMsg.run(`msg_${sessionId}_1`, sessionId, "user", 1, createdAt, createdAt, JSON.stringify({ time: { created: createdAt }, text: opts.userText ?? "hello", files: [], agents: [] }));
      if (opts.assistantTokens) {
        const t = opts.assistantTokens;
        const at = opts.updatedAt ?? createdAt;
        insMsg.run(`msg_${sessionId}_2`, sessionId, "assistant", 2, at, at, JSON.stringify({
          time: { created: at, completed: at },
          cost: t.costUsd ?? 0,
          tokens: {
            input: t.input,
            output: t.output,
            reasoning: t.reasoning ?? 0,
            cache: { read: t.cacheRead ?? 0, write: t.cacheWrite ?? 0 },
          },
        }));
      }
    }
  } finally {
    db.close();
  }
}

/**
 * Read one OpenCode session's full transcript (every message type + ordered
 * parts, oversized JSON strings capped field-by-field). Strictly read-only.
 */
export function readOpencodeSessionTranscript(dbPath: string, sessionId: string): ExternalOpencodeTranscript {
  if (!dbPath || !sessionId || !existsSync(dbPath)) return { sessionModel: null, messages: [] };
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("session_v2") || !tables.has("session_message") || !tables.has("session_part")) {
      return { sessionModel: null, messages: [] };
    }
    if (!hasAllColumns(db, "session_message", ["id", "session_id", "type", "seq", "time_created", "data"])) {
      return { sessionModel: null, messages: [] };
    }
    const session = db.prepare(`SELECT model FROM session_v2 WHERE id=?`).get(sessionId) as
      | { model?: unknown }
      | undefined;
    const sessionModel = session && typeof session.model === "string" && session.model ? session.model : null;
    const rows = db
      .prepare(
        `SELECT id, type, seq, time_created, data FROM session_message WHERE session_id=? ORDER BY seq ASC, id ASC`,
      )
      .all(sessionId) as Array<{ id: string; type: string; seq: unknown; time_created: unknown; data: string }>;
    const partsByMessage = new Map<string, ExternalOpencodePart[]>();
    if (hasAllColumns(db, "session_part", ["message_id", "ordinal", "session_id", "type", "data"])) {
      const parts = db
        .prepare(
          `SELECT message_id, ordinal, type, data FROM session_part WHERE session_id=? ORDER BY message_id, ordinal ASC`,
        )
        .all(sessionId) as Array<{ message_id: string; ordinal: unknown; type: string; data: string }>;
      for (const p of parts) {
        const list = partsByMessage.get(p.message_id) ?? [];
        list.push({
          ordinal: Number(p.ordinal ?? 0),
          type: String(p.type ?? ""),
          data: compactExternalJson(typeof p.data === "string" ? p.data : "{}").text,
        });
        partsByMessage.set(p.message_id, list);
      }
    }
    return {
      sessionModel,
      messages: rows.map((m) => ({
        id: String(m.id),
        type: String(m.type ?? ""),
        seq: Number(m.seq ?? 0),
        timeCreated: numOrNull(m.time_created),
        data: compactExternalJson(typeof m.data === "string" ? m.data : "{}").text,
        parts: partsByMessage.get(String(m.id)) ?? [],
      })),
    };
  } catch {
    return { sessionModel: null, messages: [] };
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * Read one OpenCode session's user/assistant turns (chronological). Text is
 * assembled from `session_part` rows when present, falling back to the
 * message `data.text` for user messages. Returns `[]` for unknown sessions,
 * a missing DB, or a mismatched schema.
 */
export function readOpencodeSessionMessages(dbPath: string, sessionId: string): ImportedTurn[] {
  const transcript = readOpencodeSessionTranscript(dbPath, sessionId);
  if (transcript.messages.length === 0) return [];
  const turns: ImportedTurn[] = [];
  for (const m of transcript.messages) {
    if (m.type !== "user" && m.type !== "assistant") continue;
    const data = safeJson(m.data);
    const time = (data.time ?? {}) as Record<string, unknown>;
    const createdAt = numOrNull(time.created) ?? m.timeCreated;
    if (m.type === "user") {
      const text = typeof data.text === "string" ? data.text : "";
      if (text.trim().length > 0) {
        turns.push({ role: "user", text, createdAt, model: null, inputTokens: null, outputTokens: null, reasoningTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costUsd: null, tools: [] });
      }
      continue;
    }
    // Assistant: prefer ordered text parts; fall back to nothing when empty.
    const textParts: string[] = [];
    const tools: Array<{ id: string; name: string }> = [];
    for (const p of m.parts) {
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
        : transcript.sessionModel;
    const tokens = (data.tokens ?? {}) as Record<string, unknown>;
    const cache = (tokens.cache ?? {}) as Record<string, unknown>;
    const cost = numOrNull(data.cost);
    turns.push({
      role: "assistant",
      text: textParts.join(""),
      createdAt,
      model,
      inputTokens: numOrNull(tokens.input),
      outputTokens: numOrNull(tokens.output),
      reasoningTokens: numOrNull(tokens.reasoning),
      cacheReadTokens: numOrNull(cache.read),
      cacheWriteTokens: numOrNull(cache.write),
      costUsd: cost !== null && cost > 0 ? cost : null,
      tools,
    });
  }
  return turns;
}

// ============================================================================
// BB (`~/.bb/bb.db`) & T3 Code (`~/.t3/userdata/statev2.sqlite`) Read-Only Readers
// docs/bb-and-t3-fork-import-blueprint.md
//
// HARD INVARIANTS:
// - Opened strictly with `{ readOnly: true }`.
// - BB only queries: threads, events, projects, project_sources.
// - T3 only queries: orchestration_v2_projection_threads,
//   orchestration_v2_projection_messages, orchestration_v2_projection_subagents,
//   orchestration_v2_projection_turn_items, projection_projects.
// - Credential/auth tables are NEVER opened or referenced.
// - Cycle guard (`visited: Set<string>`) protects every parent→child traversal.
// ============================================================================

export interface ExternalChildRef {
  id: string;
  parentId: string;
  title: string | null;
  model: string | null;
  status: string | null;
  depth: number;
  createdAt: number | null;
  updatedAt: number | null;
}

export interface ExternalBbThreadMeta {
  source: "bb";
  id: string;
  title: string | null;
  projectId: string | null;
  cwd: string | null;
  model: string | null;
  providerId: string | null;
  parentThreadId: string | null;
  status: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number;
  subagentCount: number;
}

export interface ExternalBbEventRow {
  id: string;
  threadId: string;
  sequence: number;
  type: string;
  itemId: string | null;
  itemKind: string | null;
  data: string | null;
  createdAt: number | null;
  /** Full `retained_event_outputs` overrides keyed by `output_path` (uncapped). */
  retainedOutputs?: Record<string, string>;
}

export interface ExternalT3ThreadMeta {
  source: "t3";
  id: string;
  title: string | null;
  projectId: string | null;
  cwd: string | null;
  model: string | null;
  provider: string | null;
  parentThreadId: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  messageCount: number;
  subagentCount: number;
}

export interface ExternalT3MessageRow {
  id: string;
  threadId: string;
  role: string;
  payloadJson: string;
  createdAt: number | null;
}

export interface ExternalT3TurnItemRow {
  id: string;
  threadId: string;
  runId: string | null;
  ordinal: number;
  status: string | null;
  payloadJson: string;
  startedAt: number | null;
  completedAt: number | null;
  /** Real `type` column (or payload `type` fallback) when present. */
  itemType?: string | null;
}

/** Parse epoch ms or ISO-8601 string timestamps honestly (`null` when invalid). */
export function parseExternalTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const asNum = Number(value);
    if (Number.isFinite(asNum)) return asNum;
  }
  return null;
}

/** BFS descendant counter with cycle guard (`visited: Set<string>`). */
function collectDescendants(
  rootId: string,
  childrenByParent: ReadonlyMap<string, readonly string[]>,
): Array<{ id: string; parentId: string; depth: number }> {
  const visited = new Set<string>([rootId]);
  const result: Array<{ id: string; parentId: string; depth: number }> = [];
  const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const kids = childrenByParent.get(current.id);
    if (!kids) continue;
    for (const childId of kids) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      const depth = current.depth + 1;
      result.push({ id: childId, parentId: current.id, depth });
      queue.push({ id: childId, depth });
    }
  }
  return result;
}

function loadBbProjectCwds(db: DatabaseSync, tables: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  if (!tables.has("project_sources")) return out;
  if (!hasAllColumns(db, "project_sources", ["project_id", "path"])) return out;
  const orderCol = hasAllColumns(db, "project_sources", ["is_default"]) ? "ORDER BY is_default DESC" : "";
  const rows = db.prepare(`SELECT project_id, path FROM project_sources ${orderCol}`).all() as Array<{
    project_id: string;
    path: string | null;
  }>;
  for (const r of rows) {
    if (r.project_id && typeof r.path === "string" && r.path.trim() && !out.has(r.project_id)) {
      out.set(r.project_id, r.path.trim());
    }
  }
  return out;
}

function loadBbChildrenMap(db: DatabaseSync): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!hasAllColumns(db, "threads", ["id", "parent_thread_id"])) return out;
  const deletedFilter = hasAllColumns(db, "threads", ["deleted_at"]) ? "AND deleted_at IS NULL" : "";
  const rows = db
    .prepare(`SELECT id, parent_thread_id FROM threads WHERE parent_thread_id IS NOT NULL ${deletedFilter} ORDER BY created_at ASC, id ASC`)
    .all() as Array<{ id: string; parent_thread_id: string }>;
  for (const r of rows) {
    if (!r.parent_thread_id || !r.id) continue;
    const list = out.get(r.parent_thread_id) ?? [];
    list.push(r.id);
    out.set(r.parent_thread_id, list);
  }
  return out;
}

function loadBbMessageCounts(db: DatabaseSync, tables: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  if (!tables.has("events") || !hasAllColumns(db, "events", ["thread_id", "type", "item_kind"])) return out;
  const rows = db
    .prepare(
      `SELECT thread_id, COUNT(*) AS c FROM events
       WHERE type = 'client/turn/requested' OR (type = 'item/completed' AND item_kind = 'agentMessage')
       GROUP BY thread_id`,
    )
    .all() as Array<{ thread_id: string; c: number }>;
  for (const r of rows) {
    out.set(String(r.thread_id), Number(r.c));
  }
  return out;
}

/**
 * Scan root `bb` threads (newest first), computing real `cwd`, `messageCount`,
 * and recursive cycle-guarded `subagentCount` for each root.
 */
export function scanBbThreads(dbPath: string, opts: { limit?: number } = {}): ExternalBbThreadMeta[] {
  if (!dbPath || !existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("threads")) return [];
    if (!hasAllColumns(db, "threads", ["id", "title", "created_at", "updated_at"])) return [];
    const limit = Math.max(1, Math.min(opts.limit ?? 200, 2000));
    const hasParent = hasAllColumns(db, "threads", ["parent_thread_id"]);
    const hasDeleted = hasAllColumns(db, "threads", ["deleted_at"]);
    const hasProject = hasAllColumns(db, "threads", ["project_id"]);
    const hasModel = hasAllColumns(db, "threads", ["model_override", "provider_id"]);
    const hasStatus = hasAllColumns(db, "threads", ["status"]);
    const whereClauses: string[] = [];
    if (hasParent) whereClauses.push("parent_thread_id IS NULL");
    if (hasDeleted) whereClauses.push("deleted_at IS NULL");
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const extraCols = [
      hasProject ? "project_id" : "NULL AS project_id",
      hasModel ? "model_override, provider_id" : "NULL AS model_override, NULL AS provider_id",
      hasParent ? "parent_thread_id" : "NULL AS parent_thread_id",
      hasStatus ? "status" : "NULL AS status",
    ].join(", ");
    const rows = db
      .prepare(`SELECT id, title, ${extraCols}, created_at, updated_at FROM threads ${whereSql} ORDER BY updated_at DESC LIMIT ?`)
      .all(limit) as Array<Record<string, unknown>>;
    const cwds = loadBbProjectCwds(db, tables);
    const childrenMap = loadBbChildrenMap(db);
    const msgCounts = loadBbMessageCounts(db, tables);
    return rows.map((r) => {
      const id = String(r.id);
      const projectId = typeof r.project_id === "string" && r.project_id ? r.project_id : null;
      return {
        source: "bb" as const,
        id,
        title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : null,
        projectId,
        cwd: projectId ? (cwds.get(projectId) ?? null) : null,
        model: typeof r.model_override === "string" && r.model_override ? r.model_override : null,
        providerId: typeof r.provider_id === "string" && r.provider_id ? r.provider_id : null,
        parentThreadId: typeof r.parent_thread_id === "string" && r.parent_thread_id ? r.parent_thread_id : null,
        status: typeof r.status === "string" && r.status ? r.status : null,
        createdAt: parseExternalTimestampMs(r.created_at),
        updatedAt: parseExternalTimestampMs(r.updated_at),
        messageCount: msgCounts.get(id) ?? 0,
        subagentCount: collectDescendants(id, childrenMap).length,
      };
    });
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

/** Read metadata for a single `bb` thread (root or child). */
export function readBbThreadMeta(dbPath: string, threadId: string): ExternalBbThreadMeta | null {
  if (!dbPath || !threadId || !existsSync(dbPath)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("threads") || !hasAllColumns(db, "threads", ["id", "title", "created_at", "updated_at"])) return null;
    const hasParent = hasAllColumns(db, "threads", ["parent_thread_id"]);
    const hasProject = hasAllColumns(db, "threads", ["project_id"]);
    const hasModel = hasAllColumns(db, "threads", ["model_override", "provider_id"]);
    const hasStatus = hasAllColumns(db, "threads", ["status"]);
    const extraCols = [
      hasProject ? "project_id" : "NULL AS project_id",
      hasModel ? "model_override, provider_id" : "NULL AS model_override, NULL AS provider_id",
      hasParent ? "parent_thread_id" : "NULL AS parent_thread_id",
      hasStatus ? "status" : "NULL AS status",
    ].join(", ");
    const r = db
      .prepare(`SELECT id, title, ${extraCols}, created_at, updated_at FROM threads WHERE id = ? LIMIT 1`)
      .get(threadId) as Record<string, unknown> | undefined;
    if (!r) return null;
    const cwds = loadBbProjectCwds(db, tables);
    const childrenMap = loadBbChildrenMap(db);
    const msgCounts = loadBbMessageCounts(db, tables);
    const projectId = typeof r.project_id === "string" && r.project_id ? r.project_id : null;
    return {
      source: "bb",
      id: String(r.id),
      title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : null,
      projectId,
      cwd: projectId ? (cwds.get(projectId) ?? null) : null,
      model: typeof r.model_override === "string" && r.model_override ? r.model_override : null,
      providerId: typeof r.provider_id === "string" && r.provider_id ? r.provider_id : null,
      parentThreadId: typeof r.parent_thread_id === "string" && r.parent_thread_id ? r.parent_thread_id : null,
      status: typeof r.status === "string" && r.status ? r.status : null,
      createdAt: parseExternalTimestampMs(r.created_at),
      updatedAt: parseExternalTimestampMs(r.updated_at),
      messageCount: msgCounts.get(String(r.id)) ?? 0,
      subagentCount: collectDescendants(String(r.id), childrenMap).length,
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/** Recursively list all descendant subagent/child threads of a `bb` root thread (cycle-guarded). */
export function readBbThreadChildrenTree(dbPath: string, rootThreadId: string): ExternalChildRef[] {
  if (!dbPath || !rootThreadId || !existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("threads") || !hasAllColumns(db, "threads", ["id", "parent_thread_id"])) return [];
    const childrenMap = loadBbChildrenMap(db);
    const desc = collectDescendants(rootThreadId, childrenMap);
    if (desc.length === 0) return [];
    const stmt = db.prepare(`SELECT id, title, model_override, status, created_at, updated_at FROM threads WHERE id = ? LIMIT 1`);
    const out: ExternalChildRef[] = [];
    for (const d of desc) {
      const r = stmt.get(d.id) as Record<string, unknown> | undefined;
      if (!r) continue;
      out.push({
        id: d.id,
        parentId: d.parentId,
        title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : null,
        model: typeof r.model_override === "string" && r.model_override ? r.model_override : null,
        status: typeof r.status === "string" && r.status ? r.status : null,
        depth: d.depth,
        createdAt: parseExternalTimestampMs(r.created_at),
        updatedAt: parseExternalTimestampMs(r.updated_at),
      });
    }
    return out;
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

/** Maximum chars kept per imported tool output / huge text blob (honest marker appended). */
export const MAX_IMPORTED_TOOL_OUTPUT_CHARS = 131_072;

/** Maximum raw SQLite JSON string length retained before field-by-field compaction. */
export const MAX_RAW_EVENT_JSON_CHARS = 262_144;

/**
 * Non-conversation `bb` event types omitted by the reader: SDK wire noise,
 * accepted turn acks, non-conversation metadata updates and progress acks.
 * Every conversation, tool, error, interaction, usage and lifecycle event
 * type is preserved.
 */
export const BB_NOISE_EVENT_TYPES = [
  "provider/unhandled",
  "turn/input/accepted",
  "turn/started",
  "thread/extensionState/updated",
  "thread/identity",
  "thread/name/updated",
  "provider.env-resolved",
  "system/thread-provisioning",
  "client/thread/start",
  "item/toolCall/progress",
] as const;

const TRUNCATION_MARKER_RE = /\n… \[truncated [\d,]+ chars\]$/;

/** Truncate oversized text with an explicit marker (never silently drop content; idempotent). */
export function truncateWithMarker(text: string, maxChars: number = MAX_IMPORTED_TOOL_OUTPUT_CHARS): {
  text: string;
  truncated: boolean;
} {
  if (TRUNCATION_MARKER_RE.test(text)) return { text, truncated: true };
  if (text.length <= maxChars) return { text, truncated: false };
  const omitted = text.length - maxChars;
  return {
    text: `${text.slice(0, maxChars)}\n… [truncated ${omitted.toLocaleString()} chars]`,
    truncated: true,
  };
}

/** Recursively cap every string field while preserving valid JSON structure. */
export function capJsonStrings<T>(value: T, maxChars: number = MAX_IMPORTED_TOOL_OUTPUT_CHARS): T {
  const visit = (current: unknown, depth: number): unknown => {
    if (typeof current === "string") return truncateWithMarker(current, maxChars).text;
    if (current === null || typeof current !== "object") return current;
    if (depth > 64) return current;
    if (Array.isArray(current)) return current.map((item) => visit(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(current as Record<string, unknown>)) {
      out[key] = visit(val, depth + 1);
    }
    return out;
  };
  return visit(value, 0) as T;
}

/**
 * Compact an oversized external JSON blob field-by-field (strings capped,
 * structure preserved). Invalid JSON falls back to a marked plain cap.
 */
export function compactExternalJson(
  raw: string,
  maxStringChars: number = MAX_IMPORTED_TOOL_OUTPUT_CHARS,
  maxRawChars: number = MAX_RAW_EVENT_JSON_CHARS,
): { text: string; truncated: boolean } {
  if (raw.length <= maxRawChars) return { text: raw, truncated: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    const text = JSON.stringify(capJsonStrings(parsed, maxStringChars));
    if (typeof text === "string") return { text, truncated: text !== raw };
  } catch {
    /* fall through to plain cap */
  }
  const capped = truncateWithMarker(raw, maxRawChars);
  return { text: capped.text, truncated: capped.truncated };
}

function compactBbEventData(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return compactExternalJson(raw, MAX_IMPORTED_TOOL_OUTPUT_CHARS, MAX_RAW_EVENT_JSON_CHARS).text;
}

/** Read conversation-relevant events for one `bb` thread in sequence order. */
export function readBbThreadEvents(dbPath: string, threadId: string): ExternalBbEventRow[] {
  const out: ExternalBbEventRow[] = [];
  iterateBbThreadEvents(dbPath, threadId, (ev) => {
    out.push(ev);
  });
  return out;
}

/**
 * Iterate conversation-relevant `bb` events row-by-row with a prepared
 * statement, compacting oversized tool outputs immediately so peak memory stays
 * tiny even on 30,000+ event subagent threads.
 */
export function iterateBbThreadEvents(
  dbPath: string,
  threadId: string,
  onEvent: (row: ExternalBbEventRow) => void,
): number {
  if (!dbPath || !threadId || !existsSync(dbPath)) return 0;
  let db: DatabaseSync | null = null;
  let count = 0;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("events")) return 0;
    if (!hasAllColumns(db, "events", ["id", "thread_id", "sequence", "type", "item_id", "item_kind", "data", "created_at"])) return 0;
    const retainedByEvent = new Map<string, Record<string, string>>();
    if (
      tables.has("retained_event_outputs") &&
      hasAllColumns(db, "retained_event_outputs", ["event_id", "output_path", "value"])
    ) {
      const retainedRows = db
        .prepare(
          `SELECT r.event_id, r.output_path, r.value
           FROM retained_event_outputs r
           JOIN events e ON e.id = r.event_id
           WHERE e.thread_id = ?`,
        )
        .all(threadId) as Array<{ event_id: string; output_path: string; value: string }>;
      for (const rr of retainedRows) {
        const eventId = String(rr.event_id ?? "");
        const outputPath = String(rr.output_path ?? "");
        if (!eventId || !outputPath) continue;
        const map = retainedByEvent.get(eventId) ?? {};
        map[outputPath] = typeof rr.value === "string" ? rr.value : String(rr.value ?? "");
        retainedByEvent.set(eventId, map);
      }
    }
    const noisePlaceholders = BB_NOISE_EVENT_TYPES.map(() => "?").join(", ");
    const stmt = db.prepare(
      `SELECT id, thread_id, sequence, type, item_id, item_kind, data, created_at
       FROM events
       WHERE thread_id = ?
         AND type NOT IN (${noisePlaceholders})
       ORDER BY sequence ASC`,
    );
    for (const r of stmt.iterate(threadId, ...BB_NOISE_EVENT_TYPES) as Iterable<Record<string, unknown>>) {
      count += 1;
      const id = String(r.id);
      const retainedOutputs = retainedByEvent.get(id);
      onEvent({
        id,
        threadId: String(r.thread_id),
        sequence: Number(r.sequence ?? 0),
        type: String(r.type ?? ""),
        itemId: typeof r.item_id === "string" ? r.item_id : null,
        itemKind: typeof r.item_kind === "string" ? r.item_kind : null,
        data: compactBbEventData(r.data),
        createdAt: parseExternalTimestampMs(r.created_at),
        ...(retainedOutputs ? { retainedOutputs } : {}),
      });
    }
    return count;
  } catch {
    return count;
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

function loadT3ProjectCwds(db: DatabaseSync, tables: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  if (!tables.has("projection_projects") || !hasAllColumns(db, "projection_projects", ["project_id", "workspace_root"])) return out;
  const rows = db.prepare(`SELECT project_id, workspace_root FROM projection_projects`).all() as Array<{
    project_id: string;
    workspace_root: string | null;
  }>;
  for (const r of rows) {
    if (r.project_id && typeof r.workspace_root === "string" && r.workspace_root.trim()) {
      out.set(r.project_id, r.workspace_root.trim());
    }
  }
  return out;
}

function loadT3SubagentEdges(
  db: DatabaseSync,
  tables: Set<string>,
): {
  childrenByParent: Map<string, string[]>;
  parentByChild: Map<string, string>;
  metaByChild: Map<string, { title: string | null; model: string | null; status: string | null }>;
} {
  const childrenByParent = new Map<string, string[]>();
  const parentByChild = new Map<string, string>();
  const metaByChild = new Map<string, { title: string | null; model: string | null; status: string | null }>();
  if (!tables.has("orchestration_v2_projection_subagents")) return { childrenByParent, parentByChild, metaByChild };
  if (!hasAllColumns(db, "orchestration_v2_projection_subagents", ["thread_id", "child_thread_id"])) {
    return { childrenByParent, parentByChild, metaByChild };
  }
  const hasStatus = hasAllColumns(db, "orchestration_v2_projection_subagents", ["status"]);
  const hasPayload = hasAllColumns(db, "orchestration_v2_projection_subagents", ["payload_json"]);
  const rows = db
    .prepare(
      `SELECT thread_id, child_thread_id${hasStatus ? ", status" : ""}${hasPayload ? ", payload_json" : ""}
       FROM orchestration_v2_projection_subagents
       WHERE child_thread_id IS NOT NULL`,
    )
    .all() as Array<Record<string, unknown>>;
  for (const r of rows) {
    const parentId = typeof r.thread_id === "string" ? r.thread_id : "";
    const childId = typeof r.child_thread_id === "string" ? r.child_thread_id : "";
    if (!parentId || !childId) continue;
    const list = childrenByParent.get(parentId) ?? [];
    if (!list.includes(childId)) list.push(childId);
    childrenByParent.set(parentId, list);
    if (!parentByChild.has(childId)) parentByChild.set(childId, parentId);
    const payload = hasPayload ? safeJson(r.payload_json) : {};
    const ms = payload.modelSelection as Record<string, unknown> | undefined;
    metaByChild.set(childId, {
      title: typeof payload.title === "string" && payload.title.trim() ? payload.title.trim() : null,
      model:
        typeof payload.model === "string" && payload.model
          ? payload.model
          : ms && typeof ms.model === "string" && ms.model
            ? ms.model
            : null,
      status: typeof r.status === "string" && r.status ? r.status : null,
    });
  }
  return { childrenByParent, parentByChild, metaByChild };
}

function loadT3MessageCounts(db: DatabaseSync, tables: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  if (!tables.has("orchestration_v2_projection_messages") || !hasAllColumns(db, "orchestration_v2_projection_messages", ["thread_id"])) return out;
  const rows = db
    .prepare(`SELECT thread_id, COUNT(*) AS c FROM orchestration_v2_projection_messages GROUP BY thread_id`)
    .all() as Array<{ thread_id: string; c: number }>;
  for (const r of rows) {
    out.set(String(r.thread_id), Number(r.c));
  }
  return out;
}

function extractT3Model(payloadJson: unknown): string | null {
  const payload = safeJson(payloadJson);
  const ms = payload.modelSelection as Record<string, unknown> | undefined;
  if (ms && typeof ms.model === "string" && ms.model.trim()) return ms.model.trim();
  if (typeof payload.model === "string" && payload.model.trim()) return payload.model.trim();
  return null;
}

/** Scan root T3 Code threads (newest first), excluding child subagent threads. */
export function scanT3Threads(dbPath: string, opts: { limit?: number } = {}): ExternalT3ThreadMeta[] {
  if (!dbPath || !existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("orchestration_v2_projection_threads")) return [];
    if (!hasAllColumns(db, "orchestration_v2_projection_threads", ["thread_id", "title", "created_at", "updated_at"])) return [];
    const limit = Math.max(1, Math.min(opts.limit ?? 200, 2000));
    const hasDeleted = hasAllColumns(db, "orchestration_v2_projection_threads", ["deleted_at"]);
    const hasProject = hasAllColumns(db, "orchestration_v2_projection_threads", ["project_id"]);
    const hasProvider = hasAllColumns(db, "orchestration_v2_projection_threads", ["default_provider"]);
    const hasPayload = hasAllColumns(db, "orchestration_v2_projection_threads", ["payload_json"]);
    const whereSql = hasDeleted ? "WHERE deleted_at IS NULL" : "";
    const extraCols = [
      hasProject ? "project_id" : "NULL AS project_id",
      hasProvider ? "default_provider" : "NULL AS default_provider",
      hasPayload ? "payload_json" : "NULL AS payload_json",
    ].join(", ");
    const rows = db
      .prepare(
        `SELECT thread_id, title, ${extraCols}, created_at, updated_at
         FROM orchestration_v2_projection_threads ${whereSql}`,
      )
      .all() as Array<Record<string, unknown>>;
    const cwds = loadT3ProjectCwds(db, tables);
    const { childrenByParent, parentByChild } = loadT3SubagentEdges(db, tables);
    const msgCounts = loadT3MessageCounts(db, tables);
    const results: ExternalT3ThreadMeta[] = [];
    for (const r of rows) {
      const id = String(r.thread_id);
      if (parentByChild.has(id)) continue; // keep child subagents nested under roots
      const projectId = typeof r.project_id === "string" && r.project_id ? r.project_id : null;
      results.push({
        source: "t3",
        id,
        title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : null,
        projectId,
        cwd: projectId ? (cwds.get(projectId) ?? null) : null,
        model: extractT3Model(r.payload_json),
        provider: typeof r.default_provider === "string" && r.default_provider ? r.default_provider : null,
        parentThreadId: null,
        createdAt: parseExternalTimestampMs(r.created_at),
        updatedAt: parseExternalTimestampMs(r.updated_at),
        messageCount: msgCounts.get(id) ?? 0,
        subagentCount: collectDescendants(id, childrenByParent).length,
      });
    }
    results.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return results.slice(0, limit);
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

/** Read metadata for a single T3 Code thread (root or child). */
export function readT3ThreadMeta(dbPath: string, threadId: string): ExternalT3ThreadMeta | null {
  if (!dbPath || !threadId || !existsSync(dbPath)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("orchestration_v2_projection_threads")) return null;
    const hasProject = hasAllColumns(db, "orchestration_v2_projection_threads", ["project_id"]);
    const hasProvider = hasAllColumns(db, "orchestration_v2_projection_threads", ["default_provider"]);
    const hasPayload = hasAllColumns(db, "orchestration_v2_projection_threads", ["payload_json"]);
    const extraCols = [
      hasProject ? "project_id" : "NULL AS project_id",
      hasProvider ? "default_provider" : "NULL AS default_provider",
      hasPayload ? "payload_json" : "NULL AS payload_json",
    ].join(", ");
    const r = db
      .prepare(`SELECT thread_id, title, ${extraCols}, created_at, updated_at FROM orchestration_v2_projection_threads WHERE thread_id = ? LIMIT 1`)
      .get(threadId) as Record<string, unknown> | undefined;
    if (!r) return null;
    const cwds = loadT3ProjectCwds(db, tables);
    const { childrenByParent, parentByChild } = loadT3SubagentEdges(db, tables);
    const msgCounts = loadT3MessageCounts(db, tables);
    const id = String(r.thread_id);
    const projectId = typeof r.project_id === "string" && r.project_id ? r.project_id : null;
    return {
      source: "t3",
      id,
      title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : null,
      projectId,
      cwd: projectId ? (cwds.get(projectId) ?? null) : null,
      model: extractT3Model(r.payload_json),
      provider: typeof r.default_provider === "string" && r.default_provider ? r.default_provider : null,
      parentThreadId: parentByChild.get(id) ?? null,
      createdAt: parseExternalTimestampMs(r.created_at),
      updatedAt: parseExternalTimestampMs(r.updated_at),
      messageCount: msgCounts.get(id) ?? 0,
      subagentCount: collectDescendants(id, childrenByParent).length,
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/** Recursively list all descendant subagent threads of a T3 Code root thread (cycle-guarded). */
export function readT3ThreadChildrenTree(dbPath: string, rootThreadId: string): ExternalChildRef[] {
  if (!dbPath || !rootThreadId || !existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("orchestration_v2_projection_threads")) return [];
    const { childrenByParent, metaByChild } = loadT3SubagentEdges(db, tables);
    const desc = collectDescendants(rootThreadId, childrenByParent);
    if (desc.length === 0) return [];
    const hasPayload = hasAllColumns(db, "orchestration_v2_projection_threads", ["payload_json"]);
    const stmt = db.prepare(
      `SELECT thread_id, title${hasPayload ? ", payload_json" : ""}, created_at, updated_at FROM orchestration_v2_projection_threads WHERE thread_id = ? LIMIT 1`,
    );
    const out: ExternalChildRef[] = [];
    for (const d of desc) {
      const r = stmt.get(d.id) as Record<string, unknown> | undefined;
      const edgeMeta = metaByChild.get(d.id);
      if (!r && !edgeMeta) continue;
      out.push({
        id: d.id,
        parentId: d.parentId,
        title:
          (r && typeof r.title === "string" && r.title.trim() ? r.title.trim() : null) ??
          edgeMeta?.title ??
          null,
        model: (r ? extractT3Model(r.payload_json) : null) ?? edgeMeta?.model ?? null,
        status: edgeMeta?.status ?? null,
        depth: d.depth,
        createdAt: r ? parseExternalTimestampMs(r.created_at) : null,
        updatedAt: r ? parseExternalTimestampMs(r.updated_at) : null,
      });
    }
    return out;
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

/** Read messages for one T3 Code thread in chronological order. */
export function readT3ThreadMessages(dbPath: string, threadId: string): ExternalT3MessageRow[] {
  if (!dbPath || !threadId || !existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("orchestration_v2_projection_messages")) return [];
    if (!hasAllColumns(db, "orchestration_v2_projection_messages", ["message_id", "thread_id", "role", "payload_json", "created_at"])) return [];
    const rows = db
      .prepare(
        `SELECT message_id, thread_id, role, payload_json, created_at
         FROM orchestration_v2_projection_messages
         WHERE thread_id = ?
         ORDER BY created_at ASC, message_id ASC`,
      )
      .all(threadId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.message_id),
      threadId: String(r.thread_id),
      role: String(r.role ?? ""),
      payloadJson: typeof r.payload_json === "string" ? r.payload_json : "{}",
      createdAt: parseExternalTimestampMs(r.created_at),
    }));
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

/** Read turn items for one T3 Code thread in ordinal order (compacting huge outputs field-by-field). */
export function readT3ThreadTurnItems(dbPath: string, threadId: string): ExternalT3TurnItemRow[] {
  if (!dbPath || !threadId || !existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("orchestration_v2_projection_turn_items")) return [];
    const table = "orchestration_v2_projection_turn_items";
    if (!hasAllColumns(db, table, ["thread_id", "ordinal", "payload_json"])) return [];
    const has = (col: string): boolean => hasAllColumns(db!, table, [col]);
    const hasTurnItemId = has("turn_item_id");
    const hasRunId = has("run_id");
    const hasStatus = has("status");
    const hasType = has("type");
    const hasStarted = has("started_at");
    const hasCompleted = has("completed_at");
    const hasUpdated = has("updated_at");
    const stmt = db.prepare(
      `SELECT rowid AS rid, thread_id,
              ${hasTurnItemId ? "turn_item_id" : "NULL AS turn_item_id"},
              ${hasRunId ? "run_id" : "NULL AS run_id"}, ordinal,
              ${hasStatus ? "status" : "NULL AS status"},
              ${hasType ? "type" : "NULL AS type"}, payload_json,
              ${hasStarted ? "started_at" : "NULL AS started_at"},
              ${hasCompleted ? "completed_at" : "NULL AS completed_at"},
              ${hasUpdated ? "updated_at" : "NULL AS updated_at"}
       FROM ${table}
       WHERE thread_id = ?
       ORDER BY ordinal ASC, rowid ASC`,
    );
    const out: ExternalT3TurnItemRow[] = [];
    for (const r of stmt.iterate(threadId) as Iterable<Record<string, unknown>>) {
      const rawPayload = typeof r.payload_json === "string" ? r.payload_json : "{}";
      const payloadJson = compactExternalJson(rawPayload, MAX_IMPORTED_TOOL_OUTPUT_CHARS, MAX_RAW_EVENT_JSON_CHARS).text;
      const payload = safeJson(payloadJson);
      const colId = typeof r.turn_item_id === "string" && r.turn_item_id ? r.turn_item_id : null;
      const payloadId = typeof payload.id === "string" && payload.id ? payload.id : null;
      const colType = typeof r.type === "string" && r.type ? r.type : null;
      const payloadType = typeof payload.type === "string" && payload.type ? payload.type : null;
      const colRunId = typeof r.run_id === "string" && r.run_id ? r.run_id : null;
      const payloadRunId = typeof payload.runId === "string" && payload.runId ? payload.runId : null;
      const colStatus = typeof r.status === "string" && r.status ? r.status : null;
      const payloadStatus = typeof payload.status === "string" && payload.status ? payload.status : null;
      const colUpdated = parseExternalTimestampMs(r.updated_at);
      const startedAt =
        parseExternalTimestampMs(r.started_at) ??
        parseExternalTimestampMs(payload.startedAt) ??
        parseExternalTimestampMs(payload.updatedAt) ??
        colUpdated;
      const completedAt =
        parseExternalTimestampMs(r.completed_at) ??
        parseExternalTimestampMs(payload.completedAt) ??
        colUpdated ??
        parseExternalTimestampMs(payload.updatedAt) ??
        startedAt;
      out.push({
        id: colId ?? payloadId ?? `item_${String(r.rid)}`,
        threadId: String(r.thread_id),
        runId: colRunId ?? payloadRunId,
        ordinal: Number(r.ordinal ?? 0),
        status: colStatus ?? payloadStatus,
        payloadJson,
        startedAt,
        completedAt,
        itemType: colType ?? payloadType,
      });
    }
    return out;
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

/**
 * Write a synthetic `bb`-shaped SQLite database for unit tests ONLY.
 * Includes a parent → child → grandchild tree, optional cycle edge, and
 * project_sources cwd mapping.
 */
export function writeSyntheticBbDb(dbPath: string, opts: { withCycle?: boolean } = {}): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER, git_remote_url TEXT);
      CREATE TABLE project_sources (id TEXT PRIMARY KEY, project_id TEXT, type TEXT, host_id TEXT, path TEXT, is_default INTEGER, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT, provider_id TEXT, model_override TEXT, title TEXT, status TEXT, parent_thread_id TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);
      CREATE TABLE events (id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, sequence INTEGER, type TEXT, item_id TEXT, item_kind TEXT, data TEXT, created_at INTEGER);
    `);
    db.prepare(`INSERT INTO projects VALUES (?,?,?,?,?,?)`).run("proj_1", "Demo", 1000, 2000, null, null);
    db.prepare(`INSERT INTO project_sources VALUES (?,?,?,?,?,?,?,?)`).run("ps_1", "proj_1", "local", "h1", "/work/demo", 1, 1000, 2000);
    const insT = db.prepare(`INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insT.run("bb_root", "proj_1", "claude", "claude-sonnet-4", "Build feature X", "idle", opts.withCycle ? "bb_grandchild" : null, 1000, 5000, null);
    insT.run("bb_child", "proj_1", "claude", "claude-sonnet-4", "Subagent: Research", "idle", "bb_root", 2000, 4000, null);
    insT.run("bb_grandchild", "proj_1", "claude", "claude-haiku-4", "Subagent: Check tests", "idle", "bb_child", 3000, 3500, null);
    insT.run("bb_deleted", "proj_1", "claude", null, "Deleted thread", "idle", null, 500, 600, 999);
    const insE = db.prepare(`INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)`);
    insE.run("e1", "bb_root", "t1", 1, "client/turn/requested", null, null, JSON.stringify({ input: [{ type: "text", text: "Please build feature X with token sk-secret1234567890" }] }), 1000);
    insE.run("e2", "bb_root", "t1", 2, "item/completed", "r1", "reasoning", JSON.stringify({ item: { type: "reasoning", id: "r1", summary: ["Planning feature X"] } }), 1100);
    insE.run("e3", "bb_root", "t1", 3, "item/completed", "c1", "commandExecution", JSON.stringify({ item: { type: "commandExecution", id: "c1", command: "pnpm test", aggregatedOutput: "ok", exitCode: 0 } }), 1200);
    insE.run("e4", "bb_root", "t1", 4, "item/completed", "a1", "agentMessage", JSON.stringify({ item: { type: "agentMessage", id: "a1", text: "Feature X is ready!" } }), 1300);
    insE.run("e5", "bb_child", "t2", 1, "client/turn/requested", null, null, JSON.stringify({ input: [{ type: "text", text: "Research existing patterns" }] }), 2000);
    insE.run("e6", "bb_child", "t2", 2, "item/completed", "a2", "agentMessage", JSON.stringify({ item: { type: "agentMessage", id: "a2", text: "Found 3 patterns." } }), 2100);
    insE.run("e7", "bb_grandchild", "t3", 1, "client/turn/requested", null, null, JSON.stringify({ input: [{ type: "text", text: "Verify unit tests" }] }), 3000);
    insE.run("e8", "bb_grandchild", "t3", 2, "item/completed", "a3", "agentMessage", JSON.stringify({ item: { type: "agentMessage", id: "a3", text: "All tests pass." } }), 3100);
  } finally {
    db.close();
  }
}

/**
 * Write a synthetic T3 Code `statev2.sqlite` database for unit tests ONLY.
 * Includes a parent → child → grandchild subagent tree and optional cycle edge.
 */
export function writeSyntheticT3Db(dbPath: string, opts: { withCycle?: boolean } = {}): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT);
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, default_provider TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, role TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_subagents (subagent_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, child_thread_id TEXT, origin TEXT, status TEXT, provider TEXT, driver TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_turn_items (thread_id TEXT, run_id TEXT, ordinal INTEGER, status TEXT, started_at TEXT, completed_at TEXT, payload_json TEXT);
    `);
    db.prepare(`INSERT INTO projection_projects VALUES (?,?,?)`).run("p1", "Noodlecup", "/work/noodlecup");
    const insT = db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)`);
    insT.run("t3_root", "p1", "Implement importer", "pi", "2026-12-20T10:00:00.000Z", "2026-12-20T12:00:00.000Z", null, JSON.stringify({ modelSelection: { instanceId: "pi", model: "qwen4-35b" } }));
    insT.run("t3_child", "p1", "Audit schemas", "pi", "2026-12-20T10:05:00.000Z", "2026-12-20T11:00:00.000Z", null, JSON.stringify({ modelSelection: { instanceId: "pi", model: "qwen4-35b" } }));
    insT.run("t3_grand", "p1", "Check edge cases", "pi", "2026-12-20T10:10:00.000Z", "2026-12-20T10:30:00.000Z", null, JSON.stringify({ modelSelection: { instanceId: "pi", model: "qwen4-35b" } }));
    insT.run("t3_del", "p1", "Deleted", "pi", "2026-12-19T10:00:00.000Z", "2026-12-19T10:00:00.000Z", "2026-12-19T11:00:00.000Z", "{}");
    const insS = db.prepare(`INSERT INTO orchestration_v2_projection_subagents VALUES (?,?,?,?,?,?,?,?,?)`);
    insS.run("sub_1", "t3_root", "r1", "t3_child", "delegate", "completed", "pi", "pi", JSON.stringify({ title: "Audit schemas", model: "qwen4-35b" }));
    insS.run("sub_2", "t3_child", "r2", "t3_grand", "delegate", "completed", "pi", "pi", JSON.stringify({ title: "Check edge cases", model: "qwen4-35b" }));
    if (opts.withCycle) {
      insS.run("sub_cyc", "t3_grand", "r3", "t3_root", "delegate", "completed", "pi", "pi", JSON.stringify({ title: "Cycle" }));
    }
    const insM = db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?)`);
    insM.run("m1", "t3_root", "r1", "user", "2026-12-20T10:00:00.000Z", "2026-12-20T10:00:00.000Z", JSON.stringify({ text: "Implement bb importer with Bearer abcdefghijklmnopqrstuvwxyz" }));
    insM.run("m2", "t3_root", "r1", "assistant", "2026-12-20T10:01:00.000Z", "2026-12-20T10:01:00.000Z", JSON.stringify({ text: "On it — delegating schema audit." }));
    insM.run("m3", "t3_child", "r2", "user", "2026-12-20T10:05:00.000Z", "2026-12-20T10:05:00.000Z", JSON.stringify({ text: "Audit bb and t3 schemas" }));
    insM.run("m4", "t3_child", "r2", "assistant", "2026-12-20T10:06:00.000Z", "2026-12-20T10:06:00.000Z", JSON.stringify({ text: "Schemas verified." }));
    insM.run("m5", "t3_grand", "r3", "user", "2026-12-20T10:10:00.000Z", "2026-12-20T10:10:00.000Z", JSON.stringify({ text: "Check cycle guards" }));
    insM.run("m6", "t3_grand", "r3", "assistant", "2026-12-20T10:11:00.000Z", "2026-12-20T10:11:00.000Z", JSON.stringify({ text: "Cycle guard solid." }));
    const insI = db.prepare(`INSERT INTO orchestration_v2_projection_turn_items VALUES (?,?,?,?,?,?,?)`);
    insI.run("t3_root", "r1", 1, "completed", "2026-12-20T10:00:30.000Z", "2026-12-20T10:00:40.000Z", JSON.stringify({ type: "reasoning", text: "Checking live schema" }));
    insI.run("t3_root", "r1", 2, "completed", "2026-12-20T10:00:45.000Z", "2026-12-20T10:00:50.000Z", JSON.stringify({ type: "dynamic_tool", toolName: "read_file", output: "ok" }));
  } finally {
    db.close();
  }
}

/**
 * Write a large synthetic `bb` SQLite fixture for stress & memory tests ONLY.
 * Creates one root thread with `rootEventCount` events (including oversized tool
 * output) plus `childCount` subagent threads with `childEventCount` events each.
 */
export function writeSyntheticLargeBbDb(
  dbPath: string,
  opts: { rootEventCount?: number; childCount?: number; childEventCount?: number; oversizedOutputChars?: number } = {},
): void {
  const rootEventCount = opts.rootEventCount ?? 10_000;
  const childCount = opts.childCount ?? 9;
  const childEventCount = opts.childEventCount ?? 200;
  const oversizedOutputChars = opts.oversizedOutputChars ?? 40_000;
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER, git_remote_url TEXT);
      CREATE TABLE project_sources (id TEXT PRIMARY KEY, project_id TEXT, type TEXT, host_id TEXT, path TEXT, is_default INTEGER, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT, provider_id TEXT, model_override TEXT, title TEXT, status TEXT, parent_thread_id TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);
      CREATE TABLE events (id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, sequence INTEGER, type TEXT, item_id TEXT, item_kind TEXT, data TEXT, created_at INTEGER);
    `);
    db.exec("BEGIN IMMEDIATE");
    db.prepare(`INSERT INTO projects VALUES (?,?,?,?,?,?)`).run("proj_big", "Big", 1000, 2000, null, null);
    db.prepare(`INSERT INTO project_sources VALUES (?,?,?,?,?,?,?,?)`).run("ps_big", "proj_big", "local", "h1", "/work/big", 1, 1000, 2000);
    const insT = db.prepare(`INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const insE = db.prepare(`INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)`);
    insT.run("bb_big_root", "proj_big", "claude", "claude-sonnet-4", "Large root thread", "idle", null, 1000, 9000, null);
    const hugeOutput = "X".repeat(oversizedOutputChars);
    for (let i = 1; i <= rootEventCount; i++) {
      if (i === 1) {
        insE.run(`er_${i}`, "bb_big_root", "t1", i, "client/turn/requested", null, null, JSON.stringify({ input: [{ type: "text", text: "Run big task" }] }), 1000 + i);
      } else if (i === 2) {
        insE.run(`er_${i}`, "bb_big_root", "t1", i, "item/completed", `c_${i}`, "commandExecution", JSON.stringify({ item: { type: "commandExecution", id: `c_${i}`, command: "dump", aggregatedOutput: hugeOutput, exitCode: 0 } }), 1000 + i);
      } else if (i % 2 === 0) {
        insE.run(`er_${i}`, "bb_big_root", "t1", i, "item/completed", `c_${i}`, "commandExecution", JSON.stringify({ item: { type: "commandExecution", id: `c_${i}`, command: `step ${i}`, aggregatedOutput: "ok", exitCode: 0 } }), 1000 + i);
      } else {
        insE.run(`er_${i}`, "bb_big_root", "t1", i, "item/completed", `a_${i}`, "agentMessage", JSON.stringify({ item: { type: "agentMessage", id: `a_${i}`, text: `msg ${i}` } }), 1000 + i);
      }
    }
    for (let c = 1; c <= childCount; c++) {
      const cid = `bb_big_child_${c}`;
      insT.run(cid, "proj_big", "claude", "claude-haiku-4", `Subagent ${c}`, "idle", "bb_big_root", 2000 + c, 8000 + c, null);
      for (let i = 1; i <= childEventCount; i++) {
        if (i === 1) {
          insE.run(`ec_${c}_${i}`, cid, `tc_${c}`, i, "client/turn/requested", null, null, JSON.stringify({ input: [{ type: "text", text: `Child ${c} start` }] }), 2000 + i);
        } else {
          insE.run(`ec_${c}_${i}`, cid, `tc_${c}`, i, "item/completed", `ac_${c}_${i}`, "agentMessage", JSON.stringify({ item: { type: "agentMessage", id: `ac_${c}_${i}`, text: `child ${c} msg ${i}` } }), 2000 + i);
        }
      }
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

/**
 * Write a rich synthetic `bb` SQLite fixture covering EVERY real event type,
 * item kind, retained output override, streaming delta, interaction
 * lifecycle, usage event, error path and noise type. Zero private data.
 */
export function writeSyntheticLosslessBbDb(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER, git_remote_url TEXT);
      CREATE TABLE project_sources (id TEXT PRIMARY KEY, project_id TEXT, type TEXT, host_id TEXT, path TEXT, is_default INTEGER, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT, provider_id TEXT, model_override TEXT, title TEXT, status TEXT, parent_thread_id TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);
      CREATE TABLE events (id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, sequence INTEGER, type TEXT, item_id TEXT, item_kind TEXT, data TEXT, created_at INTEGER);
      CREATE TABLE retained_event_outputs (event_id TEXT PRIMARY KEY, output_path TEXT NOT NULL, value TEXT NOT NULL, expires_at INTEGER NOT NULL);
    `);
    db.prepare(`INSERT INTO projects VALUES (?,?,?,?,?,?)`).run("proj_lossless", "Lossless", 1, 2, null, null);
    db.prepare(`INSERT INTO project_sources VALUES (?,?,?,?,?,?,?,?)`).run("ps_lossless", "proj_lossless", "local", "h1", "/work/lossless", 1, 1, 2);
    db.exec("BEGIN IMMEDIATE");
    const insT = db.prepare(`INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insT.run("bb_lossless", "proj_lossless", "claude", "claude-sonnet-4", "Lossless thread", "idle", null, 1000, 9000, null);
    insT.run("bb_lossless_child", "proj_lossless", "claude", "claude-haiku-4", "Lossless child", "idle", "bb_lossless", 2000, 8000, null);
    const insE = db.prepare(`INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)`);
    const ev = (
      id: string,
      threadId: string,
      sequence: number,
      type: string,
      itemId: string | null,
      itemKind: string | null,
      data: unknown,
      createdAt: number,
    ): void => {
      insE.run(id, threadId, "turn_1", sequence, type, itemId, itemKind, JSON.stringify(data), createdAt);
    };
    ev("ev_u1", "bb_lossless", 1, "client/turn/requested", null, null, {
      input: [
        { type: "text", text: "Fix the widget with token sk-syntheticLossless0001" },
        { type: "localFile", path: "/work/lossless/a.ts" },
      ],
    }, 1000);
    ev("ev_r1_s", "bb_lossless", 2, "item/started", "r1", "reasoning", { item: { type: "reasoning", id: "r1", summary: [], content: [] } }, 1010);
    ev("ev_r1_d", "bb_lossless", 3, "item/reasoning/textDelta", null, null, { itemId: "r1", delta: "Thinking" }, 1011);
    ev("ev_r1_c", "bb_lossless", 4, "item/completed", "r1", "reasoning", {
      item: { type: "reasoning", id: "r1", summary: ["Summary line"], content: ["Content line"] },
    }, 1012);
    ev("ev_c1", "bb_lossless", 5, "item/completed", "c1", "commandExecution", {
      item: {
        type: "commandExecution",
        id: "c1",
        command: "pnpm test",
        cwd: "/work/lossless",
        status: "completed",
        approvalStatus: "approved",
        exitCode: 1,
        aggregatedOutput: "1 failed",
        presentation: { title: "pnpm test", label: { completed: "Ran command" } },
      },
    }, 1020);
    ev("ev_t1", "bb_lossless", 6, "item/completed", "t1", "toolCall", {
      item: { type: "toolCall", id: "t1", tool: "read_file", status: "completed", arguments: { path: "a.ts" }, result: "short result" },
    }, 1030);
    ev("ev_f1", "bb_lossless", 7, "item/completed", "f1", "fileChange", {
      item: {
        type: "fileChange",
        id: "f1",
        status: "completed",
        approvalStatus: null,
        changes: [{ path: "truncated.ts", kind: "edit", diff: "… [truncated 99 chars]" }],
      },
    }, 1040);
    ev("ev_fr1", "bb_lossless", 8, "item/completed", "fr1", "fileRead", {
      item: { type: "fileRead", id: "fr1", path: "/work/lossless/a.ts", status: "completed", presentation: { title: "a.ts" } },
    }, 1050);
    ev("ev_iv1", "bb_lossless", 9, "item/completed", "iv1", "imageView", {
      item: { type: "imageView", id: "iv1", path: "/work/lossless/img.png" },
    }, 1060);
    ev("ev_s1", "bb_lossless", 10, "item/completed", "s1", "search", {
      item: { type: "search", id: "s1", mode: "content", query: "widget", status: "completed", presentation: { title: "search" } },
    }, 1070);
    ev("ev_wf1", "bb_lossless", 11, "item/completed", "wf1", "webFetch", {
      item: { type: "webFetch", id: "wf1", url: "https://example.com", prompt: "fetch", pattern: "x", resultText: "fetched text" },
    }, 1080);
    ev("ev_ps1", "bb_lossless", 12, "item/completed", "ps1", "planSteps", {
      item: { type: "planSteps", id: "ps1", status: "completed", steps: [{ step: "one", status: "done" }], presentation: { title: "Plan" } },
    }, 1090);
    ev("ev_d1", "bb_lossless", 13, "item/completed", "d1", "delegation", {
      item: { type: "delegation", id: "d1", label: "Research", childRef: "bb_lossless_child", status: "completed", background: false, presentation: { title: "Delegate" } },
    }, 1100);
    ev("ev_cc1", "bb_lossless", 14, "item/completed", "cc1", "contextCompaction", {
      item: { type: "contextCompaction", id: "cc1", presentation: { title: "Compaction" } },
    }, 1110);
    ev("ev_x1", "bb_lossless", 15, "item/completed", "x1", "futureKind", {
      item: { type: "futureKind", id: "x1", foo: "bar" },
    }, 1120);
    ev("ev_t2", "bb_lossless", 16, "item/completed", "t2", "toolCall", {
      item: { type: "toolCall", id: "t2", tool: "grep", status: "completed", arguments: { pattern: "x" }, result: "truncated", truncation: { omittedChars: 100 } },
    }, 1130);
    ev("ev_orphan", "bb_lossless", 17, "item/started", "orphan1", "commandExecution", {
      item: { type: "commandExecution", id: "orphan1", command: "npm run seed", cwd: "/work/lossless", status: "running" },
    }, 1140);
    ev("ev_da_s", "bb_lossless", 18, "item/started", "da1", "agentMessage", { item: { type: "agentMessage", id: "da1", text: "" } }, 1150);
    ev("ev_da_d1", "bb_lossless", 19, "item/agentMessage/delta", null, null, { itemId: "da1", delta: "Streamed " }, 1151);
    ev("ev_da_d2", "bb_lossless", 20, "item/agentMessage/delta", null, null, { itemId: "da1", delta: "answer" }, 1152);
    ev("ev_dr_s", "bb_lossless", 21, "item/started", "dr1", "reasoning", { item: { type: "reasoning", id: "dr1", summary: [], content: [] } }, 1160);
    ev("ev_dr_d", "bb_lossless", 22, "item/reasoning/textDelta", null, null, { itemId: "dr1", delta: "Streamed reasoning" }, 1161);
    ev("ev_dc_s", "bb_lossless", 23, "item/started", "dc1", "commandExecution", { item: { type: "commandExecution", id: "dc1", command: "echo partial", cwd: "/work/lossless", status: "running" } }, 1170);
    ev("ev_dc_d", "bb_lossless", 24, "item/commandExecution/outputDelta", null, null, { itemId: "dc1", delta: "partial output" }, 1171);
    const approvalPayload = {
      kind: "approval",
      subject: { kind: "command", itemId: "c1", command: "pnpm test", cwd: "/work/lossless", actions: [], sessionGrant: null },
      reason: "run tests",
    };
    ev("ev_ap_p", "bb_lossless", 25, "system/interaction/lifecycle", null, null, {
      interaction: { id: "pint_a1", status: "pending", statusReason: null, payload: approvalPayload, resolution: null },
    }, 1180);
    ev("ev_ap_rg", "bb_lossless", 26, "system/interaction/lifecycle", null, null, {
      interaction: { id: "pint_a1", status: "resolving", statusReason: null, payload: approvalPayload, resolution: null },
    }, 1181);
    ev("ev_ap_rd", "bb_lossless", 27, "system/interaction/lifecycle", null, null, {
      interaction: {
        id: "pint_a1",
        status: "resolved",
        statusReason: null,
        payload: approvalPayload,
        resolution: { decision: "allow_once", grantedPermissions: null },
      },
    }, 1182);
    const questionPayload = {
      kind: "user_question",
      questions: [
        {
          id: "q1",
          prompt: "The agent has a question.\n\nWhich next step should I execute?",
          shortLabel: "Which next step should I execute?",
          multiSelect: false,
          options: [
            { value: "1", label: "Build curated eval suite" },
            { value: "2", label: "Ship it" },
          ],
          allowFreeText: true,
          required: false,
        },
      ],
    };
    ev("ev_q_p", "bb_lossless", 28, "system/interaction/lifecycle", null, null, {
      interaction: { id: "pint_q1", status: "pending", statusReason: null, payload: questionPayload, resolution: null },
    }, 1190);
    ev("ev_q_rg", "bb_lossless", 29, "system/interaction/lifecycle", null, null, {
      interaction: { id: "pint_q1", status: "resolving", statusReason: null, payload: questionPayload, resolution: null },
    }, 1191);
    ev("ev_q_rd", "bb_lossless", 30, "system/interaction/lifecycle", null, null, {
      interaction: {
        id: "pint_q1",
        status: "resolved",
        statusReason: null,
        payload: questionPayload,
        resolution: { kind: "user_answer", answers: { q1: { selected: ["1"] } } },
      },
    }, 1192);
    ev("ev_i_int", "bb_lossless", 31, "system/interaction/lifecycle", null, null, {
      interaction: {
        id: "pint_i1",
        status: "interrupted",
        statusReason: "Host daemon restarted while awaiting user interaction; retry the thread to continue",
        payload: approvalPayload,
        resolution: null,
      },
    }, 1193);
    ev("ev_sys_err", "bb_lossless", 32, "system/error", null, null, {
      code: "thread_command_failed",
      message: "Thread interrupted because the host daemon disconnected",
      detail: "Please retry the thread to continue.",
    }, 1200);
    ev("ev_sys_int", "bb_lossless", 33, "system/thread/interrupted", null, null, { reason: "host-daemon-restarted" }, 1201);
    ev("ev_p_err", "bb_lossless", 34, "provider/error", null, null, {
      providerThreadId: "pi_1",
      message: "Provider error",
      detail: "Service temporarily overloaded",
      willRetry: true,
    }, 1210);
    ev("ev_p_warn", "bb_lossless", 35, "provider/warning", null, null, {
      providerThreadId: "pi_1",
      category: "general",
      summary: "Antigravity Auto is unavailable",
      details: "Enable the CLI sandbox in plugin settings.",
    }, 1211);
    ev("ev_rej", "bb_lossless", 36, "client/turn/rejected", null, null, {
      requestId: "creq_1",
      reason: "command_failed",
      message: "ACP agent exited",
    }, 1212);
    ev("ev_op1", "bb_lossless", 37, "system/operation", null, null, {
      operation: "context_clear",
      operationId: "op_1",
      status: "completed",
      message: "New prompts won’t include messages above. Thread history and workspace are unchanged.",
    }, 1220);
    ev("ev_op2", "bb_lossless", 38, "system/operation", null, null, {
      operation: "edit_message",
      operationId: "op_2",
      status: "failed",
      message: "Cannot edit after compaction",
      metadata: { cutoffSequence: 3 },
    }, 1221);
    ev("ev_cmp", "bb_lossless", 39, "thread/compacted", null, null, { providerThreadId: "pi_1" }, 1230);
    ev("ev_ctx", "bb_lossless", 40, "thread/contextWindowUsage/updated", null, null, {
      usedTokens: 482991,
      modelContextWindow: 1048576,
      estimated: false,
    }, 1240);
    ev("ev_tok1", "bb_lossless", 41, "thread/tokenUsage/updated", null, null, {
      providerThreadId: "pi_1",
      tokenUsage: {
        total: {
          totalTokens: 150,
          inputTokens: 100,
          cachedInputTokens: 20,
          cacheReadInputTokens: 20,
          cacheWriteInputTokens: 5,
          outputTokens: 50,
          reasoningOutputTokens: 10,
        },
      },
    }, 1250);
    ev("ev_tok2", "bb_lossless", 42, "thread/tokenUsage/updated", null, null, {
      providerThreadId: "pi_1",
      tokenUsage: {
        total: {
          totalTokens: 250,
          inputTokens: 150,
          cachedInputTokens: 30,
          cacheReadInputTokens: 30,
          cacheWriteInputTokens: 5,
          outputTokens: 100,
          reasoningOutputTokens: 20,
        },
      },
    }, 1251);
    ev("ev_turn_ok", "bb_lossless", 43, "turn/completed", null, null, { providerThreadId: "pi_1", status: "completed" }, 1260);
    ev("ev_turn_fail", "bb_lossless", 44, "turn/completed", null, null, { providerThreadId: "pi_1", status: "failed", error: "boom" }, 1261);
    ev("ev_turn_int", "bb_lossless", 45, "turn/completed", null, null, { providerThreadId: "pi_1", status: "interrupted" }, 1262);
    const noise: Array<[string, string]> = [
      ["provider/unhandled", "{}"],
      ["turn/input/accepted", '{"inputId":"in_1"}'],
      ["turn/started", '{"providerThreadId":"pi_1"}'],
      ["thread/extensionState/updated", '{}'],
      ["thread/identity", '{"providerThreadId":"pi_1"}'],
      ["thread/name/updated", '{"title":"x"}'],
      ["provider.env-resolved", '{}'],
      ["system/thread-provisioning", '{}'],
      ["client/thread/start", '{}'],
      ["item/toolCall/progress", '{"itemId":"t1"}'],
    ];
    noise.forEach(([type, data], index) => {
      insE.run(`ev_noise_${index}`, "bb_lossless", "turn_1", 1300 + index, type, null, null, data, 1300 + index);
    });
    ev("ev_r2_s", "bb_lossless", 1310, "item/started", "r2", "reasoning", { item: { type: "reasoning", id: "r2", summary: [], content: [] } }, 1320);
    ev("ev_r2_d", "bb_lossless", 1311, "item/reasoning/textDelta", null, null, { itemId: "r2", delta: "duplicate delta" }, 1321);
    ev("ev_r2_c", "bb_lossless", 1312, "item/completed", "r2", "reasoning", {
      item: { type: "reasoning", id: "r2", summary: [], content: ["Final reasoning"] },
    }, 1322);
    ev("ev_child_u", "bb_lossless_child", 1, "client/turn/requested", null, null, {
      input: [{ type: "text", text: "Child task" }],
    }, 2000);
    ev("ev_child_a", "bb_lossless_child", 2, "item/completed", "ca1", "agentMessage", {
      item: { type: "agentMessage", id: "ca1", text: "Child done" },
    }, 2100);
    const insRetained = db.prepare(`INSERT INTO retained_event_outputs VALUES (?,?,?,?)`);
    insRetained.run(
      "ev_f1",
      "changes",
      JSON.stringify([
        {
          path: "/work/lossless/full.ts",
          kind: "add",
          diff: "--- /dev/null\n+++ b/full.ts\n+FULL RETAINED DIFF",
        },
      ]),
      9999999999,
    );
    insRetained.run("ev_t2", "result", JSON.stringify("FULL RETAINED TOOL RESULT\nline2"), 9999999999);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

/**
 * Write a synthetic T3 Code fixture using the REAL `statev2.sqlite` turn-item
 * schema (`turn_item_id`, `type`, `updated_at`, `payload_json`; no
 * `started_at`/`completed_at` columns) covering all 18 real item types,
 * message reconciliation and unmatched-message fallback.
 */
export function writeSyntheticLosslessT3Db(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT);
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, default_provider TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, role TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_subagents (subagent_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, child_thread_id TEXT, origin TEXT, status TEXT, provider TEXT, driver TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, node_id TEXT, provider_thread_id TEXT, provider_turn_id TEXT, parent_item_id TEXT, ordinal INTEGER, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT, inline_work_output TEXT);
    `);
    db.prepare(`INSERT INTO projection_projects VALUES (?,?,?)`).run("proj_lossless_t3", "Lossless T3", "/work/lossless");
    db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)`).run(
      "t3_lossless",
      "proj_lossless_t3",
      "Lossless T3 thread",
      "pi",
      "2026-12-26T00:00:00.000Z",
      "2026-12-26T01:00:00.000Z",
      null,
      JSON.stringify({ modelSelection: { instanceId: "pi", model: "qwen4-35b" } }),
    );
    db.exec("BEGIN IMMEDIATE");
    const insM = db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?)`);
    insM.run(
      "m_user",
      "t3_lossless",
      "run_1",
      "user",
      "2026-12-26T00:00:01.000Z",
      "2026-12-26T00:00:01.000Z",
      JSON.stringify({
        id: "m_user",
        role: "user",
        text: "Fix lossless import",
        senderThreadId: "parent_thread_x",
        modelSwitch: {
          from: { instanceId: "pi", model: "old-model" },
          to: { instanceId: "pi", model: "qwen4-35b", options: [{ id: "thought_level", value: "high" }] },
        },
        freshContext: true,
        attachments: [],
        context: {
          version: 1,
          records: [
            { contextId: "image_1", label: "shot.png", kind: "image", name: "shot.png", mimeType: "image/png", sizeBytes: 123 },
          ],
        },
      }),
    );
    insM.run(
      "m_assist",
      "t3_lossless",
      "run_1",
      "assistant",
      "2026-12-26T00:00:13.000Z",
      "2026-12-26T00:00:13.000Z",
      JSON.stringify({
        id: "m_assist",
        role: "assistant",
        text: "On it — fixing now.",
        phase: "final_answer",
        mediaSizes: [{ mediaType: "image/png", sizeBytes: 42 }],
        streaming: false,
      }),
    );
    insM.run(
      "m_notif",
      "t3_lossless",
      "run_1",
      "user",
      "2026-12-26T00:00:14.000Z",
      "2026-12-26T00:00:14.000Z",
      JSON.stringify({ id: "m_notif", role: "user", text: "Background task completed." }),
    );
    insM.run(
      "m_unmatched",
      "t3_lossless",
      "run_1",
      "user",
      "2026-12-26T00:00:20.000Z",
      "2026-12-26T00:00:20.000Z",
      JSON.stringify({ id: "m_unmatched", role: "user", text: "Unmatched fallback message" }),
    );
    const insI = db.prepare(`INSERT INTO orchestration_v2_projection_turn_items VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const item = (
      id: string,
      type: string,
      status: string,
      ordinal: number,
      startedAt: string,
      completedAt: string | null,
      extra: Record<string, unknown>,
      columnUpdatedAt?: string,
    ): void => {
      const payload: Record<string, unknown> = {
        id,
        threadId: "t3_lossless",
        runId: "run_1",
        nodeId: "node_1",
        providerThreadId: "pt_1",
        providerTurnId: "turn_1",
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status,
        title: null,
        startedAt,
        completedAt,
        updatedAt: completedAt ?? startedAt,
        type,
        ...extra,
      };
      insI.run(
        id,
        "t3_lossless",
        "run_1",
        "node_1",
        "pt_1",
        "turn_1",
        null,
        ordinal,
        type,
        status,
        columnUpdatedAt ?? completedAt ?? startedAt,
        JSON.stringify(payload),
        null,
      );
    };
    item("ti_user", "user_message", "completed", 1000001, "2026-12-26T00:00:01.000Z", "2026-12-26T00:00:01.000Z", {
      messageId: "m_user",
      text: "Fix lossless import",
      senderThreadId: "parent_thread_x",
      modelSwitch: {
        from: { instanceId: "pi", model: "old-model" },
        to: { instanceId: "pi", model: "qwen4-35b", options: [{ id: "thought_level", value: "high" }] },
      },
      freshContext: true,
      attachments: [],
      context: {
        version: 1,
        records: [
          { contextId: "image_1", label: "shot.png", kind: "image", name: "shot.png", mimeType: "image/png", sizeBytes: 123 },
        ],
      },
    });
    item("ti_cmd_ok", "command_execution", "completed", 1000002, "2026-12-26T00:00:02.000Z", "2026-12-26T00:00:03.000Z", {
      input: "pnpm build",
      output: "built ok",
      exitCode: 0,
      title: "Build",
    }, "2026-12-26T00:09:59.000Z");
    item("ti_cmd_fail", "command_execution", "failed", 1000003, "2026-12-26T00:00:04.000Z", "2026-12-26T00:00:05.000Z", {
      input: "pnpm test",
      output: "1 failed",
      exitCode: 1,
      title: "Test",
    });
    item("ti_tool_ok", "dynamic_tool", "completed", 1000004, "2026-12-26T00:00:06.000Z", "2026-12-26T00:00:07.000Z", {
      toolName: "read_file",
      input: { path: "a.ts" },
      output: "file body",
      title: "Read",
    });
    item("ti_tool_fail", "dynamic_tool", "failed", 1000005, "2026-12-26T00:00:08.000Z", "2026-12-26T00:00:09.000Z", {
      toolName: "grep",
      input: { pattern: "x" },
      output: "permission denied",
      title: "Grep",
    });
    item("ti_reason", "reasoning", "completed", 1000006, "2026-12-26T00:00:10.000Z", "2026-12-26T00:00:11.000Z", {
      text: "Thinking through import",
    });
    item("ti_assist", "assistant_message", "completed", 1000007, "2026-12-26T00:00:12.000Z", "2026-12-26T00:00:13.000Z", {
      messageId: "m_assist",
      text: "On it — fixing now.",
      phase: "final_answer",
      mediaSizes: [{ mediaType: "image/png", sizeBytes: 42 }],
      streaming: false,
    });
    item(
      "turn-item:message:m_notif",
      "notification",
      "completed",
      1000008,
      "2026-12-26T00:00:14.000Z",
      "2026-12-26T00:00:14.000Z",
      {
        source: { kind: "background_task" },
        outcome: "updated",
        summary: "Background activity updated",
      },
    );
    item("ti_file", "file_change", "completed", 1000009, "2026-12-26T00:00:15.000Z", "2026-12-26T00:00:16.000Z", {
      fileName: "src/a.ts",
      operation: "edit",
      diffStr: "--- a/src/a.ts\n+++ b/src/a.ts\n+line",
      oldStr: "old",
      newStr: "new",
      additions: 1,
      deletions: 1,
      title: "Edit a.ts",
    });
    item("ti_search", "file_search", "completed", 1000010, "2026-12-26T00:00:17.000Z", "2026-12-26T00:00:18.000Z", {
      pattern: "lossless",
      results: [{ path: "a.ts", line: 1, preview: "lossless" }],
      title: "Search",
    });
    item("ti_subagent", "subagent", "completed", 1000011, "2026-12-26T00:00:19.000Z", "2026-12-26T00:00:20.000Z", {
      subagentId: "sub_1",
      origin: "delegate",
      driver: "pi",
      providerInstanceId: "default",
      childThreadId: "child-1",
      prompt: "Audit schemas",
      result: "Audit done",
      title: "Audit",
    });
    item("ti_todo", "todo_list", "completed", 1000012, "2026-12-26T00:00:21.000Z", "2026-12-26T00:00:22.000Z", {
      planId: "plan_1",
      steps: [{ step: "one", status: "completed" }],
      title: "Plan",
    });
    item("ti_ckpt", "checkpoint", "completed", 1000013, "2026-12-26T00:00:23.000Z", "2026-12-26T00:00:24.000Z", {
      checkpointId: "cp_1",
      scopeId: "scope_1",
      files: ["a.ts"],
      title: "Checkpoint",
    });
    item("ti_input", "user_input_request", "completed", 1000014, "2026-12-26T00:00:25.000Z", "2026-12-26T00:00:26.000Z", {
      requestId: "req_1",
      questions: [{ id: "q1", prompt: "Choose?" }],
      questionAnswer: { q1: "A" },
      title: "Question",
    });
    item("ti_int_req", "run_interrupt_request", "completed", 1000015, "2026-12-26T00:00:27.000Z", "2026-12-26T00:00:28.000Z", {
      message: "Interrupt requested",
      title: "Interrupt",
    });
    item("ti_int_res", "run_interrupt_result", "completed", 1000016, "2026-12-26T00:00:29.000Z", "2026-12-26T00:00:30.000Z", {
      message: "Interrupt applied",
      title: "Interrupt result",
    });
    item("ti_error", "error", "failed", 1000017, "2026-12-26T00:00:31.000Z", "2026-12-26T00:00:32.000Z", {
      failure: {
        class: "provider_error",
        message: "Free usage limit reached. Connect a provider or switch models.",
        code: "provider.free-limit",
        retryable: true,
      },
      retry: { attempt: 1 },
      title: "Error",
    });
    item("ti_notice", "system_notice", "completed", 1000018, "2026-12-26T00:00:33.000Z", "2026-12-26T00:00:34.000Z", {
      message: "Heads up: check workspace",
      level: "warning",
      title: "Notice",
    });
    item("ti_compact", "compaction", "completed", 1000019, "2026-12-26T00:00:35.000Z", "2026-12-26T00:00:36.000Z", {
      driver: "anthropic",
      summary: "Summary prose of compaction.",
      title: "Compaction",
    });
    item("ti_handoff", "handoff", "completed", 1000020, "2026-12-26T00:00:37.000Z", "2026-12-26T00:00:38.000Z", {
      contextHandoffId: "hand_1",
      fromProviderThreadIds: ["pt_old"],
      toProviderThreadId: "pt_new",
      fromProviderInstanceIds: ["old"],
      toProviderInstanceId: "antigravity",
      fromModelSelections: [{ model: "old-model" }],
      toModel: "gemini-helium",
      strategy: "full_thread_summary",
      summary: "Handoff summary prose.",
      title: "Recovered context",
    });
    item("ti_unknown", "unknown_future_kind", "completed", 1000021, "2026-12-26T00:00:39.000Z", "2026-12-26T00:00:40.000Z", {
      foo: "bar",
      title: "Unknown future",
    });
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}
