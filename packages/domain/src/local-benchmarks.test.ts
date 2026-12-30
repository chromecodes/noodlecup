import { describe, expect, it } from "vitest";
import {
  aggregateLocalBenchmarks,
  classifyBenchmarkStatus,
  computeSampleTokensPerSec,
  normalizeBenchmarkModelName,
  percentileNearestRank,
  type LocalBenchmarkSample,
  type LocalBenchmarkSourceInfo,
} from "./local-benchmarks.js";

function sample(overrides: Partial<LocalBenchmarkSample> = {}): LocalBenchmarkSample {
  return {
    source: "pi",
    provider: "anthropic",
    model: "claude-sonnet-4",
    atMs: Date.UTC(2026, 11, 1, 10, 0, 0),
    durationMs: 2000,
    ttftMs: null,
    thinkMs: null,
    toolMs: null,
    writeMs: null,
    modelMs: null,
    inputTokens: 1000,
    outputTokens: 200,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: 0.01,
    callCount: null,
    failureCount: null,
    status: "ok",
    ...overrides,
  };
}

const dummySources: LocalBenchmarkSourceInfo[] = [
  {
    source: "pi",
    label: "Pi",
    path: "/tmp/pi",
    state: "available",
    sizeBytes: 1024,
    sampleCount: 1,
    firstSeenAt: Date.UTC(2026, 11, 1, 10, 0, 0),
    lastSeenAt: Date.UTC(2026, 11, 1, 10, 0, 0),
    error: null,
  },
];

