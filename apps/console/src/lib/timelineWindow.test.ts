import { describe, it, expect } from "vitest";
import { DEFAULT_TIMELINE_WINDOW, expandWindowForIndex, sliceTimelineWindow } from "./timelineWindow.js";

describe("timelineWindow helpers", () => {
  it("returns all items when length <= window", () => {
    const res = sliceTimelineWindow([1, 2, 3], DEFAULT_TIMELINE_WINDOW);
    expect(res).toEqual({ visible: [1, 2, 3], hiddenCount: 0, startIndex: 0 });
  });

  it("slices trailing window and reports exact hiddenCount", () => {
    const items = Array.from({ length: 2_517 }, (_, i) => i);
    const res = sliceTimelineWindow(items, 200);
    expect(res.visible).toHaveLength(200);
    expect(res.hiddenCount).toBe(2_317);
    expect(res.startIndex).toBe(2_317);
    expect(res.visible[0]).toBe(2_317);
    expect(res.visible[199]).toBe(2_516);
  });

  it("expands window to reveal search hit earlier in history", () => {
    expect(expandWindowForIndex(2_500, 200, 100)).toBe(2_400);
    expect(expandWindowForIndex(2_500, 200, 2_450)).toBe(200);
    expect(expandWindowForIndex(100, 200, 10)).toBe(200);
  });
});
