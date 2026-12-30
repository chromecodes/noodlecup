import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_BENCHMARK_SOURCE_LABELS,
  aggregateLocalBenchmarks,
  classifyBenchmarkStatus,
  normalizeUsagePayload,
  type LocalBenchmarkResponse,
  type LocalBenchmarkSample,
  type LocalBenchmarkSourceId,
  type LocalBenchmarkSourceInfo,
} from "@noodlecup/domain";
import {
  readBbAgentMetricsSamples,
  readBbThreadSamples,
  readNoodlecupBenchmarkSamples,
  readOpencodeBenchmarkSamples,
  readT3BenchmarkSamples,
  type LocalBenchmarkReadResult,
} from "@noodlecup/db";
import { discoverAntigravityTranscripts } from "./session-import/antigravity-parser.js";
import { defaultSessionImportRoots } from "./session-import/importer.js";
import { discoverPiSessionFiles } from "./session-import/pi-parser.js";

/**
 * Orchestrates strictly read-only telemetry collection across all 9 local AI
 * coding session stores on this device with a 5-minute in-memory TTL cache
 * (docs/local-session-benchmark-blueprint.md §3.3).
 *
 * ZERO prose, prompts, thinking text, tool outputs, thread titles, or secrets
 * are retained or cached — only numeric & categorical samples.
 * ZERO SQL here — every SQLite store is read via `@noodlecup/db`.
 */

export const LOCAL_BENCHMARK_CACHE_TTL_MS = 5 * 60_000;

export interface LocalBenchmarkRoots {
  bbAgentMetricsDbPath: string;
  bbDbPath: string;
  t3DbPath: string;
  opencodeDbPath: string;
  piSessionsDir: string;
  noodlecupDbPath: string;
  codexSessionsDir: string;
  claudeProjectsDir: string;
  antigravityBrainDirs: string[];
}

export interface LocalBenchmarkQuery {
  refresh?: boolean;
  tzOffsetMin?: number;
  sinceDays?: number | null;
  source?: LocalBenchmarkSourceId | null;
  model?: string | null;
}

export interface LocalBenchmarkServiceOptions {
  roots?: Partial<LocalBenchmarkRoots>;
  cacheTtlMs?: number;
  now?: () => number;
  maxFilesPerJsonlSource?: number;
}

interface CachedScan {
  scannedAt: number;
  samples: LocalBenchmarkSample[];
  sources: LocalBenchmarkSourceInfo[];
}

export function defaultLocalBenchmarkRoots(): LocalBenchmarkRoots {
  const home = homedir();
  const importRoots = defaultSessionImportRoots();
  return {
    bbAgentMetricsDbPath: join(home, ".bb", "plugins", "agent-metrics", "data.db"),
    bbDbPath: importRoots.bbDbPath ?? join(home, ".bb", "bb.db"),
    t3DbPath: importRoots.t3DbPath ?? join(home, ".t3", "userdata", "statev2.sqlite"),
    opencodeDbPath: importRoots.opencodeDbPath,
    piSessionsDir: importRoots.piSessionsDir,
    noodlecupDbPath: join(home, ".noodlecup", "noodlecup.db"),
    codexSessionsDir: join(home, ".codex", "sessions"),
    claudeProjectsDir: join(home, ".claude", "projects"),
    antigravityBrainDirs: importRoots.antigravityBrainDirs,
  };
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function numNonNegOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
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

function buildSourceInfo(
  source: LocalBenchmarkSourceId,
  path: string,
  state: "available" | "absent" | "error",
  sizeBytes: number | null,
  samples: readonly LocalBenchmarkSample[],
  error: string | null,
): LocalBenchmarkSourceInfo {
  let firstSeenAt: number | null = null;
  let lastSeenAt: number | null = null;
  for (const s of samples) {
    firstSeenAt = firstSeenAt === null ? s.atMs : Math.min(firstSeenAt, s.atMs);
    lastSeenAt = lastSeenAt === null ? s.atMs : Math.max(lastSeenAt, s.atMs);
  }
  return {
    source,
    label: LOCAL_BENCHMARK_SOURCE_LABELS[source],
    path,
    state,
    sizeBytes,
    sampleCount: samples.length,
    firstSeenAt,
    lastSeenAt,
    error,
  };
}

function fromDbResult(
  source: LocalBenchmarkSourceId,
  dbPath: string,
  res: LocalBenchmarkReadResult,
): { samples: LocalBenchmarkSample[]; info: LocalBenchmarkSourceInfo } {
  return {
    samples: res.samples,
    info: buildSourceInfo(source, dbPath, res.state, res.sizeBytes, res.samples, res.error),
  };
}

function discoverJsonlFilesRecursive(
  rootDir: string,
  opts: { limit: number; maxDepth?: number },
): { files: string[]; totalBytes: number; error: string | null } {
  const files: string[] = [];
  let totalBytes = 0;
  let error: string | null = null;
  const maxDepth = opts.maxDepth ?? 6;

  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || files.length >= opts.limit) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT") error = e instanceof Error ? e.message : String(e);
      return;
    }
    for (const entry of entries) {
      if (files.length >= opts.limit) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        files.push(full);
        try {
          totalBytes += statSync(full).size;
        } catch {
          /* ignore stat race */
        }
      }
    }
  };

  walk(rootDir, 0);
  return { files, totalBytes, error };
}

