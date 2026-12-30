import { z } from "zod";

// ---- Benchmarks module (docs/benchmark-module-blueprint.md §3.1) ----
// Public benchmark / pricing / speed contracts + pure scorers. Zero DOM, zero
// fetch, zero hardcoded scores: every metric is parsed defensively from live
// HTTP payloads and stays `null` when a source does not report it. Responses
// carry `keyConfigured: boolean` only — the optional Artificial Analysis API
// key itself lives exclusively in the server's SecretStore.

/** Identifier of a public benchmark source wired into the module. */
export const BENCHMARK_SOURCE_IDS = ["artificial_analysis", "openrouter"] as const;
export type BenchmarkSourceId = (typeof BENCHMARK_SOURCE_IDS)[number];

/** One model row as normalized from a source's live payload. Absent metric → `null`. */
export interface BenchmarkModelRecord {
  /** Source-native model id (e.g. `openai/gpt-4o` for OpenRouter, a UUID for AA). */
  id: string;
  name: string;
  /** Source-native slug when available, else a normalized fallback. */
  slug: string;
  creator: string | null;
  source: BenchmarkSourceId;
  intelligenceIndex: number | null;
  codingIndex: number | null;
  agenticIndex: number | null;
  outputTokensPerSec: number | null;
  ttftSeconds: number | null;
  inputPricePer1m: number | null;
  outputPricePer1m: number | null;
  contextWindow: number | null;
  /** ISO release date string as reported by the source, or null. */
  releaseDate: string | null;
  /** Epoch ms when this record was fetched from the source. */
  fetchedAt: number;
}

/** Per-source health snapshot; never includes credentials. */
export interface BenchmarkSourceStatus {
  source: BenchmarkSourceId;
  ok: boolean;
  requiresKey: boolean;
  keyConfigured: boolean;
  fetchedAt: number | null;
  modelCount: number;
  error: string | null;
}

export interface BenchmarkResponse {
  models: BenchmarkModelRecord[];
  sources: BenchmarkSourceStatus[];
  fetchedAt: number;
}

/** Suggestion criteria ranked strictly from real fetched metrics. */
export const BENCHMARK_TASK_KINDS = ["coding", "reasoning", "fast", "budget", "long_context"] as const;
export type BenchmarkTaskKind = (typeof BENCHMARK_TASK_KINDS)[number];

export interface BenchmarkRecommendation {
  taskKind: BenchmarkTaskKind;
  modelId: string;
  modelName: string;
  creator: string | null;
  source: BenchmarkSourceId;
  reason: string;
  metricLabel: string;
  metricValue: number;
  matchedProfileId: string | null;
  matchedProfileName: string | null;
}

/** A task kind that cannot be ranked right now, with the honest reason why. */
export interface BenchmarkUnavailableKind {
  taskKind: BenchmarkTaskKind;
  reason: string;
}

/** Narrow structural view of a user profile for matching (no secrets, no DB shape). */
export interface BenchmarkProfileHint {
  id: string;
  name: string;
  defaultModel?: string | null;
  /** Optional extra model ids discovered for this profile. */
  modelIds?: string[] | null;
}

// ---- Route input validation (shared by server routes) ----

export const BenchmarkKeyInputSchema = z.object({
  apiKey: z.string().trim().min(1, "API key must not be empty").max(512),
});
export type BenchmarkKeyInput = z.infer<typeof BenchmarkKeyInputSchema>;

export const BENCHMARK_SOURCE_QUERY_VALUES = ["all", ...BENCHMARK_SOURCE_IDS] as const;
export type BenchmarkSourceQueryValue = (typeof BENCHMARK_SOURCE_QUERY_VALUES)[number];

// ---- Defensive parsing helpers ----

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Finite numbers only — `null` for anything else (absent metrics stay absent). */
function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Finite, non-negative numbers only (negative prices/scores are ignored). */
function finiteNonNegative(value: unknown): number | null {
  const n = finiteNumber(value);
  return n !== null && n >= 0 ? n : null;
}

function firstFiniteNumber(candidates: readonly unknown[]): number | null {
  for (const candidate of candidates) {
    const n = finiteNonNegative(candidate);
    if (n !== null) return n;
  }
  return null;
}

function firstNonEmptyString(candidates: readonly unknown[]): string | null {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim();
  }
  return null;
}

function recordAt(root: Record<string, unknown>, path: readonly string[]): Record<string, unknown> | null {
  let cur = root;
  for (const key of path) {
    const next = asRecord(cur[key]);
    if (!next) return null;
    cur = next;
  }
  return cur;
}

function valueAt(root: Record<string, unknown>, ...path: readonly string[]): unknown {
  if (path.length === 0) return undefined;
  const parent = recordAt(root, path.slice(0, -1));
  return parent ? parent[path[path.length - 1]!] : undefined;
}

/** Normalize a model id/slug for cross-source and profile matching. */
export function normalizeBenchmarkModelKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, "-");
}

/**
 * True when a profile reference (defaultModel or a discovered model id)
 * refers to the same model as the record, comparing both bare and
 * `vendor/model` forms so `gpt-4o` matches `openai/gpt-4o`.
 */
