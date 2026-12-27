import { useCallback, useEffect, useRef, type FocusEvent } from "react";

/**
 * Shared autosave leave-event hook for Notes editors (`QuickCaptureComposer`,
 * `NoteEditorDialog`). Immediately flushes pending debounced edits when:
 * - focus leaves the editor container (`onBlur` with `relatedTarget` outside),
 * - the window loses focus (`blur`),
 * - the document becomes hidden (`visibilitychange`), or
 * - the page is being hidden/closed (`pagehide`).
 *
 * Moving focus between controls *inside* the same container never flushes.
 */
export function useFlushOnLeave(flush: () => void, enabled = true) {
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    if (!enabled) return;
    const onWindowBlur = () => flushRef.current();
    const onPageHide = () => flushRef.current();
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushRef.current();
    };
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled]);

  return useCallback((e: FocusEvent<HTMLElement>) => {
    const next = e.relatedTarget;
    if (next instanceof Node && e.currentTarget.contains(next)) return;
    flushRef.current();
  }, []);
}
