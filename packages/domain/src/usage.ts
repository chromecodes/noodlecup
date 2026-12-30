/**
 * Canonical token & cost usage helpers (docs/token-and-context-accounting-blueprint.md).
 *
 * Pure, React-free, defensive parsing shared by Pi, ACP bridges, DB
 * aggregation, and future callers. Every unreported field stays absent/null —
 * never fabricated as 0 — and OpenAI/Codex cached-input subsets are subtracted
 * from total input tokens so `inputTokens` is always disjoint from cache.
 */

export const CANONICAL_USAGE_FIELDS = [
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "costUsd",
] as const;
export type CanonicalUsageField = (typeof CANONICAL_USAGE_FIELDS)[number];

/** Normalized per-turn/per-session usage: only fields actually reported are present. */
export interface CanonicalUsage {
  /** Uncached prompt tokens (disjoint from cache buckets in every shape). */
  inputTokens?: number;
  /** Total generated tokens (includes reasoning when the provider defines it as a subset). */
  outputTokens?: number;
  /** Reasoning/thinking subset of `outputTokens`; never added to totals. */
  reasoningTokens?: number;
  /** Prompt-cache read tokens. */
  cacheReadTokens?: number;
  /** Prompt-cache write tokens. */
  cacheWriteTokens?: number;
  /** Reported USD cost. */
  costUsd?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function firstNumber(candidates: readonly unknown[]): number | null {
  for (const candidate of candidates) {
    const value = finiteNonNegative(candidate);
    if (value !== null) return value;
  }
  return null;
}

/**
 * Normalizes any supported raw usage payload (Anthropic/Claude disjoint,
 * OpenAI/Codex subset, or Pi nested `tokens.*`) into the canonical shape.
 * Returns null when no finite non-negative number is present.
 */
export function normalizeUsagePayload(raw: unknown): CanonicalUsage | null {
  const root = asRecord(raw);
  if (!root) return null;

  const tokens = asRecord(root.tokens);
  const tokensCache = tokens ? asRecord(tokens.cache) : null;
  const inputDetails =
    asRecord(root.input_tokens_details) ?? asRecord(root.inputTokensDetails);
  const promptDetails =
    asRecord(root.prompt_tokens_details) ?? asRecord(root.promptTokensDetails);
  const outputDetails =
    asRecord(root.output_tokens_details) ?? asRecord(root.outputTokensDetails);
  const cost = asRecord(root.cost);

  const rawInput = firstNumber([
    root.inputTokens,
    root.input_tokens,
    root.input,
    root.promptTokens,
    root.prompt_tokens,
    tokens?.input,
    tokens?.inputTokens,
    tokens?.input_tokens,
  ]);

  const outputTokens = firstNumber([
    root.outputTokens,
    root.output_tokens,
    root.output,
    root.completionTokens,
    root.completion_tokens,
    tokens?.output,
    tokens?.outputTokens,
    tokens?.output_tokens,
  ]);

  const reasoningTokens = firstNumber([
    root.reasoningTokens,
    root.reasoning_output_tokens,
    root.reasoning,
    outputDetails?.thinking_tokens,
    outputDetails?.thinkingTokens,
    tokens?.reasoning,
    tokens?.reasoningTokens,
  ]);

  // Anthropic/Pi disjoint cache fields: never subtracted from inputTokens.
  const disjointCacheRead = firstNumber([
    root.cacheReadTokens,
    root.cache_read_input_tokens,
    root.cacheRead,
    tokens?.cacheRead,
    tokens?.cacheReadTokens,
    tokens?.cache_read,
    tokensCache?.read,
  ]);
  const cacheWriteTokens = firstNumber([
    root.cacheWriteTokens,
    root.cache_creation_input_tokens,
    root.cacheWrite,
    tokens?.cacheWrite,
    tokens?.cacheWriteTokens,
    tokens?.cache_write,
    tokensCache?.write,
  ]);

  // OpenAI/Codex subset fields: cached tokens are included in total input.
  const subsetCached = firstNumber([
    root.cached_input_tokens,
    root.cachedInputTokens,
    inputDetails?.cached_tokens,
    inputDetails?.cachedTokens,
    promptDetails?.cached_tokens,
    promptDetails?.cachedTokens,
  ]);
  const cacheReadTokens = disjointCacheRead ?? subsetCached;
  const inputTokens =
    rawInput !== null && subsetCached !== null
      ? Math.max(0, rawInput - subsetCached)
      : rawInput;

  const costUsd = firstNumber([
    root.costUsd,
    root.cost_usd,
    cost?.total,
    cost?.usd,
    root.cost,
  ]);

  const out: CanonicalUsage = {};
  if (inputTokens !== null) out.inputTokens = inputTokens;
  if (outputTokens !== null) out.outputTokens = outputTokens;
  if (reasoningTokens !== null) out.reasoningTokens = reasoningTokens;
  if (cacheReadTokens !== null) out.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens !== null) out.cacheWriteTokens = cacheWriteTokens;
  if (costUsd !== null) out.costUsd = costUsd;
  return Object.keys(out).length > 0 ? out : null;
}

/** Stable dedupe key covering all six canonical fields. */
export function dedupeUsageKey(usage: CanonicalUsage): string {
  return CANONICAL_USAGE_FIELDS.map((field) => usage[field] ?? "").join(":");
}

export interface UsageTotalsInput {
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

export interface UsageTotals {
  totalPromptTokens: number | null;
  totalGeneratedTokens: number | null;
  totalTokens: number | null;
}

/**
 * Derives disjoint totals without double-counting:
 * - prompt = input + cacheRead + cacheWrite (null only when all three are null)
 * - generated = output (never output + reasoning)
 * - total = prompt + generated (null only when both are null)
 */
export function computeUsageTotals(u: UsageTotalsInput): UsageTotals {
  const promptPresent =
    u.inputTokens !== null || u.cacheReadTokens !== null || u.cacheWriteTokens !== null;
  const totalPromptTokens = promptPresent
    ? (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)
    : null;
  const totalGeneratedTokens = u.outputTokens;
  const totalTokens =
    totalPromptTokens === null && totalGeneratedTokens === null
      ? null
      : (totalPromptTokens ?? 0) + (totalGeneratedTokens ?? 0);
  return { totalPromptTokens, totalGeneratedTokens, totalTokens };
}

/**
 * Input-side context-window fill for one turn: input + cacheRead + cacheWrite.
 * Output tokens are never part of the next prompt's context fill.
 */
export function computeContextUsedFromTurn(usage: CanonicalUsage): number | null {
  const input = usage.inputTokens ?? null;
  const cacheRead = usage.cacheReadTokens ?? null;
  const cacheWrite = usage.cacheWriteTokens ?? null;
  if (input === null && cacheRead === null && cacheWrite === null) return null;
  return (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
}

/** Shared rough token estimate (`ceil(chars / 4)`) for future callers. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
