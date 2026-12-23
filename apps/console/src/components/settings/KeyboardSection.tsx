import { Card } from "../ui/card.js";

/** Read-only shortcut reference — mirrors the handlers in `App.tsx` / Composer (+ Electron main). */
const SHORTCUTS: ReadonlyArray<{ keys: readonly string[]; action: string }> = [
  { keys: ["Ctrl/Cmd", "1–9"], action: "Switch visible activity rail module" },
  { keys: ["Ctrl/Cmd", "B"], action: "Toggle Module Nav Column" },
  { keys: ["Ctrl/Cmd", "J"], action: "Toggle Module Sub Actions Column" },
  { keys: ["Ctrl", "Shift", "M"], action: "Minimize window (desktop app)" },
  { keys: ["F11"], action: "Toggle maximize / fullscreen (desktop app)" },
  { keys: ["Ctrl", "Shift", "Q"], action: "Close window (desktop app)" },
  { keys: ["Enter"], action: "Send message" },
  { keys: ["Shift", "Enter"], action: "Insert newline" },
  { keys: ["Esc"], action: "Close dialogs / fullscreen diagram" },
];

/** Clean, read-only keyboard shortcut reference table (styled `<kbd>` pills). */
export function KeyboardSection() {
  return (
    <div className="space-y-3">
      <p className="text-xs text-[var(--muted-foreground)]">
        Shortcuts handled by the app shell — this table is read-only. Window keys work in the desktop app even when
        focus is inside a native browser view.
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
