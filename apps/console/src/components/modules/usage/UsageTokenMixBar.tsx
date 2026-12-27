import type { MixSegment } from "../../../lib/usageAnalytics.js";
import { cn } from "../../../lib/cn.js";

/**
 * Wireframe Row 3: full-width sleek segmented strip bar + compact legend.
 * Tokens mode shows the real Thinking / Input / Cache read / Output mix;
 * cost mode shows the honest provider cost share (harnesses never report
 * per-token-category USD — nothing here is fabricated). `null` segments stay
 * "— / not reported" and are excluded from the bar. All colors are CSS token
 * strings supplied by the caller (zero hardcoded hex).
 */
export function UsageTokenMixBar({
  title,
  note,
  segments,
  emptyNote,
  className,
}: {
  title: string;
  note?: string;
  segments: readonly MixSegment[];
  /** Honest empty-state line when nothing in the mix was reported. */
  emptyNote: string;
  className?: string;
}) {
  const drawable = segments.filter((s) => s.share !== null && s.share > 0);
  const ariaSummary = segments
    .map((s) => `${s.label}: ${s.valueLabel}${s.share !== null ? ` (${s.share.toFixed(1)}%)` : " (not reported)"}`)
    .join(", ");

  return (
    <div className={cn("rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-4", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-medium text-[var(--foreground)]">{title}</span>
        {note ? <span className="truncate text-[10px] text-[var(--subtle-foreground)]">{note}</span> : null}
      </div>

      {drawable.length === 0 ? (
        <div className="mt-3 rounded-lg border border-dashed border-[var(--border)] px-3 py-3 text-center text-[11px] text-[var(--muted-foreground)]">
          {emptyNote}
        </div>
      ) : (
        <>
          {/* Segmented proportional strip */}
          <div
            className="mt-3 flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-recessed)]"
            role="img"
            aria-label={`${title} — ${ariaSummary}`}
          >
            {drawable.map((segment) => (
              <div
                key={segment.id}
                className="h-full transition-all"
                style={{ width: `${Math.min(100, Math.max(0, segment.share as number))}%`, background: segment.color }}
                title={`${segment.label}: ${segment.valueLabel} · ${(segment.share as number).toFixed(1)}%`}
              />
            ))}
          </div>

          {/* Compact legend: exact values + share (or honest "not reported") */}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {segments.map((segment) => (
              <span key={segment.id} className="inline-flex items-center gap-1.5 text-[11px]">
                <span
                  aria-hidden
                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                  style={
                    segment.share === null
                      ? { background: "var(--surface-recessed)", boxShadow: "inset 0 0 0 1px var(--border-hairline)" }
                      : { background: segment.color }
                  }
                />
                <span className="text-[var(--muted-foreground)]">{segment.label}</span>
                <span className="font-mono tabular-nums text-[var(--foreground)]">{segment.valueLabel}</span>
                <span className={cn("font-mono tabular-nums", segment.share === null ? "text-[var(--subtle-foreground)]" : "text-[var(--muted-foreground)]")}>
                  {segment.share === null ? "· not reported" : `· ${segment.share.toFixed(segment.share >= 10 ? 0 : 1)}%`}
                </span>
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}