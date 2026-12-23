import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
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
}

/**
 * Drag-resize handle for the Module Nav Column / Module Sub Actions Column.
 * Pointer capture keeps the drag smooth outside the 4px hit area; the new
 * width is reported on every move and clamped by the caller (shell prefs).
 */
export function ColumnResizeHandle({ width, min, max, side, ariaLabel, onChange }: ColumnResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const liveWidthRef = useRef(width);
  liveWidthRef.current = width;

  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: width };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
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

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={(e) => {
        const step = side === "nav" ? 1 : -1;
        if (e.key === "ArrowRight") onChange(clamp(width + 8 * step));
        if (e.key === "ArrowLeft") onChange(clamp(width - 8 * step));
      }}
      className={cn(
        "nc-no-drag absolute inset-y-0 z-10 w-1 cursor-col-resize touch-none transition outline-none focus-visible:bg-[var(--state-active)]",
        side === "nav" ? "right-0" : "left-0",
        dragging ? "bg-[var(--state-active)]" : "hover:bg-[var(--state-hover)]",
      )}
    />
  );
}
