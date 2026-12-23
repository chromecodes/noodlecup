import type { ReactNode } from "react";
import { cn } from "../../lib/cn.js";

/**
 * Dedicated Top Bar slot for a shell column. Each of the four canonical
 * columns (Module Column / Module Nav Column / Module Workspace Column /
 * Module Sub Actions Column) renders its Top Bar through this component so
 * headers share one height, border, and padding recipe.
 */
export function ColumnHeader({
  label,
  children,
  className,
}: {
  /** Accessible/visible slot label, e.g. "Module Nav Column top bar". */
  label?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot-bar="top"
      aria-label={label}
      className={cn(
        "flex min-h-10 shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-1.5",
        className,
      )}
    >
      {children}
    </div>
  );
}
