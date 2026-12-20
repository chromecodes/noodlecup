import type { HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn.js";

const alertVariants = cva(
  "flex items-start gap-2 rounded-[var(--radius)] border px-3 py-2 text-xs leading-relaxed",
  {
    variants: {
      variant: {
        info: "border-[var(--border-hairline)] bg-[var(--surface-raised)] text-[var(--muted-foreground)]",
        warning: "border-[var(--surface-warning-border)] bg-[var(--surface-warning)] text-[var(--warning-text)]",
        destructive: "border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] text-[var(--destructive-text)]",
      },
    },
    defaultVariants: {
      variant: "info",
    },
  },
);

export interface AlertProps extends HTMLAttributes<HTMLDivElement>, VariantProps<typeof alertVariants> {}

export function Alert({ className, variant, role = "status", ...props }: AlertProps) {
  return <div role={role} className={cn(alertVariants({ variant }), className)} {...props} />;
}
