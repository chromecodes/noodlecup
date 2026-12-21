import { useEffect, useRef, useState } from "react";
import { Brain } from "lucide-react";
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

  return (
    <Collapsible open={open} onOpenChange={(next) => setUserOpen(next)}>
      <CollapsibleTrigger className="px-1 py-0.5 text-[13px] text-[var(--subtle-foreground)] hover:text-[var(--foreground)]">
        <Brain className={cn("h-3.5 w-3.5 shrink-0 opacity-60", streaming && "text-[var(--muted-foreground)]")} />
        <span className={cn(streaming ? "nc-shimmer-text" : "")}>
          {streaming ? "Thinking…" : "Thought"}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div
          ref={scrollRef}
          className="ml-2 max-h-72 overflow-y-auto border-l border-[var(--border-hairline)] py-1 pl-3 text-[12.5px] leading-relaxed text-[var(--readback-foreground)] whitespace-pre-wrap"
        >
          {text}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
