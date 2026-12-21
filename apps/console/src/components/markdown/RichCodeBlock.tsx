import { useState, type ReactNode } from "react";
import { CopyButton } from "../CopyButton.js";
import { cn } from "../../lib/cn.js";

export interface RichCodeBlockProps {
  code: string;
  lang?: string;
  /** Highlighted <code> node from rehype-highlight (rendered when not diff-tinted). */
  children?: ReactNode;
  className?: string;
}

function isDiffLine(line: string): boolean {
  return line.startsWith("+") && !line.startsWith("+++")
    || (line.startsWith("-") && !line.startsWith("---"))
    || line.startsWith("@@")
    || line.startsWith("\\ ");
}

/** Header bar (language, Wrap toggle, Copy) + diff line tints via OKLCH color-mix classes. */
export function RichCodeBlock({ code, lang, children, className }: RichCodeBlockProps) {
  const [wrap, setWrap] = useState(false);
  const lines = code.replace(/\n$/, "").split("\n");
  const diff = lang === "diff" || lines.some(isDiffLine);

  return (
    <div className={cn("group/code relative my-2 overflow-hidden rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)]", className)}>
      <div className="flex items-center gap-2 border-b border-[var(--border-hairline)] px-2.5 py-1 text-[11px] text-[var(--muted-foreground)]">
        <span className="font-mono">{lang || "code"}</span>
        <span className="flex-1" />
        <button
          type="button"
          aria-pressed={wrap}
          title="Wrap lines"
          className={cn("cursor-pointer rounded-md px-1.5 py-0.5 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]", wrap && "bg-[var(--state-active)] text-[var(--foreground)]")}
          onClick={() => setWrap(!wrap)}
        >
          Wrap
        </button>
        <CopyButton text={code} label="Copy code" showLabel />
      </div>
      {diff ? (
        <pre className={cn("overflow-x-auto px-0 py-2 font-mono text-[12.5px] leading-relaxed", wrap && "whitespace-pre-wrap break-words")}>
          <code>
            {lines.map((line, i) => (
              <div
                key={i}
                className={cn(
                  "px-3.5",
                  line.startsWith("@@") && "md-diff-hunk",
                  line.startsWith("+") && !line.startsWith("+++") && "md-diff-add",
                  line.startsWith("-") && !line.startsWith("---") && "md-diff-del",
                )}
              >
                {line || " "}
              </div>
            ))}
          </code>
        </pre>
      ) : (
        <div className={cn("[&>pre]:m-0 [&>pre]:overflow-x-auto [&>pre]:rounded-none [&>pre]:border-none", wrap && "[&_pre]:whitespace-pre-wrap [&_pre]:break-words")}>
          {children ?? <pre><code>{code}</code></pre>}
        </div>
      )}
    </div>
  );
}
