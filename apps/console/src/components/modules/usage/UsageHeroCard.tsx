import type { UsageOverallTotals, UsageProviderRow } from "@noodlecup/domain";
import { formatCostUsd, formatTokens } from "../../../lib/format.js";
import { cn } from "../../../lib/cn.js";
import { sharePercent, topProviders, type UsageMetric } from "../../../lib/usageAnalytics.js";
import { ProviderIcon } from "../../ProviderIcon.js";

/**
 * Wireframe Row 1 LEFT (~36%): giant honest hero numeral (total tokens or
 * reported cost) + the T3-Code-style "Top 3 providers" list with compact
 * proportional share bars. Rankings and shares come only from real persisted
 * data; unreported providers render "— / not reported" and never get a bar.
 */
export function UsageHeroCard({
  metric,
  overall,
  providerRows,
  totalForShare,
}: {
  metric: UsageMetric;
  overall: UsageOverallTotals;
  providerRows: readonly UsageProviderRow[];
  /** Denominator for provider share bars (overall or filtered total). */
  totalForShare: number | null;
}) {
  const isCost = metric === "cost";
  const heroValue = isCost ? formatCostUsd(overall.costUsd) : formatTokens(overall.totalTokens);
  const { top, remaining } = topProviders(providerRows, 3, metric);

  return (
    <div className="flex h-full flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-4">
      <div className="text-[11px] font-medium text-[var(--subtle-foreground)]">
        {isCost ? "Total reported cost" : "Total tokens"}
      </div>
      <div
        className="mt-1 font-mono text-3xl font-semibold tabular-nums tracking-tight text-[var(--foreground)]"
        aria-label={isCost ? "Total reported cost" : "Total tokens"}
      >
        {heroValue}
      </div>
      <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
        {overall.eventCount} turn{overall.eventCount === 1 ? "" : "s"} across {overall.threadCount} thread
        {overall.threadCount === 1 ? "" : "s"}
        {isCost ? " · harness-reported USD only" : " · harness-reported input + output"}
      </div>

      <div className="my-3 border-t border-[var(--border-hairline)]" />

      <div className="mb-2 text-[11px] font-medium text-[var(--subtle-foreground)]">Top providers</div>
      {top.length === 0 ? (
        <div className="text-[11px] text-[var(--muted-foreground)]">No provider usage in this window.</div>
      ) : (
        <ul className="flex flex-col gap-2">
          {top.map((row, index) => {
            const value = isCost ? row.costUsd : row.totalTokens;
            const share = sharePercent(value, totalForShare ?? 0);
            return (
              <li key={row.profileId} className="flex items-center gap-2" title={`${row.profileName} — ${row.eventCount} event${row.eventCount === 1 ? "" : "s"} across ${row.threadCount} thread${row.threadCount === 1 ? "" : "s"}`}>
                <span className="w-3 shrink-0 text-right font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)]">
                  {index + 1}.
                </span>
                <ProviderIcon harnessId={row.harnessId} className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--foreground)]" title={row.profileName}>
                  {row.profileName}
                </span>
                <span
                  className="h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-[var(--surface-recessed)] sm:w-20"
                  role="img"
                  aria-label={share !== null ? `${Math.round(share)}% share` : "Share not computable"}
                >
                  <span
                    className="block h-full rounded-full"
                    style={{
                      width: `${share !== null ? Math.min(100, Math.max(0, share)) : 0}%`,
                      background: isCost ? "var(--chart-warning)" : "var(--chart-primary)",
                    }}
                  />
                </span>
                <span className="w-14 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--foreground)]">
                  {isCost ? formatCostUsd(row.costUsd) : formatTokens(row.totalTokens)}
                </span>
                <span
                  className={cn(
                    "w-10 shrink-0 text-right font-mono text-[10px] tabular-nums",
                    share === null ? "text-[var(--subtle-foreground)]" : "text-[var(--muted-foreground)]",
                  )}
                  title={share === null ? "not reported" : `${share.toFixed(1)}% of reported ${isCost ? "cost" : "tokens"}`}
                >
                  {share === null ? "—" : `${share.toFixed(share >= 10 ? 0 : 1)}%`}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {remaining > 0 ? (
        <div className="mt-2 text-[10px] text-[var(--subtle-foreground)]">
          +{remaining} more provider{remaining === 1 ? "" : "s"} in breakdown
        </div>
      ) : null}
      {top.some((row) => (isCost ? row.costUsd : row.totalTokens) === null) ? (
        <div className="mt-1 text-[10px] text-[var(--subtle-foreground)]">
          “—” means the harness did not report that value — never a guessed zero.
        </div>
      ) : null}
    </div>
  );
}