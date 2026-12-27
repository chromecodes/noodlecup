import { useMemo, useRef, useState } from "react";
import type { UsageHeatmap as UsageHeatmapData, UsageHeatmapCell } from "@noodlecup/domain";
import { formatCostUsd, formatTokens } from "../../../lib/format.js";
import { cn } from "../../../lib/cn.js";
import { heatmapIntensityTier, heatmapMaxValue, heatmapMetricPick, type UsageMetric } from "../../../lib/usageAnalytics.js";

/** Five intensity steps over `var(--chart-primary)` (theme-isolated, blueprint §Addendum A2) — zero hardcoded hex. */
const TIER_MIX = ["", "16%", "34%", "58%", "86%"];

interface HoverState {
  cell: UsageHeatmapCell;
  rowLabel: string;
  weekday: string;
  x: number;
  y: number;
}

/**
 * Real day×hour activity heatmap (Tokens + Cost tabs). Intensity comes only
 * from persisted events: zero cells use `var(--surface-recessed)`, ascending
 * tiers use `color-mix` steps of the theme-isolated `var(--chart-primary)`. Hover reveals the exact
 * date/hour, turns, tokens, and cost — nothing is interpolated or guessed.
 */
export function UsageHeatmap({
  heatmap,
  metric,
  hourInterval = 2,
}: {
  heatmap: UsageHeatmapData;
  metric: UsageMetric;
  hourInterval?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverState | null>(null);

  const pick = heatmapMetricPick(metric);
  const max = useMemo(() => heatmapMaxValue(heatmap.cells, pick), [heatmap.cells, pick]);
  const cellByPosition = useMemo(() => {
    const map = new Map<string, UsageHeatmapCell>();
    for (const cell of heatmap.cells) map.set(`${cell.dayIndex}:${cell.hour}`, cell);
    return map;
  }, [heatmap.cells]);

  const metricLabel = metric === "cost" ? "cost" : "tokens";
  const unreportable = heatmap.rows.length > 0 && max === 0;

  const showTip = (cell: UsageHeatmapCell, rowLabel: string, weekday: string, el: HTMLElement) => {
    const container = containerRef.current;
    if (!container) return;
    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    setHover({
      cell,
      rowLabel,
      weekday,
      x: eRect.left - cRect.left + eRect.width / 2,
      y: eRect.top - cRect.top,
    });
  };

  return (
    <div ref={containerRef} className="relative">
      {unreportable ? (
        <div className="mb-2 rounded-md border border-dashed border-[var(--border)] px-2.5 py-1.5 text-[11px] text-[var(--muted-foreground)]">
          No {metricLabel} reported by harnesses in this window — activity exists but {metricLabel} totals stay blank.
        </div>
      ) : null}
      <div className={cn("overflow-x-auto pb-1", heatmap.rows.length > 10 && "max-h-[240px] overflow-y-auto pr-1")}>
        <div className="min-w-[560px]">
          {/* Hour header */}
          <div
            className="mb-1 grid items-center gap-[3px] text-[9px] text-[var(--subtle-foreground)]"
            style={{ gridTemplateColumns: `52px repeat(24, minmax(0, 1fr))` }}
          >
            <div />
            {Array.from({ length: 24 }, (_, hour) => (
              <div key={hour} className="text-center font-mono tabular-nums">
                {hour % hourInterval === 0 ? hour : ""}
              </div>
            ))}
          </div>
          {/* Rows */}
          <div className="flex flex-col gap-[3px]">
            {heatmap.rows.map((row) => (
              <div
                key={row.dateKey}
                className="grid items-center gap-[3px]"
                style={{ gridTemplateColumns: `52px repeat(24, minmax(0, 1fr))` }}
              >
                <div
                  className="truncate pr-1 text-right font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)]"
                  title={`${row.weekday} ${row.label}`}
                >
                  {row.label}
                </div>
                {Array.from({ length: 24 }, (_, hour) => {
                  const cell = cellByPosition.get(`${row.dayIndex}:${hour}`);
                  const value = cell ? pick(cell) : null;
                  const tier = heatmapIntensityTier(value, max);
                  const background = tier === 0 ? "var(--surface-recessed)" : `color-mix(in oklch, var(--chart-primary) ${TIER_MIX[tier]}, transparent)`;
                  const ariaLabel = cell
                    ? `${row.weekday} ${row.label} ${String(hour).padStart(2, "0")}:00 — ${cell.eventCount} turn${cell.eventCount === 1 ? "" : "s"}, ${formatTokens(cell.totalTokens)} tokens`
                    : `${row.weekday} ${row.label} ${String(hour).padStart(2, "0")}:00 — no activity`;
                  return (
                    <div
                      key={hour}
                      role="img"
                      aria-label={ariaLabel}
                      className={cn(
                        "cursor-default rounded-[3px] transition-transform hover:scale-110",
                        heatmap.rows.length > 14 ? "h-2.5" : "h-3.5",
                      )}
                      style={{ background }}
                      onMouseEnter={(e) => {
                        if (cell) showTip(cell, row.label, row.weekday, e.currentTarget);
                        else setHover(null);
                      }}
                      onMouseLeave={() => setHover(null)}
                    />
                  );
                })}
              </div>
            ))}
          </div>
          {heatmap.rows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border)] px-3 py-4 text-center text-[11px] text-[var(--muted-foreground)]">
              No activity to map in this window.
            </div>
          ) : null}
        </div>
      </div>
      {/* Intensity legend (zero hardcoded hex) */}
      {heatmap.rows.length > 0 ? (
        <div className="mt-2 flex items-center justify-end gap-1.5 text-[10px] text-[var(--subtle-foreground)]">
          <span>Less</span>
          {[0, 1, 2, 3, 4].map((tier) => (
            <span
              key={tier}
              aria-hidden
              className="inline-block h-2.5 w-2.5 rounded-[2px]"
              style={{
                background:
                  tier === 0
                    ? "var(--surface-recessed)"
                    : `color-mix(in oklch, var(--chart-primary) ${TIER_MIX[tier]}, transparent)`,
              }}
            />
          ))}
          <span>More</span>
        </div>
      ) : null}
      {/* Hover tooltip: exact date/hour, turns, tokens, cost */}
      {hover ? (
        <div
          className={cn(
            "pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-full rounded-lg border border-[var(--border-hairline)] bg-[var(--popover)] px-2.5 py-1.5 text-[11px] shadow-sm",
          )}
          style={{ left: hover.x, top: Math.max(hover.y - 6, 0) }}
        >
          <div className="font-medium text-[var(--foreground)]">
            {hover.weekday} {hover.rowLabel} · {String(hover.cell.hour).padStart(2, "0")}:00
          </div>
          <div className="mt-0.5 text-[var(--muted-foreground)]">
            {hover.cell.eventCount} turn{hover.cell.eventCount === 1 ? "" : "s"} ·{" "}
            <span className="font-mono tabular-nums">{formatTokens(hover.cell.totalTokens)}</span> tokens ·{" "}
            <span className="font-mono tabular-nums">{formatCostUsd(hover.cell.costUsd)}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}