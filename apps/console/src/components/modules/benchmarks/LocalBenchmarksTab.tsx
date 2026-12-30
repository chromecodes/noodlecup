import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Clock,
  Database,
  RefreshCw,
  Search,
  Sparkles,
  Star,
} from "lucide-react";
import {
  LOCAL_BENCHMARK_SOURCES,
  LOCAL_BENCHMARK_SOURCE_LABELS,
  type LocalBenchmarkHourCell,
  type LocalBenchmarkModelSummary,
  type LocalBenchmarkResponse,
  type LocalBenchmarkSourceId,
  type ModelRatingsResponse,
} from "@noodlecup/domain";
import { api } from "../../../api.js";
import { cn } from "../../../lib/cn.js";
import { Alert } from "../../ui/alert.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Card } from "../../ui/card.js";
import { Input } from "../../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../../ui/select.js";

type HeatmapMetric = "errorRatePct" | "medianDurationMs" | "medianTokensPerSec" | "sampleCount";
type RangeOption = "all" | "7" | "30" | "90";
type SortDir = "asc" | "desc";
type ModelSortKey =
  | "sampleCount"
  | "source"
  | "model"
  | "errorRatePct"
  | "rateLimitedPct"
  | "timeoutPct"
  | "medianDurationMs"
  | "p95DurationMs"
  | "medianTtftMs"
  | "medianThinkMs"
  | "medianTokensPerSec"
  | "inputTokens"
  | "outputTokens"
  | "reasoningTokens"
  | "cacheReadTokens"
  | "costUsd"
  | "userRating";

const RANGE_OPTIONS: ReadonlyArray<{ value: RangeOption; label: string }> = [
  { value: "all", label: "All time" },
  { value: "7", label: "Last 7d" },
  { value: "30", label: "Last 30d" },
  { value: "90", label: "Last 90d" },
];

const METRIC_OPTIONS: ReadonlyArray<{ value: HeatmapMetric; label: string }> = [
  { value: "errorRatePct", label: "429 / Error %" },
  { value: "medianDurationMs", label: "Median Duration" },
  { value: "medianTokensPerSec", label: "Tokens / sec" },
  { value: "sampleCount", label: "Samples" },
];

const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);

function fmtMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
}

function fmtPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return "—";
  return `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

function fmtNum(n: number | null, digits = 0): string {
  if (n === null || !Number.isFinite(n)) return "—";
  return n.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function fmtCompact(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtUsd(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd)) return "—";
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function fmtDateSpan(firstMs: number | null, lastMs: number | null): string {
  if (firstMs === null && lastMs === null) return "";
  const fmt = (ms: number) =>
    new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (firstMs !== null && lastMs !== null) {
    const a = fmt(firstMs);
    const b = fmt(lastMs);
    return a === b ? a : `${a} – ${b}`;
  }
  return fmt((firstMs ?? lastMs)!);
}

function cellDisplay(cell: LocalBenchmarkHourCell, metric: HeatmapMetric): string {
  if (cell.sampleCount === 0) return "—";
  switch (metric) {
    case "errorRatePct":
      return cell.errorRatePct === null ? "—" : `${Math.round(cell.errorRatePct)}%`;
    case "medianDurationMs":
      return fmtMs(cell.medianDurationMs);
    case "medianTokensPerSec":
      return cell.medianTokensPerSec === null ? "—" : String(Math.round(cell.medianTokensPerSec));
    case "sampleCount":
      return String(cell.sampleCount);
  }
}

function cellTooltip(model: string, cell: LocalBenchmarkHourCell): string {
  const hr = `${String(cell.hour).padStart(2, "0")}:00`;
  if (cell.sampleCount === 0) return `${model} · ${hr} — no samples`;
  const parts = [
    `${model} · ${hr} (${cell.sources.join(", ")})`,
    `${cell.sampleCount} samples · ${cell.okCount} ok · ${cell.rateLimitedCount} 429 · ${cell.timeoutCount} timeout · ${cell.errorCount + cell.authCount} err`,
  ];
  if (cell.errorRatePct !== null) parts.push(`error rate: ${fmtPct(cell.errorRatePct)}`);
  if (cell.medianDurationMs !== null) parts.push(`p50 duration: ${fmtMs(cell.medianDurationMs)}`);
  if (cell.medianTokensPerSec !== null) parts.push(`p50 tok/s: ${fmtNum(cell.medianTokensPerSec, 1)}`);
  return parts.join("\n");
}

function cellToneClass(cell: LocalBenchmarkHourCell, metric: HeatmapMetric, maxValue: number): string {
  if (cell.sampleCount === 0) return "bg-[var(--background)] text-[var(--subtle-foreground)]";
  if (metric === "errorRatePct") {
    const rate = cell.errorRatePct ?? 0;
    if (rate >= 25) return "bg-[var(--destructive)]/25 text-[var(--foreground)]";
    if (rate >= 10) return "bg-[var(--warning)]/25 text-[var(--foreground)]";
    if (rate > 0) return "bg-[var(--warning)]/12 text-[var(--foreground)]";
    return "bg-[var(--success)]/18 text-[var(--foreground)]";
  }
  const value =
    metric === "medianDurationMs"
      ? cell.medianDurationMs
      : metric === "medianTokensPerSec"
        ? cell.medianTokensPerSec
        : cell.sampleCount;
  if (value === null || maxValue <= 0) return "bg-[var(--background)] text-[var(--subtle-foreground)]";
  const ratio = Math.min(1, value / maxValue);
  if (metric === "medianDurationMs") {
    if (ratio >= 0.75) return "bg-[var(--destructive)]/22 text-[var(--foreground)]";
    if (ratio >= 0.4) return "bg-[var(--warning)]/20 text-[var(--foreground)]";
    return "bg-[var(--success)]/16 text-[var(--foreground)]";
  }
  if (ratio >= 0.7) return "bg-[var(--primary)]/30 text-[var(--foreground)]";
  if (ratio >= 0.35) return "bg-[var(--primary)]/18 text-[var(--foreground)]";
  return "bg-[var(--primary)]/10 text-[var(--foreground)]";
}

function sortValue(
  row: LocalBenchmarkModelSummary,
  key: ModelSortKey,
  ratingsByNorm: Record<string, { avgRating: number; count: number }>,
): string | number | null {
  switch (key) {
    case "source":
      return row.source;
    case "model":
      return row.model;
    case "sampleCount":
      return row.sampleCount;
    case "errorRatePct":
      return row.errorRatePct;
    case "rateLimitedPct":
      return row.rateLimitedPct;
    case "timeoutPct":
      return row.timeoutPct;
    case "medianDurationMs":
      return row.medianDurationMs;
    case "p95DurationMs":
      return row.p95DurationMs;
    case "medianTtftMs":
      return row.medianTtftMs;
    case "medianThinkMs":
      return row.medianThinkMs;
    case "medianTokensPerSec":
      return row.medianTokensPerSec;
    case "inputTokens":
      return row.inputTokens;
    case "outputTokens":
      return row.outputTokens;
    case "reasoningTokens":
      return row.reasoningTokens;
    case "cacheReadTokens":
      return row.cacheReadTokens;
    case "costUsd":
      return row.costUsd;
    case "userRating":
      return ratingsByNorm[row.normalizedModel]?.avgRating ?? null;
  }
}

/**
 * Live Local Session Benchmarks & 24h Traffic Heatmap view
 * (docs/local-session-benchmark-blueprint.md §3.5).
 * Strictly token-based styling (zero hex colors, zero native <select>).
 */
export function LocalBenchmarksTab() {
  const [data, setData] = useState<LocalBenchmarkResponse | null>(null);
  const [ratings, setRatings] = useState<ModelRatingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [sourceFilter, setSourceFilter] = useState<LocalBenchmarkSourceId | "all">("all");
  const [range, setRange] = useState<RangeOption>("all");
  const [heatmapMetric, setHeatmapMetric] = useState<HeatmapMetric>("errorRatePct");
  const [modelQuery, setModelQuery] = useState("");
  const [sortKey, setSortKey] = useState<ModelSortKey>("sampleCount");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const tzOffsetMin = -new Date().getTimezoneOffset();
        const [res, ratingsRes] = await Promise.all([
          api.localBenchmarks({
            refresh,
            tzOffsetMin,
            source: sourceFilter,
            sinceDays: range === "all" ? null : Number(range),
            ...(modelQuery.trim() ? { model: modelQuery.trim() } : {}),
          }),
          api.benchmarkRatings().catch(() => null),
        ]);
        if (!mountedRef.current) return;
        setData(res);
        setRatings(ratingsRes);
      } catch (e) {
        if (!mountedRef.current) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!mountedRef.current) return;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sourceFilter, range, modelQuery],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const sourceOptions = useMemo(
    () => [
      { value: "all", label: "All sources" },
      ...LOCAL_BENCHMARK_SOURCES.map((id) => ({ value: id, label: LOCAL_BENCHMARK_SOURCE_LABELS[id] })),
    ],
    [],
  );

  const maxHeatmapValue = useMemo(() => {
    if (!data) return 0;
    let max = 0;
    for (const row of data.heatmap) {
      for (const cell of row.cells) {
        const v =
          heatmapMetric === "medianDurationMs"
            ? cell.medianDurationMs
            : heatmapMetric === "medianTokensPerSec"
              ? cell.medianTokensPerSec
              : heatmapMetric === "sampleCount"
                ? cell.sampleCount
                : cell.errorRatePct;
        if (typeof v === "number" && Number.isFinite(v) && v > max) max = v;
      }
    }
    return max;
  }, [data, heatmapMetric]);

  const ratingsByNorm = ratings?.byNormalizedModel ?? {};

  const sortedModels = useMemo(() => {
    const list = [...(data?.models ?? [])];
    list.sort((a, b) => {
      const av = sortValue(a, sortKey, ratingsByNorm);
      const bv = sortValue(b, sortKey, ratingsByNorm);
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      const cmp =
        typeof av === "string" && typeof bv === "string"
          ? av.localeCompare(bv)
          : Number(av) - Number(bv);
      return sortDir === "asc" ? cmp : -cmp;
    });
    return list;
  }, [data?.models, sortKey, sortDir, ratingsByNorm]);

  const bestAdvice = useMemo(() => (data?.advice ?? []).filter((a) => a.kind === "best"), [data?.advice]);
  const congestedAdvice = useMemo(
    () => (data?.advice ?? []).filter((a) => a.kind === "congested"),
    [data?.advice],
  );

  const handleSort = (key: ModelSortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    else {
      setSortKey(key);
      setSortDir(key === "model" || key === "source" ? "asc" : "desc");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      {error ? <Alert variant="destructive">{error}</Alert> : null}

      {/* 1. Local Data Sources Strip */}
      <Card className="space-y-2.5 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <Database className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden />
            <span>Local Data Sources (Read-Only)</span>
          </div>
          <div className="flex items-center gap-2">
            {ratings && ratings.totalRatings > 0 ? (
              <Badge variant="outline" className="gap-1">
                <Star className="h-3 w-3 fill-[var(--warning)] text-[var(--warning)]" aria-hidden />
                <span>Rated: {ratings.totalRatings}</span>
              </Badge>
            ) : null}
            <span className="text-[11px] text-[var(--subtle-foreground)]">
              {data ? `${fmtNum(data.totalSamples)} samples · UTC${data.tzOffsetMin >= 0 ? "+" : ""}${Math.round(data.tzOffsetMin / 60)}` : "Scanning…"}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(data?.sources ?? []).map((src) => {
            const variant =
              src.state === "available"
                ? src.sampleCount > 0
                  ? "success"
                  : "muted"
                : src.state === "error"
                  ? "destructive"
                  : "outline";
            const span = fmtDateSpan(src.firstSeenAt, src.lastSeenAt);
            const title = [src.path, src.error ? `Error: ${src.error}` : null, span || null]
              .filter(Boolean)
              .join("\n");
            return (
              <Badge key={src.source} variant={variant} title={title} className="gap-1.5">
                <span>{src.label}</span>
                <span className="font-mono opacity-80">
                  {src.state === "available"
                    ? `${fmtNum(src.sampleCount)}${span ? ` · ${span}` : ""}`
                    : src.state}
                </span>
              </Badge>
            );
          })}
          {!data && loading ? (
            <span className="text-[11px] text-[var(--muted-foreground)]">Probing local session stores…</span>
          ) : null}
        </div>
      </Card>

      {/* 2. Filters & Refresh */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]"
            aria-hidden
          />
          <Input
            value={modelQuery}
            onChange={(e) => setModelQuery(e.target.value)}
            placeholder="Filter by model or provider…"
            aria-label="Filter local benchmarks by model"
            className="h-8 w-full pl-8 text-xs"
          />
        </div>

        <div className="w-[160px]">
          <Select
            value={sourceFilter}
            items={toSelectItems(sourceOptions)}
            onValueChange={(next) => {
              if (typeof next === "string") setSourceFilter(next as LocalBenchmarkSourceId | "all");
            }}
          >
            <SelectTrigger aria-label="Filter by local source" className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sourceOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="w-[130px]">
          <Select
            value={range}
            items={toSelectItems(RANGE_OPTIONS)}
            onValueChange={(next) => {
              if (typeof next === "string") setRange(next as RangeOption);
            }}
          >
            <SelectTrigger aria-label="Select time range" className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RANGE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="w-[155px]">
          <Select
            value={heatmapMetric}
            items={toSelectItems(METRIC_OPTIONS)}
            onValueChange={(next) => {
              if (typeof next === "string") setHeatmapMetric(next as HeatmapMetric);
            }}
          >
            <SelectTrigger aria-label="Select heatmap metric" className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {METRIC_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Button
          variant="secondary"
          size="sm"
          className="h-8"
          disabled={loading || refreshing}
          onClick={() => void load(true)}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} aria-hidden />
          <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
        </Button>
      </div>

      {/* 3. Best Hours & Congested Hours Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Card className="space-y-2 p-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden />
            <span>Best Hours</span>
            <Badge variant="outline" className="ml-auto">
              ≥ 3 samples/hr
            </Badge>
          </div>
          {bestAdvice.length === 0 ? (
            <p className="text-[11.5px] text-[var(--muted-foreground)]">
              Need ≥ 3 samples per hour bucket to recommend best windows.
            </p>
          ) : (
            <ul className="space-y-1.5 text-[11.5px]">
              {bestAdvice.slice(0, 6).map((item) => (
                <li
                  key={`best:${item.model}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--background)] px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11px] font-medium text-[var(--foreground)]">
                      {item.model}
                    </div>
                    <div className="text-[10.5px] text-[var(--muted-foreground)]">{item.reason}</div>
                  </div>
                  <Badge variant="success">
                    {item.hours.map((h) => `${String(h).padStart(2, "0")}h`).join(", ")}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="space-y-2 p-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <AlertTriangle className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden />
            <span>Congested Hours</span>
            <Badge variant="outline" className="ml-auto">
              Cross-harness
            </Badge>
          </div>
          {congestedAdvice.length === 0 ? (
            <p className="text-[11.5px] text-[var(--muted-foreground)]">
              No congested hour windows detected (requires ≥ 3 samples per hour bucket).
            </p>
          ) : (
            <ul className="space-y-1.5 text-[11.5px]">
              {congestedAdvice.slice(0, 6).map((item) => (
                <li
                  key={`cong:${item.model}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--background)] px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-mono text-[11px] font-medium text-[var(--foreground)]">
                        {item.model}
                      </span>
                      {item.sources.length > 1 ? (
                        <Badge variant="warning">{item.sources.length} harnesses</Badge>
                      ) : null}
                    </div>
                    <div className="text-[10.5px] text-[var(--muted-foreground)]">{item.reason}</div>
                  </div>
                  <Badge variant="destructive">
                    {item.hours.map((h) => `${String(h).padStart(2, "0")}h`).join(", ")}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* 4. 24-Hour Local-Timezone Heatmap */}
      <Card className="space-y-2.5 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <Clock className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden />
            <span>24-Hour Local-Timezone Heatmap</span>
          </div>
          <span className="text-[10.5px] text-[var(--subtle-foreground)]">
            Empty cells render as — (never interpolated)
          </span>
        </div>

        <div className="overflow-x-auto">
          {loading && !data ? (
            <div className="flex h-32 items-center justify-center text-xs text-[var(--muted-foreground)]">
              Loading local telemetry heatmap…
            </div>
          ) : (data?.heatmap ?? []).length === 0 ? (
            <div className="flex h-28 items-center justify-center text-xs text-[var(--muted-foreground)]">
              No local session samples match the active filters.
            </div>
          ) : (
            <table className="w-full min-w-[960px] border-collapse text-[10px]">
              <thead>
                <tr className="text-[var(--subtle-foreground)]">
                  <th className="sticky left-0 z-10 bg-[var(--surface-raised)] px-2 py-1 text-left font-medium">
                    Model
                  </th>
                  {HOURS_24.map((h) => (
                    <th key={h} className="px-0.5 py-1 text-center font-mono font-normal">
                      {String(h).padStart(2, "0")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data!.heatmap.slice(0, 25).map((row) => (
                  <tr key={row.key} className="border-t border-[var(--border-hairline)]">
                    <td
                      className="sticky left-0 z-10 max-w-[200px] truncate bg-[var(--surface-raised)] px-2 py-1.5 font-mono text-[10.5px] text-[var(--foreground)]"
                      title={`${row.model} (${row.sampleCount} samples · ${row.sources.join(", ")})`}
                    >
                      {row.model}
                    </td>
                    {row.cells.map((cell) => (
                      <td key={cell.hour} className="p-0.5">
                        <div
                          title={cellTooltip(row.model, cell)}
                          className={cn(
                            "flex h-6 min-w-[28px] items-center justify-center rounded-[3px] font-mono text-[9.5px] tabular-nums",
                            cellToneClass(cell, heatmapMetric, maxHeatmapValue),
                          )}
                        >
                          {cellDisplay(cell, heatmapMetric)}
                        </div>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      {/* 5. Per-Source / Model Leaderboard */}
      <Card className="space-y-2.5 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <Activity className="h-3.5 w-3.5 text-[var(--muted-foreground)]" aria-hidden />
            <span>Per-Source & Model Leaderboard</span>
          </div>
          <span className="text-[10.5px] text-[var(--subtle-foreground)]">
            {sortedModels.length} row{sortedModels.length === 1 ? "" : "s"} · nulls always sort last
          </span>
        </div>

        <div className="overflow-x-auto">
          {sortedModels.length === 0 ? (
            <div className="flex h-24 items-center justify-center text-xs text-[var(--muted-foreground)]">
              No per-source model telemetry available.
            </div>
          ) : (
            <table className="w-full min-w-[1080px] border-collapse text-left text-[11px]">
              <thead className="border-b border-[var(--border)] text-[10px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
                <tr>
                  <Th label="Source" sortKey="source" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="Model" sortKey="model" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="Samples" align="right" sortKey="sampleCount" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="Err%" align="right" sortKey="errorRatePct" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="429%" align="right" sortKey="rateLimitedPct" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="T/O%" align="right" sortKey="timeoutPct" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="p50" align="right" sortKey="medianDurationMs" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="p95" align="right" sortKey="p95DurationMs" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="TTFT" align="right" sortKey="medianTtftMs" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="Think" align="right" sortKey="medianThinkMs" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="tok/s" align="right" sortKey="medianTokensPerSec" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="In" align="right" sortKey="inputTokens" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="Out" align="right" sortKey="outputTokens" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="Reas." align="right" sortKey="reasoningTokens" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="Cache R" align="right" sortKey="cacheReadTokens" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="Cost" align="right" sortKey="costUsd" active={sortKey} dir={sortDir} onSort={handleSort} />
                  <Th label="User Rating" align="right" sortKey="userRating" active={sortKey} dir={sortDir} onSort={handleSort} />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {sortedModels.map((row) => {
                  const userRating = ratingsByNorm[row.normalizedModel];
                  return (
                  <tr
                    key={`${row.source}:${row.provider ?? ""}:${row.model}`}
                    className="transition hover:bg-[var(--state-hover)]"
                  >
                    <td className="px-2 py-1.5">
                      <Badge variant="muted">{LOCAL_BENCHMARK_SOURCE_LABELS[row.source]}</Badge>
                    </td>
                    <td className="max-w-[240px] truncate px-2 py-1.5 font-mono text-[10.5px] text-[var(--foreground)]" title={row.model}>
                      {row.model}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtNum(row.sampleCount)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtPct(row.errorRatePct)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtPct(row.rateLimitedPct)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtPct(row.timeoutPct)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtMs(row.medianDurationMs)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtMs(row.p95DurationMs)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtMs(row.medianTtftMs)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtMs(row.medianThinkMs)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtNum(row.medianTokensPerSec, 1)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtCompact(row.inputTokens)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtCompact(row.outputTokens)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtCompact(row.reasoningTokens)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtCompact(row.cacheReadTokens)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtUsd(row.costUsd)}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono tabular-nums">
                      {userRating ? (
                        <span className="inline-flex items-center justify-end gap-1 text-[var(--foreground)]">
                          <span>{userRating.avgRating.toFixed(1)}</span>
                          <Star className="h-3 w-3 fill-[var(--warning)] text-[var(--warning)]" aria-hidden />
                          <span className="text-[var(--muted-foreground)]">({userRating.count})</span>
                        </span>
                      ) : (
                        <span className="text-[var(--subtle-foreground)]">—</span>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </div>
  );
}

function Th({
  label,
  sortKey,
  active,
  dir,
  onSort,
  align = "left",
}: {
  label: string;
  sortKey: ModelSortKey;
  active: ModelSortKey;
  dir: SortDir;
  onSort: (k: ModelSortKey) => void;
  align?: "left" | "right";
}) {
  const isActive = sortKey === active;
  return (
    <th
      aria-sort={isActive ? (dir === "asc" ? "ascending" : "descending") : "none"}
      className={cn("whitespace-nowrap px-2 py-1.5", align === "right" && "text-right")}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 uppercase transition hover:text-[var(--foreground)]",
          align === "right" && "ml-auto",
          isActive && "text-[var(--foreground)]",
        )}
      >
        <span>{label}</span>
        {isActive ? (
          dir === "desc" ? (
            <ArrowDown className="h-3 w-3 shrink-0" aria-hidden />
          ) : (
            <ArrowUp className="h-3 w-3 shrink-0" aria-hidden />
          )
        ) : null}
      </button>
    </th>
  );
}