function sumFileSizes(paths: readonly string[]): number {
  let total = 0;
  for (const p of paths) {
    try {
      total += statSync(p).size;
    } catch {
      /* ignore stat race */
    }
  }
  return total;
}

/** Read-only Pi JSONL collector (reuses `discoverPiSessionFiles`). */
export function scanPiBenchmarkSamples(
  sessionsDir: string,
  limit = 1000,
): { samples: LocalBenchmarkSample[]; info: LocalBenchmarkSourceInfo } {
  if (!sessionsDir || !existsSync(sessionsDir)) {
    return {
      samples: [],
      info: buildSourceInfo("pi", sessionsDir, "absent", null, [], null),
    };
  }
  const { files, error } = discoverPiSessionFiles(sessionsDir, { limit });
  const sizeBytes = sumFileSizes(files.map((f) => f.path));
  const samples: LocalBenchmarkSample[] = [];

  for (const file of files) {
    let raw: string;
    try {
      raw = readFileSync(file.path, "utf-8");
    } catch {
      continue;
    }
    let currentProvider: string | null = null;
    let currentModel: string | null = null;
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (obj.type === "model_change") {
        currentProvider = strOrNull(obj.provider) ?? currentProvider;
        currentModel = strOrNull(obj.modelId) ?? currentModel;
        continue;
      }
      if (obj.type !== "message" || !obj.message || typeof obj.message !== "object") continue;
      const msg = obj.message as Record<string, unknown>;
      if (msg.role !== "assistant") continue;
      const atMs = parseTimestampMs(msg.timestamp) ?? parseTimestampMs(obj.timestamp);
      if (atMs === null) continue;
      const provider = strOrNull(msg.provider) ?? currentProvider;
      const model = strOrNull(msg.model) ?? currentModel;
      const usage = normalizeUsagePayload(msg.usage);
      const stopReason = strOrNull(msg.stopReason);
      const errHint = strOrNull(msg.errorMessage) ?? (typeof msg.error === "string" ? strOrNull(msg.error) : null);
      const isErr = stopReason === "error" || Boolean(errHint);
      if (!usage && !isErr) continue;
      const status = isErr ? classifyBenchmarkStatus("error", errHint ?? stopReason) : "ok";
      samples.push(
        makeSample("pi", {
          atMs,
          provider,
          model,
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

  return {
    samples,
    info: buildSourceInfo("pi", sessionsDir, error && samples.length === 0 ? "error" : "available", sizeBytes, samples, error),
  };
}

/**
 * Read-only Codex JSONL collector (`~/.codex/sessions/**\/*.jsonl`).
 * Uses `normalizeUsagePayload` so OpenAI/Codex `cached_input_tokens` subset is
 * subtracted from `input_tokens` (never double-counted).
 */
export function scanCodexBenchmarkSamples(
  sessionsDir: string,
  limit = 1000,
): { samples: LocalBenchmarkSample[]; info: LocalBenchmarkSourceInfo } {
  if (!sessionsDir || !existsSync(sessionsDir)) {
    return {
      samples: [],
      info: buildSourceInfo("codex", sessionsDir, "absent", null, [], null),
    };
  }
  const { files, totalBytes, error } = discoverJsonlFilesRecursive(sessionsDir, { limit });
  const samples: LocalBenchmarkSample[] = [];

  for (const filePath of files) {
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf-8");
    } catch {
      continue;
    }
    let currentProvider: string | null = "openai";
    let currentModel: string | null = null;
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      const type = obj.type;
      const payload =
        obj.payload && typeof obj.payload === "object" && !Array.isArray(obj.payload)
          ? (obj.payload as Record<string, unknown>)
          : null;
      if (type === "session_meta" && payload) {
        currentProvider = strOrNull(payload.model_provider) ?? currentProvider;
        continue;
      }
      if (type === "turn_context" && payload) {
        currentModel = strOrNull(payload.model) ?? currentModel;
        continue;
      }
      if (type !== "event_msg" || !payload) continue;
      const atMs = parseTimestampMs(obj.timestamp) ?? parseTimestampMs(payload.timestamp);
      if (atMs === null) continue;
      if (payload.type === "token_count") {
        const info =
          payload.info && typeof payload.info === "object" && !Array.isArray(payload.info)
            ? (payload.info as Record<string, unknown>)
            : null;
        const lastUsage = info?.last_token_usage ?? payload.last_token_usage ?? info?.total_token_usage;
        const usage = normalizeUsagePayload(lastUsage);
        if (!usage) continue;
        samples.push(
          makeSample("codex", {
            atMs,
            provider: currentProvider,
            model: strOrNull(payload.model) ?? currentModel,
            inputTokens: usage.inputTokens ?? null,
            outputTokens: usage.outputTokens ?? null,
            reasoningTokens: usage.reasoningTokens ?? null,
            cacheReadTokens: usage.cacheReadTokens ?? null,
            cacheWriteTokens: usage.cacheWriteTokens ?? null,
            costUsd: usage.costUsd ?? null,
            status: "ok",
          }),
        );
      } else if (payload.type === "error" || payload.type === "turn_aborted") {
        const errHint =
          strOrNull(payload.message) ?? strOrNull(payload.reason) ?? strOrNull(payload.error);
        const status = classifyBenchmarkStatus("error", errHint);
        samples.push(
          makeSample("codex", {
            atMs,
            provider: currentProvider,
            model: currentModel,
            status,
            failureCount: 1,
          }),
        );
      }
    }
  }

  return {
    samples,
    info: buildSourceInfo("codex", sessionsDir, error && samples.length === 0 ? "error" : "available", totalBytes, samples, error),
  };
}

/**
 * Read-only Claude Code JSONL collector (`~/.claude/projects/**\/*.jsonl`).
 * Deduplicates strictly by `message.id` (keeps the entry with highest
 * `outputTokens` / latest timestamp so streaming placeholders never double-count)
 * and uses Anthropic disjoint cache accounting via `normalizeUsagePayload`.
 */
export function scanClaudeBenchmarkSamples(
  projectsDir: string,
  limit = 1000,
): { samples: LocalBenchmarkSample[]; info: LocalBenchmarkSourceInfo } {
  if (!projectsDir || !existsSync(projectsDir)) {
    return {
      samples: [],
      info: buildSourceInfo("claude", projectsDir, "absent", null, [], null),
    };
  }
  const { files, totalBytes, error } = discoverJsonlFilesRecursive(projectsDir, { limit });
  const deduped = new Map<string, LocalBenchmarkSample>();
  const anonymous: LocalBenchmarkSample[] = [];

  for (const filePath of files) {
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf-8");
    } catch {
      continue;
    }
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (obj.type !== "assistant") continue;
      const msg =
        obj.message && typeof obj.message === "object" && !Array.isArray(obj.message)
          ? (obj.message as Record<string, unknown>)
          : null;
      if (!msg || !msg.usage) continue;
      const atMs = parseTimestampMs(obj.timestamp) ?? parseTimestampMs(msg.timestamp);
      if (atMs === null) continue;
      const usage = normalizeUsagePayload(msg.usage);
      if (!usage) continue;
      // Ignore empty streaming placeholder entries with zero input & zero output & zero cache.
      if (
        (usage.inputTokens ?? 0) === 0 &&
        (usage.outputTokens ?? 0) === 0 &&
        (usage.cacheReadTokens ?? 0) === 0 &&
        (usage.cacheWriteTokens ?? 0) === 0
      ) {
        continue;
      }
      const errHint = strOrNull(obj.error) ?? strOrNull(msg.stop_reason);
      const status =
        obj.isApiErrorMessage === true || (typeof obj.error === "string" && obj.error.length > 0)
          ? classifyBenchmarkStatus("error", errHint)
          : "ok";
      const sample = makeSample("claude", {
        atMs,
        provider: "anthropic",
        model: strOrNull(msg.model),
        inputTokens: usage.inputTokens ?? null,
        outputTokens: usage.outputTokens ?? null,
        reasoningTokens: usage.reasoningTokens ?? null,
        cacheReadTokens: usage.cacheReadTokens ?? null,
        cacheWriteTokens: usage.cacheWriteTokens ?? null,
        costUsd: usage.costUsd ?? null,
        status,
        failureCount: status === "ok" ? 0 : 1,
      });

      const msgId = strOrNull(msg.id);
      if (!msgId) {
        anonymous.push(sample);
        continue;
      }
      const prev = deduped.get(msgId);
      if (
        !prev ||
        (sample.outputTokens ?? -1) > (prev.outputTokens ?? -1) ||
        ((sample.outputTokens ?? -1) === (prev.outputTokens ?? -1) && sample.atMs >= prev.atMs)
      ) {
        deduped.set(msgId, sample);
      }
    }
  }

  const samples = [...deduped.values(), ...anonymous];
  return {
    samples,
    info: buildSourceInfo("claude", projectsDir, error && samples.length === 0 ? "error" : "available", totalBytes, samples, error),
  };
}

