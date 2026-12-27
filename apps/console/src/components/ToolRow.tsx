import { useMemo, useState } from "react";
import { Download, FileText, Folder, Maximize2, Pencil, Search, Terminal, Wrench } from "lucide-react";
import { formatToolAction, type ToolCategory } from "../lib/processFormat.js";
import type { TimelineItem } from "../lib/timeline.js";
import { extractToolImages, type ToolImagePreview } from "../lib/toolMedia.js";
import { CopyButton } from "./CopyButton.js";
import { FileReferenceText, type OpenFileInPanelHandler, type OpenInAppHandler } from "./FileReferenceLink.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.js";
import { Dialog, DialogContent } from "./ui/dialog.js";

function CategoryIcon({ category }: { category: ToolCategory }) {
  const cls = "h-3.5 w-3.5 shrink-0 opacity-60";
  switch (category) {
    case "read": return <FileText className={cls} />;
    case "list": return <Folder className={cls} />;
    case "search": return <Search className={cls} />;
    case "command": return <Terminal className={cls} />;
    case "edit": return <Pencil className={cls} />;
    case "other": return <Wrench className={cls} />;
  }
}

export function ToolRow({
  item,
  onOpenFileInPanel,
  onOpenFileReference,
}: {
  item: Extract<TimelineItem, { kind: "tool" }>;
  /** Opens referenced files inside the right-panel Files tab. */
  onOpenFileInPanel?: OpenFileInPanelHandler;
  /** Phase T9 D1: clickable `file:line` references inside output/errors. */
  onOpenFileReference?: OpenInAppHandler;
}) {
  const [open, setOpen] = useState(false);
  const [zoomed, setZoomed] = useState<ToolImagePreview | null>(null);
  const action = formatToolAction(item);
  const images = useMemo(() => extractToolImages(item.output, item.name), [item.output, item.name]);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="px-1 py-0.5 text-[13px] text-[var(--subtle-foreground)] hover:text-[var(--foreground)]">
        <CategoryIcon category={action.category} />
        <span className="shrink-0">{action.verb}</span>
        {action.target ? (
          <span className="min-w-0 truncate text-[var(--muted-foreground)]">{action.target}</span>
        ) : null}
        {item.error ? (
          <span className="shrink-0 text-[11px] text-[var(--destructive-text)] opacity-85">error</span>
        ) : null}
        {!item.done ? (
          <span className="ml-1 h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--attention)]" aria-label="running" />
        ) : null}
      </CollapsibleTrigger>

      {/* Inline screenshot previews — visible even while raw JSON stays collapsed. */}
      {images.length > 0 ? (
        <div className="ml-2 mt-1.5 grid max-w-2xl grid-cols-1 gap-2 sm:grid-cols-2">
          {images.map((img) => (
            <figure
              key={img.id}
              className="group overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)]"
            >
              <button
                type="button"
                onClick={() => setZoomed(img)}
                aria-label={`View screenshot: ${img.alt}`}
                className="relative block w-full cursor-pointer overflow-hidden bg-[var(--canvas)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              >
                <img
                  src={img.src}
                  alt={img.alt}
                  loading="lazy"
                  className="max-h-56 w-full object-contain"
                />
                <span className="pointer-events-none absolute top-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--popover)] text-[var(--foreground)] opacity-0 transition group-hover:opacity-100">
                  <Maximize2 className="h-3 w-3" aria-hidden="true" />
                </span>
              </button>
              <figcaption className="flex items-center gap-1.5 border-t border-[var(--border-hairline)] px-2 py-1 text-[11px] text-[var(--muted-foreground)]">
                <span className="min-w-0 flex-1 truncate">{img.alt}</span>
                {img.path ? <CopyButton text={img.path} label="Copy screenshot path" /> : null}
                <a
                  href={img.src}
                  download={img.downloadName}
                  aria-label={`Download ${img.alt}`}
                  title="Download screenshot"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                </a>
              </figcaption>
            </figure>
          ))}
        </div>
      ) : null}

      <CollapsibleContent className="ml-2 space-y-2 border-l border-[var(--border-hairline)] py-1.5 pl-3 text-xs">
        {item.input ? (
          <pre className="overflow-x-auto rounded-md bg-[var(--surface-recessed)] p-2 font-mono text-[11.5px] text-[var(--muted-foreground)]">
            {item.input}
          </pre>
        ) : null}
        {item.output ? (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-[var(--surface-recessed)] p-2 font-mono text-[11.5px] text-[var(--foreground)]">
            <FileReferenceText
              text={item.output}
              {...(onOpenFileInPanel ? { onOpenFile: onOpenFileInPanel } : {})}
              {...(onOpenFileReference ? { onOpenInApp: onOpenFileReference } : {})}
            />
          </pre>
        ) : null}
        {item.error ? (
          <div className="text-[var(--destructive-text)]">
            <FileReferenceText
              text={item.error}
              {...(onOpenFileInPanel ? { onOpenFile: onOpenFileInPanel } : {})}
              {...(onOpenFileReference ? { onOpenInApp: onOpenFileReference } : {})}
            />
          </div>
        ) : null}
      </CollapsibleContent>

      <Dialog open={zoomed !== null} onOpenChange={(next) => { if (!next) setZoomed(null); }}>
        <DialogContent
          className="max-w-5xl p-4"
          title={zoomed?.alt ?? "Screenshot"}
          onClose={() => setZoomed(null)}
        >
          {zoomed ? (
            <div className="space-y-3">
              <div className="overflow-auto rounded-md border border-[var(--border-hairline)] bg-[var(--canvas)] p-2">
                <img src={zoomed.src} alt={zoomed.alt} className="mx-auto max-h-[72vh] w-auto object-contain" />
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--subtle-foreground)]">
                  {zoomed.path ?? zoomed.mimeType}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {zoomed.path ? <CopyButton text={zoomed.path} label="Copy screenshot path" /> : null}
                  <a
                    href={zoomed.src}
                    download={zoomed.downloadName}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-2 text-xs text-[var(--foreground)] transition hover:bg-[var(--state-hover)]"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    Download
                  </a>
                </div>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </Collapsible>
  );
}
