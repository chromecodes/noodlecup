import { existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  classifyBenchmarkStatus,
  normalizeUsagePayload,
  type LocalBenchmarkSample,
  type LocalBenchmarkSourceId,
} from "@noodlecup/domain";
import { parseExternalTimestampMs } from "./external-session-reader.js";

/**
 * Strictly read-only SQLite benchmark extractors for local AI coding stores
 * (docs/local-session-benchmark-blueprint.md §3.2).
 *
 * HARD INVARIANTS:
 * - Every connection opens with `{ readOnly: true }` and closes in `finally`.
 * - Zero prompts, message bodies, thinking prose, tool outputs, thread titles,
 *   or credentials are ever selected, retained, logged, or returned.
 * - Live schemas are probed via `PRAGMA table_info` so schema drift degrades
 *   to an honest per-source error instead of crashing the scan.
 * - ALL SQLite access for local benchmarks lives here (AGENTS.md Rule 2).
 */

export interface LocalBenchmarkReadResult {
  samples: LocalBenchmarkSample[];
  state: "available" | "absent" | "error";
  sizeBytes: number | null;
  error: string | null;
}

const DEFAULT_MAX_ROWS = 25_000;

function openReadOnly(dbPath: string): DatabaseSync {
  return new DatabaseSync(dbPath, { readOnly: true });
}

function fileSizeOrNull(dbPath: string): number | null {
  try {
    return statSync(dbPath).size;
  } catch {
    return null;
  }
}

