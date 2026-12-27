import { memo, useEffect, useMemo, useState } from "react";
import { CopyButton } from "../CopyButton.js";
import { RichCodeBlock } from "./RichCodeBlock.js";
import { chartToCsv, parseChartSpec, type ChartSpec } from "./chartSchema.js";
import { cn } from "../../lib/cn.js";

export interface ChartBlockProps {
  code: string;
  defer?: boolean;
}

type Tab = "chart" | "data" | "source";

const compactNum = (v: unknown): string => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return String(v ?? "");
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
};

const truncLabel = (v: unknown): string => {
  const s = String(v ?? "");
  return s.length > 18 ? `${s.slice(0, 17)}…` : s;
};

/** Lazy Recharts renderer: dynamic `import("recharts")` in its own Vite chunk. Memoized against streaming re-renders. */
export const ChartBlock = memo(function ChartBlock({ code, defer = false }: ChartBlockProps) {
  const [tab, setTab] = useState<Tab>("chart");
  const [lib, setLib] = useState<Record<string, unknown> | null>(null);
  const spec: ChartSpec | null = useMemo(() => parseChartSpec(code), [code]);

  useEffect(() => {
    if (defer || !spec) return;
    let cancelled = false;
    void import("recharts").then((mod) => { if (!cancelled) setLib(mod as unknown as Record<string, unknown>); }).catch(() => {});
    return () => { cancelled = true; };
  }, [defer, spec]);

  // Compact, data-driven height: short data stays compact instead of a
  // long stretched trail; taller sets get room but never excessive space.
  const plotHeight = useMemo(() => {
    if (!spec) return 220;
    if (spec.type === "pie") return 248;
    return Math.min(300, Math.max(176, 128 + spec.data.length * 26));
  }, [spec]);

  if (defer) {
    return (
      <div className="my-2 flex items-center rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3.5" style={{ height: plotHeight + 36 }}>
        <span className="nc-shimmer-text">Preparing chart…</span>
      </div>
    );
  }
  if (!spec) {
    return (
      <div>
        <div className="mb-1 text-xs text-[var(--muted-foreground)]">Invalid chart spec</div>
        <RichCodeBlock code={code} lang="chart" />
      </div>
    );
  }

  const csv = chartToCsv(spec);
  const xKey = spec.xKey ?? "name";

  const renderChart = () => {
    if (!lib) return <div className="flex h-full items-center px-3 text-xs"><span className="nc-shimmer-text">Preparing chart…</span></div>;
    const R = lib as any;
    const { ResponsiveContainer, BarChart, LineChart, AreaChart, PieChart, Bar, Line, Area, Pie, Cell, LabelList, XAxis, YAxis, CartesianGrid, Tooltip, Legend } = R;
    const colors = ["var(--chart-primary)", "var(--chart-success)", "var(--chart-warning)", "var(--chart-file-accent)", "var(--chart-muted)"];
    const tickStyle = { fill: "var(--muted-foreground)", fontSize: 11 };
    const tooltipProps = {
      cursor: spec.type === "bar" ? { fill: "var(--state-hover)" } : { stroke: "var(--border-hairline)", strokeDasharray: "3 3" },
      contentStyle: {
        background: "var(--popover)",
        border: "1px solid var(--border-hairline)",
        borderRadius: 8,
        color: "var(--foreground)",
        fontSize: 12,
        boxShadow: "none",
      },
      itemStyle: { color: "var(--foreground)" },
      labelStyle: { color: "var(--muted-foreground)", fontSize: 11 },
    };
    const legendProps = {
      wrapperStyle: { fontSize: 11, color: "var(--muted-foreground)" } as const,
      iconType: "circle" as const,
      iconSize: 8,
    };
    const anim = { isAnimationActive: true, animationDuration: 650, animationEasing: "ease-out" as const };

    let plot: React.ReactNode = null;
    if (spec.type === "pie") {
      const dataKey = spec.series[0]!.key;
      plot = (
        <PieChart>
          <Tooltip {...tooltipProps} cursor={undefined} />
          <Pie
            data={spec.data}
            dataKey={dataKey}
            nameKey={xKey}
            innerRadius="46%"
            outerRadius="80%"
            paddingAngle={2}
            cornerRadius={4}
            stroke="var(--canvas)"
            strokeWidth={2}
            {...anim}
          >
            {spec.data.map((_d: unknown, i: number) => <Cell key={i} fill={colors[i % colors.length]} />)}
          </Pie>
          <Legend {...legendProps} />
        </PieChart>
      );
    } else {
      const ChartComp = spec.type === "bar" ? BarChart : spec.type === "line" ? LineChart : AreaChart;
      const SeriesComp = spec.type === "bar" ? Bar : spec.type === "line" ? Line : Area;
      const showValues = spec.type === "bar" && spec.data.length <= 10 && spec.series.length === 1;
      plot = (
        <ChartComp data={spec.data} margin={{ top: showValues ? 18 : 10, right: 14, bottom: 2, left: 2 }} barCategoryGap="28%">
          <CartesianGrid vertical={false} stroke="var(--border-hairline)" strokeDasharray="3 6" />
          <XAxis
            dataKey={xKey}
            tick={tickStyle}
            tickLine={false}
            axisLine={{ stroke: "var(--border-hairline)" }}
            interval="preserveStartEnd"
            tickFormatter={truncLabel}
          />
          <YAxis
            width={42}
            tick={tickStyle}
            tickLine={false}
            axisLine={false}
            tickFormatter={compactNum}
          />
          <Tooltip {...tooltipProps} />
          <Legend {...legendProps} />
          {spec.series.map((s, i) => {
            const color = colors[i % colors.length];
            const common = {
              dataKey: s.key,
              name: s.label ?? s.key,
              stroke: color,
              fill: color,
              ...anim,
            };
            if (spec.type === "bar") {
              return (
                <SeriesComp key={s.key} {...common} radius={[5, 5, 0, 0]} maxBarSize={44}>
                  {showValues ? (
                    <LabelList dataKey={s.key} position="top" formatter={compactNum} fill="var(--muted-foreground)" fontSize={11} />
                  ) : null}
                </SeriesComp>
              );
            }
            if (spec.type === "line") {
              return <SeriesComp key={s.key} {...common} type="monotone" strokeWidth={2.25} dot={{ r: 3, strokeWidth: 0 }} activeDot={{ r: 5 }} fill="none" />;
            }
            return <SeriesComp key={s.key} {...common} type="monotone" strokeWidth={2.25} fillOpacity={0.16} dot={false} activeDot={{ r: 4 }} />;
          })}
        </ChartComp>
      );
    }
    return (
      <div className="w-full px-1 pt-1" style={{ height: plotHeight }}>
        <ResponsiveContainer width="100%" height="100%">{plot}</ResponsiveContainer>
      </div>
    );
  };

  return (
    <div className="group/chart relative my-2 overflow-hidden rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)]">
      <div className="flex items-center gap-2 border-b border-[var(--border-hairline)] px-2.5 py-1 text-[11px] text-[var(--muted-foreground)]">
        <span className="font-medium text-[var(--foreground)]">{spec.title ?? "Chart"}</span>
        <div className="flex overflow-hidden rounded-md border border-[var(--border-hairline)]">
          {(["chart", "data", "source"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              className={cn("cursor-pointer px-2 py-0.5 capitalize transition hover:bg-[var(--state-hover)]", tab === t && "bg-[var(--state-active)] text-[var(--foreground)]")}
              onClick={() => setTab(t)}
            >
              {t}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <CopyButton text={csv} label="Copy CSV" showLabel />
        <CopyButton text={code} label="Copy JSON" />
      </div>
      {tab === "chart" ? renderChart() : tab === "source" ? (
        <RichCodeBlock code={code} lang="json" className="my-0 rounded-none border-none" />
      ) : (
        <div className="overflow-x-auto px-3 py-2.5">
          <table className="border-collapse text-xs">
            <thead>
              <tr>{[xKey, ...spec.series.map((s) => s.label ?? s.key)].map((h) => <th key={h} className="border border-[var(--border-hairline)] bg-[var(--card)] px-2 py-1 text-left">{h}</th>)}</tr>
            </thead>
            <tbody>
              {spec.data.map((row, i) => (
                <tr key={i}>{[xKey, ...spec.series.map((s) => s.key)].map((k) => <td key={k} className="border border-[var(--border-hairline)] px-2 py-1">{String(row[k] ?? "")}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
});
