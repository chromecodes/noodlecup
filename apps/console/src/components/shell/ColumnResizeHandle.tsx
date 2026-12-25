import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Lock, Unlock } from "lucide-react";
import { cn } from "../../lib/cn.js";

export interface ColumnResizeHandleProps {
  /** Current column width in px (drag start anchor). */
  width: number;
  min: number;
  max: number;
  /** `nav` handle sits on the right edge (drag right grows); `sub-actions` on the left edge (drag left grows). */
  side: "nav" | "sub-actions";
  /** Accessible label, e.g. "Resize Module Nav Column". */
  ariaLabel: string;
  onChange: (width: number) => void;
  /** When true, pointer drag and arrow-key resize are disabled (width frozen). */
  locked?: boolean;
  /** Renders the Lock/Unlock icon button on the border edge; omit to hide it. */
  onToggleLock?: () => void;
}

/**
 * Drag-resize handle for the Module Nav Column / Module Sub Actions Column.
 * Pointer capture keeps the drag smooth outside the 4px hit area; the new
 * width is reported on every move and clamped by the caller (shell prefs).
 *
 * When `locked` is true the border stops resizing entirely (`cursor-default`,
 * no drag, no arrow keys) and the Lock icon stays subtly visible with an
 * active foreground tint; while unlocked the Lock/Unlock button fades in on
 * hover/focus of the border strip.
 */
export function ColumnResizeHandle({
  width,
  min,
  max,
  side,
  ariaLabel,
  onChange,
  locked = false,
  onToggleLock,
}: ColumnResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const liveWidthRef = useRef(width);
  liveWidthRef.current = width;

  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (locked) return;
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: width };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (locked) return;
    const drag = dragRef.current;
    if (!drag) return;
    const delta = side === "nav" ? e.clientX - drag.startX : drag.startX - e.clientX;
    onChange(clamp(drag.startWidth + delta));
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* capture already released */
    }
  };

  const lockButton = onToggleLock ? (
    <button
      type="button"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggleLock();
      }}
      aria-label={`${ariaLabel.replace(/^Resize /, locked ? "Unlock " : "Lock ")} for this module`}
      title={locked ? "Unlock width for this module" : "Lock width for this module"}
      aria-pressed={locked}
      className={cn(
        "nc-no-drag absolute top-1/2 left-1/2 z-20 inline-flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--sidebar)] transition outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        locked
          ? "text-[var(--foreground)] opacity-90 hover:opacity-100"
          : "text-[var(--subtle-foreground)] opacity-0 hover:text-[var(--foreground)] group-hover:opacity-100",
      )}
    >
      {locked ? <Lock className="h-3 w-3" aria-hidden /> : <Unlock className="h-3 w-3" aria-hidden />}
    </button>
  ) : null;

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-disabled={locked || undefined}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={(e) => {
        if (locked) return;
        const step = side === "nav" ? 1 : -1;
        if (e.key === "ArrowRight") onChange(clamp(width + 8 * step));
        if (e.key === "ArrowLeft") onChange(clamp(width - 8 * step));
      }}
      className={cn(
        "group nc-no-drag absolute inset-y-0 z-10 w-1 touch-none transition outline-none focus-visible:bg-[var(--state-active)]",
        side === "nav" ? "right-0" : "left-0",
        locked
          ? "cursor-default"
          : cn("cursor-col-resize", dragging ? "bg-[var(--state-active)]" : "hover:bg-[var(--state-hover)]"),
      )}
    >
      {lockButton}
    </div>
  );
}
