import { describe, expect, it } from "vitest";
import type { UsageSummary } from "@noodlecup/domain";
import {
  USAGE_RANGE_METAS,
  USAGE_SOURCE_METAS,
  averageOf,
  countReportingCost,
  filterBreakdownRows,
  formatCostTooltip,
  formatEstimatedTokens,
  formatNullableCost,
  formatNullableTokens,
  hasUsageData,
  heatmapIntensityTier,
  heatmapMaxValue,
  isLocalUsageThread,
  probeRangeTargets,
  sharePercent,
  sortBreakdownRows,
  toCostSeriesData,
  toTokenSeriesData,
  usageRangeMeta,
} from "./usageAnalytics.js";

function summaryWith(eventCount: number): UsageSummary {
  return {
    range: "7d",
    sinceMs: 0,
    untilMs: 1,
    tzOffsetMin: 0,
    granularity: "day",
    overall: {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      costUsd: null,
      eventCount,
      threadCount: eventCount > 0 ? 1 : 0,
      providerCount: eventCount > 0 ? 1 : 0,
    },
    buckets: [],
    heatmap: { rows: [], cells: [] },
    byProvider: [],
    byModel: [],
    byThread: [],
  };
}

describe("USAGE_RANGE_METAS / usageRangeMeta", () => {
  it("covers exactly the five timeline ranges with distinct labels + tooltips", () => {
    expect(USAGE_RANGE_METAS.map((m) => m.id)).toEqual(["24h", "1d", "3d", "7d", "30d"]);
    const labels = new Set(USAGE_RANGE_METAS.map((m) => m.label));
    expect(labels.size).toBe(5);
    for (const meta of USAGE_RANGE_METAS) {
      expect(meta.tooltip.length).toBeGreaterThan(10);
      expect(usageRangeMeta(meta.id)).toBe(meta);
    }
  });

  it("distinguishes rolling 24h from calendar today", () => {
    expect(usageRangeMeta("24h").tooltip).toMatch(/rolling/i);
    expect(usageRangeMeta("1d").tooltip).toMatch(/midnight/i);
    expect(usageRangeMeta("24h").granularity).toBe("hour");
    expect(usageRangeMeta("30d").granularity).toBe("day");
  });
});

describe("honest formatting (null vs zero vs estimated)", () => {
  it("renders null as an em dash and zero as a real zero", () => {
    expect(formatNullableTokens(null)).toBe("—");
    expect(formatNullableTokens(undefined)).toBe("—");
    expect(formatNullableTokens(0)).toBe("0");
    expect(formatNullableTokens(12_400)).toBe("12.4k");
  });

  it("renders unreported cost as an em dash, reported cost as USD", () => {
    expect(formatNullableCost(null)).toBe("—");
    expect(formatNullableCost(0)).toBe("$0.00");
    expect(formatNullableCost(0.042)).toBe("$0.04");
  });

  it("prefixes estimates with ~ but keeps null honest", () => {
    expect(formatEstimatedTokens(null)).toBe("—");
    expect(formatEstimatedTokens(8_000)).toBe("~8.0k");
    expect(formatEstimatedTokens(0)).toBe("~0");
  });
});

describe("heatmapIntensityTier", () => {
  it("tier 0 for zero, null, and non-finite values", () => {
    expect(heatmapIntensityTier(0, 10)).toBe(0);
    expect(heatmapIntensityTier(null, 10)).toBe(0);
    expect(heatmapIntensityTier(undefined, 10)).toBe(0);
    expect(heatmapIntensityTier(Number.NaN, 10)).toBe(0);
    expect(heatmapIntensityTier(-5, 10)).toBe(0);
  });

  it("ascending tiers by share of the grid max", () => {
    expect(heatmapIntensityTier(1, 100)).toBe(1); // ≤10%
    expect(heatmapIntensityTier(20, 100)).toBe(2); // ≤30%
    expect(heatmapIntensityTier(50, 100)).toBe(3); // ≤60%
    expect(heatmapIntensityTier(100, 100)).toBe(4);
  });

  it("is zero-division safe when the grid is empty", () => {
    expect(heatmapIntensityTier(5, 0)).toBe(4);
    expect(heatmapIntensityTier(0, 0)).toBe(0);
  });

  it("heatmapMaxValue picks the largest real value", () => {
    const cells = [
      { dayIndex: 0, hour: 0, eventCount: 1, inputTokens: null, outputTokens: null, totalTokens: 120, costUsd: null },
      { dayIndex: 0, hour: 1, eventCount: 2, inputTokens: null, outputTokens: null, totalTokens: null, costUsd: 0.5 },
      { dayIndex: 1, hour: 2, eventCount: 1, inputTokens: null, outputTokens: null, totalTokens: 40, costUsd: null },
    ];
    expect(heatmapMaxValue(cells, (c) => c.totalTokens)).toBe(120);
    expect(heatmapMaxValue(cells, (c) => c.costUsd)).toBe(0.5);
    expect(heatmapMaxValue([], (c) => c.totalTokens)).toBe(0);
  });
});

describe("sharePercent (zero-division safe)", () => {
  it("computes honest shares", () => {
    expect(sharePercent(25, 100)).toBe(25);
    expect(sharePercent(1, 3)).toBeCloseTo(33.33, 1);
  });

  it("returns null for unreported parts and non-positive totals", () => {
    expect(sharePercent(null, 100)).toBeNull();
    expect(sharePercent(10, 0)).toBeNull();
    expect(sharePercent(10, -5)).toBeNull();
    expect(sharePercent(10, Number.NaN)).toBeNull();
  });
});

