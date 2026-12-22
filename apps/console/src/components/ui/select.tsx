import { Select as BaseSelect } from "@base-ui/react/select";
import type { ComponentProps, ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "../../lib/cn.js";

/**
 * Copy-owned shadcn-style select primitive on `@base-ui/react/select`
 * (same token recipe as `popover.tsx` / `menu.tsx`): zinc OKLCH semantic
 * tokens only, dark/light inherited automatically.
 *
 * Compose: `Select` (root) → `SelectTrigger` > `SelectValue` (built-in
 * trailing chevron) and `SelectContent` (portal + positioner + popup +
 * list) → `SelectItem` rows. Pass `items` on the root so `SelectValue`
 * renders the selected item's human label; the `""` key carries the
 * trigger's placeholder label.
 */

export function Select<Value>(props: ComponentProps<typeof BaseSelect.Root<Value, false>>) {
  return <BaseSelect.Root {...props} />;
}

export function SelectLabel({ className, ...props }: ComponentProps<typeof BaseSelect.Label>) {
  return <BaseSelect.Label className={cn("text-xs text-[var(--muted-foreground)]", className)} {...props} />;
}

export function SelectTrigger({ className, children, ...props }: ComponentProps<typeof BaseSelect.Trigger>) {
  return (
    <BaseSelect.Trigger
      className={cn(
        "inline-flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-left text-sm text-[var(--foreground)] transition outline-none hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:pointer-events-none disabled:opacity-40",
        className,
      )}
      {...props}
    >
      {children}
      <BaseSelect.Icon className="shrink-0 text-[var(--subtle-foreground)]">
        <ChevronDown className="h-3.5 w-3.5" aria-hidden />
      </BaseSelect.Icon>
    </BaseSelect.Trigger>
  );
}

export function SelectValue({ className, ...props }: ComponentProps<typeof BaseSelect.Value>) {
  return <BaseSelect.Value className={cn("min-w-0 flex-1 truncate", className)} {...props} />;
}

export function SelectContent({
  className,
  listClassName,
  children,
  ...props
}: ComponentProps<typeof BaseSelect.Popup> & { listClassName?: string }) {
  return (
    <BaseSelect.Portal>
      <BaseSelect.Positioner
        sideOffset={6}
        align="start"
        alignItemWithTrigger={false}
        className="z-50"
      >
        <BaseSelect.Popup
          className={cn(
            "min-w-[var(--anchor-width)] rounded-xl border border-[var(--border)] bg-[var(--popover)] p-1 text-[var(--foreground)] shadow-xl outline-none",
            className,
          )}
          {...props}
        >
          <BaseSelect.List className={cn("max-h-64 overflow-y-auto", listClassName)}>
            {children}
          </BaseSelect.List>
        </BaseSelect.Popup>
      </BaseSelect.Positioner>
    </BaseSelect.Portal>
  );
}

export function SelectGroup({ className, ...props }: ComponentProps<typeof BaseSelect.Group>) {
  return <BaseSelect.Group className={cn(className)} {...props} />;
}

export function SelectGroupLabel({ className, ...props }: ComponentProps<typeof BaseSelect.GroupLabel>) {
  return (
    <BaseSelect.GroupLabel
      className={cn("px-2 py-1 text-[11px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase", className)}
      {...props}
    />
  );
}

export function SelectSeparator({ className, ...props }: ComponentProps<typeof BaseSelect.Separator>) {
  return <BaseSelect.Separator className={cn("my-1 h-px bg-[var(--border-hairline)]", className)} {...props} />;
}

export function SelectItem({ className, children, ...props }: ComponentProps<typeof BaseSelect.Item>) {
  return (
    <BaseSelect.Item
      className={cn(
        "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 pr-4 text-left text-sm text-[var(--foreground)] outline-none transition data-[highlighted]:bg-[var(--state-hover)] data-[selected]:bg-[var(--state-active)] data-[disabled]:pointer-events-none data-[disabled]:opacity-40",
        className,
      )}
      {...props}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <BaseSelect.ItemIndicator className="shrink-0 text-[var(--primary)]">
        <Check className="h-3.5 w-3.5" aria-hidden />
      </BaseSelect.ItemIndicator>
    </BaseSelect.Item>
  );
}

/** One select popup option: `{ value, label }`. */
export interface SelectOption<Value extends string = string> {
  value: Value;
  label: ReactNode;
}

/**
 * Normalize option rows to Base UI's `items` map so `SelectValue` renders
 * labels (never raw ids or blanks). Keys are the stringified values — the
 * `""` key carries the placeholder label that `value=""` resolves to.
 * Numeric values (e.g. playback rates) stringify here; convert back with
 * `Number(value)` in `onValueChange`.
 */
export function toSelectItems<Value extends string>(
  options: ReadonlyArray<SelectOption<Value>>,
): Record<string, ReactNode> {
  const map: Record<string, ReactNode> = {};
  for (const opt of options) map[String(opt.value)] = opt.label;
  return map;
}
