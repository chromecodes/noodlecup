import { describe, expect, it } from "vitest";
import type { UsageBucket, UsageOverallTotals, UsageProviderRow, UsageSummary } from "@noodlecup/domain";
import {
  USAGE_RANGE_METAS,
  USAGE_SOURCE_METAS,
  averageOf,
  buildCostMixSegments,
  buildProviderSeriesData,
  buildTokenMixSegments,
  computeQuickOverviewStats,
  countActiveDays,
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
  peakDay,
  probeRangeTargets,
  sharePercent,
  sortBreakdownRows,
  toCostSeriesData,
  toTokenSeriesData,
  topProviders,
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
  const buckets: UsageBucket[] = [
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

// ---- Wireframe layout helpers (usage-module-wireframe-layout-blueprint §4) ----

function overallWith(partial: Partial<UsageOverallTotals> = {}): UsageOverallTotals {
  return {
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
    eventCount: 0,
    threadCount: 0,
    providerCount: 0,
    ...partial,
  };
}

function providerRow(partial: Partial<UsageProviderRow> = {}): UsageProviderRow {
  return {
    profileId: "p1",
    profileName: "Pi",
    harnessId: "pi",
    accountLabel: null,
    planLabel: null,
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    costUsd: null,
    eventCount: 0,
    threadCount: 0,
    ...partial,
  };
}

describe("buildTokenMixSegments (Thinking / Input / Cache read / Output)", () => {
  it("computes honest shares over the sum of REPORTED segments only", () => {
    const segments = buildTokenMixSegments(
      overallWith({ inputTokens: 100, outputTokens: 50, reasoningTokens: 25, cacheReadTokens: 125 }),
    );
    expect(segments.map((s) => s.id)).toEqual(["thinking", "input", "cacheRead", "output"]);
    expect(segments.map((s) => s.label)).toEqual(["Thinking", "Input", "Cache read", "Output"]);
    // Reported sum = 300 → shares 25/100/125/50 percent.
    const shares = segments.map((s) => s.share as number);
    expect(shares[0]).toBeCloseTo(25 / 3);
    expect(shares[1]).toBeCloseTo(100 / 3);
    expect(shares[2]).toBeCloseTo(125 / 3);
    expect(shares[3]).toBeCloseTo(50 / 3);
    expect(segments.reduce((acc, s) => acc + (s.share ?? 0), 0)).toBeCloseTo(100);
    expect(segments.map((s) => s.valueLabel)).toEqual(["25", "100", "125", "50"]);
  });

  it("keeps unreported segments null (— / not reported) and excludes them from the denominator", () => {
    // Antigravity-style: only input/output reported.
    const segments = buildTokenMixSegments(overallWith({ inputTokens: 300, outputTokens: 100 }));
    const thinking = segments.find((s) => s.id === "thinking")!;
    const cacheRead = segments.find((s) => s.id === "cacheRead")!;
    expect(thinking.value).toBeNull();
    expect(thinking.valueLabel).toBe("—");
    expect(thinking.share).toBeNull();
    expect(cacheRead.value).toBeNull();
    expect(cacheRead.share).toBeNull();
    // Denominator is 400 (input+output only), never inflated by nulls.
    expect(segments.find((s) => s.id === "input")!.share).toBeCloseTo(75);
    expect(segments.find((s) => s.id === "output")!.share).toBeCloseTo(25);
  });

  it("is zero-division safe when everything is null or zero", () => {
    for (const overall of [overallWith(), overallWith({ inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0 })]) {
      const segments = buildTokenMixSegments(overall);
      expect(segments).toHaveLength(4);
      for (const s of segments) expect(s.share).toBeNull();
    }
  });

  it("keeps a reported zero distinct from an unreported null", () => {
    // reasoningTokens omitted → unreported null; outputTokens: 0 → reported zero.
    const segments = buildTokenMixSegments(overallWith({ inputTokens: 100, outputTokens: 0 }));
    const output = segments.find((s) => s.id === "output")!;
    const thinking = segments.find((s) => s.id === "thinking")!;
    expect(output.value).toBe(0);
    expect(output.valueLabel).toBe("0");
    expect(output.share).toBe(0);
    expect(thinking.value).toBeNull();
    expect(thinking.share).toBeNull();
  });

  it("uses only OKLCH CSS token colors (zero hardcoded hex)", () => {
    for (const s of buildTokenMixSegments(overallWith({ inputTokens: 1 }))) {
      expect(s.color).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(s.color).toMatch(/var\(--|color-mix\(/);
    }
  });
});

describe("buildCostMixSegments (honest provider cost share)", () => {
  it("shares reported costs and never fabricates per-token USD splits", () => {
    const { segments, omitted } = buildCostMixSegments([
      providerRow({ profileId: "a", profileName: "A", costUsd: 0.5 }),
      providerRow({ profileId: "b", profileName: "B", costUsd: 0.25 }),
      providerRow({ profileId: "c", profileName: "C", costUsd: null }),
    ]);
    expect(omitted).toBe(0);
    expect(segments).toHaveLength(2); // unreported provider excluded, never zero-filled
    expect(segments[0]!.share).toBeCloseTo(200 / 3); // percent of reported mix
    expect(segments[1]!.share).toBeCloseTo(100 / 3);
    expect(segments.reduce((acc, s) => acc + (s.share ?? 0), 0)).toBeCloseTo(100);
  });

  it("groups the tail beyond the limit into one honest Other (N) segment", () => {
    const rows = Array.from({ length: 9 }, (_, i) =>
      providerRow({ profileId: `p${i}`, profileName: `P${i}`, costUsd: 1 }),
    );
    const { segments, omitted } = buildCostMixSegments(rows, 6);
    expect(omitted).toBe(3);
    expect(segments).toHaveLength(7);
    expect(segments[6]!.label).toBe("Other (3)");
    expect(segments[6]!.value).toBe(3);
  });

  it("returns no segments when no provider reported cost", () => {
    const { segments } = buildCostMixSegments([providerRow({ costUsd: null }), providerRow({ profileId: "x", costUsd: undefined as unknown as null })]);
    expect(segments).toHaveLength(0);
  });
});

describe("topProviders (hero card top-3)", () => {
  const rows = [
    providerRow({ profileId: "small", profileName: "Small", totalTokens: 9 }),
    providerRow({ profileId: "big", profileName: "Big", totalTokens: 669 }),
    providerRow({ profileId: "mid", profileName: "Mid", totalTokens: 132 }),
    providerRow({ profileId: "none", profileName: "None", totalTokens: null }),
    providerRow({ profileId: "fourth", profileName: "Fourth", totalTokens: 5 }),
  ];

  it("ranks by metric descending, caps at the limit, and counts remaining reporters", () => {
    const { top, remaining } = topProviders(rows, 3, "tokens");
    expect(top.map((r) => r.profileId)).toEqual(["big", "mid", "small"]);
    expect(remaining).toBe(1); // only `fourth` beyond the cap reported a value
  });

  it("sorts nulls last and excludes them from the remaining count", () => {
    const onlyNulls = [providerRow({ profileId: "n1", totalTokens: null }), providerRow({ profileId: "n2", totalTokens: null })];
    const { top, remaining } = topProviders(onlyNulls, 3, "tokens");
    expect(top).toHaveLength(2);
    expect(remaining).toBe(0);
  });

  it("ranks by reported cost in cost mode", () => {
    const costRows = [
      providerRow({ profileId: "c1", costUsd: 1.5 }),
      providerRow({ profileId: "c2", costUsd: 12.25 }),
      providerRow({ profileId: "c3", costUsd: null }),
    ];
    const { top } = topProviders(costRows, 3, "cost");
    expect(top.map((r) => r.profileId)).toEqual(["c2", "c1", "c3"]);
  });

  it("handles empty input honestly", () => {
    expect(topProviders([], 3)).toEqual({ top: [], remaining: 0 });
  });
});

describe("countActiveDays & peakDay", () => {
  const summary = (): UsageSummary => ({
    ...summaryWith(3),
    overall: overallWith({ inputTokens: 300, outputTokens: 100, totalTokens: 400, eventCount: 3, threadCount: 2, providerCount: 2 }),
    heatmap: {
      rows: [
        { dayIndex: 0, dateKey: "2026-06-08", label: "Jun 8", weekday: "Mon" },
        { dayIndex: 1, dateKey: "2026-06-09", label: "Jun 9", weekday: "Tue" },
        { dayIndex: 2, dateKey: "2026-06-10", label: "Jun 10", weekday: "Wed" },
      ],
      cells: [
        { dayIndex: 0, hour: 9, eventCount: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15, costUsd: null },
        { dayIndex: 0, hour: 10, eventCount: 1, inputTokens: 20, outputTokens: 5, totalTokens: 25, costUsd: 0.1 },
        { dayIndex: 2, hour: 8, eventCount: 1, inputTokens: 270, outputTokens: 90, totalTokens: 360, costUsd: 0.5 },
      ],
    },
  });

  it("counts distinct days with real events only", () => {
    expect(countActiveDays(summary().heatmap)).toBe(2);
    expect(countActiveDays({ rows: [], cells: [] })).toBe(0);
  });

  it("finds the day with the largest reported metric (tokens and cost)", () => {
    const s = summary();
    expect(peakDay(s, "tokens")).toEqual({ label: "Wed Jun 10", value: 360 });
    expect(peakDay(s, "cost")).toEqual({ label: "Wed Jun 10", value: 0.5 });
  });

  it("returns null when the metric was never reported (never fabricated)", () => {
    const s = summary();
    s.heatmap.cells = s.heatmap.cells.map((c) => ({ ...c, totalTokens: null }));
    expect(peakDay(s, "tokens")).toBeNull();
  });
});

describe("computeQuickOverviewStats", () => {
  const base = (): UsageSummary => ({
    ...summaryWith(3),
    overall: overallWith({
      inputTokens: 300,
      outputTokens: 100,
      totalTokens: 400,
      costUsd: 0.6,
      eventCount: 3,
      threadCount: 2,
      providerCount: 2,
    }),
    heatmap: {
      rows: [
        { dayIndex: 0, dateKey: "d0", label: "Jun 9", weekday: "Tue" },
        { dayIndex: 1, dateKey: "d1", label: "Jun 10", weekday: "Wed" },
      ],
      cells: [
        { dayIndex: 0, hour: 9, eventCount: 1, inputTokens: 40, outputTokens: 10, totalTokens: 50, costUsd: 0.1 },
        { dayIndex: 1, hour: 9, eventCount: 2, inputTokens: 260, outputTokens: 90, totalTokens: 350, costUsd: 0.5 },
      ],
    },
    byProvider: [
      providerRow({ profileId: "pi-app", profileName: "Pi App", harnessId: "pi", totalTokens: 400, costUsd: 0.6, eventCount: 3, threadCount: 2 }),
      providerRow({ profileId: "agy", profileName: "Antigravity", harnessId: "antigravity", totalTokens: null, costUsd: null, eventCount: 0, threadCount: 0 }),
    ],
  });

  it("tokens mode: averages, active-day math, peak day, provider count", () => {
    const stats = computeQuickOverviewStats(base(), "tokens", null);
    const byLabel = new Map(stats.map((s) => [s.label, s.value]));
    expect(byLabel.get("Active threads")).toBe("2");
    expect(byLabel.get("Turns")).toBe("3");
    expect(byLabel.get("Avg tokens / turn")).toBe("133"); // 400/3 → compact
    expect(byLabel.get("Avg tokens / active day")).toBe("200"); // 400/2 active days
    expect(byLabel.get("Peak day")).toBe("Wed Jun 10 · 350");
    expect(byLabel.get("Providers")).toBe("2");
  });

  it("cost mode: avg cost per thread/turn, peak cost day, reporting counter", () => {
    const stats = computeQuickOverviewStats(base(), "cost", null);
    const byLabel = new Map(stats.map((s) => [s.label, s.value]));
    expect(byLabel.get("Avg cost / thread")).toBe("$0.30");
    expect(byLabel.get("Avg cost / turn")).toBe("$0.20");
    expect(byLabel.get("Peak day")).toBe("Wed Jun 10 · $0.50");
    expect(byLabel.get("Reporting cost")).toBe("1/2");
  });

  it("is zero-division safe when nothing was reported", () => {
    const empty = summaryWith(0);
    for (const metric of ["tokens", "cost"] as const) {
      const stats = computeQuickOverviewStats(empty, metric, null);
      const byLabel = new Map(stats.map((s) => [s.label, s.value]));
      expect(byLabel.get("Turns")).toBe("0");
      expect(byLabel.get("Peak day")).toBe("—");
      for (const stat of stats) {
        if (stat.label.startsWith("Avg")) expect(stat.value).toBe("—");
      }
    }
  });

  it("scopes thread/turn/average stats to the focused provider row", () => {
    const stats = computeQuickOverviewStats(base(), "tokens", "agy");
    const byLabel = new Map(stats.map((s) => [s.label, s.value]));
    expect(byLabel.get("Active threads")).toBe("0");
    expect(byLabel.get("Turns")).toBe("0");
    expect(byLabel.get("Avg tokens / turn")).toBe("—");
  });
});

describe("buildProviderSeriesData (multi-provider AreaChart)", () => {
  const providers = [
    { profileId: "local:pi", profileName: "Pi (local)", harnessId: "pi", accountLabel: null, planLabel: null, inputTokens: 100, outputTokens: 20, totalTokens: 120, costUsd: 0.4, eventCount: 2, threadCount: 1, origin: "local" as const },
    { profileId: "local:opencode", profileName: "OpenCode (local)", harnessId: "opencode", accountLabel: null, planLabel: null, inputTokens: 200, outputTokens: 50, totalTokens: 250, costUsd: null, eventCount: 3, threadCount: 1, origin: "local" as const },
  ];
  const buckets: UsageBucket[] = [
    {
      key: "d1", label: "Dec 25", startMs: 0, endMs: 1, inputTokens: null, outputTokens: null, costUsd: null, eventCount: 0,
      byProvider: {},
    },
    {
      key: "d2", label: "Dec 26", startMs: 1, endMs: 2, inputTokens: 300, outputTokens: 70, costUsd: 0.4, eventCount: 5,
      byProvider: {
        "local:pi": { totalTokens: 120, costUsd: 0.4, eventCount: 2 },
        "local:opencode": { totalTokens: 250, costUsd: null, eventCount: 3 },
      },
    },
  ];

  it("orders all used providers descending and preserves honest 0 vs null", () => {
    const tok = buildProviderSeriesData(buckets, providers, "tokens");
    expect(tok.hasPerProvider).toBe(true);
    expect(tok.series.map((s) => s.profileId)).toEqual(["local:opencode", "local:pi"]);
    expect(tok.data[0]).toEqual({ label: "Dec 25", "local:opencode": 0, "local:pi": 0 });
    expect(tok.data[1]).toEqual({ label: "Dec 26", "local:opencode": 250, "local:pi": 120 });

    const cost = buildProviderSeriesData(buckets, providers, "cost");
    expect(cost.series.map((s) => s.profileId)).toEqual(["local:pi", "local:opencode"]);
    expect(cost.data[1]).toEqual({ label: "Dec 26", "local:pi": 0.4, "local:opencode": null });
  });

  it("returns hasPerProvider=false when talking to an older server without byProvider", () => {
    const legacy = [{ key: "d1", label: "Dec 26", startMs: 0, endMs: 1, inputTokens: 10, outputTokens: 5, costUsd: null, eventCount: 1 }];
    expect(buildProviderSeriesData(legacy, providers, "tokens").hasPerProvider).toBe(false);
  });
});