function tableNames(db: DatabaseSync): Set<string> {
  const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function numNonNegOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function safeJsonRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractErrorHint(record: Record<string, unknown> | null): string | null {
  if (!record) return null;
  const err = record.error;
  if (typeof err === "string" && err.trim()) return err.trim().slice(0, 240);
  if (err && typeof err === "object" && !Array.isArray(err)) {
    const e = err as Record<string, unknown>;
    const parts = [e.code, e.status, e.statusCode, e.type, e.name, e.message]
      .filter((v) => typeof v === "string" || typeof v === "number")
      .map((v) => String(v));
    if (parts.length > 0) return parts.join(" ").slice(0, 240);
  }
  const msg = record.message ?? record.errorMessage ?? record.reason ?? record.failureKind ?? record.failure_kind;
  return typeof msg === "string" && msg.trim() ? msg.trim().slice(0, 240) : null;
}

function extractProviderFromModel(model: string | null): string | null {
  if (!model) return null;
  const slash = model.indexOf("/");
  if (slash > 0 && slash < model.length - 1) return model.slice(0, slash);
  return null;
}

function extractModelFromRecord(record: Record<string, unknown> | null): string | null {
  if (!record) return null;
  const m = record.model;
  if (typeof m === "string" && m.trim()) return m.trim();
  if (m && typeof m === "object" && !Array.isArray(m)) {
    const id = (m as Record<string, unknown>).id;
    if (typeof id === "string" && id.trim()) return id.trim();
  }
  const sel = record.modelSelection;
  if (sel && typeof sel === "object" && !Array.isArray(sel)) {
    const modelId = (sel as Record<string, unknown>).modelId ?? (sel as Record<string, unknown>).model;
    if (typeof modelId === "string" && modelId.trim()) return modelId.trim();
  }
  return null;
}

function makeSample(
  source: LocalBenchmarkSourceId,
  partial: Partial<LocalBenchmarkSample> & { atMs: number },
): LocalBenchmarkSample {
  return {
    source,
    provider: partial.provider ?? null,
    model: partial.model ?? null,
    atMs: partial.atMs,
    durationMs: partial.durationMs ?? null,
    ttftMs: partial.ttftMs ?? null,
    thinkMs: partial.thinkMs ?? null,
    toolMs: partial.toolMs ?? null,
    writeMs: partial.writeMs ?? null,
    modelMs: partial.modelMs ?? null,
    inputTokens: partial.inputTokens ?? null,
    outputTokens: partial.outputTokens ?? null,
    reasoningTokens: partial.reasoningTokens ?? null,
    cacheReadTokens: partial.cacheReadTokens ?? null,
    cacheWriteTokens: partial.cacheWriteTokens ?? null,
    costUsd: partial.costUsd ?? null,
    callCount: partial.callCount ?? null,
    failureCount: partial.failureCount ?? null,
    status: partial.status ?? "ok",
  };
}

function withReadOnlyDb(
  dbPath: string,
  fn: (db: DatabaseSync, tables: Set<string>) => { samples: LocalBenchmarkSample[]; error?: string | null },
): LocalBenchmarkReadResult {
  if (!dbPath || !existsSync(dbPath)) {
    return { samples: [], state: "absent", sizeBytes: null, error: null };
  }
  const sizeBytes = fileSizeOrNull(dbPath);
  let db: DatabaseSync | null = null;
  try {
    db = openReadOnly(dbPath);
    const tables = tableNames(db);
    const out = fn(db, tables);
    if (out.error && out.samples.length === 0) {
      return { samples: [], state: "error", sizeBytes, error: out.error };
    }
    return { samples: out.samples, state: "available", sizeBytes, error: out.error ?? null };
  } catch (e) {
    return {
      samples: [],
      state: "error",
      sizeBytes,
      error: e instanceof Error ? e.message : String(e),
    };
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * Extract numeric turn telemetry from `~/.bb/plugins/agent-metrics/data.db`.
 * NEVER selects `prompt` or `thread_title`.
 */
export function readBbAgentMetricsSamples(
  dbPath: string,
  opts: { limit?: number } = {},
): LocalBenchmarkReadResult {
  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_MAX_ROWS, 50_000));
  return withReadOnlyDb(dbPath, (db, tables) => {
    if (!tables.has("turns")) {
      return { samples: [], error: "missing turns table" };
    }
    const cols = tableColumns(db, "turns");
    if (!cols.has("start_ms")) {
      return { samples: [], error: "turns table missing start_ms column" };
    }
    const col = (name: string) => (cols.has(name) ? name : `NULL AS ${name}`);
    const sql = `SELECT ${col("start_ms")}, ${col("end_ms")}, ${col("duration_ms")}, ${col("tool_ms")}, ${col("think_ms")}, ${col("write_ms")}, ${col("model_ms")}, ${col("model")}, ${col("calls")}, ${col("failures")} FROM turns WHERE start_ms IS NOT NULL ORDER BY start_ms DESC LIMIT ?`;
    const rows = db.prepare(sql).all(limit) as Array<Record<string, unknown>>;
    const samples: LocalBenchmarkSample[] = [];
    for (const r of rows) {
      const atMs = parseExternalTimestampMs(r.start_ms);
      if (atMs === null) continue;
      const model = strOrNull(r.model);
      const endMs = parseExternalTimestampMs(r.end_ms);
      const durationMs =
        numNonNegOrNull(r.duration_ms) ?? (endMs !== null && endMs >= atMs ? endMs - atMs : null);
      const failures = numNonNegOrNull(r.failures);
      const calls = numNonNegOrNull(r.calls);
      samples.push(
        makeSample("bb_agent_metrics", {
          atMs,
          provider: extractProviderFromModel(model),
          model,
          durationMs,
          toolMs: numNonNegOrNull(r.tool_ms),
          thinkMs: numNonNegOrNull(r.think_ms),
          writeMs: numNonNegOrNull(r.write_ms),
          modelMs: numNonNegOrNull(r.model_ms),
          callCount: calls,
          failureCount: failures,
          status: failures !== null && failures > 0 ? "error" : "ok",
        }),
      );
    }
    return { samples };
  });
}

/**
 * Extract status & failure metadata from `~/.bb/bb.db` `threads`.
 * NEVER selects `title`, `title_fallback`, or `startup_context`.
 */
export function readBbThreadSamples(
  dbPath: string,
  opts: { limit?: number } = {},
): LocalBenchmarkReadResult {
  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_MAX_ROWS, 50_000));
  return withReadOnlyDb(dbPath, (db, tables) => {
    if (!tables.has("threads")) {
      return { samples: [], error: "missing threads table" };
    }
    const cols = tableColumns(db, "threads");
    const col = (name: string) => (cols.has(name) ? name : `NULL AS ${name}`);
    const deletedClause = cols.has("deleted_at") ? "WHERE deleted_at IS NULL" : "";
    const orderCol = cols.has("status_changed_at")
      ? "status_changed_at"
      : cols.has("updated_at")
        ? "updated_at"
        : cols.has("created_at")
          ? "created_at"
          : null;
    const orderSql = orderCol ? `ORDER BY ${orderCol} DESC` : "";
    const sql = `SELECT ${col("provider_id")}, ${col("model_override")}, ${col("status")}, ${col("status_changed_at")}, ${col("failure_kind")}, ${col("updated_at")}, ${col("created_at")} FROM threads ${deletedClause} ${orderSql} LIMIT ?`;
    const rows = db.prepare(sql).all(limit) as Array<Record<string, unknown>>;
    const samples: LocalBenchmarkSample[] = [];
    for (const r of rows) {
      const atMs =
        parseExternalTimestampMs(r.status_changed_at) ??
        parseExternalTimestampMs(r.updated_at) ??
        parseExternalTimestampMs(r.created_at);
      if (atMs === null) continue;
      const model = strOrNull(r.model_override);
      const provider = strOrNull(r.provider_id) ?? extractProviderFromModel(model);
      const status = classifyBenchmarkStatus(strOrNull(r.status), strOrNull(r.failure_kind));
      samples.push(
        makeSample("bb", {
          atMs,
          provider,
          model,
          status,
          failureCount: status === "ok" ? 0 : 1,
        }),
      );
    }
    return { samples };
  });
}

