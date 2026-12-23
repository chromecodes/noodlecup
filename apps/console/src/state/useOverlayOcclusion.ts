import { useEffect, useRef } from "react";

/**
 * Native WebContentsView paints above HTML DOM, so modals/menus/popovers/
 * selects would be hidden behind a live native browser slot. This shared hook
 * watches the document for any visible overlay and reports occlusion changes
 * immediately (MutationObserver + resize/scroll), letting the native slot call
 * `browser.setVisible(false)` while an overlay is open.
 */

export const OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-slot="popover"]',
  '[data-slot="dialog-content"]',
  '[data-slot="menu-content"]',
  '[data-slot="select-content"]',
  "[data-noodlecup-overlay]",
].join(",");

/** True when an element is rendered with a non-zero visible box. */
export function isVisibleOverlayElement(element: Element): boolean {
  const el = element as HTMLElement;
  if (el.hidden) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;
  const style = typeof window !== "undefined" ? window.getComputedStyle(el) : null;
  if (style && (style.display === "none" || style.visibility === "hidden")) return false;
  if (typeof el.getBoundingClientRect === "function") {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return false;
  }
  return true;
}

/** Scan the DOM for any visible overlay surface (portals included). */
export function hasBlockingOverlay(root: ParentNode | null = typeof document !== "undefined" ? document : null): boolean {
  if (!root || typeof (root as Document).querySelectorAll !== "function") return false;
  const nodes = root.querySelectorAll(OVERLAY_SELECTOR);
  for (const node of Array.from(nodes)) {
    if (isVisibleOverlayElement(node)) return true;
  }
  return false;
}

/**
 * Subscribe to overlay presence. Calls `onOccludedChange` only when the
 * boolean state flips, and only while `active` (a native view exists).
 */
export function useOverlayOcclusion(
  active: boolean,
  onOccludedChange: (occluded: boolean) => void,
): void {
  const callbackRef = useRef(onOccludedChange);
  callbackRef.current = onOccludedChange;

  useEffect(() => {
    if (!active || typeof document === "undefined") return;
    let last: boolean | null = null;
    const check = () => {
      const next = hasBlockingOverlay(document);
      if (next !== last) {
        last = next;
        callbackRef.current(next);
      }
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "hidden", "aria-hidden", "style", "class", "data-open"],
    });
    window.addEventListener("resize", check);
    window.addEventListener("scroll", check, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", check);
      window.removeEventListener("scroll", check, true);
    };
  }, [active]);
}