describe("local-benchmarks domain helpers", () => {
  it("classifies status/error metadata strictly without losing categories", () => {
    expect(classifyBenchmarkStatus("completed")).toBe("ok");
    expect(classifyBenchmarkStatus("idle")).toBe("ok");
    expect(classifyBenchmarkStatus("failed", "HTTP 429 Too Many Requests")).toBe("rate_limited");
    expect(classifyBenchmarkStatus("error", "quota exceeded")).toBe("rate_limited");
    expect(classifyBenchmarkStatus("error", "Request timed out after 30s")).toBe("timeout");
    expect(classifyBenchmarkStatus("error", "504 Gateway Timeout")).toBe("timeout");
    expect(classifyBenchmarkStatus("error", "401 Unauthorized")).toBe("auth");
    expect(classifyBenchmarkStatus("failed", "Something unexpected")).toBe("error");
    expect(classifyBenchmarkStatus("error")).toBe("error");
  });

  it("normalizes model names by collapsing provider prefixes", () => {
    expect(normalizeBenchmarkModelName("anthropic/claude-sonnet-4")).toBe("claude-sonnet-4");
    expect(normalizeBenchmarkModelName("openai/GPT-5")).toBe("gpt-5");
    expect(normalizeBenchmarkModelName("claude-sonnet-4")).toBe("claude-sonnet-4");
    expect(normalizeBenchmarkModelName(null)).toBe("unknown");
    expect(normalizeBenchmarkModelName("   ")).toBe("unknown");
  });

  it("computes nearest-rank percentiles and returns null on empty arrays", () => {
    expect(percentileNearestRank([], 50)).toBeNull();
    expect(percentileNearestRank([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(percentileNearestRank([10, 20, 30, 40, 50], 95)).toBe(50);
  });

  it("computes tokens/sec preferring modelMs over durationMs", () => {
    expect(computeSampleTokensPerSec({ outputTokens: 100, durationMs: 4000, modelMs: 2000 })).toBe(50);
    expect(computeSampleTokensPerSec({ outputTokens: 100, durationMs: 4000, modelMs: null })).toBe(25);
    expect(computeSampleTokensPerSec({ outputTokens: null, durationMs: 4000, modelMs: null })).toBeNull();
    expect(computeSampleTokensPerSec({ outputTokens: 100, durationMs: 0, modelMs: null })).toBeNull();
  });

  it("buckets by local timezone, keeps empty cells null, and rolls up cross-harness", () => {
    const baseUtc = Date.UTC(2026, 11, 1, 10, 0, 0); // +240 min (UTC+4) => local hour 14
    const samples: LocalBenchmarkSample[] = [
      sample({ source: "pi", model: "anthropic/claude-sonnet-4", atMs: baseUtc, durationMs: 1000, status: "ok" }),
      sample({ source: "opencode", model: "claude-sonnet-4", atMs: baseUtc + 1000, durationMs: 1500, status: "ok" }),
      sample({ source: "claude", model: "claude-sonnet-4", atMs: baseUtc + 2000, durationMs: 2000, status: "ok" }),
      // Congested hour 18 local (14:00 UTC) with 3 samples across 2 harnesses
      sample({ source: "pi", model: "anthropic/claude-sonnet-4", atMs: Date.UTC(2026, 11, 1, 14, 0, 0), durationMs: 5000, status: "rate_limited" }),
      sample({ source: "opencode", model: "claude-sonnet-4", atMs: Date.UTC(2026, 11, 1, 14, 1, 0), durationMs: 6000, status: "timeout" }),
      sample({ source: "opencode", model: "claude-sonnet-4", atMs: Date.UTC(2026, 11, 1, 14, 2, 0), durationMs: 4000, status: "ok" }),
    ];

    const res = aggregateLocalBenchmarks(samples, dummySources, {
      tzOffsetMin: 240,
      nowMs: Date.UTC(2026, 11, 2, 0, 0, 0),
    });

    expect(res.totalSamples).toBe(6);
    expect(res.modelRollups).toHaveLength(1);
    expect(res.modelRollups[0]!.normalizedModel).toBe("claude-sonnet-4");
    expect(res.modelRollups[0]!.sources).toEqual(["claude", "opencode", "pi"]);

    const row = res.heatmap[0]!;
    expect(row.cells).toHaveLength(24);
    expect(row.cells[14]!.sampleCount).toBe(3);
    expect(row.cells[14]!.errorRatePct).toBe(0);
    expect(row.cells[18]!.sampleCount).toBe(3);
    expect(row.cells[18]!.rateLimitedCount).toBe(1);
    expect(row.cells[18]!.timeoutCount).toBe(1);
    expect(row.cells[18]!.errorRatePct).toBeCloseTo(66.67, 1);

    // Empty cell stays strictly null.
    expect(row.cells[3]!.sampleCount).toBe(0);
    expect(row.cells[3]!.errorRatePct).toBeNull();
    expect(row.cells[3]!.medianDurationMs).toBeNull();
    expect(row.cells[3]!.medianTokensPerSec).toBeNull();

    const best = res.advice.find((a) => a.kind === "best");
    const congested = res.advice.find((a) => a.kind === "congested");
    expect(best?.hours).toContain(14);
    expect(congested?.hours).toContain(18);
    expect(congested?.sources).toEqual(["opencode", "pi"]);
  });

  it("does not emit advice when every hour bucket has fewer than 3 samples", () => {
    const samples: LocalBenchmarkSample[] = [
      sample({ atMs: Date.UTC(2026, 11, 1, 10, 0, 0), status: "rate_limited" }),
      sample({ atMs: Date.UTC(2026, 11, 1, 10, 5, 0), status: "rate_limited" }),
    ];
    const res = aggregateLocalBenchmarks(samples, dummySources, { tzOffsetMin: 0 });
    expect(res.advice).toEqual([]);
  });

  it("applies sinceDays, sourceFilter, and modelFilter cleanly", () => {
    const nowMs = Date.UTC(2026, 11, 10, 0, 0, 0);
    const samples: LocalBenchmarkSample[] = [
      sample({ source: "pi", model: "claude-sonnet-4", atMs: nowMs - 2 * 86_400_000 }),
      sample({ source: "pi", model: "claude-sonnet-4", atMs: nowMs - 40 * 86_400_000 }),
      sample({ source: "codex", model: "gpt-5", atMs: nowMs - 1 * 86_400_000 }),
    ];
    const res = aggregateLocalBenchmarks(samples, dummySources, {
      tzOffsetMin: 0,
      nowMs,
      sinceDays: 7,
      sourceFilter: "pi",
      modelFilter: "sonnet",
    });
    expect(res.totalSamples).toBe(1);
    expect(res.models[0]?.model).toBe("claude-sonnet-4");
  });
});
