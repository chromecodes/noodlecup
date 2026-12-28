import { memo, useEffect, useId, useMemo, useState } from "react";
import { ArrowDown, ArrowRight, Maximize2, Minus, Plus, Scan, X } from "lucide-react";
import { CopyButton } from "../CopyButton.js";
import { RichCodeBlock } from "./RichCodeBlock.js";
import { parseMermaidDirection, withMermaidDirection, type MermaidDirection } from "./mermaidDirection.js";
import { sharedMermaidSvgCache, type MermaidThemeKey } from "./mermaidCache.js";
import { cn } from "../../lib/cn.js";

function readDocumentTheme(): MermaidThemeKey {
  return typeof document !== "undefined" && document.documentElement.classList.contains("dark")
    ? "dark"
    : "light";
}

let lastInitializedTheme: MermaidThemeKey | null = null;

export interface MermaidBlockProps {
  code: string;
  defer?: boolean;
}

function ZoomControls({ zoom, onZoom }: { zoom: number; onZoom: (z: number) => void }) {
  const btn = "cursor-pointer rounded-md p-1 hover:bg-[var(--state-hover)]";
  return (
    <>
      <button type="button" title="Zoom out" aria-label="Zoom out" className={btn} onClick={() => onZoom(Math.max(0.25, zoom - 0.25))}><Minus className="h-3 w-3" /></button>
      <span className="min-w-9 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
      <button type="button" title="Zoom in" aria-label="Zoom in" className={btn} onClick={() => onZoom(Math.min(4, zoom + 0.25))}><Plus className="h-3 w-3" /></button>
      <button type="button" title="Fit to width" aria-label="Fit to width" className={btn} onClick={() => onZoom(1)}><Scan className="h-3 w-3" /></button>
    </>
  );
}

/** Direction swap: flow left-to-right (LR) or top-to-bottom (TB), flowchart/graph only. */
function DirectionToggle({ dir, onSwap }: { dir: MermaidDirection; onSwap: (d: MermaidDirection) => void }) {
  const btn = (active: boolean) =>
    cn("cursor-pointer rounded px-1.5 py-0.5 transition hover:bg-[var(--state-hover)]", active && "bg-[var(--state-active)] text-[var(--foreground)]");
  return (
    <span className="flex items-center gap-0.5" role="group" aria-label="Diagram direction">
      <button type="button" title="Flow left-to-right" aria-label="Flow left-to-right" aria-pressed={dir === "LR"} className={btn(dir === "LR")} onClick={() => onSwap("LR")}>
        <ArrowRight className="h-3 w-3" />
      </button>
      <button type="button" title="Flow top-to-bottom" aria-label="Flow top-to-bottom" aria-pressed={dir === "TB"} className={btn(dir === "TB")} onClick={() => onSwap("TB")}>
        <ArrowDown className="h-3 w-3" />
      </button>
    </span>
  );
}

/**
 * BB-style mermaid block: borderless/transparent process surface with a
 * quiet floating hover toolbar (direction · preview/source · zoom · expand · copy).
 * Lazy: dynamic `import("mermaid")` in its own Vite chunk. Memoized so
 * streaming re-renders never remount/remake it.
 */
