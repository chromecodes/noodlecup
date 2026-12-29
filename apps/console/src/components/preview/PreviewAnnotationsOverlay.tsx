import { useCallback, useEffect, useRef, useState } from "react";
import { Pencil, Pin, Send, Trash2 } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { CopyButton } from "../CopyButton.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";
import {
  clampAnnotationRect,
  createAnnotation,
  formatAnnotationsMarkdown,
  MAX_ANNOTATION_NOTE_LENGTH,
  type PreviewAnnotation,
} from "../../lib/previewAnnotations.js";

/**
 * Interactive annotation overlay for preview surfaces
 * (webhooks-tool-profiles-and-ui-debug blueprint §4). Pure presentational
 * sibling of `lib/previewAnnotations.ts` — all state lives in the parent.
 *
 * Safety contract (T3 bug 29664): every pointer/keyboard event on this
 * overlay **stops propagation** so pinning can never trigger dialogs or
 * handlers on the underlying previewed page. Colors come exclusively from
 * CSS `var(--…)` tokens; no native controls, no `window.confirm` (delete is
 * a two-step in-place confirm on the pin's edit card).
 */

export interface PreviewAnnotationsOverlayProps {
  annotations: readonly PreviewAnnotation[];
  /** Click or drag on the surface (percent coords, already clamped). */
  onCreate: (annotation: PreviewAnnotation) => void;
  onUpdate: (id: string, patch: Partial<Pick<PreviewAnnotation, "note">>) => void;
  onRemove: (id: string) => void;
  /** Optional composer hand-off (blueprint seam); omit to hide the action. */
  onSendToComposer?: (markdown: string) => void;
  surfaceLabel?: string;
  imageUrl?: string | null;
  className?: string;
}

