import { useState } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronRight, ListTree, Loader2, ShieldAlert, X } from "lucide-react";
import type { ProcessStep } from "../lib/timeline.js";
import { cn } from "../lib/cn.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.js";
import { ThoughtBlock } from "./ThoughtBlock.js";
import { ToolRow } from "./ToolRow.js";

type ProcessLoopItem = {
  kind: "process_loop";
  key: string;
  steps: ProcessStep[];
  streaming: boolean;
  thoughtCount: number;
  toolCount: number;
  errorCount: number;
};

/** Decided permission step: compact collapsible row (title + badge → description). */
function PermissionStepRow({
  item,
}: {
  item: Extract<ProcessStep, { kind: "permission" }>;
}) {
  const [open, setOpen] = useState(false);
  const allowed = item.decision === "allow";

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border-0 bg-transparent">
      <CollapsibleTrigger className="px-1 text-[var(--muted-foreground)]">
        {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" />}
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 opacity-65" />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--foreground)]">{item.title}</span>
        <span className={cn("inline-flex shrink-0 items-center gap-1 text-[11px]", allowed ? "text-[var(--success)]" : "text-[var(--destructive-text)]")}>
          {allowed ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
          {allowed ? "allowed" : "denied"}
        </span>
      </CollapsibleTrigger>
      {item.description ? (
        <CollapsibleContent className="border-0 px-3 py-1 text-xs text-[var(--muted-foreground)]">
          {item.description}
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}

function summaryText(item: ProcessLoopItem): string {
  if (item.streaming) {
    return `Working… · ${item.steps.length} step${item.steps.length === 1 ? "" : "s"}`;
  }
  const parts: string[] = [];
  if (item.thoughtCount > 0) parts.push(`${item.thoughtCount} thought${item.thoughtCount === 1 ? "" : "s"}`);
  if (item.toolCount > 0) parts.push(`${item.toolCount} tool${item.toolCount === 1 ? "" : "s"}`);
  return `Process · ${parts.join(", ") || "0 steps"}`;
}

/**
 * Outer collapsible block for one agent execution loop (blueprint §2): open
 * while streaming, collapsed once settled — an explicit user toggle always
 * wins. Every step inside is individually collapsible.
 */
export function ProcessLoopBlock({ item }: { item: ProcessLoopItem }) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? item.streaming;

  return (
    <div className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)]">
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius)] px-3 py-1.5 text-left text-xs transition hover:bg-[var(--state-hover)]"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" />}
        {item.streaming ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--primary)]" />
        ) : item.errorCount > 0 ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--destructive-text)]" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
        )}
        <span className={cn("font-medium", item.streaming ? "text-[var(--foreground)]" : "text-[var(--readback-foreground)]")}>
          {summaryText(item)}
        </span>
        {item.errorCount > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--surface-destructive)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--destructive-text)]">
            <AlertTriangle className="h-2.5 w-2.5" />
            {item.errorCount} error{item.errorCount === 1 ? "" : "s"}
          </span>
        ) : null}
        <span className="flex-1" />
        <ListTree className="h-3.5 w-3.5 shrink-0 opacity-50" />
      </button>
      {open ? (
        <div className="space-y-1 border-t border-[var(--border-hairline)] px-2 py-1.5">
          <div className="ml-2 space-y-1 border-l border-[var(--border-hairline)] pl-2">
            {item.steps.map((step) => {
              switch (step.kind) {
                case "thinking":
                  return <ThoughtBlock key={step.key} text={step.text} streaming={step.streaming} forceOpen={false} />;
                case "tool":
                  return <ToolRow key={step.key} item={step} />;
                case "permission":
                  return <PermissionStepRow key={step.key} item={step} />;
              }
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}