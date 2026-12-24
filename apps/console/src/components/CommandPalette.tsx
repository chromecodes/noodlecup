import { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownLeft, Search } from "lucide-react";
import { rankCommandPalette, type CommandPaletteEntry } from "../lib/commandPalette.js";
import { cn } from "../lib/cn.js";

export interface CommandPaletteAction extends CommandPaletteEntry {
  /** Runs when the entry is accepted (palette closes first). */
  run: () => void;
}

const KIND_LABEL: Record<CommandPaletteEntry["kind"], string> = {
  thread: "Thread",
  module: "Module",
  action: "Action",
};

/**
 * Global Ctrl/Cmd+K command palette (blueprint §4.6): keyboard-first modal
 * over threads, modules, and shell actions. ArrowUp/Down move, Enter runs,
 * Escape (or backdrop click) closes. Fuzzy ranking lives in
 * `lib/commandPalette.ts`; this component is pure presentation + focus.
 */
export function CommandPalette({
  open,
  entries,
  onClose,
}: {
  open: boolean;
  entries: readonly CommandPaletteAction[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const ranked = useMemo(
    () => rankCommandPalette(entries, query).map((r) => r.entry),
    [entries, query],
  );

  if (!open) return null;

  const accept = (entry: CommandPaletteAction | undefined) => {
    if (!entry) return;
    onClose();
    entry.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--surface-scrim)] px-4 pt-[14vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--popover)] shadow-2xl">
        <div className="flex items-center gap-2 border-b border-[var(--border-hairline)] px-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--subtle-foreground)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => (ranked.length > 0 ? (i + 1) % ranked.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => (ranked.length > 0 ? (i - 1 + ranked.length) % ranked.length : 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                accept(ranked[active]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Type a command, thread, or module…"
            aria-label="Command palette search"
            className="h-11 w-full bg-transparent text-sm text-[var(--foreground)] placeholder:text-[var(--subtle-foreground)] outline-none"
          />
          <span className="shrink-0 rounded border border-[var(--border-hairline)] px-1 py-0.5 text-[9px] text-[var(--subtle-foreground)]">
            Esc
          </span>
        </div>
        <div className="max-h-72 overflow-y-auto p-1">
          {ranked.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-[var(--subtle-foreground)]">
              No matching commands.
            </div>
          ) : (
            ranked.map((entry, index) => (
              <button
                key={entry.id}
                type="button"
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition",
                  index === active
                    ? "bg-[var(--state-active)] text-[var(--foreground)]"
                    : "text-[var(--readback-foreground)] hover:bg-[var(--state-hover)]",
                )}
                onClick={() => accept(entry)}
                onMouseEnter={() => setActive(index)}
              >
                <span className="w-12 shrink-0 text-[9px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
                  {KIND_LABEL[entry.kind]}
                </span>
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.hint ? (
                  <span className="max-w-[40%] shrink-0 truncate text-[10px] text-[var(--subtle-foreground)]">
                    {entry.hint}
                  </span>
                ) : null}
                {index === active ? (
                  <CornerDownLeft className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" />
                ) : null}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
