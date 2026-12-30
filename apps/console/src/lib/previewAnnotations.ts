/**
 * Preview region annotations — pure data model + helpers
 * (webhooks-tool-profiles-and-ui-debug blueprint §4).
 *
 * Coordinates are stored as **percentages (0..100)** relative to the preview
 * surface, so pins scale across desktop/mobile viewports without recompute.
 * Pairs with `PreviewAnnotationsOverlay.tsx` (the interactive surface) and
 * complements `uiContextChip.ts` (element/region chips captured by browser
 * tooling — these pins are viewport-relative and user-drawn).
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PreviewAnnotation {
  id: string;
  /** Percent coordinates 0..100 relative to the preview surface. */
  x: number;
  y: number;
  /** Percent size 0..100 (width/height of the pinned region). */
  width: number;
  height: number;
  /** Free-form note; empty until the user names the pin. */
  note: string;
  createdAt: number;
}

export interface AnnotationRectInput {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

/** Defaults for a click-pin (no drag): a small square around the point. */
export const DEFAULT_ANNOTATION_SIZE_PCT = 2;
/** Minimum rendered size so tiny drags stay visible/selectable. */
export const MIN_ANNOTATION_SIZE_PCT = 0.5;
export const MAX_ANNOTATION_NOTE_LENGTH = 2_000;

// ---------------------------------------------------------------------------
// Creation & clamping
// ---------------------------------------------------------------------------

let annotationCounter = 0;

/** Stable, collision-safe id (timestamp + counter + random suffix). */
export function nextAnnotationId(): string {
  annotationCounter += 1;
  return `ann-${Date.now().toString(36)}-${annotationCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/**
 * Clamp a rect fully inside the 0..100 percent box: width/height clamp to
 * `[MIN_ANNOTATION_SIZE_PCT, 100]` first (non-finite/zero/negative fall back
 * to the default click-pin size), then the anchor clamps to
 * `[0, 100 - size]` so the rect never overflows the surface.
 */
export function clampAnnotationRect(rect: AnnotationRectInput): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const width = clampSize(rect.width ?? DEFAULT_ANNOTATION_SIZE_PCT);
  const height = clampSize(rect.height ?? DEFAULT_ANNOTATION_SIZE_PCT);
  const x = clampBounded(rect.x, 100 - width);
  const y = clampBounded(rect.y, 100 - height);
  return { x, y, width, height };
}

function clampSize(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_ANNOTATION_SIZE_PCT;
  return Math.min(100, Math.max(MIN_ANNOTATION_SIZE_PCT, raw));
}

function clampBounded(value: number, max: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(max, Math.max(0, value));
}

export function createAnnotation(input: AnnotationRectInput & { note?: string; id?: string; createdAt?: number }): PreviewAnnotation {
  const rect = clampAnnotationRect(input);
  return {
    id: input.id ?? nextAnnotationId(),
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    note: (input.note ?? "").slice(0, MAX_ANNOTATION_NOTE_LENGTH),
    createdAt: input.createdAt ?? Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Markdown formatting
// ---------------------------------------------------------------------------

/**
 * Copy-ready prompt block. Includes an optional screenshot image reference so
 * the pasted context matches the pins. Percentage coordinates are kept (not
 * pixels) so the agent can reason about them at any viewport size.
 */
export function formatAnnotationsMarkdown(
  annotations: readonly PreviewAnnotation[],
  opts: { surfaceLabel?: string; imageUrl?: string | null } = {},
): string {
  const label = opts.surfaceLabel ?? "Preview";
  const lines: string[] = [];
  lines.push(`### ${label} annotations (${annotations.length})`);
  if (opts.imageUrl) lines.push(`![${label} screenshot](${opts.imageUrl})`);
  if (annotations.length === 0) {
    lines.push("_No pins drawn._");
    return lines.join("\n");
  }
  const sorted = [...annotations].sort((a, b) => a.createdAt - b.createdAt);
  for (const [index, ann] of sorted.entries()) {
    const rect = `${round1(ann.x)}%, ${round1(ann.y)}% → ${round1(ann.width)}% × ${round1(ann.height)}%`;
    const note = ann.note.trim().length > 0 ? ` — ${ann.note.trim()}` : "";
    lines.push(`${index + 1}. **[${rect}]**${note}`);
  }
  lines.push("_Coordinates are percentages of the preview surface (top-left origin), stable across viewports._");
  return lines.join("\n");
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

/** JSON round-trip; sorted by creation time for stable rendering. */
export function serializeAnnotations(annotations: readonly PreviewAnnotation[]): string {
  const sorted = [...annotations].sort((a, b) => a.createdAt - b.createdAt);
  return JSON.stringify(sorted, null, 2);
}

/**
 * Parse serialized annotations honestly: `null` on malformed JSON or a
 * non-array payload; invalid entries are dropped, not fabricated.
 */
export function parseAnnotations(raw: string): PreviewAnnotation[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: PreviewAnnotation[] = [];
  for (const entry of parsed) {
    const ann = coerceAnnotation(entry);
    if (ann !== null) out.push(ann);
  }
  return out;
}

function coerceAnnotation(entry: unknown): PreviewAnnotation | null {
  if (typeof entry !== "object" || entry === null) return null;
  const rec = entry as Record<string, unknown>;
  const x = asFiniteNumber(rec.x);
  const y = asFiniteNumber(rec.y);
  if (x === null || y === null) return null;
  const width = asFiniteNumber(rec.width);
  const height = asFiniteNumber(rec.height);
  return createAnnotation({
    x,
    y,
    ...(width !== null ? { width } : {}),
    ...(height !== null ? { height } : {}),
    note: typeof rec.note === "string" ? rec.note : "",
    id: typeof rec.id === "string" && rec.id.length > 0 ? rec.id : undefined,
    createdAt: asFiniteNumber(rec.createdAt) ?? undefined,
  });
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
