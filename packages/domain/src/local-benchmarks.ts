import { z } from "zod";

/**
 * Local Session Benchmarks & 24h Traffic Heatmap contracts and pure aggregator
 * (docs/local-session-benchmark-blueprint.md §3.1).
 *
 * Pure, React/DOM/Node-free — bundled into console and extension builds.
 * Strictly numeric & categorical telemetry only; zero prompts, message bodies,
 * thinking prose, tool outputs, thread titles, or credentials.
 */

export const LOCAL_BENCHMARK_SOURCES = [
  "bb_agent_metrics",
  "bb",
  "t3",
  "opencode",
  "pi",
  "noodlecup",
  "codex",
  "claude",
  "antigravity",
] as const;

export const LocalBenchmarkSourceIdSchema = z.enum(LOCAL_BENCHMARK_SOURCES);
export type LocalBenchmarkSourceId = z.infer<typeof LocalBenchmarkSourceIdSchema>;

export const LOCAL_BENCHMARK_STATUSES = [
  "ok",
  "rate_limited",
  "timeout",
  "auth",
  "error",
] as const;

export const LocalBenchmarkStatusSchema = z.enum(LOCAL_BENCHMARK_STATUSES);
export type LocalBenchmarkStatus = z.infer<typeof LocalBenchmarkStatusSchema>;

export const LocalBenchmarkSourceStateSchema = z.enum(["available", "absent", "error"]);
export type LocalBenchmarkSourceState = z.infer<typeof LocalBenchmarkSourceStateSchema>;

export const LocalBenchmarkSampleSchema = z.object({
  source: LocalBenchmarkSourceIdSchema,
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** UTC epoch milliseconds. */
  atMs: z.number().finite(),
  durationMs: z.number().finite().nonnegative().nullable(),
  ttftMs: z.number().finite().nonnegative().nullable(),
  thinkMs: z.number().finite().nonnegative().nullable(),
  toolMs: z.number().finite().nonnegative().nullable(),
  writeMs: z.number().finite().nonnegative().nullable(),
  modelMs: z.number().finite().nonnegative().nullable(),
  inputTokens: z.number().finite().nonnegative().nullable(),
  outputTokens: z.number().finite().nonnegative().nullable(),
  reasoningTokens: z.number().finite().nonnegative().nullable(),
  cacheReadTokens: z.number().finite().nonnegative().nullable(),
  cacheWriteTokens: z.number().finite().nonnegative().nullable(),
  costUsd: z.number().finite().nonnegative().nullable(),
  callCount: z.number().finite().nonnegative().nullable(),
  failureCount: z.number().finite().nonnegative().nullable(),
  status: LocalBenchmarkStatusSchema,
});
export type LocalBenchmarkSample = z.infer<typeof LocalBenchmarkSampleSchema>;

export const LocalBenchmarkSourceInfoSchema = z.object({
  source: LocalBenchmarkSourceIdSchema,
  label: z.string(),
  path: z.string(),
  state: LocalBenchmarkSourceStateSchema,
  sizeBytes: z.number().finite().nonnegative().nullable(),
  sampleCount: z.number().int().nonnegative(),
  firstSeenAt: z.number().finite().nullable(),
  lastSeenAt: z.number().finite().nullable(),
  error: z.string().nullable(),
});
export type LocalBenchmarkSourceInfo = z.infer<typeof LocalBenchmarkSourceInfoSchema>;

export const LocalBenchmarkModelSummarySchema = z.object({
  source: LocalBenchmarkSourceIdSchema,
  provider: z.string().nullable(),
  model: z.string(),
  normalizedModel: z.string(),
  sampleCount: z.number().int().nonnegative(),
  okCount: z.number().int().nonnegative(),
  rateLimitedCount: z.number().int().nonnegative(),
  timeoutCount: z.number().int().nonnegative(),
  authCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  errorRatePct: z.number().finite().nullable(),
  rateLimitedPct: z.number().finite().nullable(),
  timeoutPct: z.number().finite().nullable(),
  medianDurationMs: z.number().finite().nullable(),
  p95DurationMs: z.number().finite().nullable(),
  medianTtftMs: z.number().finite().nullable(),
  medianThinkMs: z.number().finite().nullable(),
  medianModelMs: z.number().finite().nullable(),
  medianTokensPerSec: z.number().finite().nullable(),
  inputTokens: z.number().finite().nullable(),
  outputTokens: z.number().finite().nullable(),
  reasoningTokens: z.number().finite().nullable(),
  cacheReadTokens: z.number().finite().nullable(),
  cacheWriteTokens: z.number().finite().nullable(),
  costUsd: z.number().finite().nullable(),
  firstSeenAt: z.number().finite().nullable(),
  lastSeenAt: z.number().finite().nullable(),
});
export type LocalBenchmarkModelSummary = z.infer<typeof LocalBenchmarkModelSummarySchema>;

