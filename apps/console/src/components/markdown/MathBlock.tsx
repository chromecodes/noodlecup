import { memo, useEffect, useState } from "react";
import { CopyButton } from "../CopyButton.js";
import { cn } from "../../lib/cn.js";

export interface MathBlockProps {
  tex: string;
  display?: boolean;
  /** While streaming with an unclosed fence/delimiter, show a calm placeholder. */
  defer?: boolean;
}

/** Lazy KaTeX renderer: `katex` is dynamic-imported only when math is present. Memoized against streaming re-renders. */
export const MathBlock = memo(function MathBlock({ tex, display = false, defer = false }: MathBlockProps) {
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (defer) return;
    let cancelled = false;
    void import("katex")
      .then((mod) => {
        if (cancelled) return;
        const katex = (mod as { default?: typeof import("katex").default }).default ?? (mod as unknown as typeof import("katex").default);
        try {
          setHtml(katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: false }));
        } catch { setFailed(true); }
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [tex, display, defer]);

  if (defer) {
    return <span className="nc-shimmer-text text-[var(--muted-foreground)]">Preparing formula…</span>;
  }
  if (failed || html === null) {
    if (failed) {
      return (
        <span className="group/math relative inline-flex items-center gap-1 font-mono text-[var(--muted-foreground)]">
          {tex}
          <CopyButton text={tex} label="Copy LaTeX" className="opacity-0 transition group-hover/math:opacity-100" />
        </span>
      );
    }
    return <span className="nc-shimmer-text text-[var(--muted-foreground)]">Preparing formula…</span>;
  }
  return (
    <span className={cn("group/math relative text-[var(--foreground)]", display && "my-2 block text-center")}>
      <span dangerouslySetInnerHTML={{ __html: html }} />
      <CopyButton text={tex} label="Copy LaTeX" className="absolute right-0 top-0 opacity-0 transition group-hover/math:opacity-100" />
    </span>
  );
});
