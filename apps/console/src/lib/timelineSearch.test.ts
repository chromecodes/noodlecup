import { describe, expect, it } from "vitest";
import {
  nextHitIndex,
  prevHitIndex,
  searchTimeline,
  totalMatches,
  type TimelineSearchTarget,
} from "./timelineSearch.js";

const targets: TimelineSearchTarget[] = [
  { itemKey: "s1", text: "Hello world" },
  { itemKey: "s2", text: "no match here" },
  { itemKey: "s3", text: "WORLD peace and WORLD war" },
  { itemKey: "s4", text: "" },
];

describe("searchTimeline", () => {
  it("returns hits in item order with counts and first-match indexes", () => {
    const hits = searchTimeline(targets, "world");
    expect(hits).toEqual([
      { itemKey: "s1", matchIndex: 6, count: 1 },
      { itemKey: "s3", matchIndex: 0, count: 2 },
    ]);
  });

  it("is case-insensitive", () => {
    expect(searchTimeline(targets, "wOrLd")).toHaveLength(2);
    expect(searchTimeline(targets, "HeLLo")).toEqual([{ itemKey: "s1", matchIndex: 0, count: 1 }]);
  });

  it("returns nothing for empty/whitespace queries", () => {
    expect(searchTimeline(targets, "")).toEqual([]);
    expect(searchTimeline(targets, "   ")).toEqual([]);
  });

  it("skips items without matches and empty text", () => {
    const hits = searchTimeline(targets, "peace");
    expect(hits.map((h) => h.itemKey)).toEqual(["s3"]);
  });

  it("counts overlapping-free occurrences correctly", () => {
    const hits = searchTimeline([{ itemKey: "x", text: "aaa" }], "aa");
    expect(hits).toEqual([{ itemKey: "x", matchIndex: 0, count: 1 }]); // non-overlapping
  });

  it("totalMatches sums occurrence counts", () => {
    expect(totalMatches(searchTimeline(targets, "world"))).toBe(3);
    expect(totalMatches([])).toBe(0);
  });
});

describe("wrap-around navigation", () => {
  it("next starts at 0 and wraps", () => {
    expect(nextHitIndex(-1, 3)).toBe(0);
    expect(nextHitIndex(0, 3)).toBe(1);
    expect(nextHitIndex(2, 3)).toBe(0);
    expect(nextHitIndex(0, 0)).toBe(-1);
  });

  it("prev starts at the end and wraps backwards", () => {
    expect(prevHitIndex(-1, 3)).toBe(2);
    expect(prevHitIndex(2, 3)).toBe(1);
    expect(prevHitIndex(0, 3)).toBe(2);
    expect(prevHitIndex(0, 0)).toBe(-1);
  });
});