/**
 * Read-only Antigravity transcript collector (reuses `discoverAntigravityTranscripts`).
 * Cost is always honest `null`; zero prose retained.
 */
export function scanAntigravityBenchmarkSamples(
  brainDirs: readonly string[],
  limit = 1000,
): { samples: LocalBenchmarkSample[]; info: LocalBenchmarkSourceInfo } {
  const existing = brainDirs.filter((d) => existsSync(d));
  const displayPath = brainDirs[0] ?? "";
  if (existing.length === 0) {
    return {
      samples: [],
      info: buildSourceInfo("antigravity", displayPath, "absent", null, [], null),
    };
  }
  const { files, error } = discoverAntigravityTranscripts(existing, { limit });
  const sizeBytes = sumFileSizes(files.map((f) => f.path));
  const samples: LocalBenchmarkSample[] = [];

  for (const file of files) {
    let raw: string;
    try {
      raw = readFileSync(file.path, "utf-8");
    } catch {
      continue;
    }
    let currentModel: string | null = null;
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      const type = strOrNull(obj.type);
      const model = strOrNull(obj.model);
      if (model) currentModel = model;
      const atMs = parseTimestampMs(obj.created_at);
      if (atMs === null) continue;
      if (type !== "PLANNER_RESPONSE" && type !== "ERROR_MESSAGE") continue;
      const rawStatus = strOrNull(obj.status);
      const errHint =
        typeof obj.error === "string"
          ? obj.error
          : obj.error_code !== undefined && obj.error_code !== null
            ? String(obj.error_code)
            : null;
      const isErr = type === "ERROR_MESSAGE" || rawStatus?.toUpperCase() === "ERROR" || Boolean(errHint);
      const status = isErr ? classifyBenchmarkStatus(rawStatus ?? "error", errHint) : "ok";
      samples.push(
        makeSample("antigravity", {
          atMs,
          provider: "antigravity",
          model: model ?? currentModel,
          inputTokens: numNonNegOrNull(obj.input_tokens),
          outputTokens: numNonNegOrNull(obj.output_tokens),
          cacheReadTokens: numNonNegOrNull(obj.cache_read_tokens),
          costUsd: null, // Antigravity never reports USD cost → honest null.
          status,
          failureCount: status === "ok" ? 0 : 1,
        }),
      );
    }
  }

  return {
    samples,
    info: buildSourceInfo(
      "antigravity",
      displayPath,
      error && samples.length === 0 ? "error" : "available",
      sizeBytes,
      samples,
      error,
    ),
  };
}

