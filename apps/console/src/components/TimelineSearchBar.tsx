import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { cn } from "../lib/cn.js";
import { Input } from "./ui/input.js";

/**
 * In-thread find bar (blueprint §4.4.1): opens with Ctrl/Cmd+F inside the
 * chat workspace, shows a live `2 / 7` match counter with Prev/Next paging
 * (Enter / Shift+Enter also page), and closes on Escape. Pure presentation —
 * the Timeline owns hit computation, scrolling, and highlighting.
 */
export function TimelineSearchBar({
  query,
  onQueryChange,
  hitCount,
  activeIndex,
  onPrev,
  onNext,
  onClose,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  /** Number of matching timeline items (0 when the query has no hits). */
  hitCount: number;
  /** Active hit index, or -1 when nothing is selected. */
  activeIndex: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const navBtn =
    "inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-30";

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--background)] px-4 py-1.5">
      <div className="relative w-64 max-w-[50%]">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]" />
        <Input
          autoFocus
          className="h-7 w-full pl-7 pr-2 text-xs"
          placeholder="Search in thread…"
          aria-label="Search in thread"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (hitCount > 0) {
                if (e.shiftKey) onPrev();
                else onNext();
              }
            }
          }}
        />
      </div>
      <span
        className="shrink-0 text-[11px] tabular-nums text-[var(--muted-foreground)]"
        aria-live="polite"
      >
        {query.trim().length === 0
          ? "Type to search"
          : hitCount === 0
            ? "No matches"
            : `${Math.min(activeIndex + 1, hitCount)} / ${hitCount}`}
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          className={navBtn}
          title="Previous match (Shift+Enter)"
          aria-label="Previous match"
          disabled={hitCount === 0}
          onClick={onPrev}
        >
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          className={navBtn}
          title="Next match (Enter)"
          aria-label="Next match"
          disabled={hitCount === 0}
          onClick={onNext}
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </span>
      <button
        type="button"
        className={cn(navBtn, "ml-auto")}
        title="Close search (Escape)"
        aria-label="Close search"
        onClick={onClose}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
