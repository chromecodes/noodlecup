import { cn } from "../../../lib/cn.js";

export interface UsageKpi {
  label: string;
  /** Pre-formatted honest value ("—" when not reported). */
  value: string;
  hint?: string;
  /** Subtle secondary line (e.g. "3 threads"). */
  sub?: string;
  /** Optional semantic color class for the KPI value. */
  valueClassName?: string;
}

/**
 * Overall metrics strip: tabular-monospace KPI cards. Values arrive already
 * formatted so `null` renders as an honest "—" upstream — this component
 * never computes or invents a number itself.
 */
export function UsageKpiStrip({ items, className }: { items: readonly UsageKpi[]; className?: string }) {
  return (
    <div className={cn("grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5", className)}>
      {items.map((item) => (
        <div
          key={item.label}
          title={item.hint}
          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3 py-2.5"
        >
          <div className="truncate text-[11px] text-[var(--subtle-foreground)]">{item.label}</div>
          <div className={cn("mt-0.5 truncate font-mono text-sm font-medium tabular-nums text-[var(--foreground)]", item.valueClassName)}>
            {item.value}
          </div>
          {item.sub ? <div className="mt-0.5 truncate text-[11px] text-[var(--muted-foreground)]">{item.sub}</div> : null}
        </div>
      ))}
    </div>
  );
}

/** Section heading used across the Usage module (h2 + optional trailing note). */
export function UsageSectionTitle({ children, note }: { children: React.ReactNode; note?: string }) {
  return (
    <h2 className="mb-2 px-1 text-[12px] font-medium text-[var(--subtle-foreground)]">
      {children}
      {note ? <span className="ml-2 font-normal text-[var(--subtle-foreground)]">{note}</span> : null}
    </h2>
  );
}