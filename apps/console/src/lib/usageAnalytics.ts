import type { UsageBucket, UsageHeatmap, UsageHeatmapCell, UsageOverallTotals, UsageProviderRow, UsageRange, UsageSourceFilter, UsageSummary, UsageThreadRow } from "@noodlecup/domain";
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

// ---- Wireframe layout helpers (docs/usage-module-wireframe-layout-blueprint.md §4) ----

/**
 * One segment of a full-width proportional mix strip (token mix or cost mix).
 * `value === null` means "not reported" — rendered as "—" and excluded from
 * the bar; `share` is the segment's percent of the REPORTED mix (never of a
 * fabricated total).
 */
export interface MixSegment {
  id: string;
  label: string;
  /** Raw reported value; `null` stays `null` (Rule 5 — never fabricated). */
  value: number | null;
  /** Pre-formatted value ("—" when unreported). */
  valueLabel: string;
  /** Percent of the reported mix; `null` when unreported or mix is empty. */
  share: number | null;
  /** CSS color token string (OKLCH vars / color-mix only — zero hex). */
  color: string;
}

/**
 * Token-mix strip colors (blueprint §Addendum A2): Thinking = `--chart-warning`,
 * Input = `--chart-primary`, Cache read = the pinned `--chart-primary-dim` mix,
 * Output = `--chart-success`. Dedicated theme-isolated `--chart-*` tokens keep
 * the exact original vibrant colors in ALL four themes (including `.theme-mono`,
 * which overrides `--primary`/`--warning`/`--success` for UI chrome only).
 * Pure CSS tokens — zero hardcoded hex.
 */
export const TOKEN_MIX_SEGMENT_COLORS: Record<"thinking" | "input" | "cacheRead" | "output", string> = {
  thinking: "var(--chart-warning)",
  input: "var(--chart-primary)",
  cacheRead: "var(--chart-primary-dim)",
  output: "var(--chart-success)",
};

/**
 * Builds the four honest Thinking / Input / Cache read / Output segments from
 * real overall totals. `null` segments (unreported — e.g. Antigravity) stay
 * `null` and are excluded from the share denominator; the denominator is the
 * sum of REPORTED segments only (cache read is additive on top of input, so
 * the mix honestly can exceed `totalTokens`). Zero-division safe.
 */
export function buildTokenMixSegments(overall: UsageOverallTotals): MixSegment[] {
  const defs: Array<{ id: "thinking" | "input" | "cacheRead" | "output"; label: string; value: number | null }> = [
    { id: "thinking", label: "Thinking", value: overall.reasoningTokens ?? null },
    { id: "input", label: "Input", value: overall.inputTokens },
    { id: "cacheRead", label: "Cache read", value: overall.cacheReadTokens ?? null },
    { id: "output", label: "Output", value: overall.outputTokens },
  ];
  let reportedSum = 0;
  let anyReported = false;
  for (const d of defs) {
    if (d.value !== null && Number.isFinite(d.value)) {
      reportedSum += d.value;
      anyReported = true;
    }
  }
  return defs.map((d) => ({
    id: d.id,
    label: d.label,
    value: d.value,
    valueLabel: formatTokens(d.value),
    color: TOKEN_MIX_SEGMENT_COLORS[d.id],
    share:
      d.value === null || !Number.isFinite(d.value) || !anyReported || reportedSum <= 0
        ? null
        : (d.value / reportedSum) * 100,
  }));
}

/**
 * Distinct, token-based colors shared by multi-provider area charts & mix strip
 * (zero hex). Theme-isolated `--chart-*` tokens (blueprint §Addendum A2): the
 * dim variants are pinned color-mixes over concrete chart literals, so
 * `.theme-mono` can never mute the series palette.
 */
const COST_MIX_PALETTE: readonly string[] = [
  "var(--chart-primary)",
  "var(--chart-success)",
  "var(--chart-warning)",
  "var(--chart-primary-dim)",
  "var(--chart-success-dim)",
  "var(--chart-warning-dim)",
];

export interface ProviderSeriesMeta {
  profileId: string;
  label: string;
  color: string;
  /** Safe SVG gradient id (no colons/spaces). */
  gradientId: string;
}

export interface ProviderSeriesResult {
  series: ProviderSeriesMeta[];
  data: Array<Record<string, string | number | null>>;
  /** True when buckets carry `byProvider` slices from the server. */
  hasPerProvider: boolean;
}

/**
 * Builds multi-provider AreaChart series for either `tokens` or `cost`.
 * - Providers are ordered by total metric descending so the largest stays
 *   visually readable; all used providers are included.
 * - Per-bucket honesty rule: if the provider had `0` events in that bucket
 *   (or the bucket itself was empty), value is `0` so sparse AreaCharts draw
 *   clean peaks; if the provider had `> 0` events with `null` metric, value
 *   stays `null` (honest gap, never fabricated as zero).
 */
