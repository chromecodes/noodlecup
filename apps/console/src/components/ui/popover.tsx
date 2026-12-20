import { Popover as BasePopover } from "@base-ui/react/popover";
import type { ComponentProps } from "react";
import { cn } from "../../lib/cn.js";

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;

/**
 * Copy-owned popover surface anchored above its trigger (e.g. the composer),
 * styled with BB semantic tokens. Content padding is left to the consumer.
 */
export function PopoverContent({
  className,
  side = "top",
  align = "start",
  sideOffset = 8,
  ...props
}: ComponentProps<typeof BasePopover.Popup> & {
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
}) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner side={side} align={align} sideOffset={sideOffset} className="z-50">
        <BasePopover.Popup
          className={cn(
            "rounded-xl border border-[var(--border)] bg-[var(--popover)] text-[var(--foreground)] shadow-xl outline-none",
            className,
          )}
          {...props}
        />
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}
