import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import type { ComponentProps } from "react";
import { cn } from "../../lib/cn.js";

export function Collapsible({ className, ...props }: ComponentProps<typeof BaseCollapsible.Root>) {
  return (
    <BaseCollapsible.Root
      className={cn(
        "rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)]",
        className,
      )}
      {...props}
    />
  );
}

export function CollapsibleTrigger({ className, ...props }: ComponentProps<typeof BaseCollapsible.Trigger>) {
  return (
    <BaseCollapsible.Trigger
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius)] px-3 py-1.5 text-left text-xs transition hover:bg-[var(--state-hover)]",
        className,
      )}
      {...props}
    />
  );
}

export function CollapsibleContent({ className, ...props }: ComponentProps<typeof BaseCollapsible.Panel>) {
  return (
    <BaseCollapsible.Panel
      className={cn("border-t border-[var(--border-hairline)]", className)}
      {...props}
    />
  );
}