export function buildProviderSeriesData(
  buckets: readonly UsageBucket[],
  providers: readonly UsageProviderRow[],
  metric: UsageMetric,
): ProviderSeriesResult {
  const hasPerProvider = buckets.some((b) => b.byProvider && Object.keys(b.byProvider).length > 0);
  if (!hasPerProvider || providers.length === 0) {
    return { series: [], data: [], hasPerProvider: false };
  }

  const pickRowTotal = (p: UsageProviderRow): number =>
    metric === "cost" ? (p.costUsd ?? -1) : (p.totalTokens ?? -1);

  const ordered = [...providers]
    .filter((p) => {
      if (metric === "cost") return p.costUsd !== null || p.eventCount > 0;
      return p.totalTokens !== null || p.eventCount > 0;
    })
    .sort((a, b) => pickRowTotal(b) - pickRowTotal(a));

  const series: ProviderSeriesMeta[] = ordered.map((p, i) => ({
    profileId: p.profileId,
    label: p.profileName,
    color: COST_MIX_PALETTE[i % COST_MIX_PALETTE.length]!,
    gradientId: `ncUsageProv_${metric}_${i}`,
  }));

  const data = buckets.map((b) => {
    const point: Record<string, string | number | null> = { label: b.label };
    for (const s of series) {
      const slice = b.byProvider?.[s.profileId];
      if (!slice || slice.eventCount === 0) {
        point[s.profileId] = 0;
      } else {
        point[s.profileId] = metric === "cost" ? slice.costUsd : slice.totalTokens;
      }
    }
    return point;
  });

  return { series, data, hasPerProvider: true };
}

/**
 * Cost-mode mix strip: honest provider cost share (harnesses never report
 * per-token-category USD, so no fake Thinking/Input/Output cost splits).
 * Rows without a reported `costUsd` are excluded (stated via `omitted`).
 * Beyond `limit` providers the tail is grouped into one "Other (N)" segment.
 */
export function buildCostMixSegments(
  rows: readonly UsageProviderRow[],
  limit = 6,
): { segments: MixSegment[]; omitted: number } {
  const reported = rows
    .filter((r) => r.costUsd !== null && Number.isFinite(r.costUsd))
    .sort((a, b) => (b.costUsd as number) - (a.costUsd as number));
  const omitted = Math.max(0, reported.length - limit);
  const shown = reported.slice(0, limit);
  const head = shown.reduce((acc, r) => acc + (r.costUsd as number), 0);
  const tail = reported.slice(limit).reduce((acc, r) => acc + (r.costUsd as number), 0);
  const total = head + tail;
  if (total <= 0) {
    return {
      segments: reported.map((r, i) => ({
        id: r.profileId,
        label: r.profileName,
        value: r.costUsd,
        valueLabel: formatCostUsd(r.costUsd),
        share: null,
        color: COST_MIX_PALETTE[i % COST_MIX_PALETTE.length]!,
      })),
      omitted,
    };
  }
  const segments: MixSegment[] = shown.map((r, i) => ({
    id: r.profileId,
    label: r.profileName,
    value: r.costUsd,
    valueLabel: formatCostUsd(r.costUsd),
    share: ((r.costUsd as number) / total) * 100,
    color: COST_MIX_PALETTE[i % COST_MIX_PALETTE.length]!,
  }));
  if (omitted > 0) {
    segments.push({
      id: "__other",
      label: `Other (${omitted})`,
      value: tail,
      valueLabel: formatCostUsd(tail),
      share: (tail / total) * 100,
      color: "var(--subtle-foreground)",
    });
  }
  return { segments, omitted };
}

/**
 * Top providers for the hero card, ranked by the metric (nulls sort last).
 * `remaining` counts providers BEYOND the top slice that still reported a
 * value for the metric — the honest "+N more in breakdown" signal.
 */
export function topProviders(
  rows: readonly UsageProviderRow[],
  limit = 3,
  metric: UsageMetric = "tokens",
): { top: UsageProviderRow[]; remaining: number } {
  const pick = (r: UsageProviderRow): number | null => (metric === "cost" ? r.costUsd : r.totalTokens);
  const sorted = [...rows].sort((a, b) => {
    const av = pick(a);
    const bv = pick(b);
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    return bv - av;
  });
  const top = sorted.slice(0, Math.max(0, limit));
  let remaining = 0;
  for (const r of sorted.slice(Math.max(0, limit))) {
    const v = pick(r);
    if (v !== null && Number.isFinite(v)) remaining += 1;
  }
  return { top, remaining };
}

