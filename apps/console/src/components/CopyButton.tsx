import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "../lib/cn.js";
import { copyToClipboard } from "../lib/clipboard.js";

export interface CopyButtonProps {
  /** Text to copy, or a getter resolved at click time. */
  text: string | (() => string);
  /** Accessible label / tooltip. Defaults to "Copy". */
  label?: string;
  /** Show a text label next to the icon. */
  showLabel?: boolean;
  className?: string;
}

/** Single shared copy button used everywhere (messages, code, tables, diagrams, charts, math, analysis). */
export function CopyButton({ text, label = "Copy", showLabel = false, className }: CopyButtonProps) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const title = status === "copied" ? "Copied" : status === "failed" ? "Copy failed" : label;

  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-1.5 py-1 text-[11px] leading-none text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
        status === "failed" && "text-[var(--destructive-text)]",
        className,
      )}
      onClick={() => {
        const value = typeof text === "function" ? text() : text;
        void copyToClipboard(value).then((ok) => {
          setStatus(ok ? "copied" : "failed");
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setStatus("idle"), 1400);
        });
      }}
    >
      {status === "copied" ? <Check className="h-3 w-3 text-[var(--success)]" /> : <Copy className="h-3 w-3" />}
      {showLabel ? <span>{status === "copied" ? "Copied" : status === "failed" ? "Failed" : label}</span> : null}
    </button>
  );
}