interface DragState {
  startX: number;
  startY: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Below this drag distance (percent), a pointer gesture is a click-pin. */
const CLICK_SLOP_PCT = 0.8;

export function PreviewAnnotationsOverlay({
  annotations,
  onCreate,
  onUpdate,
  onRemove,
  onSendToComposer,
  surfaceLabel = "Preview",
  imageUrl = null,
  className,
}: PreviewAnnotationsOverlayProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");

  const surfaceRect = useCallback((): { left: number; top: number; width: number; height: number } | null => {
    const el = rootRef.current;
    if (el === null) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }, []);

  const toPercent = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } | null => {
      const rect = surfaceRect();
      if (rect === null) return null;
      return {
        x: ((clientX - rect.left) / rect.width) * 100,
        y: ((clientY - rect.top) / rect.height) * 100,
      };
    },
    [surfaceRect],
  );

  // Escape closes the inline editor; keys never reach the underlying page.
  useEffect(() => {
    if (editingId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setEditingId(null);
        setConfirmingDeleteId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [editingId]);

  const halt = (event: { stopPropagation: () => void; preventDefault?: () => void }) => {
    event.stopPropagation();
    event.preventDefault?.();
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    halt(event);
    if (event.button !== 0) return;
    const point = toPercent(event.clientX, event.clientY);
    if (point === null) return;
    setEditingId(null);
    setConfirmingDeleteId(null);
    setDrag({ startX: point.x, startY: point.y, x: point.x, y: point.y, width: 0, height: 0 });
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag === null) return;
    event.stopPropagation();
    const point = toPercent(event.clientX, event.clientY);
    if (point === null) return;
    setDrag({
      ...drag,
      x: Math.min(drag.startX, point.x),
      y: Math.min(drag.startY, point.y),
      width: Math.abs(point.x - drag.startX),
      height: Math.abs(point.y - drag.startY),
    });
  };

  const commitDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag === null) return;
    event.stopPropagation();
    const current = drag;
    setDrag(null);
    const isClick = current.width < CLICK_SLOP_PCT && current.height < CLICK_SLOP_PCT;
    const ann = createAnnotation(
      isClick
        ? { x: current.startX, y: current.startY }
        : { x: current.x, y: current.y, width: current.width, height: current.height },
    );
    onCreate(ann);
    setEditingId(ann.id);
    setNoteDraft("");
  };

  const openEditor = (ann: PreviewAnnotation) => {
    setEditingId(ann.id);
    setNoteDraft(ann.note);
    setConfirmingDeleteId(null);
  };

  const editing = editingId !== null ? (annotations.find((a) => a.id === editingId) ?? null) : null;
  const markdown = formatAnnotationsMarkdown(annotations, { surfaceLabel, imageUrl });

  return (
    <div
      ref={rootRef}
      className={cn("absolute inset-0", className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={commitDrag}
      onPointerCancel={() => setDrag(null)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      role="application"
      aria-label={`${surfaceLabel} annotation surface`}
      data-testid="preview-annotations-overlay"
    >
      {drag !== null && drag.width >= CLICK_SLOP_PCT && drag.height >= CLICK_SLOP_PCT ? (
        <div
          aria-hidden
          className="pointer-events-none absolute border-2 border-dashed border-[var(--primary)] bg-[var(--primary)]/10"
          style={{
            left: `${drag.x}%`,
            top: `${drag.y}%`,
            width: `${drag.width}%`,
            height: `${drag.height}%`,
          }}
        />
      ) : null}

      {annotations.map((ann) => {
        const isEditing = editingId === ann.id;
        const isConfirming = confirmingDeleteId === ann.id;
        return (
          <div key={ann.id}>
            <button
              type="button"
              aria-label={ann.note.trim().length > 0 ? `Annotation: ${ann.note}` : `Annotation at ${Math.round(ann.x)}%, ${Math.round(ann.y)}%`}
              title={ann.note.trim().length > 0 ? ann.note : "Edit annotation"}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                openEditor(ann);
              }}
              className={cn(
                "absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border shadow-md transition",
                isEditing
                  ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "border-[var(--border)] bg-[var(--popover)] text-[var(--foreground)] hover:border-[var(--primary)]",
              )}
              style={{ left: `${ann.x}%`, top: `${ann.y}%` }}
            >
              <Pin className="h-3.5 w-3.5" aria-hidden />
            </button>

            {/* Selected pin's region outline */}
            {isEditing ? (
              <div
                aria-hidden
                className="pointer-events-none absolute border-2 border-[var(--primary)] bg-[var(--primary)]/5"
                style={{ left: `${ann.x}%`, top: `${ann.y}%`, width: `${ann.width}%`, height: `${ann.height}%` }}
              />
            ) : null}

            {isEditing ? (
              <div
                className="absolute z-10 w-64 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--popover)] p-2.5 shadow-xl"
                style={{
                  left: `${clampAnnotationRect({ x: ann.x, y: ann.y, width: 0.1, height: 0.1 }).x}%`,
                  top: `${ann.y}%`,
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <Input
                  autoFocus
                  value={noteDraft}
                  maxLength={MAX_ANNOTATION_NOTE_LENGTH}
                  placeholder="Describe the issue…"
                  aria-label="Annotation note"
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      onUpdate(ann.id, { note: noteDraft });
                      setEditingId(null);
                    }
                  }}
                  className="mb-2 h-8 text-xs"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="secondary"
                    className="h-7 px-2 text-[11px]"
                    onClick={() => {
                      onUpdate(ann.id, { note: noteDraft });
                      setEditingId(null);
                    }}
                  >
                    <Pencil className="h-3 w-3" aria-hidden />
                    Save
                  </Button>
                  <CopyButton text={formatAnnotationsMarkdown([ann], { surfaceLabel, imageUrl })} label="Copy pin" />
                  {isConfirming ? (
                    <>
                      <Button
                        variant="destructive"
                        className="h-7 px-2 text-[11px]"
                        onClick={() => {
                          onRemove(ann.id);
                          setEditingId(null);
                          setConfirmingDeleteId(null);
                        }}
                      >
                        <Trash2 className="h-3 w-3" aria-hidden />
                        Confirm delete
                      </Button>
                      <Button
                        variant="ghost"
                        className="h-7 px-2 text-[11px]"
                        onClick={() => setConfirmingDeleteId(null)}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="ghost"
                      className="h-7 px-2 text-[11px] text-[var(--destructive-text)]"
                      onClick={() => setConfirmingDeleteId(ann.id)}
                    >
                      <Trash2 className="h-3 w-3" aria-hidden />
                      Delete
                    </Button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        );
      })}

      <div
        className="absolute bottom-2 left-2 z-10 flex items-center gap-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--popover)] px-2 py-1.5 text-[11px] text-[var(--muted-foreground)] shadow-md"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <span>{annotations.length === 1 ? "1 pin" : `${annotations.length} pins`}</span>
        <CopyButton text={markdown} label="Copy all as markdown" />
        {onSendToComposer !== undefined ? (
          <Button
            variant="ghost"
            className="h-6 gap-1 px-1.5 text-[11px]"
            title="Send annotations to the composer"
            onClick={() => onSendToComposer(markdown)}
          >
            <Send className="h-3 w-3" aria-hidden />
            Send
          </Button>
        ) : null}
      </div>
    </div>
  );
}
