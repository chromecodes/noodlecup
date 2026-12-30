import { describe, it, expect } from "vitest";
import {
  computeContextUsedFromTurn,
  computeUsageTotals,
  dedupeUsageKey,
  estimateTokens,
  normalizeUsagePayload,
} from "./usage.js";
import { ThreadStatsSchema } from "./schemas.js";

describe("normalizeUsagePayload", () => {
  it("parses Anthropic/Claude disjoint shape without subtracting cache read", () => {
    const usage = normalizeUsagePayload({
      input_tokens: 120,
      cache_creation_input_tokens: 30,
      cache_read_input_tokens: 400,
      output_tokens: 75,
      output_tokens_details: { thinking_tokens: 20 },
      cost: { total: 0.012 },
    });
    expect(usage).toEqual({
      inputTokens: 120,
      cacheReadTokens: 400,
      cacheWriteTokens: 30,
      outputTokens: 75,
      reasoningTokens: 20,
      costUsd: 0.012,
    });
  });

  it("normalizes OpenAI/Codex cached subset by subtracting from input tokens", () => {
    const usage = normalizeUsagePayload({
      input_tokens: 1000,
      cached_input_tokens: 300,
      output_tokens: 200,
      reasoning_output_tokens: 75,
    });
    expect(usage).toEqual({
      inputTokens: 700,
      outputTokens: 200,
      reasoningTokens: 75,
      cacheReadTokens: 300,
    });
    expect(normalizeUsagePayload({
      prompt_tokens: 500,
      prompt_tokens_details: { cached_tokens: 200 },
    })).toEqual({ inputTokens: 300, cacheReadTokens: 200 });
    expect(normalizeUsagePayload({
      inputTokens: 500,
      inputTokensDetails: { cachedTokens: 200 },
    })).toEqual({ inputTokens: 300, cacheReadTokens: 200 });
  });

  it("clamps OpenAI cached subset subtraction at zero", () => {
    expect(normalizeUsagePayload({ input_tokens: 100, cached_input_tokens: 250 })).toEqual({
      inputTokens: 0,
      cacheReadTokens: 250,
    });
  });

  it("parses Pi nested tokens shape including reported zero cache fields", () => {
    expect(normalizeUsagePayload({
      tokens: { input: 100, output: 25, cacheRead: 40, cacheWrite: 0, total: 125 },
      cost: 0.01,
    })).toEqual({
      inputTokens: 100,
      outputTokens: 25,
      cacheReadTokens: 40,
      cacheWriteTokens: 0,
      costUsd: 0.01,
    });
  });

  it("returns null for garbage, negative, non-finite, and empty payloads", () => {
    expect(normalizeUsagePayload(null)).toBeNull();
    expect(normalizeUsagePayload(undefined)).toBeNull();
    expect(normalizeUsagePayload({})).toBeNull();
    expect(normalizeUsagePayload([])).toBeNull();
    expect(normalizeUsagePayload({ inputTokens: -1, output_tokens: "abc" })).toBeNull();
    expect(normalizeUsagePayload({ inputTokens: Number.NaN, outputTokens: Infinity })).toBeNull();
    expect(normalizeUsagePayload({ tokens: { input: null, output: undefined } })).toBeNull();
  });
});

describe("dedupeUsageKey", () => {
  it("distinguishes cache and reasoning changes", () => {
    const base = { inputTokens: 100, outputTokens: 50 };
    expect(dedupeUsageKey({ ...base, cacheReadTokens: 10 })).not.toBe(
      dedupeUsageKey({ ...base, cacheReadTokens: 20 }),
    );
    expect(dedupeUsageKey({ ...base, cacheWriteTokens: 10 })).not.toBe(
      dedupeUsageKey({ ...base, cacheWriteTokens: 20 }),
    );
    expect(dedupeUsageKey({ ...base, reasoningTokens: 5 })).not.toBe(
      dedupeUsageKey({ ...base, reasoningTokens: 6 }),
    );
    expect(dedupeUsageKey(base)).toBe(dedupeUsageKey({ ...base }));
  });
});

describe("computeUsageTotals", () => {
  it("keeps reasoning as a subset of output and never double-counts it", () => {
    expect(computeUsageTotals({
      inputTokens: 100,
      outputTokens: 50,
      reasoningTokens: 20,
      cacheReadTokens: 30,
      cacheWriteTokens: 10,
    })).toEqual({
      totalPromptTokens: 140,
      totalGeneratedTokens: 50,
      totalTokens: 190,
    });
  });

  it("returns null when no buckets are reported", () => {
    expect(computeUsageTotals({
      inputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
    })).toEqual({ totalPromptTokens: null, totalGeneratedTokens: null, totalTokens: null });
    expect(computeUsageTotals({
      inputTokens: null,
      outputTokens: 25,
      reasoningTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
    })).toEqual({ totalPromptTokens: null, totalGeneratedTokens: 25, totalTokens: 25 });
  });
});

describe("computeContextUsedFromTurn", () => {
  it("sums input and cache buckets and excludes output tokens", () => {
    expect(computeContextUsedFromTurn({
      inputTokens: 100,
      cacheReadTokens: 30,
      cacheWriteTokens: 10,
      outputTokens: 500,
    })).toBe(140);
    expect(computeContextUsedFromTurn({ inputTokens: 0 })).toBe(0);
    expect(computeContextUsedFromTurn({ outputTokens: 500 })).toBeNull();
    expect(computeContextUsedFromTurn({})).toBeNull();
  });
});

describe("estimateTokens", () => {
  it("uses ceil(length / 4)", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });
});

describe("ThreadStatsSchema", () => {
  it("accepts the added reasoning/cache fields and keeps them optional/nullable", () => {
    const parsed = ThreadStatsSchema.parse({
      inputTokens: 10,
      outputTokens: 5,
      reasoningTokens: null,
      cacheReadTokens: 2,
      cacheWriteTokens: undefined,
      costUsd: null,
      contextUsedPct: null,
      contextUsedTokens: null,
      contextLimitTokens: null,
    });
    expect(parsed.reasoningTokens).toBeNull();
    expect(parsed.cacheReadTokens).toBe(2);
    expect(ThreadStatsSchema.safeParse({
      inputTokens: 10,
      outputTokens: 5,
      costUsd: null,
      contextUsedPct: null,
      contextUsedTokens: null,
      contextLimitTokens: null,
    }).success).toBe(true);
  });
});