/**
 * Extract run & provider-turn timing/usage/error metadata from T3 Code
 * `~/.t3/userdata/statev2.sqlite` (`orchestration_v2_projection_runs` and
 * `orchestration_v2_projection_provider_turns`). Zero prose retained.
 */
export function readT3BenchmarkSamples(
  dbPath: string,
  opts: { limit?: number } = {},
): LocalBenchmarkReadResult {
  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_MAX_ROWS, 50_000));
  return withReadOnlyDb(dbPath, (db, tables) => {
    const hasRuns = tables.has("orchestration_v2_projection_runs");
    const turnsTable = tables.has("orchestration_v2_projection_provider_turns")
      ? "orchestration_v2_projection_provider_turns"
      : tables.has("provider_turns")
        ? "provider_turns"
        : null;

    if (!hasRuns && !turnsTable) {
      return { samples: [], error: "missing t3 run and provider turn tables" };
    }

    const samples: LocalBenchmarkSample[] = [];
    // Map provider_thread_id → { provider, model } from runs when available.
    const threadMeta = new Map<string, { provider: string | null; model: string | null }>();

    if (hasRuns) {
      const rCols = tableColumns(db, "orchestration_v2_projection_runs");
      const col = (name: string) => (rCols.has(name) ? name : `NULL AS ${name}`);
      const rows = db
        .prepare(
          `SELECT ${col("provider")}, ${col("provider_instance_id")}, ${col("provider_thread_id")}, ${col("status")}, ${col("requested_at")}, ${col("completed_at")}, ${col("payload_json")} FROM orchestration_v2_projection_runs LIMIT ?`,
        )
        .all(limit) as Array<Record<string, unknown>>;

      for (const r of rows) {
        const payload = safeJsonRecord(r.payload_json);
        const provider = strOrNull(r.provider) ?? strOrNull(r.provider_instance_id);
        const model = extractModelFromRecord(payload);
        const pThreadId = strOrNull(r.provider_thread_id);
        if (pThreadId && (provider || model)) {
          threadMeta.set(pThreadId, { provider, model });
        }
        // Only emit run rows directly if provider_turns table is absent (avoids double-counting).
        if (!turnsTable) {
          const startedAt =
            parseExternalTimestampMs(payload?.startedAt) ?? parseExternalTimestampMs(r.requested_at);
          const completedAt =
            parseExternalTimestampMs(r.completed_at) ?? parseExternalTimestampMs(payload?.completedAt);
          if (startedAt === null) continue;
          const durationMs =
            completedAt !== null && completedAt >= startedAt ? completedAt - startedAt : null;
          const status = classifyBenchmarkStatus(strOrNull(r.status), extractErrorHint(payload));
          samples.push(
            makeSample("t3", {
              atMs: startedAt,
              provider,
              model,
              durationMs,
              status,
              failureCount: status === "ok" ? 0 : 1,
            }),
          );
        }
      }
    }

    if (turnsTable) {
      const tCols = tableColumns(db, turnsTable);
      const col = (name: string) => (tCols.has(name) ? name : `NULL AS ${name}`);
      const rows = db
        .prepare(
          `SELECT ${col("provider_thread_id")}, ${col("status")}, ${col("started_at")}, ${col("completed_at")}, ${col("payload_json")} FROM ${turnsTable} LIMIT ?`,
        )
        .all(limit) as Array<Record<string, unknown>>;

      for (const r of rows) {
        const payload = safeJsonRecord(r.payload_json);
        const startedAt =
          parseExternalTimestampMs(r.started_at) ?? parseExternalTimestampMs(payload?.startedAt);
        if (startedAt === null) continue;
        const completedAt =
          parseExternalTimestampMs(r.completed_at) ?? parseExternalTimestampMs(payload?.completedAt);
        const durationMs =
          completedAt !== null && completedAt >= startedAt ? completedAt - startedAt : null;

        const meta = threadMeta.get(strOrNull(r.provider_thread_id) ?? "") ?? null;
        const model = extractModelFromRecord(payload) ?? meta?.model ?? null;
        const provider = meta?.provider ?? extractProviderFromModel(model);

        const usage =
          normalizeUsagePayload(payload?.turnTokenUsage) ??
          normalizeUsagePayload(payload?.tokenUsage) ??
          normalizeUsagePayload(payload?.usage);
        const status = classifyBenchmarkStatus(strOrNull(r.status), extractErrorHint(payload));

        samples.push(
          makeSample("t3", {
            atMs: startedAt,
            provider,
            model,
            durationMs,
            inputTokens: usage?.inputTokens ?? null,
            outputTokens: usage?.outputTokens ?? null,
            reasoningTokens: usage?.reasoningTokens ?? null,
            cacheReadTokens: usage?.cacheReadTokens ?? null,
            cacheWriteTokens: usage?.cacheWriteTokens ?? null,
            costUsd: usage?.costUsd ?? null,
            status,
            failureCount: status === "ok" ? 0 : 1,
          }),
        );
      }
    }

    return { samples };
  });
}

