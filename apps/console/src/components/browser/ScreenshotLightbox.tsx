import { useEffect, useState } from "react";
import { Download, Minus, Plus, X } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { triggerDownload } from "../../lib/exportData.js";
import { Button } from "../ui/button.js";

export interface ScreenshotLightboxProps {
  /** Data URL of the captured frame; `null` keeps the lightbox closed. */
  src: string | null;
  alt?: string;
  onClose: () => void;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;

const iconBtn =
  "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:pointer-events-none disabled:opacity-40";

/** File extension matching a data URL's mime type. */
function extForDataUrl(src: string): string {
  return src.startsWith("data:image/jpeg") || src.startsWith("data:image/jpg") ? "jpg" : "png";
}

/**
 * Fullscreen screenshot viewer (browser-agent Phase 4): reuses the
 * MermaidBlock expand pattern — `fixed inset-0 z-50` dialog, Escape to close,
 * width-based zoom (0.25×–4×) with scroll-to-pan — plus a PNG/JPEG download
 * button. Strict OKLCH theme vars only.
 */
export function ScreenshotLightbox({ src, alt = "Browser screenshot", onClose }: ScreenshotLightboxProps) {
  const [zoom, setZoom] = useState(1);

  // Reset zoom whenever a new screenshot opens.
  useEffect(() => {
    if (src) setZoom(1);
  }, [src]);

  // Esc closes the fullscreen viewer.
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [src, onClose]);

  if (!src) return null;

  const download = () => {
    // fetch(dataUrl) → Blob keeps the original bytes (no re-encoding).
    void fetch(src)
      .then((res) => res.blob())
      .then((blob) => {
        triggerDownload(`noodlecup-screenshot-${Date.now()}.${extForDataUrl(src)}`, blob);
      })
      .catch(() => {
        /* data URL fetch failure: silently ignore */
      });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[var(--surface-scrim)]"
      role="dialog"
      aria-modal="true"
      aria-label="Screenshot viewer"
      onClick={onClose}
    >
      <div
        className="flex items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--background)] px-3 py-2"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="text-[12px] font-medium text-[var(--foreground)]">Screenshot</span>
        <span className="hidden text-[11px] text-[var(--muted-foreground)] sm:inline">
          Esc to close — zoom and pan to inspect
        </span>
        <span className="flex-1" />
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Zoom out"
            aria-label="Zoom out"
            className={iconBtn}
            disabled={zoom <= MIN_ZOOM}
            onClick={() => setZoom(Math.max(MIN_ZOOM, zoom - ZOOM_STEP))}
          >
            <Minus className="h-3 w-3" />
          </button>
          <span className="min-w-9 text-center text-[11px] tabular-nums text-[var(--muted-foreground)]">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            title="Zoom in"
            aria-label="Zoom in"
            className={iconBtn}
            disabled={zoom >= MAX_ZOOM}
            onClick={() => setZoom(Math.min(MAX_ZOOM, zoom + ZOOM_STEP))}
          >
            <Plus className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="Reset zoom"
            aria-label="Reset zoom"
            className={cn(iconBtn, zoom !== 1 && "text-[var(--foreground)]")}
            onClick={() => setZoom(1)}
          >
            <span className="text-[10px] font-medium">1:1</span>
          </button>
        </div>
        <Button variant="outline" size="xs" onClick={download} aria-label="Download screenshot">
          <Download className="h-3 w-3" />
          <span>Download</span>
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close screenshot viewer" title="Close (Esc)">
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div className="flex-1 overflow-auto p-4">
        <div className="flex min-h-full items-center justify-center">
          <img
            src={src}
            alt={alt}
            draggable={false}
            className="max-w-none select-none rounded-[var(--radius)] border border-[var(--border-hairline)]"
            style={{ width: `${zoom * 100}%` }}
          />
        </div>
      </div>
    </div>
  );
}
