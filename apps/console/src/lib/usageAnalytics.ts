import type { UsageBucket, UsageHeatmapCell, UsageProviderRow, UsageRange, UsageSourceFilter, UsageSummary, UsageThreadRow } from "@noodlecup/domain";
import { formatCostUsd, formatTokens } from "./format.js";

/**
 * Pure (React-free) helpers for the Usage module T3-popup experience
 * (docs/usage-module-t3-popup-blueprint.md §3). Everything here is honest:
 * `null` stays `null` (rendered "—"), genuinely estimated values keep the
 * `~` prefix, and share math is zero-division safe.
 */

export interface UsageRangeMeta {
  id: UsageRange;
  label: string;
  tooltip: string;
  granularity: "hour" | "day";
}

/** Timeline segmented-control metadata: window semantics + tooltips. */
export const USAGE_RANGE_METAS: readonly UsageRangeMeta[] = [
  { id: "24h", label: "24h", tooltip: "Rolling last 24 hours — hourly buckets", granularity: "hour" },
  { id: "1d", label: "1d", tooltip: "Today — local calendar day since midnight, hourly buckets", granularity: "hour" },
  { id: "3d", label: "3d", tooltip: "Last 3 calendar days including today — daily buckets", granularity: "day" },
  { id: "7d", label: "7d", tooltip: "Last 7 calendar days including today — daily buckets", granularity: "day" },
  { id: "30d", label: "30d", tooltip: "Last 30 calendar days including today — daily buckets", granularity: "day" },
];

export function usageRangeMeta(id: UsageRange): UsageRangeMeta {
  return USAGE_RANGE_METAS.find((m) => m.id === id) ?? USAGE_RANGE_METAS[0]!;
}

export interface UsageSourceMeta {
  id: UsageSourceFilter;
  label: string;
  tooltip: string;
}

/** Source filter segmented-control metadata (All · Noodlecup · Local). */
export const USAGE_SOURCE_METAS: readonly UsageSourceMeta[] = [
  { id: "all", label: "All", tooltip: "Noodlecup sessions plus read-only local harness history (deduplicated)" },
  { id: "noodlecup", label: "Noodlecup", tooltip: "Only events persisted in Noodlecup SQLite" },
  { id: "local", label: "Local", tooltip: "Only local Pi, OpenCode, and Antigravity sessions on disk" },
];

/** Ranges checked by the empty-window probe so users can jump straight to data. */
export function probeRangeTargets(current: UsageRange): UsageRange[] {
  return (["24h", "7d", "30d"] as UsageRange[]).filter((r) => r !== current);
}

/** True when a breakdown thread row came from an unimported local session. */
export function isLocalUsageThread(row: Pick<UsageThreadRow, "origin" | "threadId">): boolean {
  return row.origin === "local" || row.threadId.startsWith("local:");
}

/** Honest cost tooltip label distinguishing reported $0.00 from unreported null. */
export function formatCostTooltip(costUsd: number | null | undefined): string {
  if (costUsd === null || costUsd === undefined || !Number.isFinite(costUsd)) return "— (not reported)";
  if (costUsd === 0) return "$0.00 (reported zero)";
  return formatCostUsd(costUsd);
}

/** True when a loaded summary carries at least one real usage event. */
export function hasUsageData(summary: UsageSummary | null | undefined): boolean {
  return (summary?.overall.eventCount ?? 0) > 0;
}

/**
 * 5-level heatmap intensity tier from a real cell value:
 * 0 = zero (recessed surface), 1–4 = ascending `--primary` opacity steps.
 * `max` is the largest cell value in the grid; zero-division safe.
 */
export function heatmapIntensityTier(value: number | null | undefined, max: number): 0 | 1 | 2 | 3 | 4 {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(max) || max <= 0) return 4;
  const ratio = value / max;
  if (ratio <= 0.1) return 1;
  if (ratio <= 0.3) return 2;
  if (ratio <= 0.6) return 3;
  return 4;
}

/** Largest real value across heatmap cells for the chosen metric (0 when empty). */
export function heatmapMaxValue(cells: UsageHeatmapCell[], pick: (c: UsageHeatmapCell) => number | null): number {
  let max = 0;
  for (const c of cells) {
    const v = pick(c);
    if (v !== null && Number.isFinite(v) && v > max) max = v;
  }
  return max;
}

