import { useRef } from "react";
import { cn } from "../../../lib/cn.js";

export interface UsageTabDef {
  id: string;
  label: string;
}

/**
 * Accessible tab strip (T3-popup style): real `tablist`/`tab` roles,
 * `aria-selected`, roving arrow-key navigation. Zinc token styling only.
 */
export function UsageTabs({
  tabs,
  active,
  onChange,
  ariaLabel,
}: {
  tabs: readonly UsageTabDef[];
  active: string;
  onChange: (id: string) => void;
  ariaLabel: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    let next = -1;
    if (e.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const tab = tabs[next]!;
    onChange(tab.id);
    refs.current[next]?.focus();
  };

  return (
    <div role="tablist" aria-label={ariaLabel} className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-0.5">
      {tabs.map((tab, index) => {
        const selected = tab.id === active;
        return (
          <button
            key={tab.id}
            ref={(el) => { refs.current[index] = el; }}
            type="button"
            role="tab"
            id={`usage-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`usage-panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            title={tab.label}
            onClick={() => onChange(tab.id)}
            onKeyDown={(e) => onKeyDown(e, index)}
            className={cn(
              "cursor-pointer rounded-md px-3 py-1 text-xs font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
              selected
                ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-[0_0_0_1px_var(--border-hairline)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}