export const LocalBenchmarkModelRollupSchema = z.object({
  normalizedModel: z.string(),
  sources: z.array(LocalBenchmarkSourceIdSchema),
  sampleCount: z.number().int().nonnegative(),
  okCount: z.number().int().nonnegative(),
  rateLimitedCount: z.number().int().nonnegative(),
  timeoutCount: z.number().int().nonnegative(),
  authCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  errorRatePct: z.number().finite().nullable(),
  rateLimitedPct: z.number().finite().nullable(),
  timeoutPct: z.number().finite().nullable(),
  medianDurationMs: z.number().finite().nullable(),
  p95DurationMs: z.number().finite().nullable(),
  medianTokensPerSec: z.number().finite().nullable(),
  costUsd: z.number().finite().nullable(),
});
export type LocalBenchmarkModelRollup = z.infer<typeof LocalBenchmarkModelRollupSchema>;

export const LocalBenchmarkHourCellSchema = z.object({
  hour: z.number().int().min(0).max(23),
  sampleCount: z.number().int().nonnegative(),
  okCount: z.number().int().nonnegative(),
  rateLimitedCount: z.number().int().nonnegative(),
  timeoutCount: z.number().int().nonnegative(),
  authCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  errorRatePct: z.number().finite().nullable(),
  medianDurationMs: z.number().finite().nullable(),
  medianTokensPerSec: z.number().finite().nullable(),
  sources: z.array(LocalBenchmarkSourceIdSchema),
});
export type LocalBenchmarkHourCell = z.infer<typeof LocalBenchmarkHourCellSchema>;

export const LocalBenchmarkHeatmapRowSchema = z.object({
  key: z.string(),
  model: z.string(),
  sources: z.array(LocalBenchmarkSourceIdSchema),
  sampleCount: z.number().int().nonnegative(),
  cells: z.array(LocalBenchmarkHourCellSchema),
});
export type LocalBenchmarkHeatmapRow = z.infer<typeof LocalBenchmarkHeatmapRowSchema>;

export const LocalBenchmarkWindowAdviceSchema = z.object({
  model: z.string(),
  kind: z.enum(["best", "congested"]),
  hours: z.array(z.number().int().min(0).max(23)),
  sampleCount: z.number().int().nonnegative(),
  errorRatePct: z.number().finite().nullable(),
  medianDurationMs: z.number().finite().nullable(),
  sources: z.array(LocalBenchmarkSourceIdSchema),
  reason: z.string(),
});
export type LocalBenchmarkWindowAdvice = z.infer<typeof LocalBenchmarkWindowAdviceSchema>;

export const LocalBenchmarkResponseSchema = z.object({
  generatedAt: z.number().finite(),
  tzOffsetMin: z.number().finite(),
  sinceDays: z.number().int().positive().nullable(),
  totalSamples: z.number().int().nonnegative(),
  sources: z.array(LocalBenchmarkSourceInfoSchema),
  models: z.array(LocalBenchmarkModelSummarySchema),
  modelRollups: z.array(LocalBenchmarkModelRollupSchema),
  heatmap: z.array(LocalBenchmarkHeatmapRowSchema),
  advice: z.array(LocalBenchmarkWindowAdviceSchema),
});
export type LocalBenchmarkResponse = z.infer<typeof LocalBenchmarkResponseSchema>;

export const LOCAL_BENCHMARK_SOURCE_LABELS: Record<LocalBenchmarkSourceId, string> = {
  bb_agent_metrics: "BB Agent Metrics",
  bb: "BB Threads",
  t3: "T3 Code",
  opencode: "OpenCode",
  pi: "Pi",
  noodlecup: "Noodlecup",
  codex: "Codex",
  claude: "Claude Code",
  antigravity: "Antigravity",
};

