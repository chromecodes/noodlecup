import { describe, expect, it } from "vitest";
import {
  clampAnnotationRect,
  createAnnotation,
  formatAnnotationsMarkdown,
  MAX_ANNOTATION_NOTE_LENGTH,
  MIN_ANNOTATION_SIZE_PCT,
  nextAnnotationId,
  parseAnnotations,
  serializeAnnotations,
  type PreviewAnnotation,
} from "./previewAnnotations.js";

// ---------------------------------------------------------------------------
// createAnnotation & clamping
// ---------------------------------------------------------------------------

describe("createAnnotation", () => {
  it("creates a pin with a fresh id, timestamp, and clamped percent rect", () => {
    const ann = createAnnotation({ x: 10, y: 20 });
    expect(ann.id).toMatch(/^ann-/);
    expect(ann.x).toBe(10);
    expect(ann.y).toBe(20);
    expect(ann.width).toBeGreaterThan(0);
    expect(ann.height).toBeGreaterThan(0);
    expect(ann.note).toBe("");
    expect(ann.createdAt).toBeGreaterThan(0);
  });

  it("accepts explicit id/createdAt/note", () => {
    const ann = createAnnotation({ x: 1, y: 2, width: 3, height: 4, note: "fix spacing", id: "fixed", createdAt: 7 });
    expect(ann.id).toBe("fixed");
    expect(ann.createdAt).toBe(7);
    expect(ann.note).toBe("fix spacing");
  });

  it("clamps anchors outside the 0..100 box (rect stays fully inside)", () => {
    expect(clampAnnotationRect({ x: -5, y: 120 })).toEqual({
      x: 0,
      y: 98,
      width: 2,
      height: 2,
    });
  });

  it("shrinks oversized rects to fit and keeps them inside the surface", () => {
    const rect = clampAnnotationRect({ x: 90, y: 90, width: 50, height: 50 });
    expect(rect.x + rect.width).toBeLessThanOrEqual(100);
    expect(rect.y + rect.height).toBeLessThanOrEqual(100);
  });

  it("falls back to the default size for zero/negative dims and stays MIN-bounded", () => {
    const rect = clampAnnotationRect({ x: 0, y: 0, width: 0, height: -3 });
    expect(rect.width).toBe(2);
    expect(rect.height).toBe(2);
    expect(rect.width).toBeGreaterThanOrEqual(MIN_ANNOTATION_SIZE_PCT);
    const tiny = clampAnnotationRect({ x: 0, y: 0, width: 0.1, height: 0.1 });
    expect(tiny.width).toBe(MIN_ANNOTATION_SIZE_PCT);
    const nan = clampAnnotationRect({ x: Number.NaN, y: Number.POSITIVE_INFINITY });
    expect(nan.x).toBe(0);
    expect(nan.y).toBe(98);
  });

  it("truncates over-long notes honestly", () => {
    const ann = createAnnotation({ x: 0, y: 0, note: "x".repeat(MAX_ANNOTATION_NOTE_LENGTH + 100) });
    expect(ann.note.length).toBe(MAX_ANNOTATION_NOTE_LENGTH);
  });

  it("generates unique ids across calls", () => {
    const ids = new Set(Array.from({ length: 200 }, () => nextAnnotationId()));
    expect(ids.size).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Markdown formatting
// ---------------------------------------------------------------------------

describe("formatAnnotationsMarkdown", () => {
  const base: PreviewAnnotation = {
    id: "a1",
    x: 12,
    y: 34,
    width: 20,
    height: 10,
    note: "",
    createdAt: 100,
  };

  it("lists pins with percent rects, oldest first", () => {
    const second: PreviewAnnotation = { ...base, id: "a2", x: 50, y: 60, note: "misaligned", createdAt: 200 };
    const md = formatAnnotationsMarkdown([second, base]);
    expect(md).toContain("### Preview annotations (2)");
    const lines = md.split("\n");
    const firstPinLine = lines.find((l) => l.startsWith("1."))!;
    const secondPinLine = lines.find((l) => l.startsWith("2."))!;
    expect(firstPinLine).toContain("12%, 34% → 20% × 10%");
    expect(secondPinLine).toContain("misaligned");
  });

  it("includes an optional screenshot image reference", () => {
    const md = formatAnnotationsMarkdown([base], { imageUrl: "attachment://shot-1.png" });
    expect(md).toContain("![Preview screenshot](attachment://shot-1.png)");
  });

  it("handles the empty list honestly", () => {
    const md = formatAnnotationsMarkdown([]);
    expect(md).toContain("annotations (0)");
    expect(md).toContain("_No pins drawn._");
  });

  it("uses a custom surface label when provided", () => {
    expect(formatAnnotationsMarkdown([], { surfaceLabel: "Mobile preview" })).toContain("### Mobile preview annotations (0)");
  });
});

// ---------------------------------------------------------------------------
// Serialization round-trip
// ---------------------------------------------------------------------------

describe("serializeAnnotations / parseAnnotations", () => {
  it("round-trips annotations and sorts by creation time", () => {
    const a = createAnnotation({ x: 5, y: 6, note: "first", id: "first", createdAt: 2 });
    const b = createAnnotation({ x: 50, y: 60, width: 10, height: 10, note: "second", id: "second", createdAt: 1 });
    const parsed = parseAnnotations(serializeAnnotations([a, b]))!;
    expect(parsed.map((p) => p.id)).toEqual(["second", "first"]);
    expect(parsed[0]).toMatchObject({ x: 50, y: 60, width: 10, height: 10, note: "second" });
  });

  it("returns null on malformed JSON and non-array payloads", () => {
    expect(parseAnnotations("{not json")).toBeNull();
    expect(parseAnnotations(JSON.stringify({ nope: true }))).toBeNull();
    expect(parseAnnotations("42")).toBeNull();
  });

  it("drops invalid entries instead of fabricating them", () => {
    const good = createAnnotation({ x: 1, y: 2, id: "keep", createdAt: 1 });
    const raw = JSON.stringify([good, { x: "bad" }, null, { y: 3 }]);
    const parsed = parseAnnotations(raw)!;
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.id).toBe("keep");
  });

  it("survives a desktop → mobile re-clamp (percent coords stay valid)", () => {
    const pinned = createAnnotation({ x: 95, y: 95, width: 10, height: 10 });
    const roundTripped = parseAnnotations(serializeAnnotations([pinned]))!;
    for (const ann of roundTripped) {
      expect(ann.x).toBeGreaterThanOrEqual(0);
      expect(ann.x).toBeLessThanOrEqual(100);
      expect(ann.x + ann.width).toBeLessThanOrEqual(100);
      expect(ann.y + ann.height).toBeLessThanOrEqual(100);
    }
  });
});
