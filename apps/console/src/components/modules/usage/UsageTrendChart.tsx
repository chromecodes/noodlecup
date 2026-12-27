import type { UsageBucket } from "@noodlecup/domain";
import { formatCostUsd, formatTokens } from "../../../lib/format.js";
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
 * Token Usage Trend (Tokens tab): stacked Input vs Output areas over the
 * selected timeline. Real buckets only — a bucket whose field was never
 * reported renders as an honest gap, never a fabricated zero-height value.
 * All colors are CSS tokens (zero hardcoded hex).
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
  const data = buckets.map((b) => ({ label: b.label, input: b.inputTokens, output: b.outputTokens }));

  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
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
            fill="var(--primary)"
            fillOpacity={0.18}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 3.5 }}
            isAnimationActive={false}
          />
          <Area
            type="monotone"
            dataKey="output"
            name="Output"
            stroke="var(--success)"
            fill="var(--success)"
            fillOpacity={0.16}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 3.5 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Cost Trend (Cost tab): reported USD per bucket. Buckets whose harness never
 * reported cost render as honest gaps (`null`), never as $0.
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
  const { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } = lib as any;
  const data = buckets.map((b) => ({ label: b.label, cost: b.costUsd }));

  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barCategoryGap="26%">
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
            cursor={{ fill: "var(--state-hover)" }}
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
            formatter={(value: unknown) => [formatCostUsd(value as number | null), "Cost"]}
          />
          <Bar dataKey="cost" name="Cost" fill="var(--warning)" radius={[4, 4, 0, 0]} maxBarSize={38} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}