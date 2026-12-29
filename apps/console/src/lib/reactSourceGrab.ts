/**
 * React source / fiber grabber — pure, browser-safe, React-runtime-free
 * (webhooks-tool-profiles-and-ui-debug blueprint §3). Inspired by react-grab.
 *
 * Walks live DOM elements' React fiber keys (`__reactFiber$*` /
 * `__reactInternalInstance$*`) and collects source pointers from dev-build
 * debug metadata (`_debugSource` + `_debugOwner` chains). Complements
 * `uiContextChip.ts` (whose ReactSourcePointer arrives from browser-tooling
 * capture): this helper reads the in-page DOM directly.
 *
 * Honest degradation: returns `null` when there is no fiber (non-React
 * element) or no frame in the chain carries a debug file path (production
 * builds) — never fabricates file paths or line numbers.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ReactSourceFrame {
  componentName: string | null;
  fileName: string | null;
  lineNumber: number | null;
  columnNumber: number | null;
}

export interface ReactSourceGrab {
  /** Owner chain from the element upward (nearest first). */
  frames: ReactSourceFrame[];
  /** Nearest frame in the chain with a real file path (dev builds only). */
  debugSource: ReactSourceFrame | null;
  /** Nearest named `_debugOwner` component, when present. */
  debugOwner: ReactSourceFrame | null;
}

/** Cap the upward walk so pathological/cyclic structures can't hang the page. */
const MAX_FIBER_DEPTH = 50;

// ---------------------------------------------------------------------------
// Fiber access — deliberately loose typing over React internals
// ---------------------------------------------------------------------------

interface FiberLike {
  elementType?: unknown;
  type?: unknown;
  return?: FiberLike | null;
  _debugOwner?: FiberLike | null;
  _debugSource?: { fileName?: unknown; lineNumber?: unknown; columnNumber?: unknown } | null;
  memoizedProps?: unknown;
}

const FIBER_KEY_PREFIXES = ["__reactFiber$", "__reactInternalInstance$"];

function findFiberKey(el: Element): string | null {
  for (const key of Object.keys(el)) {
    for (const prefix of FIBER_KEY_PREFIXES) {
      if (key.startsWith(prefix)) return key;
    }
  }
  return null;
}

function componentDisplayName(fiber: FiberLike): string | null {
  const candidates = [fiber.elementType, fiber.type];
  for (const candidate of candidates) {
    if (typeof candidate === "function" && candidate.name) return candidate.name;
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  return null;
}

function frameFromDebugSource(fiber: FiberLike, name: string | null): ReactSourceFrame {
  const source = fiber._debugSource;
  return {
    componentName: name,
    fileName: typeof source?.fileName === "string" && source.fileName.length > 0 ? source.fileName : null,
    lineNumber: typeof source?.lineNumber === "number" ? source.lineNumber : null,
    columnNumber: typeof source?.columnNumber === "number" ? source.columnNumber : null,
  };
}

function ownerNameOnlyFrame(fiber: FiberLike): ReactSourceFrame {
  return {
    componentName: componentDisplayName(fiber),
    fileName: null,
    lineNumber: null,
    columnNumber: null,
  };
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

/**
 * Inspect an element's React fiber and walk up the owner chain collecting
 * source frames. Returns `null` honestly when:
 * - the element has no fiber key (non-React page / detached synthetic node), or
 * - no frame in the chain carries a debug file path (production builds strip
 *   `_debugSource` — there is nothing real to report).
 */
export function extractReactSourceFromElement(el: Element): ReactSourceGrab | null {
  const fiberKey = findFiberKey(el);
  if (fiberKey === null) return null;

  const seen = new Set<FiberLike>();
  let fiber = (el as unknown as Record<string, unknown>)[fiberKey] as FiberLike | null | undefined;
  const frames: ReactSourceFrame[] = [];
  let depth = 0;

  while (fiber && !seen.has(fiber) && depth < MAX_FIBER_DEPTH) {
    seen.add(fiber);
    depth += 1;
    const name = componentDisplayName(fiber);
    if (fiber._debugSource) {
      frames.push(frameFromDebugSource(fiber, name));
    } else if (name !== null) {
      frames.push(ownerNameOnlyFrame(fiber));
    }
    fiber = fiber._debugOwner ?? fiber.return ?? null;
  }

  // Honest degradation: dev-build debug data is required for a usable grab.
  const debugSource = frames.find((f) => f.fileName !== null) ?? null;
  if (debugSource === null) return null;

  // Owner context: the next frame with a real file path, falling back to the
  // nearest named owner in the chain (never a fabricated path).
  const debugOwner =
    frames.find((f) => f !== debugSource && f.fileName !== null) ??
    frames.find((f) => f !== debugSource && f.componentName !== null) ??
    null;
  return { frames, debugSource, debugOwner };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/**
 * Format a concise, copy-ready prompt chip:
 * `<Component> at path/file.tsx:42:5`. Missing parts degrade honestly:
 * unknown component renders as `<Unknown>`; without a file path there is
 * nothing real to show → `null`.
 */
export function formatReactSourceChip(info: ReactSourceFrame | ReactSourceGrab | null): string | null {
  if (info === null) return null;
  const frame: ReactSourceFrame | null =
    "frames" in info ? (info as ReactSourceGrab).debugSource : (info as ReactSourceFrame);
  if (frame === null || frame.fileName === null) return null;
  const name = frame.componentName ?? "Unknown";
  const line = frame.lineNumber !== null ? `:${frame.lineNumber}` : "";
  const column = frame.columnNumber !== null ? `:${frame.columnNumber}` : "";
  return `<${name}> at ${frame.fileName}${line}${column}`;
}
