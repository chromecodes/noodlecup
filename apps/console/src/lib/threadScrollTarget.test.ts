import { describe, expect, it } from "vitest";
import type { DisplayTimelineItem } from "./timeline.js";
import { resolveThreadScrollTarget } from "./threadScrollTarget.js";

const user = (key: string, at: number): DisplayTimelineItem => ({
  kind: "user",
  key,
  text: "hi",
  at,
});

const assistant = (key: string, at: number): DisplayTimelineItem => ({
  kind: "assistant",
  key,
  text: "reply",
  streaming: false,
  at,
});

const loop = (key: string, startedAt: number, endedAt: number): DisplayTimelineItem => ({
  kind: "process_loop",
  key,
  steps: [],
  streaming: false,
  thoughtCount: 1,
  toolCount: 0,
  errorCount: 0,
  startedAt,
  endedAt,
});

describe("resolveThreadScrollTarget", () => {
  it("scrolls to bottom when the thread is running", () => {
    expect(
      resolveThreadScrollTarget({
        isRunning: true,
        lastReadAtAtOpen: 100,
        items: [user("u1", 50), assistant("a1", 200)],
      }),
    ).toEqual({ kind: "bottom" });
  });

  it("scrolls to bottom when the thread is already read (lastReadAtAtOpen is null)", () => {
    expect(
      resolveThreadScrollTarget({
        isRunning: false,
        lastReadAtAtOpen: null,
        items: [user("u1", 50), assistant("a1", 200)],
      }),
    ).toEqual({ kind: "bottom" });
  });

  it("scrolls to the first unread response item after lastReadAtAtOpen", () => {
    expect(
      resolveThreadScrollTarget({
        isRunning: false,
        lastReadAtAtOpen: 100,
        items: [user("u1", 50), assistant("a1", 90), user("u2", 110), assistant("a2", 150), assistant("a3", 200)],
      }),
    ).toEqual({ kind: "item", itemKey: "a2" });
  });

  it("scrolls to an unread process_loop before an unread assistant message", () => {
    expect(
      resolveThreadScrollTarget({
        isRunning: false,
        lastReadAtAtOpen: 100,
        items: [user("u1", 90), loop("l1", 110, 140), assistant("a1", 150)],
      }),
    ).toEqual({ kind: "item", itemKey: "l1" });
  });

  it("falls back to bottom when no item is newer than lastReadAtAtOpen", () => {
    expect(
      resolveThreadScrollTarget({
        isRunning: false,
        lastReadAtAtOpen: 500,
        items: [user("u1", 100), assistant("a1", 200)],
      }),
    ).toEqual({ kind: "bottom" });
  });
});
