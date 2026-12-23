import type { ReactNode } from "react";
import { cn } from "../../lib/cn.js";

/**
 * Dedicated Footer Bar slot for a shell column (provider quota strip in
 * Chat, note count in Notes, disk size in Vault, Settings/Theme icons in
 * the Module Column, …). Modules pass footer content via the shell slots.
 */
export function ColumnFooter({
  label,
  children,
  className,
}: {
  label?: string;
  children?: ReactNode;
  className?: string;
}) {
  if (children === null || children === undefined) return null;
  return (
    <div
      data-slot-bar="footer"
      aria-label={label}
      className={cn(
        "shrink-0 border-t border-[var(--border-hairline)] px-3 py-2 text-xs text-[var(--muted-foreground)]",
        className,
      )}
    >
      {children}
    </div>
  );
}
