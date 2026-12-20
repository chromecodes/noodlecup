import { ArrowUp, Square } from "lucide-react";
import { Button } from "./ui/button.js";

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  isRunning,
}: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onStop: () => void;
  isRunning: boolean;
}) {
  return (
    <div className="border-t border-[var(--border-hairline)] bg-[var(--canvas)] px-4 py-3">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-end gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-2 shadow-xs transition focus-within:border-[var(--ring)]">
          <textarea
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                onSend();
              }
            }}
            rows={Math.min(6, Math.max(1, value.split("\n").length))}
            placeholder="Message… (Enter to send, Shift+Enter for newline)"
            className="flex-1 resize-none bg-transparent px-2 py-1 text-sm text-[var(--foreground)] placeholder:text-[var(--subtle-foreground)] outline-none"
          />
          {isRunning ? (
            <Button
              variant="destructiveSolid"
              size="icon"
              className="rounded-xl"
              onClick={onStop}
              title="Stop"
              aria-label="Stop"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </Button>
          ) : (
            <Button
              variant="default"
              size="icon"
              className="rounded-xl"
              disabled={!value.trim()}
              onClick={onSend}
              title="Send"
              aria-label="Send"
            >
              <ArrowUp className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