/**
 * Extract assistant turn timing (including real TTFT `firstToken - created`),
 * token usage, cost, and error class from OpenCode v2 `session_v2` /
 * `session_message` (`~/.local/share/opencode/opencode.db`). Zero prose retained.
 */
export function readOpencodeBenchmarkSamples(
  dbPath: string,
  opts: { limit?: number } = {},
): LocalBenchmarkReadResult {
  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_MAX_ROWS, 50_000));
  return withReadOnlyDb(dbPath, (db, tables) => {
    if (!tables.has("session_message")) {
      return { samples: [], error: "missing session_message table (expected OpenCode v2 schema)" };
    }
    const mCols = tableColumns(db, "session_message");
    if (!mCols.has("data") || !mCols.has("type")) {
      return { samples: [], error: "session_message missing required type/data columns" };
    }

    const sessionModels = new Map<string, string>();
    if (tables.has("session_v2")) {
      const sCols = tableColumns(db, "session_v2");
      if (sCols.has("id") && sCols.has("model")) {
        const sRows = db.prepare(`SELECT id, model FROM session_v2 WHERE model IS NOT NULL`).all() as Array<{
          id: string;
          model: string | null;
        }>;
        for (const s of sRows) {
          const m = strOrNull(s.model);
          if (m) sessionModels.set(String(s.id), m);
        }
      }
    }

    const hasSessionId = mCols.has("session_id");
    const hasCreated = mCols.has("time_created");
    const orderSql = hasCreated ? "ORDER BY time_created DESC" : "";
    const sql = `SELECT ${hasSessionId ? "session_id" : "NULL AS session_id"}, ${hasCreated ? "time_created" : "NULL AS time_created"}, data FROM session_message WHERE type = 'assistant' ${orderSql} LIMIT ?`;
    const rows = db.prepare(sql).all(limit) as Array<Record<string, unknown>>;

    const samples: LocalBenchmarkSample[] = [];
    for (const r of rows) {
      const data = safeJsonRecord(r.data);
      if (!data) continue;
      const time = (data.time && typeof data.time === "object" && !Array.isArray(data.time)
        ? data.time
        : null) as Record<string, unknown> | null;
      const createdAt = parseExternalTimestampMs(time?.created) ?? parseExternalTimestampMs(r.time_created);
      if (createdAt === null) continue;
      const firstTokenAt = parseExternalTimestampMs(time?.firstToken);
      const completedAt = parseExternalTimestampMs(time?.completed);
      const ttftMs =
        firstTokenAt !== null && firstTokenAt >= createdAt ? firstTokenAt - createdAt : null;
      const durationMs =
        completedAt !== null && completedAt >= createdAt ? completedAt - createdAt : null;

      const modelObj =
        data.model && typeof data.model === "object" && !Array.isArray(data.model)
          ? (data.model as Record<string, unknown>)
          : null;
      const model =
        strOrNull(modelObj?.id) ??
        strOrNull(data.model) ??
        sessionModels.get(String(r.session_id ?? "")) ??
        null;
      const provider = strOrNull(modelObj?.providerID) ?? extractProviderFromModel(model);

      const usage = normalizeUsagePayload(data);
      const finish = strOrNull(data.finish) ?? strOrNull(data.rawFinish);
      const errHint = extractErrorHint(data);
      const status = errHint
        ? classifyBenchmarkStatus("error", errHint)
        : finish === "error"
          ? "error"
          : "ok";

      samples.push(
        makeSample("opencode", {
          atMs: createdAt,
          provider,
          model,
          durationMs,
          ttftMs,
          inputTokens: usage?.inputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          reasoningTokens: usage?.reasoningTokens ?? null,
          cacheReadTokens: usage?.cacheReadTokens ?? null,
          cacheWriteTokens: usage?.cacheWriteTokens ?? null,
          costUsd: usage?.costUsd ?? null,
          status,
          failureCount: status === "ok" ? 0 : 1,
        }),
      );
    }

    return { samples };
  });
}

