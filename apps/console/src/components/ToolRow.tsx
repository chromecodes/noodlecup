import { useState } from "react";
import { FileText, Folder, Pencil, Search, Terminal, Wrench } from "lucide-react";
import { formatToolAction, type ToolCategory } from "../lib/processFormat.js";
import type { TimelineItem } from "../lib/timeline.js";
import { FileReferenceText, type OpenInAppHandler } from "./FileReferenceLink.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.js";

function CategoryIcon({ category }: { category: ToolCategory }) {
  const cls = "h-3.5 w-3.5 shrink-0 opacity-60";
  switch (category) {
    case "read": return <FileText className={cls} />;
    case "list": return <Folder className={cls} />;
    case "search": return <Search className={cls} />;
    case "command": return <Terminal className={cls} />;
    case "edit": return <Pencil className={cls} />;
    case "other": return <Wrench className={cls} />;
  }
}

export function ToolRow({
  item,
  onOpenFileReference,
}: {
  item: Extract<TimelineItem, { kind: "tool" }>;
  /** Phase T9 D1: clickable `file:line` references inside error output. */
  onOpenFileReference?: OpenInAppHandler;
}) {
  const [open, setOpen] = useState(false);
  const action = formatToolAction(item);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="px-1 py-0.5 text-[13px] text-[var(--subtle-foreground)] hover:text-[var(--foreground)]">
        <CategoryIcon category={action.category} />
        <span className="shrink-0">{action.verb}</span>
        {action.target ? (
          <span className="min-w-0 truncate text-[var(--muted-foreground)]">{action.target}</span>
        ) : null}
        {item.error ? (
          <span className="shrink-0 text-[11px] text-[var(--destructive-text)] opacity-85">error</span>
        ) : null}
        {!item.done ? (
          <span className="ml-1 h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--attention)]" aria-label="running" />
        ) : null}
      </CollapsibleTrigger>
      <CollapsibleContent className="ml-2 space-y-2 border-l border-[var(--border-hairline)] py-1.5 pl-3 text-xs">
        {item.input ? (
          <pre className="overflow-x-auto rounded-md bg-[var(--surface-recessed)] p-2 font-mono text-[11.5px] text-[var(--muted-foreground)]">
            {item.input}
          </pre>
        ) : null}
        {item.output ? (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-[var(--surface-recessed)] p-2 font-mono text-[11.5px] text-[var(--foreground)]">
            {item.output}
          </pre>
        ) : null}
        {item.error ? (
          <div className="text-[var(--destructive-text)]">
            <FileReferenceText text={item.error} {...(onOpenFileReference ? { onOpenInApp: onOpenFileReference } : {})} />
          </div>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}
