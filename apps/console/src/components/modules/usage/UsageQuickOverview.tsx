import type { QuickOverviewStat } from "../../../lib/usageAnalytics.js";

/**
 * Wireframe Row 2 LEFT (~36%): compact 2-column high-signal stat grid.
 * Stats arrive pre-formatted and honest from `computeQuickOverviewStats` —
 * this component never computes or invents a number itself.
 */
export function UsageQuickOverview({
  stats,
  note,
}: {
  stats: readonly QuickOverviewStat[];
  /** Optional trailing note (e.g. the provider-filter scope caveat). */
  note?: string;
}) {
  return (
    <div className="flex h-full flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-4">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium text-[var(--subtle-foreground)]">Quick overview</span>
        {note ? <span className="truncate text-[10px] text-[var(--subtle-foreground)]">{note}</span> : null}
      </div>
      <div className="mt-3 grid flex-1 grid-cols-2 content-start gap-x-3 gap-y-3">
        {stats.map((stat) => (
          <div key={stat.label} title={stat.hint} className="min-w-0">
            <div className="truncate text-[10px] text-[var(--subtle-foreground)]">{stat.label}</div>
            <div className="mt-0.5 truncate font-mono text-sm font-medium tabular-nums text-[var(--foreground)]">
              {stat.value}
            </div>
          </div>
        ))}
        {stats.length === 0 ? (
          <div className="col-span-2 text-[11px] text-[var(--muted-foreground)]">No stats in this window.</div>
        ) : null}
      </div>
    </div>
  );
}