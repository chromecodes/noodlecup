import type { UsageBucket, UsageProviderRow } from "@noodlecup/domain";
import { formatTokens } from "../../../lib/format.js";
import {
  buildProviderSeriesData,
  formatCostTooltip,
  toCostSeriesData,
  toTokenSeriesData,
  type ProviderSeriesMeta,
  type UsageMetric,
} from "../../../lib/usageAnalytics.js";
import { useRechartsLib } from "./useRechartsLib.js";

const compactNum = (v: unknown): string => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return "";
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
};

function ChartPlaceholder({ label }: { label: string }) {
  return (
    <div className="flex h-full items-center justify-center px-3 text-xs">
      <span className="nc-shimmer-text">{label}</span>
    </div>
  );
}

/**
 * Custom Recharts dot renderer drawing crisp circles only for active non-zero
 * points (keeps zero baselines clean while making isolated activity visible).
 */
function renderActiveDot(strokeVar: string) {
  return (props: any) => {
    const { cx, cy, value, index } = props;
    if (typeof cx !== "number" || typeof cy !== "number" || typeof value !== "number" || value <= 0) {
      return <g key={`dot-empty-${index}`} />;
    }
    return (
      <circle
        key={`dot-${index}`}
        cx={cx}
        cy={cy}
        r={3.5}
        fill="var(--popover)"
        stroke={strokeVar}
        strokeWidth={2}
      />
    );
  };
}

function SeriesLegend({ series }: { series: readonly ProviderSeriesMeta[] }) {
  if (series.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px] text-[var(--muted-foreground)]">
      {series.map((s) => (
        <span key={s.profileId} className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden="true" />
          <span className="truncate">{s.label}</span>
        </span>
      ))}
    </div>
  );
}

