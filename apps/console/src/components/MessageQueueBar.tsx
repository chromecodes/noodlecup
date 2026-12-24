import { useState } from "react";
import { ArrowDown, ArrowUp, ListPlus, PencilLine, SendHorizonal, Trash2 } from "lucide-react";
import type { QueuedItem } from "../lib/messageQueue.js";
import { cn } from "../lib/cn.js";

/**
 * Queue / steer bar shown directly above the Composer while a turn is
 * streaming (blueprint §4.2.2). Every queued message can be edited inline,
 * reordered, deleted, or sent immediately ("Send now" cancels the active turn
 * first); the head item auto-flushes when the turn completes (App owns that
 * effect).
 */
export function MessageQueueBar({
  items,
  onRemove,
  onReorder,
  onSendNow,
  onEdit,
  onClear,
}: {
  items: readonly QueuedItem[];
  onRemove: (id: string) => void;
  onReorder: (id: string, direction: "up" | "down") => void;
  onSendNow: (id: string) => void;
  onEdit: (id: string, text: string) => void;
  onClear: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");

  if (items.length === 0) return null;

  const iconBtn =
    "inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-30";

  return (
    <div className="bg-[var(--canvas)] px-4 pt-2">
      <div className="mx-auto max-w-3xl rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2 py-1.5">
        <div className="flex items-center gap-1.5 px-1 pb-1 text-[11px] text-[var(--muted-foreground)]">
          <ListPlus className="h-3 w-3 shrink-0" />
          <span>
            {items.length} queued message{items.length === 1 ? "" : "s"} — the first sends automatically when
            the current turn ends
          </span>
          <button
            type="button"
            onClick={onClear}
            className="ml-auto shrink-0 cursor-pointer rounded px-1 py-0.5 text-[10px] text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
          >
            Clear all
          </button>
        </div>
        <ul className="space-y-0.5">
          {items.map((item, index) => (
            <li
              key={item.id}
              className={cn(
                "group/queue flex items-center gap-1.5 rounded-lg px-1.5 py-1 transition hover:bg-[var(--state-hover)]",
              )}
            >
              <span className="w-4 shrink-0 text-right text-[10px] tabular-nums text-[var(--subtle-foreground)]">
                {index + 1}
              </span>
              {editingId === item.id ? (
                <input
                  autoFocus
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onBlur={() => {
                    onEdit(item.id, editText);
                    setEditingId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onEdit(item.id, editText);
                      setEditingId(null);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setEditingId(null);
                    }
                  }}
                  aria-label="Edit queued message"
                  className="min-w-0 flex-1 rounded border border-[var(--border-hairline)] bg-[var(--canvas)] px-1.5 py-0.5 text-xs text-[var(--foreground)] outline-none focus:border-[var(--ring)]"
                />
              ) : (
                <span
                  className="min-w-0 flex-1 cursor-pointer truncate text-xs text-[var(--foreground)]"
                  title={`${item.text} — click to edit`}
                  onClick={() => {
                    setEditingId(item.id);
                    setEditText(item.text);
                  }}
                >
                  {item.text}
                </span>
              )}
              <button
                type="button"
                className={iconBtn}
                title="Move up"
                aria-label="Move queued message up"
                disabled={index === 0}
                onClick={() => onReorder(item.id, "up")}
              >
                <ArrowUp className="h-3 w-3" />
              </button>
              <button
                type="button"
                className={iconBtn}
                title="Move down"
                aria-label="Move queued message down"
                disabled={index === items.length - 1}
                onClick={() => onReorder(item.id, "down")}
              >
                <ArrowDown className="h-3 w-3" />
              </button>
              <button
                type="button"
                className={cn(iconBtn, "hover:text-[var(--foreground)]")}
                title="Edit message"
                aria-label="Edit queued message"
                onClick={() => {
                  setEditingId(item.id);
                  setEditText(item.text);
                }}
              >
                <PencilLine className="h-3 w-3" />
              </button>
              <button
                type="button"
                className={cn(iconBtn, "hover:text-[var(--foreground)]")}
                title="Send now (cancels the current turn)"
                aria-label="Send this queued message now"
                onClick={() => onSendNow(item.id)}
              >
                <SendHorizonal className="h-3 w-3" />
              </button>
              <button
                type="button"
                className={cn(iconBtn, "hover:text-[var(--destructive-text)]")}
                title="Remove from queue"
                aria-label="Remove queued message"
                onClick={() => onRemove(item.id)}
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
