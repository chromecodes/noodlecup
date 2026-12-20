import type { HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn.js";

const badgeVariants = cva(
  "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap",
  {
    variants: {
      variant: {
        muted: "bg-[var(--muted)] text-[var(--muted-foreground)]",
        accent: "bg-[var(--surface-selected)] text-[var(--file-accent)]",
        success: "bg-[color-mix(in_oklch,var(--success)_14%,transparent)] text-[var(--success)]",
        warning: "bg-[var(--surface-warning)] text-[var(--warning-text)]",
        destructive: "bg-[var(--surface-destructive)] text-[var(--destructive-text)]",
        outline: "border border-[var(--border-hairline)] text-[var(--subtle-foreground)]",
      },
    },
    defaultVariants: {
      variant: "muted",
    },
  },
);

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
