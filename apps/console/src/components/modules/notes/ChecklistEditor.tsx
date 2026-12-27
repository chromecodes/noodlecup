import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import type { ChecklistItem } from "@noodlecup/domain";
import {
  addChecklistItem,
  checklistProgressOf,
  moveChecklistItem,
  newChecklistItemId,
  removeChecklistItem,
  renameChecklistItem,
} from "../../../lib/notes.js";
import { cn } from "../../../lib/cn.js";

/**
 * Interactive checklist editor (blueprint §5): checkbox toggle, inline text
 * editing, Enter adds the next item, hover/focus reorder + remove, and an
 * honest `done/total` progress readout. Used by the quick-capture composer
 * and the full editor dialog; all mutations flow through pure helpers in
 * `lib/notes.ts`.
 */
export function ChecklistEditor({
  items,
  onChange,
  placeholder = "List item",
  autoFocus = false,
}: {
  items: readonly ChecklistItem[];
  onChange: (items: ChecklistItem[]) => void;
  placeholder?: string;
  /** Focus the last item's input on mount (composer checklist flow). */
  autoFocus?: boolean;
}) {
  const [focusId, setFocusId] = useState<string | null>(null);
  const inputRefs = useRef(new Map<string, HTMLInputElement>());
  const progress = checklistProgressOf(items);
  const autoFocusRef = useRef(autoFocus);

  useEffect(() => {
    const targetId =
      focusId ??
      (autoFocusRef.current && items.length > 0 ? items[items.length - 1]?.id ?? null : null);
    if (targetId === null) return;
    autoFocusRef.current = false;
    const input = inputRefs.current.get(targetId);
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    setFocusId(null);
  }, [focusId, items]);

  const addItemAfter = (index: number): void => {
    const id = newChecklistItemId();
    const next = [...items.map((i) => ({ ...i }))];
    next.splice(index + 1, 0, { id, text: "", done: false });
    onChange(next);
    setFocusId(id);
  };

  const appendItem = (): void => {
    const id = newChecklistItemId();
    onChange([...items.map((i) => ({ ...i })), { id, text: "", done: false }]);
    setFocusId(id);
  };

  const iconBtn =
    "inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:pointer-events-none disabled:opacity-30";

  return (
    <div className="space-y-0.5" onClick={(e) => e.stopPropagation()}>
      {items.map((item, index) => (
        <div key={item.id} className="group/item flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={item.done}
            onChange={() =>
              onChange(items.map((i) => (i.id === item.id ? { ...i, done: !i.done } : { ...i })))
            }
            aria-label={item.text.length > 0 ? item.text : "Checklist item (empty)"}
            className="mt-px h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--primary)]"
          />
          <input
            ref={(el) => {
              if (el) inputRefs.current.set(item.id, el);
              else inputRefs.current.delete(item.id);
            }}
            value={item.text}
            onChange={(e) => onChange(renameChecklistItem(items, item.id, e.target.value))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addItemAfter(index);
              } else if (e.key === "Backspace" && item.text.length === 0 && items.length > 1) {
                e.preventDefault();
                const prev = items[index - 1];
                onChange(removeChecklistItem(items, item.id));
                if (prev) setFocusId(prev.id);
              }
            }}
            placeholder={placeholder}
            aria-label={placeholder}
            className={cn(
              "min-w-0 flex-1 border-0 bg-transparent py-0.5 text-[13px] shadow-none outline-none ring-0",
              item.done
                ? "text-[var(--subtle-foreground)] line-through"
                : "text-[var(--foreground)]",
            )}
          />
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover/item:opacity-100 group-focus-within/item:opacity-100">
            <button
              type="button"
              className={iconBtn}
              aria-label="Move item up"
              title="Move up"
              disabled={index === 0}
              onClick={() => onChange(moveChecklistItem(items, index, index - 1))}
            >
              <ArrowUp className="h-3 w-3" aria-hidden />
            </button>
            <button
              type="button"
              className={iconBtn}
              aria-label="Move item down"
              title="Move down"
              disabled={index === items.length - 1}
              onClick={() => onChange(moveChecklistItem(items, index, index + 1))}
            >
              <ArrowDown className="h-3 w-3" aria-hidden />
            </button>
            <button
              type="button"
              className={cn(iconBtn, "hover:text-[var(--destructive-text)]")}
              aria-label="Remove item"
              title="Remove item"
              onClick={() => onChange(removeChecklistItem(items, item.id))}
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </div>
        </div>
      ))}
      <div className="flex items-center justify-between gap-2 pt-1">
        <button
          type="button"
          onClick={appendItem}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
        >
          <Plus className="h-3 w-3" aria-hidden />
          Add item
        </button>
        {progress.total > 0 ? (
          <span className="text-[11px] text-[var(--subtle-foreground)] tabular-nums">
            {progress.done}/{progress.total} done
          </span>
        ) : null}
      </div>
    </div>
  );
}