function MultiProviderAreaChart({
  buckets,
  providers,
  metric,
  height,
}: {
  buckets: readonly UsageBucket[];
  providers: readonly UsageProviderRow[];
  metric: UsageMetric;
  height: number;
}) {
  const lib = useRechartsLib();
  if (!lib) {
    return (
      <div className="h-full w-full" style={{ height }}>
        <ChartPlaceholder label="Preparing chart…" />
      </div>
    );
  }
  const { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } = lib as any;
  const multi = buildProviderSeriesData(buckets, providers, metric);
  const isCost = metric === "cost";

  // Graceful fallback when talking to an older server without `bucket.byProvider`.
  if (!multi.hasPerProvider) {
    const fallbackData = isCost ? toCostSeriesData(buckets) : toTokenSeriesData(buckets);
    return (
      <div className="w-full" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={fallbackData} margin={{ top: 10, right: 12, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={isCost ? "ncUsageCostFill" : "ncUsageInputFill"} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={isCost ? "var(--chart-warning)" : "var(--chart-primary)"} stopOpacity={0.28} />
                <stop offset="100%" stopColor={isCost ? "var(--chart-warning)" : "var(--chart-primary)"} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--border-hairline)" strokeDasharray="3 6" />
            <XAxis dataKey="label" tick={{ fill: "var(--muted-foreground)", fontSize: 10 }} tickLine={false} axisLine={{ stroke: "var(--border-hairline)" }} interval="preserveStartEnd" minTickGap={18} />
            <YAxis width={44} tick={{ fill: "var(--muted-foreground)", fontSize: 10 }} tickLine={false} axisLine={false} tickFormatter={isCost ? (v: unknown) => `$${Number(v).toFixed(2)}` : compactNum} />
            <Tooltip
              cursor={{ stroke: "var(--border-hairline)", strokeDasharray: "3 3" }}
              contentStyle={{ background: "var(--popover)", border: "1px solid var(--border-hairline)", borderRadius: 8, color: "var(--foreground)", fontSize: 12, boxShadow: "none" }}
              itemStyle={{ color: "var(--foreground)" }}
              labelStyle={{ color: "var(--muted-foreground)", fontSize: 11 }}
              formatter={(value: unknown, name: unknown) => [isCost ? formatCostTooltip(value as number | null) : formatTokens(value as number | null), String(name)]}
            />
            {isCost ? (
              <Area type="monotone" dataKey="cost" name="Cost" stroke="var(--chart-warning)" fill="url(#ncUsageCostFill)" strokeWidth={2} connectNulls={false} dot={renderActiveDot("var(--chart-warning)")} activeDot={{ r: 4.5, fill: "var(--chart-warning)", stroke: "var(--popover)", strokeWidth: 2 }} isAnimationActive={false} />
            ) : (
              <Area type="monotone" dataKey="input" name="Input" stroke="var(--chart-primary)" fill="url(#ncUsageInputFill)" strokeWidth={2} connectNulls={false} dot={renderActiveDot("var(--chart-primary)")} activeDot={{ r: 4.5, fill: "var(--chart-primary)", stroke: "var(--popover)", strokeWidth: 2 }} isAnimationActive={false} />
            )}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    );
  }

  return (
    <div className="w-full">
      <div className="w-full" style={{ height: Math.max(160, height - 24) }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={multi.data} margin={{ top: 10, right: 12, bottom: 0, left: 0 }}>
            <defs>
              {multi.series.map((s) => (
                <linearGradient key={s.gradientId} id={s.gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={s.color} stopOpacity={0.02} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid vertical={false} stroke="var(--border-hairline)" strokeDasharray="3 6" />
            <XAxis
              dataKey="label"
              tick={{ fill: "var(--muted-foreground)", fontSize: 10 }}
              tickLine={false}
              axisLine={{ stroke: "var(--border-hairline)" }}
              interval="preserveStartEnd"
              minTickGap={18}
            />
            <YAxis
              width={44}
              tick={{ fill: "var(--muted-foreground)", fontSize: 10 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={isCost ? (v: unknown) => `$${Number(v).toFixed(2)}` : compactNum}
            />
            <Tooltip
              cursor={{ stroke: "var(--border-hairline)", strokeDasharray: "3 3" }}
              contentStyle={{
                background: "var(--popover)",
                border: "1px solid var(--border-hairline)",
                borderRadius: 8,
                color: "var(--foreground)",
                fontSize: 12,
                boxShadow: "none",
              }}
              itemStyle={{ color: "var(--foreground)" }}
              labelStyle={{ color: "var(--muted-foreground)", fontSize: 11 }}
              formatter={(value: unknown, name: unknown) => [
                isCost ? formatCostTooltip(value as number | null) : formatTokens(value as number | null),
                String(name),
              ]}
            />
            {multi.series.map((s) => (
              <Area
                key={s.profileId}
                type="monotone"
                dataKey={s.profileId}
                name={s.label}
                stroke={s.color}
                fill={`url(#${s.gradientId})`}
                strokeWidth={2}
                connectNulls={false}
                dot={renderActiveDot(s.color)}
                activeDot={{ r: 4.5, fill: s.color, stroke: "var(--popover)", strokeWidth: 2 }}
                isAnimationActive={false}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <SeriesLegend series={multi.series} />
    </div>
  );
}

/** Token Usage AreaChart: one smooth filled curve per used provider. */
export function UsageTrendChart({
  buckets,
  providers = [],
  height = 220,
}: {
  buckets: readonly UsageBucket[];
  providers?: readonly UsageProviderRow[];
  height?: number;
}) {
  return <MultiProviderAreaChart buckets={buckets} providers={providers} metric="tokens" height={height} />;
}

/** Cost Trend AreaChart: one smooth filled curve per used provider (reported USD only). */
export function UsageCostChart({
  buckets,
  providers = [],
  height = 220,
}: {
  buckets: readonly UsageBucket[];
  providers?: readonly UsageProviderRow[];
  height?: number;
}) {
  return <MultiProviderAreaChart buckets={buckets} providers={providers} metric="cost" height={height} />;
}