export function benchmarkModelMatchesRef(record: BenchmarkModelRecord, ref: string): boolean {
  const candidates = new Set([normalizeBenchmarkModelKey(ref)]);
  const slash = normalizeBenchmarkModelKey(ref).indexOf("/");
  if (slash >= 0) candidates.add(normalizeBenchmarkModelKey(ref).slice(slash + 1));
  for (const candidate of candidates) {
    if (candidate === "") continue;
    if (
      candidate === normalizeBenchmarkModelKey(record.id) ||
      candidate === normalizeBenchmarkModelKey(record.slug) ||
      candidate === normalizeBenchmarkModelKey(record.name)
    ) {
      return true;
    }
    // `vendor/model` record ids match bare refs too.
    const recordSlash = normalizeBenchmarkModelKey(record.id).indexOf("/");
    if (recordSlash >= 0 && normalizeBenchmarkModelKey(record.id).slice(recordSlash + 1) === candidate) return true;
  }
  return false;
}

/** First profile whose defaultModel / discovered model ids refer to this record. */
export function findBenchmarkProfileMatch(
  record: BenchmarkModelRecord,
  profiles: readonly BenchmarkProfileHint[],
): BenchmarkProfileHint | null {
  for (const profile of profiles) {
    const refs = [profile.defaultModel, ...(profile.modelIds ?? [])];
    for (const ref of refs) {
      if (typeof ref === "string" && ref.trim() !== "" && benchmarkModelMatchesRef(record, ref)) return profile;
    }
  }
  return null;
}

// ---- Artificial Analysis API v2 parsing ----

/**
 * Parse an Artificial Analysis API v2 language-models payload. Defensive
 * against the documented v2 envelope (`{ data: [...] }` with `evaluations`,
 * `pricing`, and `performance_v3` sub-objects) and older flat layouts.
 * Absent or non-finite metrics stay `null`.
 */
export function parseArtificialAnalysisModels(payload: unknown, fetchedAt: number): BenchmarkModelRecord[] {
  const root = asRecord(payload);
  const data = root && Array.isArray(root.data) ? root.data : null;
  if (!data) return [];
  const records: BenchmarkModelRecord[] = [];
  for (const entry of data) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const name = firstNonEmptyString([rec.name, rec.slug, rec.id]);
    if (!name) continue;
    const creatorObj = asRecord(rec.model_creator);
    records.push({
      id: firstNonEmptyString([rec.id, rec.slug]) ?? name,
      name,
      slug: firstNonEmptyString([rec.slug, rec.id]) ?? normalizeBenchmarkModelKey(name),
      creator: firstNonEmptyString([creatorObj?.name, rec.model_creator]),
      source: "artificial_analysis",
      intelligenceIndex: firstFiniteNumber([
        valueAt(rec, "evaluations", "artificial_analysis_intelligence_index"),
        rec.artificial_analysis_intelligence_index,
      ]),
      codingIndex: firstFiniteNumber([
        valueAt(rec, "evaluations", "artificial_analysis_coding_index"),
        rec.artificial_analysis_coding_index,
      ]),
      agenticIndex: firstFiniteNumber([
        valueAt(rec, "evaluations", "artificial_analysis_agentic_index"),
        rec.artificial_analysis_agentic_index,
      ]),
      outputTokensPerSec: firstFiniteNumber([
        valueAt(rec, "performance_v3", "mean_output_tokens_per_second"),
        valueAt(rec, "performance_v3", "median_output_tokens_per_second"),
        valueAt(rec, "performance", "median_output_tokens_per_second"),
        rec.median_output_tokens_per_second,
      ]),
      ttftSeconds: firstFiniteNumber([
        valueAt(rec, "performance_v3", "median_time_to_first_token_seconds"),
        valueAt(rec, "performance", "median_time_to_first_token_seconds"),
        rec.median_time_to_first_token_seconds,
      ]),
      inputPricePer1m: firstFiniteNumber([
        valueAt(rec, "pricing", "price_1m_input_tokens"),
        rec.price_1m_input_tokens,
      ]),
      outputPricePer1m: firstFiniteNumber([
        valueAt(rec, "pricing", "price_1m_output_tokens"),
        rec.price_1m_output_tokens,
      ]),
      contextWindow: firstFiniteNumber([rec.context_window, valueAt(rec, "context_window", "tokens")]),
      releaseDate: firstNonEmptyString([rec.release_date]),
      fetchedAt,
    });
  }
  return records;
}

// ---- OpenRouter public models parsing ----

/**
 * Parse the zero-key OpenRouter `GET /api/v1/models` payload. Per-token
 * string prices are converted honestly to per-1M USD (× 1_000_000);
 * negative/NaN values are ignored and stay `null`.
 */
