import { describe, it, expect } from "vitest";
import {
  DEFAULT_TIMELINE_WINDOW,
  expandWindowForIndex,
  formatLazyContextNotice,
  mergeOlderEventPage,
  sliceTimelineWindow,
} from "./timelineWindow.js";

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

  it("merges older pages chronologically without duplicating seqs", () => {
    const current = [{ seq: 5, text: "e" }, { seq: 6, text: "f" }];
    const older = [{ seq: 3, text: "c" }, { seq: 4, text: "d" }, { seq: 5, text: "dup" }];
    expect(mergeOlderEventPage(current, older)).toEqual([
      { seq: 3, text: "c" },
      { seq: 4, text: "d" },
      { seq: 5, text: "e" },
      { seq: 6, text: "f" },
    ]);
  });

  it("formats honest lazy context banners for responses and single-loop mode", () => {
    expect(
      formatLazyContextNotice(
        { hasMore: true, oldestSeq: 10, totalCount: 100, loadedResponses: 3, loadedBytes: 12_288, mode: "responses" },
        24,
      ),
    ).toBe("Showing 3 latest responses (12 KB · 24/100 events)");
    expect(
      formatLazyContextNotice(
        { hasMore: true, oldestSeq: 50, totalCount: 500, loadedResponses: 0, loadedBytes: 600_000, mode: "single_loop" },
        40,
      ),
    ).toBe("Large turn · loaded 1 loop (586 KB · 40/500 events)");
  });
});