/** Share of a total in percent; `null` when the part is unreported or total is not positive. */
export function sharePercent(part: number | null | undefined, total: number): number | null {
  if (part === null || part === undefined || !Number.isFinite(part)) return null;
  if (!Number.isFinite(total) || total <= 0) return null;
  return (part / total) * 100;
}

/** Nullable token metric → compact label, honest "—" when not reported. */
export function formatNullableTokens(n: number | null | undefined): string {
  return formatTokens(n ?? null);
}

/** Nullable USD metric → `$x.xx`, honest "—" when the harness does not report cost. */
export function formatNullableCost(n: number | null | undefined): string {
  return formatCostUsd(n ?? null);
}

/** Estimated token metric with the honest `~` prefix ("—" stays "—"). */
export function formatEstimatedTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `~${formatTokens(n)}`;
}

/** Average of a nullable total across a positive count; `null` when either side is unavailable. */
export function averageOf(total: number | null | undefined, count: number): number | null {
  if (total === null || total === undefined || !Number.isFinite(total)) return null;
  if (!Number.isFinite(count) || count <= 0) return null;
  return total / count;
}

/** Honest "providers reporting cost" counter: `reported` of `total` provider rows. */
export function countReportingCost(byProvider: UsageProviderRow[]): { reported: number; total: number } {
  let reported = 0;
  for (const row of byProvider) {
    if (row.costUsd !== null && Number.isFinite(row.costUsd)) reported += 1;
  }
  return { reported, total: byProvider.length };
}

/**
 * Sorts breakdown rows by one column; `null` numeric values always sort last
 * (they are "not reported", not zero). Direction applies to the whole column.
 */
export function sortBreakdownRows<T extends Record<string, unknown>>(
  rows: readonly T[],
  key: keyof T & string,
  dir: "asc" | "desc",
): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    const aNull = av === null || av === undefined;
    const bNull = bv === null || bv === undefined;
    if (aNull && bNull) return 0;
    if (aNull) return 1; // nulls last regardless of direction
    if (bNull) return -1;
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * sign;
    return String(av).localeCompare(String(bv)) * sign;
  });
}

/** Case-insensitive substring filter across the given text fields; empty query keeps all. */
export function filterBreakdownRows<T extends Record<string, unknown>>(
  rows: readonly T[],
  query: string,
  fields: readonly (keyof T & string)[],
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((row) =>
    fields.some((field) => {
      const value = row[field];
      return value !== null && value !== undefined && String(value).toLowerCase().includes(q);
    }),
  );
}

/** Metric selector shared by the heatmap + charts (tokens vs cost vs activity). */
export type UsageMetric = "tokens" | "cost";

export function heatmapMetricPick(metric: UsageMetric): (c: UsageHeatmapCell) => number | null {
  // Honest per-metric intensity: tokens heat by reported total tokens, cost
  // heat by reported USD. Unreported cells stay tier 0 (never guessed).
  return metric === "cost" ? (c) => c.costUsd : (c) => c.totalTokens;
}

export interface TokenChartPoint {
  label: string;
  input: number | null;
  output: number | null;
  eventCount: number;
}

export interface CostChartPoint {
  label: string;
  cost: number | null;
  eventCount: number;
}

/**
 * Honest AreaChart series builder for token usage.
 * - `eventCount === 0` → `0` (we know zero turns occurred, so AreaChart draws a
 *   clean baseline peak even for a single active day/hour).
 * - `eventCount > 0` with `null` metric → `null` (turn happened, harness did
 *   not report tokens — honest gap, never fabricated as zero).
 */
export function toTokenSeriesData(buckets: readonly UsageBucket[]): TokenChartPoint[] {
  return buckets.map((b) => ({
    label: b.label,
    input: b.eventCount === 0 ? 0 : b.inputTokens,
    output: b.eventCount === 0 ? 0 : b.outputTokens,
    eventCount: b.eventCount,
  }));
}

/** Honest AreaChart series builder for reported USD cost (same zero vs null rule). */
export function toCostSeriesData(buckets: readonly UsageBucket[]): CostChartPoint[] {
  return buckets.map((b) => ({
    label: b.label,
    cost: b.eventCount === 0 ? 0 : b.costUsd,
    eventCount: b.eventCount,
  }));
}