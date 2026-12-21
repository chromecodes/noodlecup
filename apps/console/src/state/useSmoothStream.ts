import { useEffect, useRef, useState } from "react";
import { nextRevealLength } from "../lib/smoothStream.js";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}

/**
 * Smoothly reveals `text` letter-by-letter with rAF-paced adaptive reveal
 * while `streaming` is true, then gracefully finishes the remaining tail.
 *
 * Items that mount already finished (`streaming === false`, e.g. replayed
 * history) render immediately with zero animation, and so does everything
 * when the user prefers reduced motion.
 */
export function useSmoothStream(
  text: string,
  streaming: boolean,
): { displayed: string; animating: boolean } {
  // Remember whether this item has streamed since mount: replayed history
  // (mounted with streaming === false) must never animate.
  const wasStreamingRef = useRef(streaming);
  const [shownLen, setShownLen] = useState(() => (streaming ? 0 : text.length));
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const lastFrameRef = useRef<number | null>(null);

  // Track OS-level reduced-motion changes while mounted.
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(REDUCED_MOTION_QUERY);
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (streaming) wasStreamingRef.current = true;
    // Replay history, reduced motion, or nothing left to reveal → no frames.
    if (reducedMotion || !wasStreamingRef.current) return;
    if (!streaming && shownLen >= text.length) return;

    // One rAF per effect run: each revealed frame re-renders, which re-runs
    // this effect and schedules the next frame. Cleanup cancels cleanly on
    // unmount (or when text/streaming changes underneath us).
    const rafId = requestAnimationFrame((ts) => {
      const elapsedMs = lastFrameRef.current === null ? 16 : ts - lastFrameRef.current;
      lastFrameRef.current = ts;
      setShownLen(nextRevealLength(text, shownLen, { finishing: !streaming, elapsedMs }));
    });
    return () => cancelAnimationFrame(rafId);
  }, [streaming, text, shownLen, reducedMotion]);

  const instant = reducedMotion || !wasStreamingRef.current;
  return {
    displayed: instant ? text : text.slice(0, shownLen),
    animating: !instant && shownLen < text.length,
  };
}