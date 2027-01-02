/**
 * LIFO back-navigation registry for Android edge swipe / hardware back button.
 * Sheets and scanners register on mount so they intercept back before the
 * root view hierarchy (connOpen → thread/draft → tab → Overview → minimize).
 */

export type BackHandler = () => boolean;

const handlers: BackHandler[] = [];

export function registerBackHandler(fn: BackHandler): () => void {
  handlers.push(fn);
  return () => {
    const idx = handlers.lastIndexOf(fn);
    if (idx !== -1) handlers.splice(idx, 1);
  };
}

/**
 * Invoke registered handlers from most-recently-registered (LIFO) to oldest.
 * Stops at the first handler returning `true`.
 */
export function dispatchBack(): boolean {
  for (let i = handlers.length - 1; i >= 0; i -= 1) {
    const fn = handlers[i];
    if (!fn) continue;
    try {
      if (fn()) return true;
    } catch {
      // Keep walking down the stack if a handler throws.
    }
  }
  return false;
}

/** Test/reset helper to clear all handlers. */
export function clearBackHandlers(): void {
  handlers.length = 0;
}

declare global {
  interface Window {
    __noodlecupHandleBack?: () => boolean;
  }
}

/**
 * Exposes `window.__noodlecupHandleBack` for Capacitor `MainActivity.java`'s
 * `OnBackPressedCallback`. Returns a detach function.
 */
export function attachGlobalBackBridge(): () => void {
  if (typeof window === "undefined") return () => undefined;
  const bridge = () => dispatchBack();
  window.__noodlecupHandleBack = bridge;
  return () => {
    if (window.__noodlecupHandleBack === bridge) {
      delete window.__noodlecupHandleBack;
    }
  };
}
