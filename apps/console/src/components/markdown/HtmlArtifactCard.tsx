import { useEffect, useState } from "react";
import { Copy, Download, ExternalLink, FileCode2, Maximize2 } from "lucide-react";
import { api } from "../../api.js";
import { CopyButton } from "../CopyButton.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";

const DEFAULT_HEIGHT_PX = 320;
const FULLSCREEN_HEIGHT_PX = 640;

/**
 * Copy affordance for artifact HTML source. Server-stored artifacts fetch
 * their (immutable, ≤512 KB) source once on load, then hand the shared
 * `CopyButton` a real string; inline fences already have the source. While
 * the source is unavailable the button stays honestly disabled — never a
 * fake copy of an empty string.
 */
function ArtifactCopyButton({
  artifactId,
  inlineHtml,
}: {
  artifactId?: string;
  inlineHtml?: string;
}) {
  const [source, setSource] = useState<string | null>(inlineHtml ?? null);

  useEffect(() => {
    if (artifactId === undefined || inlineHtml !== undefined) return undefined;
    let cancelled = false;
    void api
      .artifactSource(artifactId)
      .then((res) => {
        if (!cancelled && res.ok) setSource(res.data);
      })
      .catch(() => {
        /* stays unavailable — honest disabled state */
      });
    return () => {
      cancelled = true;
    };
  }, [artifactId, inlineHtml]);

  if (source === null) {
    return (
      <span
        title="HTML source not available"
        aria-label="Copy HTML source (unavailable)"
        className="inline-flex cursor-not-allowed items-center gap-1 rounded-md border border-[var(--border-hairline)] px-1.5 py-1 text-[11px] leading-none text-[var(--subtle-foreground)] opacity-40"
      >
        <Copy className="h-3 w-3" />
      </span>
    );
  }
  return <CopyButton text={source} label="Copy HTML source" />;
}

/**
 * T9.1 — Sandboxed HTML artifact renderer.
 *
 * Security contract (plan §3 T9.1): the preview iframe gets
 * `sandbox="allow-scripts"` and explicitly NEVER `allow-same-origin` — the
 * artifact runs in an opaque origin, so it cannot touch cookies, storage, or
 * the console's own origin even though scripts execute. The server also
 * serves artifacts under a strict CSP (`connect-src 'none'`).
 *
 * Two modes:
 * - `previewUrl` (+ `artifactId`): server-stored artifact (timeline event).
 * - `html`: inline source (```html-artifact fence) rendered via `srcDoc`.
 */
export function HtmlArtifactCard({
  artifactId,
  title,
  previewUrl,
  html,
  heightPx,
}: {
  artifactId?: string;
  title: string;
  previewUrl?: string;
  html?: string;
  heightPx?: number | null;
}) {
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const height =
    heightPx !== null && heightPx !== undefined && Number.isFinite(heightPx) && heightPx > 0
      ? Math.min(heightPx, 2000)
      : DEFAULT_HEIGHT_PX;
  const src = previewUrl ?? (artifactId !== undefined ? api.artifactPreviewUrl(artifactId) : undefined);

  const iframe = (frameHeight: number, frameTitle: string) => (
    <iframe
      // SECURITY: allow-scripts only — never allow-same-origin (opaque origin).
      sandbox="allow-scripts"
      src={src}
      srcDoc={html}
      title={frameTitle}
      className="w-full rounded-b-[var(--radius)] border-0 bg-[var(--surface-recessed)]"
      style={{ height: frameHeight }}
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  );

  return (
    <div className="overflow-hidden rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)]">
      {/* Compact header bar */}
      <div className="flex items-center gap-2 border-b border-[var(--border-hairline)] px-2.5 py-1.5">
        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--foreground)]" title={title}>
          {title}
        </span>
        <ArtifactCopyButton {...(artifactId !== undefined ? { artifactId } : {})} {...(html !== undefined ? { inlineHtml: html } : {})} />
        {artifactId !== undefined ? (
          <a
            href={api.artifactImageUrl(artifactId)}
            download={`${title.replace(/[^\w.-]+/g, "-").slice(0, 60) || "artifact"}.png`}
            title="Download rendered PNG"
            aria-label="Download rendered PNG"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-1.5 py-1 text-[11px] leading-none text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
          >
            <Download className="h-3 w-3" />
          </a>
        ) : null}
        {src !== undefined ? (
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            title="Open artifact source in a new tab"
            aria-label="Open artifact source in a new tab"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-1.5 py-1 text-[11px] leading-none text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
          >
            <ExternalLink className="h-3 w-3" />
          </a>
        ) : null}
        <button
          type="button"
          title="Open fullscreen"
          aria-label="Open artifact fullscreen"
          onClick={() => setFullscreenOpen(true)}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-1.5 py-1 text-[11px] leading-none text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
        >
          <Maximize2 className="h-3 w-3" />
        </button>
      </div>

      {iframe(height, `${title} (sandboxed preview)`)}

      <Dialog open={fullscreenOpen} onOpenChange={setFullscreenOpen}>
        <DialogContent title={title} className="max-w-4xl">
          <DialogDescription className="mb-2">
            Sandboxed preview — scripts run in an opaque origin with no access to this console.
          </DialogDescription>
          {iframe(FULLSCREEN_HEIGHT_PX, `${title} (fullscreen sandboxed preview)`)}
        </DialogContent>
      </Dialog>
    </div>
  );
}
