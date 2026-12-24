/**
 * Pure, Electron-free helpers for the native WebContentsView Element Picker
 * (Phase T2 blueprint §2–3.1).
 *
 * Designed explicitly to avoid T3 Code's 3 verified bugs:
 * - #10366: `buildPickResultWithScreenshot()` is partial-safe — ALWAYS returns
 *   DOM + CSS + React source even if screenshot capture fails or times out.
 * - #29664: `ELEMENT_PICKER_SCRIPT` renders an isolated non-destructive hover
 *   overlay, uses `stopPropagation` + `preventDefault` in capture phase, and
 *   restores everything cleanly on click or Escape.
 * - #23139: `buildPickResultWithScreenshot()` checks `visible` before invoking
 *   `capturePage`, skipping frame capture cleanly when hidden/minimized.
 */

export interface PickedElementBundle {
  kind: "element";
  url: string;
  viewport: { width: number; height: number };
  selector: string;
  outerHtml: string;
  reactSource: {
    component: string | null;
    file: string;
    line: number;
    column: number | null;
  } | null;
  computedStyles: Record<string, string>;
  errors: string[];
  screenshot: {
    dataUrl?: string | null;
    error?: string | null;
    skippedReason?: "hidden" | "timeout" | "failed" | null;
  } | null;
}

export interface RawPickedElementPayload {
  url: string;
  viewport: { width: number; height: number };
  selector: string;
  outerHtml: string;
  rect: { x: number; y: number; width: number; height: number };
  reactSource: { component: string | null; file: string; line: number; column: number | null } | null;
  computedStyles: Record<string, string>;
}

/**
 * Partial-safe screenshot wrapper (avoids T3 #10366 & #23139):
 * - When `visible` is false, immediately skips capture (`skippedReason: "hidden"`).
 * - When `captureFn` times out or throws, preserves the full DOM/CSS/React bundle.
 */
export async function buildPickResultWithScreenshot(
  raw: RawPickedElementPayload,
  opts: {
    visible: boolean;
    errors?: string[];
    timeoutMs?: number;
    captureFn?: () => Promise<string | null>;
  },
): Promise<PickedElementBundle> {
  const base: PickedElementBundle = {
    kind: "element",
    url: raw.url,
    viewport: raw.viewport,
    selector: raw.selector,
    outerHtml: raw.outerHtml.slice(0, 2048),
    reactSource: raw.reactSource,
    computedStyles: raw.computedStyles,
    errors: (opts.errors ?? []).slice(-5),
    screenshot: null,
  };

  if (!opts.visible) {
    return { ...base, screenshot: { skippedReason: "hidden", dataUrl: null } };
  }
  if (!opts.captureFn) {
    return base;
  }

  const timeoutMs = opts.timeoutMs ?? 4_000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const dataUrl = await Promise.race([
      opts.captureFn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`screenshot timed out after ${timeoutMs}ms`)), timeoutMs);
        timer.unref?.();
      }),
    ]);
    return { ...base, screenshot: dataUrl ? { dataUrl } : null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const isTimeout = /timed out/i.test(message);
    return {
      ...base,
      screenshot: {
        dataUrl: null,
        error: message,
        skippedReason: isTimeout ? "timeout" : "failed",
      },
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Self-contained picker script injected into a WebContentsView.
 * Resolves with the picked element bundle, or `null` when cancelled via Escape.
 * Removes all overlay DOM nodes and event listeners immediately on completion.
 */
export const ELEMENT_PICKER_SCRIPT = `(() => new Promise((resolve) => {
  const STYLE_PROPS = [
    "display","position","flex-direction","align-items","justify-content","gap",
    "grid-template-columns","width","height","padding","margin","overflow","z-index",
    "color","background-color","font-family","font-size","font-weight"
  ];
  const overlay = document.createElement("div");
  overlay.setAttribute("data-noodlecup-picker", "overlay");
  overlay.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid rgba(56,189,248,0.95);background:rgba(56,189,248,0.12);box-sizing:border-box;display:none;";
  const badge = document.createElement("div");
  badge.style.cssText = "position:absolute;left:0;top:-22px;background:rgba(24,24,27,0.95);color:rgba(244,244,245,1);font:11px/1.2 ui-monospace,monospace;padding:2px 6px;border-radius:4px;white-space:nowrap;";
  overlay.appendChild(badge);
  document.documentElement.appendChild(overlay);

  const findReactSource = (el) => {
    try {
      const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
      let fiber = key ? el[key] : null;
      let hops = 0;
      while (fiber && hops < 12) {
        const src = fiber._debugSource || (fiber._debugOwner && fiber._debugOwner._debugSource);
        const type = fiber.type;
        const name = typeof type === "function" ? (type.displayName || type.name || null)
          : (type && typeof type === "object" && (type.displayName || type.name)) || null;
        if (src && typeof src.fileName === "string" && typeof src.lineNumber === "number") {
          return {
            component: name,
            file: src.fileName,
            line: src.lineNumber,
            column: typeof src.columnNumber === "number" ? src.columnNumber : null,
          };
        }
        fiber = fiber.return;
        hops++;
      }
    } catch {}
    return null;
  };

  const buildSelector = (el) => {
    if (el.id) return "#" + el.id;
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === "string"
      ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join(".")
      : "";
    return cls ? tag + "." + cls : tag;
  };

  const cleanup = () => {
    window.removeEventListener("mousemove", onMove, true);
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("keydown", onKey, true);
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
  };

  const onMove = (e) => {
    const el = e.target;
    if (!(el instanceof Element) || el === overlay || overlay.contains(el)) return;
    const r = el.getBoundingClientRect();
    overlay.style.display = "block";
    overlay.style.left = r.left + "px";
    overlay.style.top = r.top + "px";
    overlay.style.width = r.width + "px";
    overlay.style.height = r.height + "px";
    const react = findReactSource(el);
    const label = (react && react.component ? "<" + react.component + "> " : "") + buildSelector(el) + " " + Math.round(r.width) + "x" + Math.round(r.height);
    badge.textContent = label;
  };

  const onClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
    const el = e.target;
    cleanup();
    if (!(el instanceof Element)) { resolve(null); return; }
    const r = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    const computedStyles = {};
    for (const prop of STYLE_PROPS) {
      const val = cs.getPropertyValue(prop);
      if (val && val.trim()) computedStyles[prop] = val.trim();
    }
    resolve({
      url: location.href,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      selector: buildSelector(el),
      outerHtml: (el.outerHTML || "").slice(0, 2048),
      rect: { x: Math.max(0, Math.round(r.left)), y: Math.max(0, Math.round(r.top)), width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) },
      reactSource: findReactSource(el),
      computedStyles,
    });
  };

  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
      resolve(null);
    }
  };

  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKey, true);
}))()`;
