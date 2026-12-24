import type { ReactNode } from "react";
import { cn } from "../../lib/cn.js";

/**
 * Dedicated Footer Bar slot for a shell column (provider quota strip in
 * Chat, note count in Notes, disk size in Vault, the Noodlecup logo in the
 * Module Column, …). Modules pass footer content via the shell slots.
 *
 * Every rendered footer is a consistent `h-11` (44px) bar with a top
 * hairline border, so bottom borders line up horizontally across adjacent
 * columns whenever a footer is present. `alwaysShow` (used on the Module
 * Column footer bar) keeps the bar — and its seamless border — even for
 * icon-only content.
 */
export function ColumnFooter({
  label,
  children,
  className,
  alwaysShow = false,
}: {
  label?: string;
  children?: ReactNode;
  className?: string;
  /** Render the h-11 bar even without content (keeps the bottom seam unbroken). */
  alwaysShow?: boolean;
}) {
  if ((children === null || children === undefined) && !alwaysShow) return null;
  return (
    <div
      data-slot-bar="footer"
      aria-label={label}
      className={cn(
        "flex h-11 shrink-0 items-center border-t border-[var(--border-hairline)] px-3 text-xs text-[var(--muted-foreground)]",
        className,
      )}
    >
      {children}
    </div>
  );
}
