import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn.js";

export interface TooltipProps {
  /** Tooltip text rendered in the floating bubble. Empty string disables it. */
  content: string;
  side?: "top" | "bottom";
  children: ReactNode;
  className?: string;
}

/**
 * Accessible, viewport-safe custom tooltip using strict OKLCH tokens.
 * Opens on pointer hover or keyboard `focus-visible`, closes on leave, blur,
 * or Escape, and portals to `document.body` so overflow-hidden toolbars never
 * clip it.
 */
export function Tooltip({ content, side = "top", children, className }: TooltipProps) {
  const id = useId();
  const triggerRef = useRef<HTMLSpanElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; placement: "top" | "bottom" } | null>(null);

  useLayoutEffect(() => {
    if (!open || !content) {
      setPos(null);
      return;
    }
    const trigger = triggerRef.current;
    const bubble = bubbleRef.current;
    if (!trigger || !bubble) return;

    const tr = trigger.getBoundingClientRect();
    const br = bubble.getBoundingClientRect();
    const gap = 6;
    const margin = 8;

    let placement: "top" | "bottom" = side;
    if (side === "top" && tr.top - br.height - gap < margin) placement = "bottom";
    if (side === "bottom" && tr.bottom + br.height + gap > window.innerHeight - margin) placement = "top";

    const rawTop = placement === "top" ? tr.top - br.height - gap : tr.bottom + gap;
    const top = Math.min(Math.max(rawTop, margin), Math.max(margin, window.innerHeight - br.height - margin));
    const rawLeft = tr.left + tr.width / 2 - br.width / 2;
    const left = Math.min(Math.max(rawLeft, margin), Math.max(margin, window.innerWidth - br.width - margin));
    setPos({ top, left, placement });
  }, [open, content, side]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  if (!content) return <>{children}</>;

  return (
    <span
      ref={triggerRef}
      className={cn("inline-flex items-center", className)}
      aria-describedby={open ? id : undefined}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={(e) => {
        if (e.target instanceof Element && e.target.matches(":focus-visible")) setOpen(true);
      }}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open
        ? createPortal(
            <div
              ref={bubbleRef}
              id={id}
              role="tooltip"
              style={
                pos
                  ? { top: pos.top, left: pos.left }
                  : { top: -9999, left: -9999, visibility: "hidden" }
              }
              className="pointer-events-none fixed z-[80] max-w-[240px] rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 py-1 text-[11px] leading-snug font-medium text-[var(--foreground)] shadow-md"
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
