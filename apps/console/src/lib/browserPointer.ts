/**
 * Pure coordinate/key translation for the live agent browser screencast
 * (browser-agent blueprint: click-to-click at any panel width). Zero React,
 * zero DOM — unit-testable in node.
 */

export interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Map a point on the rendered `<img>` (CSS `object-contain`, so the frame is
 * letterboxed inside the element) to Chromium viewport pixels. Returns null
 * for points in the letterbox bars — those are not part of the page.
 */
export function mapClientPointToViewport(
  clientX: number,
  clientY: number,
  rect: ViewportRect,
  frameWidth: number,
  frameHeight: number,
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0 || frameWidth <= 0 || frameHeight <= 0) return null;
  const scale = Math.min(rect.width / frameWidth, rect.height / frameHeight);
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const displayedWidth = frameWidth * scale;
  const displayedHeight = frameHeight * scale;
  const offsetX = rect.left + (rect.width - displayedWidth) / 2;
  const offsetY = rect.top + (rect.height - displayedHeight) / 2;
  const x = (clientX - offsetX) / scale;
  const y = (clientY - offsetY) / scale;
  if (x < 0 || y < 0 || x > frameWidth || y > frameHeight) return null;
  return { x: Math.round(x), y: Math.round(y) };
}

const BARE_MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);

/**
 * Translate a DOM keyboard event into a Playwright `keyboard.press` key
 * string: printable chars and named keys pass through; modifier combos become
 * `Control+a`, `Meta+Shift+z`, … (Enter/Backspace/Tab/arrows already match).
 */
export function playwrightKey(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): string {
  if (BARE_MODIFIER_KEYS.has(event.key)) return event.key;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Control");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Meta");
  parts.push(event.key);
  return parts.join("+");
}