export const LOCAL_BENCHMARK_DEFAULT_MIN_SAMPLES_FOR_ADVICE = 3;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const RATE_LIMIT_RE =
  /\b429\b|rate[_\s-]?limit|too many requests|quota(?:[_\s-]?exceeded)?|resource[_\s-]?exhausted|overloaded|capacity/i;
const TIMEOUT_RE =
  /\b(?:408|504)\b|timed?\s*out|timeout|deadline[_\s-]?exceeded|etimedout|abort(?:ed)?.*timeout/i;
const AUTH_RE =
  /\b(?:401|403)\b|unauthoriz|forbidden|auth(?:entication|orization)?[_\s-]?(?:fail|error|invalid|expired)|invalid[_\s-]?api[_\s-]?key|token[_\s-]?expired|not logged in/i;
const OK_STATUS_RE =
  /^(?:ok|success|succeeded|completed|complete|done|idle|finished|pass|passed|stopped)$/i;
const CANCELLED_STATUS_RE = /^(?:cancelled|canceled|interrupted|running|pending|queued|in_progress|active)$/i;

/**
 * Classifies status/error metadata strictly into one of the five canonical
 * benchmark outcomes without retaining raw error prose.
 */
export function classifyBenchmarkStatus(
  rawStatus: string | null | undefined,
  rawError?: string | null,
): LocalBenchmarkStatus {
  const status = typeof rawStatus === "string" ? rawStatus.trim() : "";
  const err = typeof rawError === "string" ? rawError.trim() : "";
  const combined = `${status} ${err}`.trim();

  if (combined.length > 0) {
    if (RATE_LIMIT_RE.test(combined)) return "rate_limited";
    if (TIMEOUT_RE.test(combined)) return "timeout";
    if (AUTH_RE.test(combined)) return "auth";
  }

  if (!status && err) return "error";
  if (OK_STATUS_RE.test(status)) return err ? "error" : "ok";
  if (CANCELLED_STATUS_RE.test(status)) return err ? "error" : "ok";
  if (status) return "error";
  return "ok";
}

/**
 * Collapses provider/vendor prefixes cleanly for cross-harness congestion
 * rollups while keeping exact raw model IDs on per-source rows.
 */
