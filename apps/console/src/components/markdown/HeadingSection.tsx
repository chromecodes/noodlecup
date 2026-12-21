import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "../../lib/cn.js";

export interface HeadingSectionProps {
  level: 2 | 3;
  title: string;
  children: ReactNode;
}

/** Collapsible H2/H3 section: click the heading row to fold its content. */
export function HeadingSection({ level, title, children }: HeadingSectionProps) {
  const [open, setOpen] = useState(true);
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(
          "group/heading flex w-full cursor-pointer items-center gap-1.5 rounded-md text-left transition hover:bg-[var(--state-hover)]",
          level === 2 ? "mt-3 mb-1 px-1 py-0.5 text-[1.25em] leading-snug font-semibold" : "mt-2.5 mb-1 px-1 py-0.5 text-[1.1em] leading-snug font-semibold",
        )}
      >
        {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />}
        <span className="min-w-0">{title}</span>
      </button>
      {open ? children : null}
    </section>
  );
}
