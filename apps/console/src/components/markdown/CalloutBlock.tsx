import type { ReactNode } from "react";
import { AlertOctagon, AlertTriangle, Info, Lightbulb, Star } from "lucide-react";
import type { CalloutKind } from "./parseCallout.js";
import { CopyButton } from "../CopyButton.js";
import { cn } from "../../lib/cn.js";

const ICONS: Record<CalloutKind, typeof Info> = {
  note: Info,
  tip: Lightbulb,
  important: Star,
  warning: AlertTriangle,
  caution: AlertOctagon,
};

const TONES: Record<CalloutKind, string> = {
  note: "border-[var(--border-hairline)] bg-[var(--surface-recessed)]",
  tip: "border-[var(--surface-success-border,_var(--border-hairline))] bg-[var(--surface-success,var(--surface-recessed))]",
  important: "border-[var(--border-hairline)] bg-[var(--surface-selected)]",
  warning: "border-[var(--surface-warning-border)] bg-[var(--surface-warning)]",
  caution: "border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)]",
};

export interface CalloutBlockProps {
  kind: CalloutKind;
  title: string;
  /** Raw markdown body (for Copy). */
  raw: string;
  children?: ReactNode;
}

export function CalloutBlock({ kind, title, raw, children }: CalloutBlockProps) {
  const Icon = ICONS[kind];
  return (
    <div className={cn("group/callout relative my-2 rounded-[var(--radius)] border px-3.5 py-2.5", TONES[kind])}>
      <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--foreground)]">
        <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
        <span>{title}</span>
        <span className="flex-1" />
        <CopyButton text={raw} label="Copy callout" className="opacity-0 transition group-hover/callout:opacity-100" />
      </div>
      <div className="mt-1 text-[0.9em] leading-relaxed text-[var(--foreground)] [&>p]:m-0">{children}</div>
    </div>
  );
}