export class LocalBenchmarkService {
  private readonly roots: LocalBenchmarkRoots;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly maxFiles: number;
  private cache: CachedScan | null = null;

  constructor(opts: LocalBenchmarkServiceOptions = {}) {
    const defaults = defaultLocalBenchmarkRoots();
    this.roots = {
      ...defaults,
      ...opts.roots,
      antigravityBrainDirs: opts.roots?.antigravityBrainDirs ?? defaults.antigravityBrainDirs,
    };
    this.cacheTtlMs = opts.cacheTtlMs ?? LOCAL_BENCHMARK_CACHE_TTL_MS;
    this.now = opts.now ?? Date.now;
    this.maxFiles = opts.maxFilesPerJsonlSource ?? 1000;
  }

  clearCache(): void {
    this.cache = null;
  }

  private collect(refresh: boolean): CachedScan {
    const nowMs = this.now();
    if (!refresh && this.cache && nowMs - this.cache.scannedAt < this.cacheTtlMs) {
      return this.cache;
    }

    const results = [
      fromDbResult(
        "bb_agent_metrics",
        this.roots.bbAgentMetricsDbPath,
        readBbAgentMetricsSamples(this.roots.bbAgentMetricsDbPath),
      ),
      fromDbResult("bb", this.roots.bbDbPath, readBbThreadSamples(this.roots.bbDbPath)),
      fromDbResult("t3", this.roots.t3DbPath, readT3BenchmarkSamples(this.roots.t3DbPath)),
      fromDbResult(
        "opencode",
        this.roots.opencodeDbPath,
        readOpencodeBenchmarkSamples(this.roots.opencodeDbPath),
      ),
      scanPiBenchmarkSamples(this.roots.piSessionsDir, this.maxFiles),
      fromDbResult(
        "noodlecup",
        this.roots.noodlecupDbPath,
        readNoodlecupBenchmarkSamples(this.roots.noodlecupDbPath),
      ),
      scanCodexBenchmarkSamples(this.roots.codexSessionsDir, this.maxFiles),
      scanClaudeBenchmarkSamples(this.roots.claudeProjectsDir, this.maxFiles),
      scanAntigravityBenchmarkSamples(this.roots.antigravityBrainDirs, this.maxFiles),
    ];

    const entry: CachedScan = {
      scannedAt: nowMs,
      samples: results.flatMap((r) => r.samples),
      sources: results.map((r) => r.info),
    };
    this.cache = entry;
    return entry;
  }

  getLocalBenchmarks(query: LocalBenchmarkQuery = {}): LocalBenchmarkResponse {
    const scan = this.collect(Boolean(query.refresh));
    return aggregateLocalBenchmarks(scan.samples, scan.sources, {
      tzOffsetMin: query.tzOffsetMin ?? -new Date(this.now()).getTimezoneOffset(),
      sinceDays: query.sinceDays ?? null,
      sourceFilter: query.source ?? null,
      modelFilter: query.model ?? null,
      nowMs: this.now(),
    });
  }

  getSources(refresh = false): LocalBenchmarkSourceInfo[] {
    return [...this.collect(refresh).sources];
  }
}
