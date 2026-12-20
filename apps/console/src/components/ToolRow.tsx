import { useState } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Wrench } from "lucide-react";
import type { TimelineItem } from "../lib/timeline.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.js";

export function ToolRow({ item }: { item: Extract<TimelineItem, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="text-[var(--muted-foreground)]">
        {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" />}
        <Wrench className="h-3.5 w-3.5 shrink-0 opacity-80" />
        <span className="truncate font-mono text-[12px] text-[var(--foreground)]">{item.name}</span>
        <span className="flex-1" />
        {item.done ? (
          item.error ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--destructive-text)]">
              <AlertTriangle className="h-3 w-3" />error
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--success)]">
              <Check className="h-3 w-3" />done
            </span>
          )
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--attention)]">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--attention)]" />running
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 p-3 text-xs">
        {item.input ? (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--subtle-foreground)]">Input</div>
            <pre className="overflow-x-auto rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-[11.5px] text-[var(--foreground)]">
              {item.input}
            </pre>
          </div>
        ) : null}
        {item.output ? (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--subtle-foreground)]">Output</div>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-2 font-mono text-[11.5px] text-[var(--foreground)]">
              {item.output}
            </pre>
          </div>
        ) : null}
        {item.error ? <div className="text-[var(--destructive-text)]">Error: {item.error}</div> : null}
      </CollapsibleContent>
    </Collapsible>
  );
}