export function parseOpenRouterModels(payload: unknown, fetchedAt: number): BenchmarkModelRecord[] {
  const root = asRecord(payload);
  const data = root && Array.isArray(root.data) ? root.data : null;
  if (!data) return [];
  const records: BenchmarkModelRecord[] = [];
  for (const entry of data) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const id = firstNonEmptyString([rec.id]);
    if (!id) continue;
    const perTokenToPer1m = (raw: unknown): number | null => {
      if (typeof raw === "number" && Number.isFinite(raw)) return raw >= 0 ? raw * 1_000_000 : null;
      if (typeof raw === "string" && raw.trim() !== "") {
        const n = Number(raw);
        return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : null;
      }
      return null;
    };
    const pricing = asRecord(rec.pricing);
    const vendor = id.includes("/") ? id.slice(0, id.indexOf("/")) : null;
    records.push({
      id,
      name: firstNonEmptyString([rec.name]) ?? id,
      slug: normalizeBenchmarkModelKey(id),
      creator: vendor,
      source: "openrouter",
      intelligenceIndex: null, // OpenRouter publishes no benchmark scores.
      codingIndex: null,
      agenticIndex: null,
      outputTokensPerSec: null,
      ttftSeconds: null,
      inputPricePer1m: pricing ? perTokenToPer1m(pricing.prompt) : null,
      outputPricePer1m: pricing ? perTokenToPer1m(pricing.completion) : null,
      contextWindow: firstFiniteNumber([rec.context_length, valueAt(rec, "top_provider", "context_length")]),
      releaseDate: null, // OpenRouter exposes `created` (unix seconds), not a release date.
      fetchedAt,
    });
  }
  return records;
}

// ---- Data-driven suggestions ----

interface TaskKindSpec {
  metric: (record: BenchmarkModelRecord) => number | null;
  metricLabel: string;
  /** `true` → smaller is better (prices, latency); `false` → larger is better. */
  minimize: boolean;
  /** Present-tense verb phrase used in the honest `reason`. */
  verb: string;
  /** Shown when no fetched model reports the metric this kind needs. */
  unavailableReason: string;
}

const TASK_KIND_SPECS: Record<BenchmarkTaskKind, TaskKindSpec> = {
  coding: {
    metric: (r) => r.codingIndex,
    metricLabel: "Coding Index",
    minimize: false,
    verb: "Highest coding index",
    unavailableReason: "No fetched source reports a coding index yet — add a free Artificial Analysis API key in the API Key dialog to rank coding.",
  },
  reasoning: {
    metric: (r) => r.intelligenceIndex,
    metricLabel: "Intelligence Index",
    minimize: false,
    verb: "Highest intelligence index",
    unavailableReason: "No fetched source reports an intelligence index yet — add a free Artificial Analysis API key in the API Key dialog to rank reasoning.",
  },
  fast: {
    metric: (r) => r.outputTokensPerSec,
    metricLabel: "Output speed (tok/s)",
    minimize: false,
    verb: "Fastest measured output speed",
    unavailableReason: "No fetched source reports measured output speed yet — add a free Artificial Analysis API key in the API Key dialog to rank speed.",
  },
  budget: {
    metric: (r) => r.outputPricePer1m,
    metricLabel: "Output price / 1M tokens (USD)",
    minimize: true,
    verb: "Lowest output price per 1M tokens",
    unavailableReason: "No fetched source reports output pricing yet.",
  },
  long_context: {
    metric: (r) => r.contextWindow,
    metricLabel: "Context window (tokens)",
    minimize: false,
    verb: "Largest reported context window",
    unavailableReason: "No fetched source reports context windows yet.",
  },
};

function formatMetricValue(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  return Math.round(value * 100) / 100 >= 1000
    ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value)
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
}

/**
 * Rank one suggestion per task kind, strictly from real non-null fetched
 * metrics — never substitutes fake defaults. Ties break by model id for
 * determinism. User profiles are matched via normalized model id/slug.
 */
export function computeBenchmarkRecommendations(
  models: readonly BenchmarkModelRecord[],
  profiles: readonly BenchmarkProfileHint[] = [],
): { recommendations: BenchmarkRecommendation[]; unavailableKinds: BenchmarkUnavailableKind[] } {
  const recommendations: BenchmarkRecommendation[] = [];
  const unavailableKinds: BenchmarkUnavailableKind[] = [];
  for (const taskKind of BENCHMARK_TASK_KINDS) {
    const spec = TASK_KIND_SPECS[taskKind];
    let best: BenchmarkModelRecord | null = null;
    let bestValue = Number.POSITIVE_INFINITY;
    for (const record of models) {
      const value = spec.metric(record);
      if (value === null) continue;
      const better = best === null || (spec.minimize ? value < bestValue : value > bestValue);
      if (!better) continue;
      best = record;
      bestValue = value;
    }
    if (best === null) {
      unavailableKinds.push({ taskKind, reason: spec.unavailableReason });
      continue;
    }
    const match = findBenchmarkProfileMatch(best, profiles);
    recommendations.push({
      taskKind,
      modelId: best.id,
      modelName: best.name,
      creator: best.creator,
      source: best.source,
      reason: `${spec.verb} right now — ${spec.metricLabel}: ${formatMetricValue(bestValue)} (source: ${best.source}).`,
      metricLabel: spec.metricLabel,
      metricValue: bestValue,
      matchedProfileId: match?.id ?? null,
      matchedProfileName: match?.name ?? null,
    });
  }
  return { recommendations, unavailableKinds };
}