describe("averageOf", () => {
  it("averages only when both sides are real", () => {
    expect(averageOf(10, 4)).toBe(2.5);
    expect(averageOf(null, 4)).toBeNull();
    expect(averageOf(10, 0)).toBeNull();
    expect(averageOf(10, -1)).toBeNull();
  });
});

describe("countReportingCost", () => {
  it("counts providers that actually report USD cost", () => {
    const rows = [
      { profileId: "a", profileName: "A", harnessId: "pi", accountLabel: null, planLabel: null, inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0.1, eventCount: 1, threadCount: 1 },
      { profileId: "b", profileName: "B", harnessId: "pi", accountLabel: null, planLabel: null, inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: null, eventCount: 1, threadCount: 1 },
    ] as UsageSummary["byProvider"];
    expect(countReportingCost(rows)).toEqual({ reported: 1, total: 2 });
    expect(countReportingCost([])).toEqual({ reported: 0, total: 0 });
  });
});

describe("sortBreakdownRows / filterBreakdownRows", () => {
  const rows = [
    { name: "beta", totalTokens: 50, costUsd: null },
    { name: "alpha", totalTokens: 200, costUsd: 0.5 },
    { name: "gamma", totalTokens: null, costUsd: 0.1 },
  ];

  it("sorts numeric columns descending with nulls always last", () => {
    const desc = sortBreakdownRows(rows, "totalTokens", "desc");
    expect(desc.map((r) => r.name)).toEqual(["alpha", "beta", "gamma"]);
    const asc = sortBreakdownRows(rows, "totalTokens", "asc");
    expect(asc.map((r) => r.name)).toEqual(["beta", "alpha", "gamma"]);
  });

  it("sorts string columns and does not mutate the input", () => {
    expect(sortBreakdownRows(rows, "name", "asc").map((r) => r.name)).toEqual(["alpha", "beta", "gamma"]);
    expect(rows.map((r) => r.name)).toEqual(["beta", "alpha", "gamma"]);
  });

  it("filters case-insensitively across the given fields", () => {
    expect(filterBreakdownRows(rows, "AL", ["name"]).map((r) => r.name)).toEqual(["alpha"]);
    expect(filterBreakdownRows(rows, "  ", ["name"])).toHaveLength(3);
    expect(filterBreakdownRows(rows, "0.1", ["costUsd"])).toHaveLength(1); // numeric fields stringify for matching
    expect(filterBreakdownRows(rows, "9.99", ["costUsd"])).toHaveLength(0);
  });
});

describe("hasUsageData (empty-window detection)", () => {
  it("is true only when real events exist", () => {
    expect(hasUsageData(summaryWith(0))).toBe(false);
    expect(hasUsageData(summaryWith(3))).toBe(true);
    expect(hasUsageData(null)).toBe(false);
    expect(hasUsageData(undefined)).toBe(false);
  });
});

describe("source metadata, probe targets, local row detection & cost tooltip", () => {
  it("defines all three source toggles with tooltips", () => {
    expect(USAGE_SOURCE_METAS.map((m) => m.id)).toEqual(["all", "noodlecup", "local"]);
    for (const meta of USAGE_SOURCE_METAS) expect(meta.tooltip.length).toBeGreaterThan(10);
  });

  it("probeRangeTargets includes 24h, 7d, 30d excluding the current range", () => {
    expect(probeRangeTargets("1d")).toEqual(["24h", "7d", "30d"]);
    expect(probeRangeTargets("7d")).toEqual(["24h", "30d"]);
    expect(probeRangeTargets("24h")).toEqual(["7d", "30d"]);
  });

  it("detects unimported local usage rows by origin or id prefix", () => {
    expect(isLocalUsageThread({ origin: "local", threadId: "abc" })).toBe(true);
    expect(isLocalUsageThread({ origin: undefined, threadId: "local:pi:123" })).toBe(true);
    expect(isLocalUsageThread({ origin: "noodlecup", threadId: "thr-1" })).toBe(false);
  });

  it("distinguishes reported $0.00 from unreported null in cost tooltips", () => {
    expect(formatCostTooltip(null)).toBe("— (not reported)");
    expect(formatCostTooltip(undefined)).toBe("— (not reported)");
    expect(formatCostTooltip(0)).toBe("$0.00 (reported zero)");
    expect(formatCostTooltip(0.123)).toBe("$0.12");
  });
});

describe("toTokenSeriesData & toCostSeriesData (AreaChart baseline)", () => {
  const buckets = [
    { key: "d1", label: "Dec 25", startMs: 0, endMs: 1, inputTokens: null, outputTokens: null, costUsd: null, eventCount: 0 },
    { key: "d2", label: "Dec 26", startMs: 1, endMs: 2, inputTokens: 370228, outputTokens: 32339, costUsd: 0.42, eventCount: 17 },
    { key: "d3", label: "Dec 27", startMs: 2, endMs: 3, inputTokens: null, outputTokens: null, costUsd: null, eventCount: 2 },
  ];

  it("maps empty buckets (eventCount=0) to 0 and keeps unreported active buckets null", () => {
    expect(toTokenSeriesData(buckets)).toEqual([
      { label: "Dec 25", input: 0, output: 0, eventCount: 0 },
      { label: "Dec 26", input: 370228, output: 32339, eventCount: 17 },
      { label: "Dec 27", input: null, output: null, eventCount: 2 },
    ]);
    expect(toCostSeriesData(buckets)).toEqual([
      { label: "Dec 25", cost: 0, eventCount: 0 },
      { label: "Dec 26", cost: 0.42, eventCount: 17 },
      { label: "Dec 27", cost: null, eventCount: 2 },
    ]);
  });
});