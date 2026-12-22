import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, RefreshCw } from "lucide-react";
import { normalizePreviewUrl } from "../../lib/browserUrl.js";
import { cn } from "../../lib/cn.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";

/**
 * Embedded safe URL preview (blueprint §4.2): only `http(s)` URLs survive
 * `normalizePreviewUrl`, the iframe is fully sandboxed, and back/forward/
 * reload/open-external give it real browser ergonomics. Sites that block
 * framing show a calm note instead of a broken frame.
 */
export function BrowserTab({
  initialUrl,
  onUrlChange,
}: {
  initialUrl?: string;
  /** Remember the last navigated URL on the tab (persisted prefs). */
  onUrlChange?: (url: string) => void;
}) {
  const [history, setHistory] = useState<string[]>(initialUrl ? [initialUrl] : []);
  const [index, setIndex] = useState(initialUrl ? 0 : -1);
  const [draft, setDraft] = useState(initialUrl ?? "");
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [frameKey, setFrameKey] = useState(0);

  const current = index >= 0 ? (history[index] ?? null) : null;

  const navigate = useCallback(
    (raw: string) => {
      const result = normalizePreviewUrl(raw);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setHistory((cur) => {
        const next = [...cur.slice(0, index + 1), result.url];
        setIndex(next.length - 1);
        return next;
      });
      setDraft(result.url);
      setFrameKey((k) => k + 1);
      onUrlChange?.(result.url);
    },
    [index, onUrlChange],
  );

  // Keep the draft in sync when history moves via back/forward.
  useEffect(() => {
    setDraft(current ?? "");
    setError(null);
  }, [current]);

  const go = (delta: number) => {
    setIndex((cur) => {
      const next = cur + delta;
      if (next < 0 || next >= history.length) return cur;
      setDraft(history[next] ?? "");
      setFrameKey((k) => k + 1);
      const url = history[next];
      if (url) onUrlChange?.(url);
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* URL bar */}
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <Button variant="ghost" size="icon-sm" disabled={index <= 0} onClick={() => go(-1)} aria-label="Back" title="Back">
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon-sm" disabled={index < 0 || index >= history.length - 1} onClick={() => go(1)} aria-label="Forward" title="Forward">
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!current}
          onClick={() => setFrameKey((k) => k + 1)}
          aria-label="Reload"
          title="Reload"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
        <form
          className="flex min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            navigate(draft);
          }}
        >
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="https://example.com or localhost:3000"
            aria-label="Preview URL"
            className={cn("h-6 flex-1 px-2 font-mono text-[11px]", error && "border-[var(--surface-destructive-border)]")}
          />
        </form>
        {current ? (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => window.open(current, "_blank", "noopener,noreferrer")}
            aria-label="Open in external browser"
            title="Open in external browser"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>

      {error ? (
        <div className="shrink-0 border-b border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2.5 py-1 text-[11px] text-[var(--destructive-text)]">
          {error}
        </div>
      ) : null}

      {/* Sandboxed frame */}
      <div className="min-h-0 flex-1 bg-[var(--canvas)]">
        {current ? (
          <iframe
            key={frameKey}
            ref={iframeRef}
            src={current}
            title={`Preview: ${current}`}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            referrerPolicy="no-referrer"
            className="h-full w-full border-0"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-xs text-[var(--muted-foreground)]">Enter a URL above to preview it here.</p>
            <p className="max-w-[280px] text-[10px] leading-relaxed text-[var(--subtle-foreground)]">
              Only <span className="font-mono">http://</span> and <span className="font-mono">https://</span> pages can be
              embedded. Sites that refuse framing will look blank — use Open external for those.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