export function normalizeBenchmarkModelName(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "unknown";
  let cleaned = raw.trim();
  if (!cleaned) return "unknown";
  // Strip wrapping quotes if any and drop trailing variant tags like `:free` or `:thinking`.
  cleaned = cleaned.replace(/^["']|["']$/g, "");
  const slashIdx = cleaned.lastIndexOf("/");
  if (slashIdx >= 0 && slashIdx < cleaned.length - 1) {
    cleaned = cleaned.slice(slashIdx + 1);
  }
  cleaned = cleaned.replace(/\s+/g, "-").toLowerCase();
  return cleaned || "unknown";
}

/** Nearest-rank percentile (p in 0..100). Returns null for empty inputs. */
export function percentileNearestRank(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return null;
  const sorted = [...finite].sort((a, b) => a - b);
  const clamped = Math.max(0, Math.min(100, p));
  const rank = Math.max(1, Math.ceil((clamped / 100) * sorted.length));
  return sorted[Math.min(sorted.length - 1, rank - 1)] ?? null;
}

/** Output tokens/sec for a single sample (null when output or duration is missing/zero). */
export function computeSampleTokensPerSec(sample: Pick<LocalBenchmarkSample, "outputTokens" | "durationMs" | "modelMs">): number | null {
  const out = sample.outputTokens;
  if (out === null || !Number.isFinite(out) || out <= 0) return null;
  const denomMs = sample.modelMs !== null && sample.modelMs > 0 ? sample.modelMs : sample.durationMs;
  if (denomMs === null || !Number.isFinite(denomMs) || denomMs <= 0) return null;
  const tps = out / (denomMs / 1000);
  return Number.isFinite(tps) && tps > 0 ? tps : null;
}

/** Pure local hour (0..23) shifted by `tzOffsetMin` (minutes east of UTC). */
function localHourForTz(utcMs: number, tzOffsetMin: number): number {
  const shifted = ((utcMs + tzOffsetMin * 60_000) % DAY_MS + DAY_MS) % DAY_MS;
  return Math.floor(shifted / HOUR_MS);
}

function addNullable(a: number | null, b: number | null): number | null {
  if (b === null || !Number.isFinite(b)) return a;
  if (a === null) return b;
  return a + b;
}

function pct(count: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((count / total) * 10_000) / 100;
}

function roundMs(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value);
}

function roundRate(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function formatHourRange(hours: readonly number[]): string {
  return hours.map((h) => `${String(h).padStart(2, "0")}:00`).join(", ");
}

interface StatusCounts {
  sampleCount: number;
  okCount: number;
  rateLimitedCount: number;
  timeoutCount: number;
  authCount: number;
  errorCount: number;
}

function bumpStatus(counts: StatusCounts, status: LocalBenchmarkStatus): void {
  counts.sampleCount += 1;
  switch (status) {
    case "ok":
      counts.okCount += 1;
      break;
    case "rate_limited":
      counts.rateLimitedCount += 1;
      break;
    case "timeout":
      counts.timeoutCount += 1;
      break;
    case "auth":
      counts.authCount += 1;
      break;
    case "error":
      counts.errorCount += 1;
      break;
  }
}

function nonOkCount(counts: StatusCounts): number {
  return counts.sampleCount - counts.okCount;
}

export interface AggregateLocalBenchmarksOptions {
  /** Minutes east of UTC (JS convention: `-new Date().getTimezoneOffset()`). */
  tzOffsetMin: number;
  /** Optional lookback window in days relative to `nowMs`. */
  sinceDays?: number | null;
  /** Optional exact source filter. */
  sourceFilter?: LocalBenchmarkSourceId | null;
  /** Optional case-insensitive substring filter over model / provider / normalized model. */
  modelFilter?: string | null;
  /** Minimum samples required before emitting hour-level advice (default 3). */
  minSamplesForAdvice?: number;
  /** Reference wall-clock epoch ms (injectable for deterministic tests). */
  nowMs?: number;
}

/**
 * Pure aggregator converting raw numeric/categorical local benchmark samples
 * into per-source model summaries, cross-harness rollups, 24h local-tz
 * heatmap rows, and honest hour-window advice.
 */
export function aggregateLocalBenchmarks(
  samples: readonly LocalBenchmarkSample[],
  sources: readonly LocalBenchmarkSourceInfo[],
  opts: AggregateLocalBenchmarksOptions,
): LocalBenchmarkResponse {
  const nowMs = opts.nowMs ?? Date.now();
  const tzOffsetMin = Number.isFinite(opts.tzOffsetMin) ? opts.tzOffsetMin : 0;
  const sinceDays =
    typeof opts.sinceDays === "number" && Number.isFinite(opts.sinceDays) && opts.sinceDays > 0
      ? Math.floor(opts.sinceDays)
      : null;
  const minSamples = Math.max(
    1,
    Math.floor(opts.minSamplesForAdvice ?? LOCAL_BENCHMARK_DEFAULT_MIN_SAMPLES_FOR_ADVICE),
  );
  const cutoffMs = sinceDays !== null ? nowMs - sinceDays * DAY_MS : null;
  const modelNeedle = opts.modelFilter?.trim().toLowerCase() ?? "";

  const filtered = samples.filter((s) => {
    if (!Number.isFinite(s.atMs)) return false;
    if (cutoffMs !== null && s.atMs < cutoffMs) return false;
    if (opts.sourceFilter && s.source !== opts.sourceFilter) return false;
    if (modelNeedle) {
      const rawModel = (s.model ?? "").toLowerCase();
      const normModel = normalizeBenchmarkModelName(s.model);
      const prov = (s.provider ?? "").toLowerCase();
      if (!rawModel.includes(modelNeedle) && !normModel.includes(modelNeedle) && !prov.includes(modelNeedle)) {
        return false;
      }
    }
    return true;
  });

  // ---- Per-(source, provider, model) summaries ----
  interface ModelAcc extends StatusCounts {
    source: LocalBenchmarkSourceId;
    provider: string | null;
    model: string;
    normalizedModel: string;
    durations: number[];
    ttfts: number[];
    thinks: number[];
    modelMsValues: number[];
    tpsValues: number[];
    inputTokens: number | null;
    outputTokens: number | null;
    reasoningTokens: number | null;
    cacheReadTokens: number | null;
    cacheWriteTokens: number | null;
    costUsd: number | null;
    firstSeenAt: number | null;
    lastSeenAt: number | null;
  }

  // ---- Cross-harness rollups by normalizedModel ----
  interface RollupAcc extends StatusCounts {
    normalizedModel: string;
    sources: Set<LocalBenchmarkSourceId>;
    durations: number[];
    tpsValues: number[];
    costUsd: number | null;
    hours: Array<
      StatusCounts & {
        durations: number[];
        tpsValues: number[];
        sources: Set<LocalBenchmarkSourceId>;
      }
    >;
  }

  const makeEmptyHours = () =>
    Array.from({ length: 24 }, () => ({
      sampleCount: 0,
      okCount: 0,
      rateLimitedCount: 0,
      timeoutCount: 0,
      authCount: 0,
      errorCount: 0,
      durations: [] as number[],
      tpsValues: [] as number[],
      sources: new Set<LocalBenchmarkSourceId>(),
    }));

  const modelMap = new Map<string, ModelAcc>();
  const rollupMap = new Map<string, RollupAcc>();

  for (const s of filtered) {
    const rawModel = s.model?.trim() ? s.model.trim() : "unknown";
    const normalizedModel = normalizeBenchmarkModelName(rawModel);
    const provider = s.provider?.trim() ? s.provider.trim() : null;
    const tps = computeSampleTokensPerSec(s);

    // Per-source model summary
    const mKey = `${s.source}\u0000${provider ?? ""}\u0000${rawModel}`;
    let mAcc = modelMap.get(mKey);
    if (!mAcc) {
      mAcc = {
        source: s.source,
        provider,
        model: rawModel,
        normalizedModel,
        sampleCount: 0,
        okCount: 0,
        rateLimitedCount: 0,
        timeoutCount: 0,
        authCount: 0,
        errorCount: 0,
        durations: [],
        ttfts: [],
        thinks: [],
        modelMsValues: [],
        tpsValues: [],
        inputTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        costUsd: null,
        firstSeenAt: null,
        lastSeenAt: null,
      };
      modelMap.set(mKey, mAcc);
    }
    bumpStatus(mAcc, s.status);
    if (s.durationMs !== null && Number.isFinite(s.durationMs) && s.durationMs >= 0) mAcc.durations.push(s.durationMs);
    if (s.ttftMs !== null && Number.isFinite(s.ttftMs) && s.ttftMs >= 0) mAcc.ttfts.push(s.ttftMs);
    if (s.thinkMs !== null && Number.isFinite(s.thinkMs) && s.thinkMs >= 0) mAcc.thinks.push(s.thinkMs);
    if (s.modelMs !== null && Number.isFinite(s.modelMs) && s.modelMs >= 0) mAcc.modelMsValues.push(s.modelMs);
    if (tps !== null) mAcc.tpsValues.push(tps);
    mAcc.inputTokens = addNullable(mAcc.inputTokens, s.inputTokens);
    mAcc.outputTokens = addNullable(mAcc.outputTokens, s.outputTokens);
    mAcc.reasoningTokens = addNullable(mAcc.reasoningTokens, s.reasoningTokens);
    mAcc.cacheReadTokens = addNullable(mAcc.cacheReadTokens, s.cacheReadTokens);
    mAcc.cacheWriteTokens = addNullable(mAcc.cacheWriteTokens, s.cacheWriteTokens);
    mAcc.costUsd = addNullable(mAcc.costUsd, s.costUsd);
    mAcc.firstSeenAt = mAcc.firstSeenAt === null ? s.atMs : Math.min(mAcc.firstSeenAt, s.atMs);
    mAcc.lastSeenAt = mAcc.lastSeenAt === null ? s.atMs : Math.max(mAcc.lastSeenAt, s.atMs);

    // Cross-harness rollup & heatmap
    let rAcc = rollupMap.get(normalizedModel);
    if (!rAcc) {
      rAcc = {
        normalizedModel,
        sources: new Set(),
        sampleCount: 0,
        okCount: 0,
        rateLimitedCount: 0,
        timeoutCount: 0,
        authCount: 0,
        errorCount: 0,
        durations: [],
        tpsValues: [],
        costUsd: null,
        hours: makeEmptyHours(),
      };
      rollupMap.set(normalizedModel, rAcc);
    }
    bumpStatus(rAcc, s.status);
    rAcc.sources.add(s.source);
    if (s.durationMs !== null && Number.isFinite(s.durationMs) && s.durationMs >= 0) rAcc.durations.push(s.durationMs);
    if (tps !== null) rAcc.tpsValues.push(tps);
    rAcc.costUsd = addNullable(rAcc.costUsd, s.costUsd);

    const hour = localHourForTz(s.atMs, tzOffsetMin);
    const cell = rAcc.hours[hour]!;
    bumpStatus(cell, s.status);
    cell.sources.add(s.source);
    if (s.durationMs !== null && Number.isFinite(s.durationMs) && s.durationMs >= 0) cell.durations.push(s.durationMs);
    if (tps !== null) cell.tpsValues.push(tps);
  }

  const models: LocalBenchmarkModelSummary[] = [...modelMap.values()]
    .map((m) => ({
      source: m.source,
      provider: m.provider,
      model: m.model,
      normalizedModel: m.normalizedModel,
      sampleCount: m.sampleCount,
      okCount: m.okCount,
      rateLimitedCount: m.rateLimitedCount,
      timeoutCount: m.timeoutCount,
      authCount: m.authCount,
      errorCount: m.errorCount,
      errorRatePct: pct(nonOkCount(m), m.sampleCount),
      rateLimitedPct: pct(m.rateLimitedCount, m.sampleCount),
      timeoutPct: pct(m.timeoutCount, m.sampleCount),
      medianDurationMs: roundMs(percentileNearestRank(m.durations, 50)),
      p95DurationMs: roundMs(percentileNearestRank(m.durations, 95)),
      medianTtftMs: roundMs(percentileNearestRank(m.ttfts, 50)),
      medianThinkMs: roundMs(percentileNearestRank(m.thinks, 50)),
      medianModelMs: roundMs(percentileNearestRank(m.modelMsValues, 50)),
      medianTokensPerSec: roundRate(percentileNearestRank(m.tpsValues, 50)),
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      reasoningTokens: m.reasoningTokens,
      cacheReadTokens: m.cacheReadTokens,
      cacheWriteTokens: m.cacheWriteTokens,
      costUsd: m.costUsd !== null ? Math.round(m.costUsd * 1_000_000) / 1_000_000 : null,
      firstSeenAt: m.firstSeenAt,
      lastSeenAt: m.lastSeenAt,
    }))
    .sort((a, b) => b.sampleCount - a.sampleCount || a.model.localeCompare(b.model));

  const sortedRollups = [...rollupMap.values()].sort(
    (a, b) => b.sampleCount - a.sampleCount || a.normalizedModel.localeCompare(b.normalizedModel),
  );

  const modelRollups: LocalBenchmarkModelRollup[] = sortedRollups.map((r) => ({
    normalizedModel: r.normalizedModel,
    sources: [...r.sources].sort(),
    sampleCount: r.sampleCount,
    okCount: r.okCount,
    rateLimitedCount: r.rateLimitedCount,
    timeoutCount: r.timeoutCount,
    authCount: r.authCount,
    errorCount: r.errorCount,
    errorRatePct: pct(nonOkCount(r), r.sampleCount),
    rateLimitedPct: pct(r.rateLimitedCount, r.sampleCount),
    timeoutPct: pct(r.timeoutCount, r.sampleCount),
    medianDurationMs: roundMs(percentileNearestRank(r.durations, 50)),
    p95DurationMs: roundMs(percentileNearestRank(r.durations, 95)),
    medianTokensPerSec: roundRate(percentileNearestRank(r.tpsValues, 50)),
    costUsd: r.costUsd !== null ? Math.round(r.costUsd * 1_000_000) / 1_000_000 : null,
  }));

  const heatmap: LocalBenchmarkHeatmapRow[] = sortedRollups.map((r) => ({
    key: r.normalizedModel,
    model: r.normalizedModel,
    sources: [...r.sources].sort(),
    sampleCount: r.sampleCount,
    cells: r.hours.map((c, hour) => ({
      hour,
      sampleCount: c.sampleCount,
      okCount: c.okCount,
      rateLimitedCount: c.rateLimitedCount,
      timeoutCount: c.timeoutCount,
      authCount: c.authCount,
      errorCount: c.errorCount,
      // Honest empty cells: null when zero samples fall in this hour.
      errorRatePct: c.sampleCount > 0 ? pct(nonOkCount(c), c.sampleCount) : null,
      medianDurationMs: c.sampleCount > 0 ? roundMs(percentileNearestRank(c.durations, 50)) : null,
      medianTokensPerSec: c.sampleCount > 0 ? roundRate(percentileNearestRank(c.tpsValues, 50)) : null,
      sources: [...c.sources].sort(),
    })),
  }));

  // ---- Honest Best/Congested Hours advice (`sampleCount >= minSamples`) ----
  const advice: LocalBenchmarkWindowAdvice[] = [];
  for (const row of heatmap) {
    const eligible = row.cells.filter((c) => c.sampleCount >= minSamples);
    if (eligible.length === 0) continue;

    // Best hours: lowest error rate, then fastest median duration (ties allowed).
    const sortedBest = [...eligible].sort((a, b) => {
      const errDiff = (a.errorRatePct ?? 0) - (b.errorRatePct ?? 0);
      if (errDiff !== 0) return errDiff;
      const durA = a.medianDurationMs ?? Number.POSITIVE_INFINITY;
      const durB = b.medianDurationMs ?? Number.POSITIVE_INFINITY;
      if (durA !== durB) return durA - durB;
      return b.sampleCount - a.sampleCount;
    });
    const bestAnchor = sortedBest[0]!;
    const bestHours = eligible
      .filter(
        (c) =>
          (c.errorRatePct ?? 0) <= Math.max(0, (bestAnchor.errorRatePct ?? 0) + 2) &&
          (bestAnchor.medianDurationMs === null ||
            c.medianDurationMs === null ||
            c.medianDurationMs <= bestAnchor.medianDurationMs * 1.25),
      )
      .slice(0, 4)
      .sort((a, b) => a.hour - b.hour);

    if (bestHours.length > 0 && (bestAnchor.errorRatePct ?? 0) < 25) {
      const total = bestHours.reduce((acc, c) => acc + c.sampleCount, 0);
      const nonOk = bestHours.reduce((acc, c) => acc + (c.sampleCount - c.okCount), 0);
      const durs = bestHours.map((c) => c.medianDurationMs).filter((d): d is number => d !== null);
      const srcs = [...new Set(bestHours.flatMap((c) => c.sources))].sort();
      const errPct = pct(nonOk, total);
      const medDur = roundMs(percentileNearestRank(durs, 50));
      advice.push({
        model: row.model,
        kind: "best",
        hours: bestHours.map((c) => c.hour),
        sampleCount: total,
        errorRatePct: errPct,
        medianDurationMs: medDur,
        sources: srcs,
        reason: `${errPct ?? 0}% errors across ${total} sample${total === 1 ? "" : "s"}${srcs.length > 1 ? ` (${srcs.length} harnesses)` : ""} at ${formatHourRange(bestHours.map((c) => c.hour))}`,
      });
    }

    // Congested hours: >= 15% non-ok OR >= 2x the model's best median duration.
    const baselineDur = bestAnchor.medianDurationMs;
    const congested = eligible
      .filter((c) => {
        if ((c.errorRatePct ?? 0) >= 15) return true;
        if (baselineDur !== null && baselineDur > 0 && c.medianDurationMs !== null && c.medianDurationMs >= baselineDur * 2) {
          return true;
        }
        return false;
      })
      .sort((a, b) => (b.errorRatePct ?? 0) - (a.errorRatePct ?? 0) || (b.medianDurationMs ?? 0) - (a.medianDurationMs ?? 0))
      .slice(0, 4)
      .sort((a, b) => a.hour - b.hour);

    if (congested.length > 0) {
      const total = congested.reduce((acc, c) => acc + c.sampleCount, 0);
      const nonOk = congested.reduce((acc, c) => acc + (c.sampleCount - c.okCount), 0);
      const durs = congested.map((c) => c.medianDurationMs).filter((d): d is number => d !== null);
      const srcs = [...new Set(congested.flatMap((c) => c.sources))].sort();
      const errPct = pct(nonOk, total);
      const medDur = roundMs(percentileNearestRank(durs, 50));
      const crossNote = srcs.length > 1 ? ` across ${srcs.length} harnesses` : "";
      advice.push({
        model: row.model,
        kind: "congested",
        hours: congested.map((c) => c.hour),
        sampleCount: total,
        errorRatePct: errPct,
        medianDurationMs: medDur,
        sources: srcs,
        reason: `${errPct ?? 0}% errors${medDur !== null ? `, p50 ${(medDur / 1000).toFixed(1)}s` : ""}${crossNote} at ${formatHourRange(congested.map((c) => c.hour))} (${total} samples)`,
      });
    }
  }

  return {
    generatedAt: nowMs,
    tzOffsetMin,
    sinceDays,
    totalSamples: filtered.length,
    sources: [...sources],
    models,
    modelRollups,
    heatmap,
    advice,
  };
}
