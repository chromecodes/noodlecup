import type { ReactNode } from "react";
import { cn } from "../../lib/cn.js";
import { SettingsRow } from "./SettingsPrimitives.js";

/**
 * Reusable accessible `role="switch"` setting row (blueprint §Part 2.1):
 * wraps the shared `SettingsRow` layout so switches inherit the exact same
 * spacing and hierarchy as every other settings row — zero duplicated layout
 * markup, strict 3-tone OKLCH zinc tokens.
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
    <SettingsRow
      title={label}
      description={description}
      meta={note ? <span className="block text-[11px] leading-relaxed text-[var(--subtle-foreground)]">{note}</span> : undefined}
      className={className}
      actions={
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={label}
          disabled={disabled}
          onClick={() => onChange(!checked)}
          className={cn(
            "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-40",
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
      }
    />
  );
}
