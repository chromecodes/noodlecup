import { describe, expect, it } from "vitest";
import type { BenchmarkModelRecord } from "@noodlecup/domain";
import {
  benchmarkCreators,
  filterBenchmarkModels,
  formatBenchmarkAge,
  formatBenchmarkDate,
  formatBenchmarkNumber,
  formatBenchmarkSeconds,
  formatBenchmarkTokens,
  formatBenchmarkUsdPer1m,
  sortBenchmarkModels,
} from "./benchmarks.js";

const T = 1_000_000;

function rec(overrides: Partial<BenchmarkModelRecord>): BenchmarkModelRecord {
  return {
    id: overrides.id ?? "x",
    name: overrides.name ?? "X",
    slug: overrides.slug ?? "x",
    creator: null,
    source: "openrouter",
    intelligenceIndex: null,
    codingIndex: null,
    agenticIndex: null,
    outputTokensPerSec: null,
    ttftSeconds: null,
    inputPricePer1m: null,
    outputPricePer1m: null,
    contextWindow: null,
    releaseDate: null,
    fetchedAt: T,
    ...overrides,
  };
}

const models: BenchmarkModelRecord[] = [
  rec({ id: "openai/gpt-4o", name: "OpenAI: GPT-4o", slug: "openai/gpt-4o", creator: "openai", inputPricePer1m: 2.5, outputPricePer1m: 10, contextWindow: 128_000, source: "openrouter" }),
  rec({ id: "aa-1", name: "Model A", slug: "model-a", creator: "Anthropic", source: "artificial_analysis", intelligenceIndex: 55, codingIndex: 60, outputTokensPerSec: 120, ttftSeconds: 0.9, inputPricePer1m: 4, outputPricePer1m: 20 }),
  rec({ id: "aa-2", name: "Model B", slug: "model-b", creator: "Anthropic", source: "artificial_analysis", intelligenceIndex: 40, codingIndex: null, outputTokensPerSec: 180, ttftSeconds: 0.4, inputPricePer1m: 0.5, outputPricePer1m: 0 }),
];

describe("filterBenchmarkModels", () => {
  it("filters by query across name/id/slug/creator", () => {
    expect(filterBenchmarkModels(models, { query: "gpt" }).map((m) => m.id)).toEqual(["openai/gpt-4o"]);
    expect(filterBenchmarkModels(models, { query: "ANTHROPIC" })).toHaveLength(2);
    expect(filterBenchmarkModels(models, { query: "model-a" })).toHaveLength(1);
    expect(filterBenchmarkModels(models, { query: "  " })).toHaveLength(3);
  });

  it("filters by source and creator", () => {
    expect(filterBenchmarkModels(models, { source: "openrouter" })).toHaveLength(1);
    expect(filterBenchmarkModels(models, { source: "all" })).toHaveLength(3);
    expect(filterBenchmarkModels(models, { creator: "Anthropic" })).toHaveLength(2);
    expect(filterBenchmarkModels(models, { creator: "all" })).toHaveLength(3);
  });

  it("supports matched-only filtering", () => {
    const matched = new Set(["aa-1"]);
    expect(filterBenchmarkModels(models, { matchedOnly: true, matchedModelIds: matched }).map((m) => m.id)).toEqual(["aa-1"]);
    // matchedOnly with no match set filters everything out (honest empty state).
    expect(filterBenchmarkModels(models, { matchedOnly: true })).toHaveLength(0);
  });
});

describe("sortBenchmarkModels", () => {
  it("sorts metrics descending and keeps nulls last in both directions", () => {
    expect(sortBenchmarkModels(models, "intelligenceIndex").map((m) => m.id)).toEqual(["aa-1", "aa-2", "openai/gpt-4o"]);
    expect(sortBenchmarkModels(models, "intelligenceIndex", "asc").map((m) => m.id)).toEqual(["aa-2", "aa-1", "openai/gpt-4o"]);
    expect(sortBenchmarkModels(models, "contextWindow").map((m) => m.id)).toEqual(["openai/gpt-4o", "aa-1", "aa-2"]);
    expect(sortBenchmarkModels(models, "outputPricePer1m", "asc").map((m) => m.id)).toEqual(["aa-2", "openai/gpt-4o", "aa-1"]);
  });

  it("sorts by name ascending with dir asc and descending with dir desc", () => {
    const asc = sortBenchmarkModels(models, "name", "asc").map((m) => m.name);
    expect(asc[0]).toBe("Model A");
    const desc = sortBenchmarkModels(models, "name", "desc").map((m) => m.name);
    expect(desc[desc.length - 1]).toBe("Model A");
  });

  it("never mutates the input", () => {
    const snapshot = [...models];
    sortBenchmarkModels(models, "intelligenceIndex");
    expect(models).toEqual(snapshot);
  });
});

describe("formatters (honest `—` for null)", () => {
  it("formats numbers, prices, tokens, seconds, and dates", () => {
    expect(formatBenchmarkNumber(55.25)).toBe("55.3");
    expect(formatBenchmarkNumber(null)).toBe("—");
    expect(formatBenchmarkUsdPer1m(10)).toBe("$10");
    expect(formatBenchmarkUsdPer1m(0)).toBe("Free");
    expect(formatBenchmarkUsdPer1m(0.0000025 * 1_000_000)).toBe("$2.5");
    expect(formatBenchmarkUsdPer1m(null)).toBe("—");
    expect(formatBenchmarkTokens(128_000)).toBe("128K");
    expect(formatBenchmarkTokens(1_000_000)).toBe("1M");
    expect(formatBenchmarkTokens(2_500_000)).toBe("2.5M");
    expect(formatBenchmarkTokens(null)).toBe("—");
    expect(formatBenchmarkSeconds(0.4)).toBe("0.4s");
    expect(formatBenchmarkSeconds(90)).toBe("1.5m");
    expect(formatBenchmarkSeconds(null)).toBe("—");
    expect(formatBenchmarkDate("2025-08-05")).toMatch(/2025/);
    expect(formatBenchmarkDate(null)).toBe("—");
    expect(formatBenchmarkDate("not-a-date")).toBe("—");
  });

  it("formats ages", () => {
    expect(formatBenchmarkAge(T + 30_000, T + 90_000)).toBe("1m ago");
    expect(formatBenchmarkAge(null, T)).toBe("—");
  });
});

describe("benchmarkCreators", () => {
  it("lists distinct sorted non-null creators", () => {
    expect(benchmarkCreators(models)).toEqual(["Anthropic", "openai"]);
  });
});
