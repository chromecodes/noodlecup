import type { UsageProviderRow } from "@noodlecup/domain";
import { formatCostUsd, formatTokens } from "../../../lib/format.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { sharePercent, type UsageMetric } from "../../../lib/usageAnalytics.js";
import { useRechartsLib } from "./useRechartsLib.js";

function metricValue(row: UsageProviderRow, metric: UsageMetric): number | null {
  return metric === "cost" ? row.costUsd : row.totalTokens;
}

function metricLabel(metric: UsageMetric): string {
  return metric === "cost" ? "cost" : "tokens";
}

/**
 * Provider-Based Metrics (Tokens + Cost tabs): one card per provider account
 * with honest input/output/total (or cost) figures and a share bar, plus a
 * horizontal share graph. Shares are zero-division safe; providers that never
 * reported the metric simply do not appear on the share axis.
 */
export function UsageProviderMetrics({
  rows,
  metric,
  totalForShare,
}: {
  rows: readonly UsageProviderRow[];
  metric: UsageMetric;
  /** Overall total for the metric (denominator of share bars). */
  totalForShare: number | null;
}) {
  const lib = useRechartsLib();
  const shareRows = rows
    .map((row) => ({ row, value: metricValue(row, metric) }))
    .filter((entry) => entry.value !== null && (entry.value as number) > 0)
    .sort((a, b) => (b.value as number) - (a.value as number));

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="grid gap-2 sm:grid-cols-2">
        {rows.map((row) => {
          const value = metricValue(row, metric);
          const share = sharePercent(value, totalForShare ?? 0);
          return (
            <div
              key={row.profileId}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3"
              title={`${row.profileName} — ${row.eventCount} usage event${row.eventCount === 1 ? "" : "s"} across ${row.threadCount} thread${row.threadCount === 1 ? "" : "s"}`}
            >
              <div className="flex items-center gap-2">
                <ProviderIcon harnessId={row.harnessId} className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--foreground)]" title={row.profileName}>
                  {row.profileName}
                </span>
                {share !== null ? (
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
                    {share.toFixed(share >= 10 ? 0 : 1)}%
                  </span>
                ) : null}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[var(--subtle-foreground)]">
                {[row.accountLabel, row.planLabel].filter(Boolean).join(" · ") || row.harnessId}
              </div>
              {metric === "cost" ? (
                <div className="mt-2 font-mono text-sm font-medium tabular-nums text-[var(--foreground)]">
                  {formatCostUsd(row.costUsd)}
                  <span className="ml-1.5 text-[11px] font-normal text-[var(--subtle-foreground)]">
                    {row.costUsd === null ? "not reported" : "reported cost"}
                  </span>
                </div>
              ) : (
                <div className="mt-2 grid grid-cols-3 gap-1 text-center">
                  <div>
                    <div className="font-mono text-xs font-medium tabular-nums text-[var(--foreground)]">{formatTokens(row.inputTokens)}</div>
                    <div className="text-[10px] text-[var(--subtle-foreground)]">input</div>
                  </div>
                  <div>
                    <div className="font-mono text-xs font-medium tabular-nums text-[var(--foreground)]">{formatTokens(row.outputTokens)}</div>
                    <div className="text-[10px] text-[var(--subtle-foreground)]">output</div>
                  </div>
                  <div>
                    <div className="font-mono text-xs font-medium tabular-nums text-[var(--foreground)]">{formatTokens(row.totalTokens)}</div>
                    <div className="text-[10px] text-[var(--subtle-foreground)]">total</div>
                  </div>
                </div>
              )}
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--surface-recessed)]" role="img" aria-label={share !== null ? `${Math.round(share)}% share of ${metricLabel(metric)}` : "Share not computable"}>
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${share !== null ? Math.min(100, Math.max(0, share)) : 0}%`,
                    background: metric === "cost" ? "var(--warning)" : "var(--primary)",
                  }}
                />
              </div>
            </div>
          );
        })}
        {rows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-6 text-center text-xs text-[var(--muted-foreground)] sm:col-span-2">
            No provider usage in this window.
          </div>
        ) : null}
      </div>

      {/* Share graph */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3">
        <div className="mb-1 text-[11px] font-medium text-[var(--subtle-foreground)]">
          {metric === "cost" ? "Cost by provider" : "Token share by provider"}
        </div>
        {shareRows.length === 0 || !lib ? (
          <div className="flex h-40 items-center justify-center text-center text-[11px] text-[var(--muted-foreground)]">
            {shareRows.length === 0
              ? `No provider reported ${metricLabel(metric)} in this window.`
              : <span className="nc-shimmer-text">Preparing chart…</span>}
          </div>
        ) : (
          (() => {
            const R = lib as any;
            const { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } = R;
            const data = shareRows.map(({ row, value }) => ({
              name: row.profileName,
              value: metric === "cost" ? Number((value as number).toFixed(4)) : (value as number),
            }));
            const height = Math.max(120, data.length * 40 + 30);
            return (
              <div style={{ height }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 4 }} barCategoryGap="30%">
                    <CartesianGrid horizontal={false} stroke="var(--border-hairline)" strokeDasharray="3 6" />
                    <XAxis
                      type="number"
                      tick={{ fill: "var(--muted-foreground)", fontSize: 10 }}
                      tickLine={false}
                      axisLine={{ stroke: "var(--border-hairline)" }}
                      tickFormatter={(v: unknown) => (metric === "cost" ? `$${Number(v).toFixed(2)}` : new Intl.NumberFormat("en", { notation: "compact" }).format(Number(v)))}
                    />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={92}
                      tick={{ fill: "var(--muted-foreground)", fontSize: 10 }}
                      tickLine={false}
                      axisLine={false}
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
                      formatter={(value: unknown, _name: unknown, item: any) => [
                        metric === "cost" ? formatCostUsd(value as number) : `${formatTokens(value as number)} tokens`,
                        String(item?.payload?.name ?? ""),
                      ]}
                    />
                    <Bar
                      dataKey="value"
                      fill={metric === "cost" ? "var(--warning)" : "var(--primary)"}
                      radius={[0, 4, 4, 0]}
                      maxBarSize={22}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            );
          })()
        )}
      </div>
    </div>
  );
}