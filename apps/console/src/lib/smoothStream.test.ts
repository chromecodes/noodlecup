import { describe, expect, it } from "vitest";
import { nextRevealLength } from "./smoothStream.js";

describe("nextRevealLength", () => {
  it("advances slowly (1–2 chars) for a small backlog", () => {
    const target = "hello world"; // 11 chars → backlog 11 ≤ 24
    expect(nextRevealLength(target, 0)).toBe(1); // default 16ms frame
    expect(nextRevealLength(target, 0, { elapsedMs: 16 })).toBe(1);
    expect(nextRevealLength(target, 0, { elapsedMs: 32 })).toBe(2); // dt = 2
    expect(nextRevealLength(target, 4, { elapsedMs: 16 })).toBe(5);
  });

  it("scales up to catch a large burst quickly", () => {
    const target = "x".repeat(180); // backlog 180 → ceil(180 / 18) = 10 per frame
    const next = nextRevealLength(target, 0, { elapsedMs: 16 });
    expect(next).toBe(10);
    expect(next).toBeGreaterThan(2); // far faster than letter-by-letter
  });

  it("converges to the full target for any backlog", () => {
    const target = "y".repeat(500);
    let len = 0;
    let frames = 0;
    while (len < target.length && frames < 10_000) {
      len = nextRevealLength(target, len, { elapsedMs: 16 });
      frames += 1;
    }
    expect(len).toBe(target.length);
    expect(frames).toBeLessThan(200); // burst acceleration keeps latency low
  });

  it("accelerates the remaining tail in finishing mode", () => {
    const target = "z".repeat(40);
    const normal = nextRevealLength(target, 0, { elapsedMs: 16 }); // ceil(40/18) = 3
    const finishing = nextRevealLength(target, 0, { finishing: true, elapsedMs: 16 }); // ceil(max(2, 40/8)) = 5
    expect(normal).toBe(3);
    expect(finishing).toBe(5);
    expect(finishing).toBeGreaterThan(normal);
  });

  it("never exceeds target.length", () => {
    const target = "abcde";
    expect(nextRevealLength(target, 4)).toBe(5);
    expect(nextRevealLength(target, 5)).toBe(5);
    expect(nextRevealLength(target, 99)).toBe(5);
    expect(nextRevealLength("", 0)).toBe(0);
  });

  it("snaps when the target shrinks (reset)", () => {
    expect(nextRevealLength("ab", 50)).toBe(2);
    expect(nextRevealLength("", 7)).toBe(0);
  });

  it("never splits a UTF-16 surrogate pair", () => {
    const target = "hi 🚀!"; // h i space [D83D][DE80] !
    expect(target.length).toBe(6);
    // Stepping from 3 would land on 4 (mid-pair) but must skip the whole emoji.
    expect(nextRevealLength(target, 3, { elapsedMs: 16 })).toBe(5);
    expect(target.slice(0, 5)).toBe("hi 🚀");
  });

  it("keeps every intermediate prefix whole while walking to the end", () => {
    const target = "🎉 done 🚀";
    let len = 0;
    let frames = 0;
    while (len < target.length && frames < 1_000) {
      len = nextRevealLength(target, len, { elapsedMs: 16 });
      const prefix = target.slice(0, len);
      // A prefix must never end on a lone high surrogate (broken emoji).
      const lastCode = prefix.charCodeAt(prefix.length - 1);
      expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);
      frames += 1;
    }
    expect(len).toBe(target.length);
  });
});