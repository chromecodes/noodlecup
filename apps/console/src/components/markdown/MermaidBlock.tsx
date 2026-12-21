import { useEffect, useId, useState } from "react";
import { Maximize2, Minus, Plus, X } from "lucide-react";
import { CopyButton } from "../CopyButton.js";
import { RichCodeBlock } from "./RichCodeBlock.js";
import { cn } from "../../lib/cn.js";

export interface MermaidBlockProps {
  code: string;
  defer?: boolean;
}

/** Lazy Mermaid renderer: dynamic `import("mermaid")` in its own Vite chunk. */
export function MermaidBlock({ code, defer = false }: MermaidBlockProps) {
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<"preview" | "source">("preview");
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    if (defer) return;
    let cancelled = false;
    void import("mermaid")
      .then(async (mod) => {
        if (cancelled) return;
        const mermaid = mod.default;
        const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");
        mermaid.initialize({
          startOnLoad: false,
          theme: "base",
          themeVariables: dark
            ? { background: "transparent", primaryColor: "var(--surface-recessed)", primaryTextColor: "var(--foreground)", lineColor: "var(--muted-foreground)", textColor: "var(--foreground)" }
            : { background: "transparent", primaryTextColor: "var(--foreground)", lineColor: "var(--muted-foreground)", textColor: "var(--foreground)" },
        });
        try {
          const out = await mermaid.render(`mermaid-${rawId}`, code);
          if (!cancelled) setSvg(out.svg);
        } catch { if (!cancelled) setError(true); }
      })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [code, defer, rawId]);

  if (defer) {
    return (
      <div className="my-2 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3.5 py-3">
        <span className="nc-shimmer-text">Drawing diagram…</span>
      </div>
    );
  }
  if (error || !svg) {
    return (
      <div>
        {error ? <div className="mb-1 text-xs text-[var(--muted-foreground)]">Invalid diagram source</div> : null}
        <RichCodeBlock code={code} lang="mermaid" />
      </div>
    );
  }

  const preview = (
    <div className="overflow-auto px-3 py-2.5" style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }}>
      <div dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );

  return (
    <div className="group/mermaid relative my-2 overflow-hidden rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)]">
      <div className="flex items-center gap-2 border-b border-[var(--border-hairline)] px-2.5 py-1 text-[11px] text-[var(--muted-foreground)]">
        <span>Diagram</span>
        <div className="flex overflow-hidden rounded-md border border-[var(--border-hairline)]">
          {(["preview", "source"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              className={cn("cursor-pointer px-2 py-0.5 capitalize transition hover:bg-[var(--state-hover)]", tab === t && "bg-[var(--state-active)] text-[var(--foreground)]")}
              onClick={() => setTab(t)}
            >
              {t}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <button type="button" title="Zoom out" aria-label="Zoom out" className="cursor-pointer rounded-md p-1 hover:bg-[var(--state-hover)]" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}><Minus className="h-3 w-3" /></button>
        <button type="button" title="Zoom in" aria-label="Zoom in" className="cursor-pointer rounded-md p-1 hover:bg-[var(--state-hover)]" onClick={() => setZoom((z) => Math.min(3, z + 0.25))}><Plus className="h-3 w-3" /></button>
        <button type="button" title="Expand" aria-label="Expand diagram" className="cursor-pointer rounded-md p-1 hover:bg-[var(--state-hover)]" onClick={() => setExpanded(true)}><Maximize2 className="h-3 w-3" /></button>
        <CopyButton text={svg} label="Copy SVG" />
        <CopyButton text={code} label="Copy source" />
      </div>
      {tab === "preview" ? preview : <RichCodeBlock code={code} lang="mermaid" className="my-0 rounded-none border-none" />}
      {expanded ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--surface-scrim)] p-6" role="dialog" aria-modal="true" aria-label="Diagram">
          <div className="max-h-full w-full max-w-4xl overflow-auto rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--card)] p-4">
            <div className="mb-2 flex items-center">
              <span className="text-sm font-medium">Diagram</span>
              <span className="flex-1" />
              <CopyButton text={svg} label="Copy SVG" />
              <button type="button" aria-label="Close" className="cursor-pointer rounded-md p-1 hover:bg-[var(--state-hover)]" onClick={() => setExpanded(false)}><X className="h-4 w-4" /></button>
            </div>
            {preview}
          </div>
        </div>
      ) : null}
    </div>
  );
}
