import { useState } from "react";
import { Plus, Tag, X } from "lucide-react";
import { parseTagsInput } from "../../../lib/notes.js";
import { cn } from "../../../lib/cn.js";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover.js";
import { Input } from "../../ui/input.js";

/**
 * Keep-style label picker (blueprint §5): toggle the note's existing labels,
 * pick from labels used elsewhere, or type new ones. Labels persist through
 * the note's first-class `tags` field. Shared by composer, cards, and dialog.
 */
export function NoteLabelPicker({
  labels,
  suggestions,
  onChange,
  side = "top",
  align = "start",
  triggerLabel = "Labels",
}: {
  /** Currently applied labels (the note's tags). */
  labels: readonly string[];
  /** All labels seen across notes (for suggestions); `{ label, count }`. */
  suggestions: ReadonlyArray<{ label: string; count: number }>;
  /** Emits the full next label set (writes go through `tags`). */
  onChange: (labels: string[]) => void;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  triggerLabel?: string;
}) {
  const [draft, setDraft] = useState("");
  const selected = new Set(labels.map((l) => l.toLowerCase()));
  const suggestionRows = suggestions.filter((s) => !selected.has(s.label.toLowerCase())).slice(0, 8);

  const toggle = (label: string): void => {
    const key = label.toLowerCase();
    if (selected.has(key)) {
      onChange(labels.filter((l) => l.toLowerCase() !== key));
    } else {
      onChange([...labels, label]);
    }
  };

  const addDraft = (): void => {
    const next = parseTagsInput(draft);
    if (next.length === 0) return;
    const merged = [...labels];
    const seen = new Set(merged.map((l) => l.toLowerCase()));
    for (const tag of next) {
      if (!seen.has(tag.toLowerCase())) {
        seen.add(tag.toLowerCase());
        merged.push(tag);
      }
    }
    onChange(merged);
    setDraft("");
  };

  return (
    <Popover>
      <PopoverTrigger
        aria-label={triggerLabel}
        title={triggerLabel}
        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
        onClick={(e) => e.stopPropagation()}
      >
        <Tag className="h-3.5 w-3.5" aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align={align}
        className="w-64 p-2"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="px-1 pb-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
          Labels
        </p>
        {labels.length > 0 ? (
          <div className="flex flex-wrap gap-1 px-1 pb-2">
            {labels.map((label) => (
              <button
                key={label}
                type="button"
                onClick={() => toggle(label)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--surface-selected-border)] bg-[var(--surface-selected)] px-2 py-0.5 text-[11px] text-[var(--foreground)] transition hover:opacity-80"
                title={`Remove label ${label}`}
              >
                {label}
                <X className="h-3 w-3" aria-hidden />
              </button>
            ))}
          </div>
        ) : (
          <p className="px-1 pb-2 text-[11px] text-[var(--subtle-foreground)]">No labels on this note yet.</p>
        )}
        {suggestionRows.length > 0 ? (
          <div className="flex flex-wrap gap-1 border-t border-[var(--border-hairline)] px-1 pt-2">
            {suggestionRows.map(({ label, count }) => (
              <button
                key={label}
                type="button"
                onClick={() => toggle(label)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-hairline)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                title={`Add label ${label} (${count} note${count === 1 ? "" : "s"})`}
              >
                {label}
                {count > 1 ? <span className="text-[var(--subtle-foreground)] tabular-nums">{count}</span> : null}
              </button>
            ))}
          </div>
        ) : null}
        <div className="mt-2 flex items-center gap-1.5 border-t border-[var(--border-hairline)] px-1 pt-2">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addDraft();
              }
            }}
            placeholder="New label…"
            aria-label="New label"
            className="h-7 min-w-0 flex-1 px-2 text-xs"
          />
          <button
            type="button"
            onClick={addDraft}
            disabled={draft.trim().length === 0}
            aria-label="Add label"
            className={cn(
              "inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition",
              draft.trim().length === 0
                ? "text-[var(--subtle-foreground)] opacity-40"
                : "text-[var(--foreground)] hover:bg-[var(--state-hover)]",
            )}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Small read-only label chip used on cards (reuses Badge tokens). */
export function LabelChip({ label, onRemove }: { label: string; onRemove?: () => void }) {
  return (
    <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-1.5 py-px text-[10.5px] text-[var(--muted-foreground)]">
      #{label}
      {onRemove ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          aria-label={`Remove label ${label}`}
          className="cursor-pointer rounded-sm text-[var(--subtle-foreground)] transition hover:text-[var(--foreground)]"
        >
          <X className="h-2.5 w-2.5" aria-hidden />
        </button>
      ) : null}
    </span>
  );
}