/** Distinct calendar days with at least one real event (heatmap-derived). */
export function countActiveDays(heatmap: UsageHeatmap): number {
  const days = new Set<number>();
  for (const c of heatmap.cells) {
    if (c.eventCount > 0) days.add(c.dayIndex);
  }
  return days.size;
}

export interface PeakDayInfo {
  label: string;
  /** Largest reported metric value across days (tokens or USD). */
  value: number;
}

/**
 * Real peak day from the heatmap: the day whose REPORTED metric total is
 * largest. Days with no reported value for the metric never win; `null` when
 * nothing reported it (never fabricated).
 */
export function peakDay(summary: UsageSummary, metric: UsageMetric): PeakDayInfo | null {
  const pick = (c: UsageHeatmapCell): number | null => (metric === "cost" ? c.costUsd : c.totalTokens);
  const byDay = new Map<number, number>();
  for (const c of summary.heatmap.cells) {
    const v = pick(c);
    if (v === null || !Number.isFinite(v) || v <= 0) continue;
    byDay.set(c.dayIndex, (byDay.get(c.dayIndex) ?? 0) + v);
  }
  let best: { dayIndex: number; value: number } | null = null;
  for (const [dayIndex, value] of byDay) {
    if (!best || value > best.value) best = { dayIndex, value };
  }
  if (!best) return null;
  const row = summary.heatmap.rows.find((r) => r.dayIndex === best!.dayIndex);
  return { label: row ? `${row.weekday} ${row.label}` : `Day ${best.dayIndex + 1}`, value: best.value };
}

/** One honest Quick-Overview stat (pre-formatted; "—" when unreported). */
export interface QuickOverviewStat {
  label: string;
  value: string;
  hint?: string;
}

/**
 * Compact Quick-Overview stats derived only from real summary data.
 * When `filterProfileId` matches a provider row, thread/turn/average stats
 * scope to that row; Peak day and provider counts stay window-level
 * (per-provider timelines are not persisted). Zero-division safe.
 */
export function computeQuickOverviewStats(
  summary: UsageSummary,
  metric: UsageMetric,
  filterProfileId?: string | null,
): QuickOverviewStat[] {
  const overall = summary.overall;
  const focusRow = filterProfileId ? summary.byProvider.find((r) => r.profileId === filterProfileId) ?? null : null;
  const threadCount = focusRow ? focusRow.threadCount : overall.threadCount;
  const eventCount = focusRow ? focusRow.eventCount : overall.eventCount;
  const totalTokens = focusRow ? focusRow.totalTokens : overall.totalTokens;
  const costUsd = focusRow ? focusRow.costUsd : overall.costUsd;
  const activeDays = countActiveDays(summary.heatmap);
  const peak = peakDay(summary, metric);

  if (metric === "cost") {
    const avgPerThread = averageOf(costUsd, threadCount);
    const avgPerTurn = averageOf(costUsd, eventCount);
    const costCounters = countReportingCost(summary.byProvider);
    return [
      { label: "Active threads", value: String(threadCount), hint: "Threads with usage events in this window" },
      { label: "Turns", value: String(eventCount), hint: "Persisted usage events (one per reported turn)" },
      {
        label: "Avg cost / thread",
        value: avgPerThread === null ? "—" : formatCostUsd(avgPerThread),
        hint: "Reported cost divided by threads with usage events",
      },
      {
        label: "Avg cost / turn",
        value: avgPerTurn === null ? "—" : formatCostUsd(avgPerTurn),
        hint: "Reported cost divided by reported turns",
      },
      {
        label: "Peak day",
        value: peak ? `${peak.label} · ${formatCostUsd(peak.value)}` : "—",
        hint: "Day with the largest reported cost (all providers)",
      },
      {
        label: "Reporting cost",
        value: `${costCounters.reported}/${costCounters.total}`,
        hint: "Provider accounts whose harnesses report USD costs",
      },
    ];
  }

  const avgPerTurn = averageOf(totalTokens, eventCount);
  const avgPerActiveDay = averageOf(totalTokens, activeDays);
  return [
    { label: "Active threads", value: String(threadCount), hint: "Threads with usage events in this window" },
    { label: "Turns", value: String(eventCount), hint: "Persisted usage events (one per reported turn)" },
    {
      label: "Avg tokens / turn",
      value: avgPerTurn === null ? "—" : formatTokens(avgPerTurn),
      hint: "Reported total tokens divided by reported turns",
    },
    {
      label: "Avg tokens / active day",
      value: avgPerActiveDay === null ? "—" : formatTokens(avgPerActiveDay),
      hint: "Reported total tokens divided by days with real activity",
    },
    {
      label: "Peak day",
      value: peak ? `${peak.label} · ${formatTokens(peak.value)}` : "—",
      hint: "Day with the largest reported token total (all providers)",
    },
    { label: "Providers", value: String(overall.providerCount), hint: "Provider accounts with usage in this window" },
  ];
}