export const MermaidBlock = memo(function MermaidBlock({ code, defer = false }: MermaidBlockProps) {
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const sourceDir = useMemo(() => parseMermaidDirection(code), [code]);
  const [dirOverride, setDirOverride] = useState<MermaidDirection | null>(null);
  const effectiveDir: MermaidDirection | null = dirOverride ?? sourceDir;
  const effectiveCode = useMemo(
    () => (effectiveDir ? withMermaidDirection(code, effectiveDir) : code),
    [code, effectiveDir],
  );

  const [theme, setTheme] = useState<MermaidThemeKey>(readDocumentTheme);
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      const next = readDocumentTheme();
      setTheme((cur) => (cur === next ? cur : next));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  const cacheKey = `${theme}:${effectiveCode}`;
  const [rendered, setRendered] = useState<{ key: string; code: string; svg: string } | null>(() => {
    const hit = sharedMermaidSvgCache.get(theme, effectiveCode);
    return hit ? { key: cacheKey, code: effectiveCode, svg: hit } : null;
  });
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [tab, setTab] = useState<"preview" | "source">("preview");
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [expandZoom, setExpandZoom] = useState(1);

  useEffect(() => {
    if (defer) return;
    const cached = sharedMermaidSvgCache.get(theme, effectiveCode);
    if (cached !== null) {
      setRendered((prev) =>
        prev && prev.key === cacheKey && prev.svg === cached ? prev : { key: cacheKey, code: effectiveCode, svg: cached },
      );
      setFailedKey((prev) => (prev === cacheKey ? null : prev));
      return;
    }
    let cancelled = false;
    // Never hang forever on a pending placeholder: fall back to source.
    const timer = setTimeout(() => { if (!cancelled) setFailedKey(cacheKey); }, 15000);
    void import("mermaid")
      .then(async (mod) => {
        if (cancelled) return;
        const mermaid = mod.default;
        if (lastInitializedTheme !== theme) {
          lastInitializedTheme = theme;
          mermaid.initialize({
            startOnLoad: false,
            theme: "base",
            // Clean BB monochrome zinc: transparent node fills, hairline borders.
            // rgb() values (mermaid's parser rejects CSS var()/oklch); no hex.
            // Author classDef fills are overridden by .mermaid-svg CSS in index.css.
            themeVariables:
              theme === "dark"
                ? {
                    background: "transparent",
                    primaryColor: "rgba(0,0,0,0)",
                    secondaryColor: "rgba(0,0,0,0)",
                    tertiaryColor: "rgba(0,0,0,0)",
                    primaryBorderColor: "rgb(63,63,70)",
                    nodeBorder: "rgb(63,63,70)",
                    primaryTextColor: "rgb(228,228,231)",
                    textColor: "rgb(228,228,231)",
                    lineColor: "rgb(161,161,170)",
                    edgeLabelBackground: "rgba(0,0,0,0)",
                    clusterBkg: "rgba(0,0,0,0)",
                    clusterBorder: "rgb(63,63,70)",
                  }
                : {
                    background: "transparent",
                    primaryColor: "rgba(0,0,0,0)",
                    secondaryColor: "rgba(0,0,0,0)",
                    tertiaryColor: "rgba(0,0,0,0)",
                    primaryBorderColor: "rgb(212,212,216)",
                    nodeBorder: "rgb(212,212,216)",
                    primaryTextColor: "rgb(24,24,27)",
                    textColor: "rgb(24,24,27)",
                    lineColor: "rgb(113,113,122)",
                    edgeLabelBackground: "rgba(0,0,0,0)",
                    clusterBkg: "rgba(0,0,0,0)",
                    clusterBorder: "rgb(212,212,216)",
                  },
          });
        }
        try {
          const out = await mermaid.render(`mermaid-${rawId}`, effectiveCode);
          if (!cancelled) {
            clearTimeout(timer);
            sharedMermaidSvgCache.set(theme, effectiveCode, out.svg);
            setRendered({ key: cacheKey, code: effectiveCode, svg: out.svg });
          }
        } catch { if (!cancelled) { clearTimeout(timer); setFailedKey(cacheKey); } }
      })
      .catch(() => { if (!cancelled) { clearTimeout(timer); setFailedKey(cacheKey); } });
    return () => { cancelled = true; clearTimeout(timer); };
  }, [effectiveCode, theme, cacheKey, defer, rawId]);

  // Esc closes the fullscreen viewer.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const failed = failedKey === cacheKey;
  const svg = rendered?.svg ?? null;
  const swapping = rendered !== null && rendered.key !== cacheKey;

  if (defer) {
    return (
      <div className="my-2 px-1 py-2">
        <span className="nc-shimmer-text text-[13px]">Drawing diagram…</span>
      </div>
    );
  }
  if (!svg && failed) {
    return (
      <div>
        <div className="mb-1 text-xs text-[var(--muted-foreground)]">Invalid diagram source</div>
        <RichCodeBlock code={code} lang="mermaid" />
      </div>
    );
  }
  if (!svg) {
    return (
      <div className="my-2 px-1 py-6">
        <span className="nc-shimmer-text text-[13px]">Drawing diagram…</span>
      </div>
    );
  }

  // Width-based zoom (not CSS transform): the scroll area grows/shrinks with
  // the diagram — zoom+ pans/scrolls left-to-right. SVG fills its container.
  const sizedPreview = (z: number) => (
    <div className="mx-auto" style={{ width: `${z * 100}%` }}>
      <div className="mermaid-svg block w-full [&>svg]:block [&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );

  const toolbar = (zoomValue: number, onZoom: (z: number) => void, inFullscreen: boolean) => (
    <div className="flex items-center gap-1 text-[11px] text-[var(--muted-foreground)]">
      {sourceDir ? (
        <DirectionToggle
          dir={effectiveDir ?? sourceDir}
          onSwap={(d) => setDirOverride(d === sourceDir ? null : d)}
        />
      ) : null}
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
      <ZoomControls zoom={zoomValue} onZoom={onZoom} />
      {inFullscreen ? null : (
        <button type="button" title="Expand" aria-label="Expand diagram" className="cursor-pointer rounded-md p-1 hover:bg-[var(--state-hover)]" onClick={() => { setExpandZoom(1); setExpanded(true); }}><Maximize2 className="h-3 w-3" /></button>
      )}
      <CopyButton text={svg} label="Copy SVG" />
      <CopyButton text={code} label="Copy source" />
      {inFullscreen ? (
        <button type="button" aria-label="Close" title="Close (Esc)" className="cursor-pointer rounded-md p-1 hover:bg-[var(--state-hover)]" onClick={() => setExpanded(false)}><X className="h-4 w-4" /></button>
      ) : null}
    </div>
  );

  return (
    <div className="group/mermaid relative my-2">
      {/* BB-style quiet floating toolbar: appears on hover/focus only. */}
      <div className="absolute top-0 right-0 z-10 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--popover)] px-1.5 py-1 opacity-0 shadow-sm transition group-hover/mermaid:opacity-100 focus-within:opacity-100">
        {toolbar(zoom, setZoom, false)}
      </div>
      {swapping ? (
        <div className="absolute top-1 left-1 z-10 rounded-md border border-[var(--border-hairline)] bg-[var(--popover)] px-2 py-0.5 text-[11px]">
          <span className="nc-shimmer-text">Re-drawing…</span>
        </div>
      ) : null}
      {tab === "preview" ? (
        <div className="max-h-[480px] overflow-auto px-1 py-1">{sizedPreview(zoom)}</div>
      ) : (
        <RichCodeBlock code={code} lang="mermaid" className="my-0" />
      )}
      {expanded ? (
        <div className="fixed inset-0 z-50 flex flex-col bg-[var(--canvas)] text-[var(--foreground)]" role="dialog" aria-modal="true" aria-label="Diagram">
          <div className="flex items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-2">
            <span className="text-[12px] font-medium">Diagram</span>
            <span className="text-[11px] text-[var(--muted-foreground)]">Fullscreen — scroll to pan, Esc to close</span>
            <span className="flex-1" />
            {toolbar(expandZoom, setExpandZoom, true)}
          </div>
          <div className="flex-1 overflow-auto p-4">{sizedPreview(expandZoom)}</div>
        </div>
      ) : null}
    </div>
  );
});
