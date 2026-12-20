import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import { previewText, wordCount } from "../lib/format.js";
import { cn } from "../lib/cn.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.js";

export function ThoughtBlock({
  text,
  streaming,
  forceOpen,
}: {
  text: string;
  streaming: boolean;
  forceOpen: boolean;
}) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? (streaming || forceOpen);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (streaming && open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [text, streaming, open]);

  const preview = useMemo(() => previewText(text, 90), [text]);
  const words = useMemo(() => wordCount(text), [text]);

  return (
    <Collapsible open={open} onOpenChange={(next) => setUserOpen(next)}>
      <CollapsibleTrigger className="text-[var(--readback-foreground)]">
        {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" />}
        <Sparkles className={cn("h-3.5 w-3.5 shrink-0", streaming ? "animate-pulse text-[var(--primary)]" : "opacity-75")} />
        <span className={cn("font-medium", streaming && "text-[var(--foreground)]")}>{streaming ? "Thinking…" : "Thought"}</span>
        {!open && preview ? (
          <span className="min-w-0 flex-1 truncate text-[var(--subtle-foreground)]">{preview}</span>
        ) : (
          <span className="flex-1" />
        )}
        <span className="shrink-0 tabular-nums text-[11px] text-[var(--subtle-foreground)]">{words}w</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div
          ref={scrollRef}
          className="max-h-72 overflow-y-auto px-3 py-2 text-[13px] leading-relaxed text-[var(--readback-foreground)]"
        >
          <div className="border-l-2 border-[var(--surface-selected-border)] pl-3 whitespace-pre-wrap">{text}</div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
