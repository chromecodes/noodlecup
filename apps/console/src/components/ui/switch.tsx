import { cn } from "../../lib/cn.js";

/**
 * Copy-owned accessible pill switch (blueprint §Addendum A1) — the ONE
 * `role="switch"` primitive reused by every toggle in the console (settings
 * rows, section cards, dialog rails, panel toolbars). Colors come exclusively
 * from the dedicated high-contrast `--switch-*` tokens in `theme.css`, so the
 * thumb can never blend into the track and the unchecked track can never
 * blend into the card — including under `.theme-mono`, where generic
 * `--primary`/`--surface-recessed`/`--popover` collapse to near-identical
 * lightness. Guaranteed `|L_thumb - L_track| >= 0.55` in on AND off states
 * across all four themes (see blueprint table).
 */
export function Switch({
  checked,
  onCheckedChange,
  ariaLabel,
  title,
  disabled = false,
  size = "md",
  className,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  /** Accessible name for the switch (omittable when labelled by a wrapping row). */
  ariaLabel?: string;
  title?: string;
  disabled?: boolean;
  /** `md` = settings rows/cards (h-5 w-9); `sm` = dense toolbars (h-4.5 w-8). */
  size?: "sm" | "md";
  className?: string;
}) {
  const sm = size === "sm";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      title={title}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center rounded-full border transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-45",
        sm ? "h-4.5 w-8" : "h-5 w-9",
        checked
          ? "border-[var(--switch-track-on)] bg-[var(--switch-track-on)]"
          : "border-[var(--switch-border-off)] bg-[var(--switch-track-off)]",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none inline-block rounded-full shadow-sm transition-transform",
          sm ? "h-3 w-3" : "h-3.5 w-3.5",
          checked
            ? cn(sm ? "translate-x-[16px]" : "translate-x-[17px]", "bg-[var(--switch-thumb-on)]")
            : cn(sm ? "translate-x-[2px]" : "translate-x-[3px]", "bg-[var(--switch-thumb-off)]"),
        )}
      />
    </button>
  );
}
