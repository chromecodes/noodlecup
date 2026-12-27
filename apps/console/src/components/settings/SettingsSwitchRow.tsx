import type { ReactNode } from "react";
import { cn } from "../../lib/cn.js";

/**
 * Reusable accessible `role="switch"` setting row for Settings sections
 * (strict 3-tone OKLCH zinc tokens, zero duplicated toggle markup).
 */
export function SettingsSwitchRow({
  label,
  description,
  note,
  checked,
  onChange,
  disabled = false,
  className,
}: {
  label: string;
  description?: ReactNode;
  note?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-4 py-2.5", className)}>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-[var(--foreground)]">{label}</div>
        {description ? (
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted-foreground)]">{description}</p>
        ) : null}
        {note ? (
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--subtle-foreground)]">{note}</p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-40",
          checked ? "border-[var(--primary)] bg-[var(--primary)]" : "border-[var(--border)] bg-[var(--surface-recessed)]",
        )}
      >
        <span
          className={cn(
            "inline-block h-3.5 w-3.5 rounded-full bg-[var(--popover)] shadow-sm transition",
            checked ? "translate-x-[18px]" : "translate-x-[3px]",
          )}
        />
      </button>
    </div>
  );
}
