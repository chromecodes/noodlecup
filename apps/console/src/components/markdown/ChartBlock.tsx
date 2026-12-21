import { useEffect, useMemo, useState } from "react";
import { CopyButton } from "../CopyButton.js";
import { RichCodeBlock } from "./RichCodeBlock.js";
import { chartToCsv, parseChartSpec, type ChartSpec } from "./chartSchema.js";
import { cn } from "../../lib/cn.js";

export interface ChartBlockProps {
  code: string;
  defer?: boolean;
}

type Tab = "chart" | "data" | "source";

/** Lazy Recharts renderer: dynamic `import("recharts")` in its own Vite chunk. */
export function ChartBlock({ code, defer = false }: ChartBlockProps) {
  const [tab, setTab] = useState<Tab>("chart");
  const [lib, setLib] = useState<Record<string, unknown> | null>(null);
  const spec: ChartSpec | null = useMemo(() => parseChartSpec(code), [code]);

  useEffect(() => {
    if (defer || !spec) return;
    let cancelled = false;
    void import("recharts").then((mod) => { if (!cancelled) setLib(mod as unknown as Record<string, unknown>); }).catch(() => {});
    return () => { cancelled = true; };
  }, [defer, spec]);

  if (defer) {
    return (
      <div className="my-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3.5 py-3">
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
    if (!lib) return <div className="px-3 py-6 text-xs text-[var(--muted-foreground)]"><span className="nc-shimmer-text">Preparing chart…</span></div>;
    const R = lib as any;
    const { ResponsiveContainer, BarChart, LineChart, AreaChart, PieChart, Bar, Line, Area, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend } = R;
    const colors = ["var(--primary)", "var(--success)", "var(--warning)", "var(--file-accent)", "var(--muted-foreground)"];
    const common = { data: spec.data, children: undefined };
    void common;
    let plot: React.ReactNode = null;
    if (spec.type === "pie") {
      const dataKey = spec.series[0]!.key;
      plot = (
        <PieChart>
          <Tooltip />
          <Pie data={spec.data} dataKey={dataKey} nameKey={xKey} outerRadius={90} label>
            {spec.data.map((_d: unknown, i: number) => <Cell key={i} fill={colors[i % colors.length]} />)}
          </Pie>
          <Legend />
        </PieChart>
      );
    } else {
      const ChartComp = spec.type === "bar" ? BarChart : spec.type === "line" ? LineChart : AreaChart;
      const SeriesComp = spec.type === "bar" ? Bar : spec.type === "line" ? Line : Area;
      plot = (
        <ChartComp data={spec.data} margin={{ top: 8, right: 12, bottom: 8, left: 0 }}>
          <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" />
          <XAxis dataKey={xKey} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
          <YAxis tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
          <Tooltip />
          <Legend />
          {spec.series.map((s, i) => (
            <SeriesComp key={s.key} dataKey={s.key} name={s.label ?? s.key} stroke={colors[i % colors.length]} fill={colors[i % colors.length]} />
          ))}
        </ChartComp>
      );
    }
    return (
      <div className="h-64 w-full px-2 py-2">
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
}
