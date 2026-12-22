import { Card } from "../ui/card.js";

/** Read-only shortcut reference — mirrors the handlers in `App.tsx` / Composer. */
const SHORTCUTS: ReadonlyArray<{ keys: readonly string[]; action: string }> = [
  { keys: ["Ctrl/Cmd", "1–5"], action: "Switch visible activity rail module" },
  { keys: ["Ctrl/Cmd", "B"], action: "Toggle thread sidebar" },
  { keys: ["Ctrl/Cmd", "J"], action: "Toggle docked right panel" },
  { keys: ["Enter"], action: "Send message" },
  { keys: ["Shift", "Enter"], action: "Insert newline" },
  { keys: ["Esc"], action: "Close dialogs / fullscreen diagram" },
];

/** Clean, read-only keyboard shortcut reference table (styled `<kbd>` pills). */
export function KeyboardSection() {
  return (
    <div className="space-y-3">
      <p className="text-xs text-[var(--muted-foreground)]">
        Shortcuts handled by the app shell — this table is read-only.
      </p>
      <Card className="divide-y divide-[var(--border-hairline)]">
        {SHORTCUTS.map((shortcut) => (
          <div key={shortcut.action} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <span className="text-xs text-[var(--foreground)]">{shortcut.action}</span>
            <span className="flex shrink-0 items-center gap-1">
              {shortcut.keys.map((key, index) => (
                <span key={key} className="flex items-center gap-1">
                  {index > 0 ? (
                    <span className="text-[10px] text-[var(--subtle-foreground)]" aria-hidden="true">+</span>
                  ) : null}
                  <kbd className="rounded-md border border-[var(--border)] bg-[var(--surface-recessed)] px-1.5 py-0.5 font-mono text-[11px] leading-none text-[var(--foreground)]">
                    {key}
                  </kbd>
                </span>
              ))}
            </span>
          </div>
        ))}
      </Card>
    </div>
  );
}
