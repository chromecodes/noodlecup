import { describe, expect, it } from "vitest";
import {
  extractReactSourceFromElement,
  formatReactSourceChip,
  type ReactSourceFrame,
} from "./reactSourceGrab.js";

// ---------------------------------------------------------------------------
// Synthetic element / fiber fixtures — plain objects shaped like DOM + fibers.
// The helper only reads own properties, so no DOM environment is needed and
// production vs dev builds are simulated purely by presence of `_debugSource`.
// ---------------------------------------------------------------------------

interface FakeFiber {
  elementType?: unknown;
  type?: unknown;
  return?: FakeFiber | null;
  _debugOwner?: FakeFiber | null;
  _debugSource?: { fileName: string; lineNumber: number; columnNumber?: number } | null;
}

function fakeElement(fiber: FakeFiber | null, extraKeys: Record<string, unknown> = {}): Element {
  const el: Record<string, unknown> = { ...extraKeys };
  if (fiber !== null) el["__reactFiber$testkey123"] = fiber;
  return el as unknown as Element;
}

function Component() {
  return null;
}

const APP_DEBUG = { fileName: "src/App.tsx", lineNumber: 10, columnNumber: 1 };
const CARD_DEBUG = { fileName: "src/ui/Card.tsx", lineNumber: 42, columnNumber: 5 };

function devChainFixture(): FakeFiber {
  const app: FakeFiber = { type: Component, _debugSource: APP_DEBUG, return: null };
  const card: FakeFiber = { type: Component, _debugSource: CARD_DEBUG, _debugOwner: app, return: app };
  const host: FakeFiber = { type: "div", return: card };
  return host;
}

// ---------------------------------------------------------------------------
// Dev build (debug sources present)
// ---------------------------------------------------------------------------

describe("extractReactSourceFromElement — dev build", () => {
  it("collects the debug source chain from a fiber-carrying element", () => {
    const grab = extractReactSourceFromElement(fakeElement(devChainFixture()));
    expect(grab).not.toBeNull();
    expect(grab!.debugSource).toEqual({
      componentName: "Component",
      fileName: "src/ui/Card.tsx",
      lineNumber: 42,
      columnNumber: 5,
    });
    expect(grab!.debugOwner).toEqual({
      componentName: "Component",
      fileName: "src/App.tsx",
      lineNumber: 10,
      columnNumber: 1,
    });
    expect(grab!.frames.length).toBeGreaterThanOrEqual(2);
  });

  it("prefers function component names and reads host tags as strings", () => {
    const fiber: FakeFiber = { type: "button", _debugSource: { fileName: "a.tsx", lineNumber: 1 } };
    const grab = extractReactSourceFromElement(fakeElement(fiber))!;
    expect(grab.debugSource!.componentName).toBe("button");
    expect(grab.debugSource!.fileName).toBe("a.tsx");
  });
});

// ---------------------------------------------------------------------------
// Honest degradation
// ---------------------------------------------------------------------------

describe("extractReactSourceFromElement — honest degradation", () => {
  it("returns null for a non-React element (no fiber key)", () => {
    const el = fakeElement(null, { id: "plain" });
    expect(extractReactSourceFromElement(el)).toBeNull();
  });

  it("returns null for a production build (fiber present, no _debugSource anywhere)", () => {
    const prod: FakeFiber = { type: Component, return: { type: "div", return: null } };
    expect(extractReactSourceFromElement(fakeElement(prod))).toBeNull();
  });

  it("returns null when debug sources exist but carry no real file path", () => {
    const broken: FakeFiber = { type: Component, _debugSource: { fileName: "", lineNumber: 3 }, return: null };
    expect(extractReactSourceFromElement(fakeElement(broken))).toBeNull();
  });

  it("never fabricates line numbers (missing lineNumber stays null)", () => {
    const fiber: FakeFiber = { type: Component, _debugSource: { fileName: "only-path.tsx", lineNumber: 0 } };
    const grab = extractReactSourceFromElement(fakeElement(fiber))!;
    // lineNumber 0 is a real number and stays; a missing one would be null.
    expect(grab.debugSource!.fileName).toBe("only-path.tsx");
    expect(grab.debugSource!.columnNumber).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Cycle guard & depth cap
// ---------------------------------------------------------------------------

describe("extractReactSourceFromElement — cycle guard", () => {
  it("terminates on cyclic owner chains and still returns the debug source", () => {
    const a: FakeFiber = { type: "a", _debugSource: { fileName: "cycle.tsx", lineNumber: 7 } };
    const b: FakeFiber = { type: "b", return: a };
    a.return = b; // cycle a ↔ b
    const grab = extractReactSourceFromElement(fakeElement(a));
    expect(grab).not.toBeNull();
    expect(grab!.debugSource!.fileName).toBe("cycle.tsx");
    expect(grab!.frames.length).toBeLessThanOrEqual(50);
  });

  it("caps pathological deep chains at MAX depth (50)", () => {
    const leaf: FakeFiber = { type: "leaf", _debugSource: { fileName: "deep.tsx", lineNumber: 1 }, return: null };
    let current = leaf;
    for (let i = 0; i < 500; i += 1) {
      const parent: FakeFiber = { type: `n${i}`, return: null };
      current.return = parent;
      current = parent;
    }
    const grab = extractReactSourceFromElement(fakeElement(leaf));
    expect(grab!.frames.length).toBeLessThanOrEqual(50);
    expect(grab!.debugSource!.fileName).toBe("deep.tsx");
  });
});

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

describe("formatReactSourceChip", () => {
  it("formats `<Component> at path/file.tsx:42:5`", () => {
    const frame: ReactSourceFrame = {
      componentName: "Card",
      fileName: "src/ui/Card.tsx",
      lineNumber: 42,
      columnNumber: 5,
    };
    expect(formatReactSourceChip(frame)).toBe("<Card> at src/ui/Card.tsx:42:5");
  });

  it("renders <Unknown> without a component name and omits missing columns", () => {
    expect(formatReactSourceChip({ componentName: null, fileName: "x.tsx", lineNumber: 3, columnNumber: null })).toBe(
      "<Unknown> at x.tsx:3",
    );
  });

  it("degrades honestly: null without a file path or for null input", () => {
    expect(formatReactSourceChip({ componentName: "Card", fileName: null, lineNumber: null, columnNumber: null })).toBeNull();
    expect(formatReactSourceChip(null)).toBeNull();
  });

  it("accepts a full grab and formats its debugSource", () => {
    const grab = extractReactSourceFromElement(fakeElement(devChainFixture()))!;
    expect(formatReactSourceChip(grab)).toBe("<Component> at src/ui/Card.tsx:42:5");
  });
});
