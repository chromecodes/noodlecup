import { FileText, MessagesSquare, SlashSquare, Wand2 } from "lucide-react";
import type { ComposerPaletteItem } from "../lib/composerPalette.js";
import { cn } from "../lib/cn.js";

const KIND_ICON: Record<ComposerPaletteItem["kind"], typeof FileText> = {
  file: FileText,
  thread: MessagesSquare,
  command: SlashSquare,
  skill: Wand2,
};

/**
 * `@file` / `@thread` / `/slash` autocomplete popover anchored above the
 * Composer textarea (blueprint §4.2.3). Pure presentation: the Composer owns
 * the trigger parse, item list, and keyboard navigation (ArrowUp/Down,
 * Enter/Tab accept, Escape closes). Rows accept via `onMouseDown` with
 * `preventDefault` so the textarea never loses the caret.
 */
export function ComposerPalette({
  items,
  activeIndex,
  onSelect,
  onHover,
}: {
  items: readonly ComposerPaletteItem[];
  activeIndex: number;
  onSelect: (item: ComposerPaletteItem) => void;
  onHover: (index: number) => void;
}) {
  if (items.length === 0) {
    return (
      <div className="pointer-events-none absolute bottom-full left-0 right-0 z-30 mb-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--popover)] px-3 py-2 text-[11px] text-[var(--subtle-foreground)] shadow-xl">
          No matches
        </div>
      </div>
    );
  }

  return (
    <div className="absolute bottom-full left-0 right-0 z-30 mb-2">
      <div
        className="max-h-56 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--popover)] p-1 shadow-xl"
        role="listbox"
        aria-label="Composer suggestions"
      >
        {items.map((item, index) => {
          const Icon = KIND_ICON[item.kind];
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition",
                index === activeIndex
                  ? "bg-[var(--state-active)] text-[var(--foreground)]"
                  : "text-[var(--readback-foreground)] hover:bg-[var(--state-hover)]",
              )}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
              onMouseEnter={() => onHover(index)}
            >
              <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
              <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
              {item.hint ? (
                <span className="max-w-[45%] shrink-0 truncate text-[10px] text-[var(--subtle-foreground)]">
                  {item.hint}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
