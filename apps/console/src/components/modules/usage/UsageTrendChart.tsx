import type { UsageBucket } from "@noodlecup/domain";
import { formatTokens } from "../../../lib/format.js";
import { formatCostTooltip, toCostSeriesData, toTokenSeriesData } from "../../../lib/usageAnalytics.js";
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
 * Custom Recharts dot renderer that draws a crisp circle only for active
 * non-zero data points (keeping zero baselines clean while making isolated or
 * sparse activity unmistakably visible).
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

/**
 * Token Usage Trend (Tokens tab): smooth filled AreaChart for Input vs Output
 * tokens over the selected timeline.
 * - Buckets with `eventCount === 0` plot at `0` so even a single active day or
 *   hour draws a crisp visible area peak instead of disappearing.
 * - Buckets with `eventCount > 0` and unreported (`null`) tokens stay `null`
 *   (honest gap, never fabricated as zero).
 * All colors use OKLCH CSS tokens (zero hardcoded hex).
 */
export function UsageTrendChart({ buckets, height = 220 }: { buckets: readonly UsageBucket[]; height?: number }) {
  const lib = useRechartsLib();
  if (!lib) {
    return (
      <div className="h-full w-full" style={{ height }}>
        <ChartPlaceholder label="Preparing chart…" />
      </div>
    );
  }
  const { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } = lib as any;
  const data = toTokenSeriesData(buckets);

  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 12, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="ncUsageInputFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.28} />
              <stop offset="100%" stopColor="var(--primary)" stopOpacity={0.02} />
            </linearGradient>
            <linearGradient id="ncUsageOutputFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--success)" stopOpacity={0.24} />
              <stop offset="100%" stopColor="var(--success)" stopOpacity={0.02} />
            </linearGradient>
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
            tickFormatter={compactNum}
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
            formatter={(value: unknown, name: unknown) => [formatTokens(value as number | null), String(name)]}
          />
          <Area
            type="monotone"
            dataKey="input"
            name="Input"
            stroke="var(--primary)"
            fill="url(#ncUsageInputFill)"
            strokeWidth={2}
            connectNulls={false}
            dot={renderActiveDot("var(--primary)")}
            activeDot={{ r: 4.5, fill: "var(--primary)", stroke: "var(--popover)", strokeWidth: 2 }}
            isAnimationActive={false}
          />
          <Area
            type="monotone"
            dataKey="output"
            name="Output"
            stroke="var(--success)"
            fill="url(#ncUsageOutputFill)"
            strokeWidth={2}
            connectNulls={false}
            dot={renderActiveDot("var(--success)")}
            activeDot={{ r: 4.5, fill: "var(--success)", stroke: "var(--popover)", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Cost Trend (Cost tab): smooth filled AreaChart of reported USD per bucket.
 * Empty buckets (`eventCount === 0`) plot at `0`; active buckets whose harness
 * never reported cost stay `null` (honest gap, never fabricated as $0).
 */
export function UsageCostChart({ buckets, height = 220 }: { buckets: readonly UsageBucket[]; height?: number }) {
  const lib = useRechartsLib();
  if (!lib) {
    return (
      <div className="h-full w-full" style={{ height }}>
        <ChartPlaceholder label="Preparing chart…" />
      </div>
    );
  }
  const { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } = lib as any;
  const data = toCostSeriesData(buckets);

  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 12, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="ncUsageCostFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--warning)" stopOpacity={0.26} />
              <stop offset="100%" stopColor="var(--warning)" stopOpacity={0.02} />
            </linearGradient>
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
            tickFormatter={(v: unknown) => `$${Number(v).toFixed(2)}`}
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
            formatter={(value: unknown) => [formatCostTooltip(value as number | null), "Cost"]}
          />
          <Area
            type="monotone"
            dataKey="cost"
            name="Cost"
            stroke="var(--warning)"
            fill="url(#ncUsageCostFill)"
            strokeWidth={2}
            connectNulls={false}
            dot={renderActiveDot("var(--warning)")}
            activeDot={{ r: 4.5, fill: "var(--warning)", stroke: "var(--popover)", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
