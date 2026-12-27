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
          turns.push({ role: "user", text, createdAt, model: null, inputTokens: null, outputTokens: null, reasoningTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costUsd: null, tools: [] });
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
export const MAX_IMPORTED_TOOL_OUTPUT_CHARS = 16_384;

/** Maximum raw SQLite JSON string length parsed per event before capping. */
const MAX_RAW_EVENT_JSON_CHARS = 65_536;

/** Truncate oversized text with an explicit marker (never silently drop content). */
export function truncateWithMarker(text: string, maxChars: number = MAX_IMPORTED_TOOL_OUTPUT_CHARS): {
  text: string;
  truncated: boolean;
} {
  if (text.length <= maxChars) return { text, truncated: false };
  const omitted = text.length - maxChars;
  return {
    text: `${text.slice(0, maxChars)}\n… [truncated ${omitted.toLocaleString()} chars]`,
    truncated: true,
  };
}

/**
 * Compact an oversized `bb` event JSON blob immediately while reading so we
 * never retain megabytes of raw tool output in JS memory across 30k+ events.
 */
function compactBbEventData(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (raw.length <= MAX_RAW_EVENT_JSON_CHARS) return raw;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && parsed.item && typeof parsed.item === "object") {
      const item = parsed.item as Record<string, unknown>;
      if (typeof item.aggregatedOutput === "string") {
        item.aggregatedOutput = truncateWithMarker(item.aggregatedOutput, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text;
      }
      if (typeof item.result === "string") {
        item.result = truncateWithMarker(item.result, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text;
      } else if (item.result !== undefined) {
        const str = JSON.stringify(item.result);
        item.result = truncateWithMarker(str, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text;
      }
      if (typeof item.text === "string" && item.text.length > MAX_RAW_EVENT_JSON_CHARS) {
        item.text = truncateWithMarker(item.text, MAX_RAW_EVENT_JSON_CHARS).text;
      }
      return JSON.stringify(parsed);
    }
  } catch {
    /* fall through to plain cap */
  }
  return truncateWithMarker(raw, MAX_RAW_EVENT_JSON_CHARS).text;
}

/**
 * Compact an oversized T3 turn-item JSON blob immediately while reading.
 */
function compactT3PayloadJson(raw: unknown): string {
  if (typeof raw !== "string") return "{}";
  if (raw.length <= MAX_RAW_EVENT_JSON_CHARS) return raw;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object") {
      if (typeof parsed.output === "string") {
        parsed.output = truncateWithMarker(parsed.output, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text;
      } else if (parsed.output !== undefined) {
        const str = JSON.stringify(parsed.output);
        parsed.output = truncateWithMarker(str, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text;
      }
      if (typeof parsed.text === "string" && parsed.text.length > MAX_RAW_EVENT_JSON_CHARS) {
        parsed.text = truncateWithMarker(parsed.text, MAX_RAW_EVENT_JSON_CHARS).text;
      }
      return JSON.stringify(parsed);
    }
  } catch {
    /* fall through to plain cap */
  }
  return truncateWithMarker(raw, MAX_RAW_EVENT_JSON_CHARS).text;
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
    const stmt = db.prepare(
      `SELECT id, thread_id, sequence, type, item_id, item_kind, data, created_at
       FROM events
       WHERE thread_id = ?
         AND type IN ('client/turn/requested', 'item/completed', 'turn/completed', 'provider/error')
       ORDER BY sequence ASC`,
    );
    for (const r of stmt.iterate(threadId) as Iterable<Record<string, unknown>>) {
      count += 1;
      onEvent({
        id: String(r.id),
        threadId: String(r.thread_id),
        sequence: Number(r.sequence ?? 0),
        type: String(r.type ?? ""),
        itemId: typeof r.item_id === "string" ? r.item_id : null,
        itemKind: typeof r.item_kind === "string" ? r.item_kind : null,
        data: compactBbEventData(r.data),
        createdAt: parseExternalTimestampMs(r.created_at),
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

/** Read turn items for one T3 Code thread in ordinal order (compacting huge outputs). */
export function readT3ThreadTurnItems(dbPath: string, threadId: string): ExternalT3TurnItemRow[] {
  if (!dbPath || !threadId || !existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    if (!tables.has("orchestration_v2_projection_turn_items")) return [];
    if (!hasAllColumns(db, "orchestration_v2_projection_turn_items", ["thread_id", "ordinal", "payload_json"])) return [];
    const hasRunId = hasAllColumns(db, "orchestration_v2_projection_turn_items", ["run_id"]);
    const hasStatus = hasAllColumns(db, "orchestration_v2_projection_turn_items", ["status"]);
    const hasStarted = hasAllColumns(db, "orchestration_v2_projection_turn_items", ["started_at"]);
    const hasCompleted = hasAllColumns(db, "orchestration_v2_projection_turn_items", ["completed_at"]);
    const stmt = db.prepare(
      `SELECT rowid AS rid, thread_id, ${hasRunId ? "run_id" : "NULL AS run_id"}, ordinal,
              ${hasStatus ? "status" : "NULL AS status"}, payload_json,
              ${hasStarted ? "started_at" : "NULL AS started_at"},
              ${hasCompleted ? "completed_at" : "NULL AS completed_at"}
       FROM orchestration_v2_projection_turn_items
       WHERE thread_id = ?
       ORDER BY ordinal ASC, rowid ASC`,
    );
    const out: ExternalT3TurnItemRow[] = [];
    for (const r of stmt.iterate(threadId) as Iterable<Record<string, unknown>>) {
      out.push({
        id: `item_${String(r.rid)}`,
        threadId: String(r.thread_id),
        runId: typeof r.run_id === "string" ? r.run_id : null,
        ordinal: Number(r.ordinal ?? 0),
        status: typeof r.status === "string" ? r.status : null,
        payloadJson: compactT3PayloadJson(r.payload_json),
        startedAt: parseExternalTimestampMs(r.started_at),
        completedAt: parseExternalTimestampMs(r.completed_at),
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
