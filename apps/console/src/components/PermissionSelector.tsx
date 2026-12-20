import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { Check, ChevronDown, Shield, ShieldCheck } from "lucide-react";
import type { PermissionMode } from "@noodlecup/domain";
import { cn } from "../lib/cn.js";

const OPTIONS: Array<{
  mode: PermissionMode;
  label: string;
  icon: typeof Shield;
  description: string;
}> = [
  {
    mode: "prompt",
    label: "Ask",
    icon: Shield,
    description: "Pause and ask for your approval before running shell commands, editing files, or invoking sensitive tools.",
  },
  {
    mode: "auto",
    label: "Auto",
    icon: ShieldCheck,
    description: "Automatically approve tool calls without interrupting the loop. Best for trusted workspaces.",
  },
];

/**
 * Permission-mode dropdown for the status bar (blueprint §3): a compact pill
 * trigger opening a popover of option cards with icon, check mark on the
 * active mode, and a detailed 1–2 line explanation for each mode.
 */
export function PermissionSelector({
  value,
  onChange,
}: {
  value: PermissionMode;
  onChange: (mode: PermissionMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const active = OPTIONS.find((o) => o.mode === value) ?? OPTIONS[0]!;
  const Icon = active.icon;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className={cn(
          "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] bg-transparent px-2 text-xs font-medium outline-none transition hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          "text-[var(--foreground)]",
        )}
        title="Permission mode"
        aria-label={`Permission mode: ${active.label}`}
      >
        <Icon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
        <span>{active.label}</span>
        <ChevronDown className="h-3 w-3 opacity-60" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={8} className="z-50">
          <Popover.Popup className="w-[290px] rounded-xl border border-[var(--border)] bg-[var(--popover)] p-2 text-[var(--foreground)] shadow-xl outline-none">
            <div className="px-2 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
              Permission mode
            </div>
            <div className="space-y-1">
              {OPTIONS.map((option) => {
                const OptionIcon = option.icon;
                const isActive = option.mode === value;
                return (
                  <button
                    type="button"
                    key={option.mode}
                    onClick={() => {
                      onChange(option.mode);
                      setOpen(false);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-left transition",
                      isActive ? "bg-[var(--surface-selected)]" : "hover:bg-[var(--state-hover)]",
                    )}
                    aria-pressed={isActive}
                  >
                    <OptionIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--foreground)]">
                        {option.label}
                        <span className="text-[10px] font-normal text-[var(--subtle-foreground)]">({option.mode})</span>
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-[var(--muted-foreground)]">
                        {option.description}
                      </span>
                    </span>
                    {isActive ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--success)]" /> : null}
                  </button>
                );
              })}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}