/**
 * Extract usage/error/status events from Noodlecup's own SQLite DB strictly
 * read-only (`{ readOnly: true }`). Never writes or migrates.
 */
export function readNoodlecupBenchmarkSamples(
  dbPath: string,
  opts: { limit?: number } = {},
): LocalBenchmarkReadResult {
  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_MAX_ROWS, 50_000));
  return withReadOnlyDb(dbPath, (db, tables) => {
    if (!tables.has("thread_events")) {
      return { samples: [], error: "missing thread_events table" };
    }
    const eCols = tableColumns(db, "thread_events");
    if (!eCols.has("type") || !eCols.has("payload_json") || !eCols.has("created_at")) {
      return { samples: [], error: "thread_events missing required columns" };
    }
    const hasThreads = tables.has("threads");
    const hasProfiles = tables.has("profiles");

    const sql =
      hasThreads && hasProfiles
        ? `SELECT e.type, e.payload_json, e.created_at, t.model AS thread_model, p.harness_id AS harness_id
           FROM thread_events e
           LEFT JOIN threads t ON t.id = e.thread_id
           LEFT JOIN profiles p ON p.id = t.profile_id
           WHERE e.type IN ('usage', 'error', 'status')
           ORDER BY e.created_at DESC
           LIMIT ?`
        : hasThreads
          ? `SELECT e.type, e.payload_json, e.created_at, t.model AS thread_model, NULL AS harness_id
             FROM thread_events e
             LEFT JOIN threads t ON t.id = e.thread_id
             WHERE e.type IN ('usage', 'error', 'status')
             ORDER BY e.created_at DESC
             LIMIT ?`
          : `SELECT type, payload_json, created_at, NULL AS thread_model, NULL AS harness_id
             FROM thread_events
             WHERE type IN ('usage', 'error', 'status')
             ORDER BY created_at DESC
             LIMIT ?`;

    const rows = db.prepare(sql).all(limit) as Array<Record<string, unknown>>;
    const samples: LocalBenchmarkSample[] = [];
    for (const r of rows) {
      const atMs = parseExternalTimestampMs(r.created_at);
      if (atMs === null) continue;
      const type = strOrNull(r.type);
      const payload = safeJsonRecord(r.payload_json);
      const model = extractModelFromRecord(payload) ?? strOrNull(r.thread_model);
      const provider = strOrNull(r.harness_id) ?? extractProviderFromModel(model);

      if (type === "usage") {
        const usage = normalizeUsagePayload(payload);
        if (!usage) continue;
        samples.push(
          makeSample("noodlecup", {
            atMs,
            provider,
            model,
            inputTokens: usage.inputTokens ?? null,
            outputTokens: usage.outputTokens ?? null,
            reasoningTokens: usage.reasoningTokens ?? null,
            cacheReadTokens: usage.cacheReadTokens ?? null,
            cacheWriteTokens: usage.cacheWriteTokens ?? null,
            costUsd: usage.costUsd ?? null,
            status: "ok",
          }),
        );
      } else if (type === "error") {
        const status = classifyBenchmarkStatus("error", extractErrorHint(payload));
        samples.push(
          makeSample("noodlecup", {
            atMs,
            provider,
            model,
            status,
            failureCount: 1,
          }),
        );
      } else if (type === "status") {
        const rawStatus = strOrNull(payload?.status);
        if (!rawStatus) continue;
        const status = classifyBenchmarkStatus(rawStatus, extractErrorHint(payload));
        // Skip noisy intermediate running/idle transitions; count failures only.
        if (status === "ok") continue;
        samples.push(
          makeSample("noodlecup", {
            atMs,
            provider,
            model,
            status,
            failureCount: 1,
          }),
        );
      }
    }
    return { samples };
  });
}
