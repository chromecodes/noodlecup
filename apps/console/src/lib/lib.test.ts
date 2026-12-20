import { describe, expect, it } from "vitest";
import type { NormalizedEvent, ThreadEventRecord } from "@noodlecup/domain";
import { foldTimeline } from "./timeline.js";
import { deriveThreadTitle, harnessShortLabel, previewText, wordCount } from "./format.js";

function ev(seq: number, event: NormalizedEvent): ThreadEventRecord {
  return {
    id: `e-${seq}`,
    threadId: "t1",
    seq,
    actorId: "p1",
    type: event.type,
    payloadJson: JSON.stringify(event),
    createdAt: seq * 100,
  };
}

describe("foldTimeline", () => {
  it("splits thinking blocks around tool calls and keeps tail streaming while running", () => {
    const records = [
      ev(1, { type: "user_message", text: "inspect repo" }),
      ev(2, { type: "thinking", text: "First " }),
      ev(3, { type: "thinking", text: "thought." }),
      ev(4, { type: "tool_call", toolCallId: "tc1", name: "ls", input: { dir: "." } }),
      ev(5, { type: "tool_result", toolCallId: "tc1", output: "README.md" }),
      ev(6, { type: "thinking", text: "Second thought." }),
    ];

    const live = foldTimeline(records, true);
    expect(live.map((i) => i.kind)).toEqual(["user", "thinking", "tool", "thinking"]);
    expect(live[1]).toMatchObject({ kind: "thinking", text: "First thought.", streaming: false });
    expect(live[2]).toMatchObject({ kind: "tool", name: "ls", done: true, output: "README.md" });
    expect(live[3]).toMatchObject({ kind: "thinking", text: "Second thought.", streaming: true });

    const settled = foldTimeline(records, false);
    expect(settled[3]).toMatchObject({ kind: "thinking", streaming: false });
  });

  it("pairs permission responses onto matching requests", () => {
    const items = foldTimeline([
      ev(1, { type: "permission_request", requestId: "r1", title: "Run command" }),
      ev(2, { type: "permission_response", requestId: "r1", decision: "allow" }),
    ], false);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "permission", requestId: "r1", decision: "allow" });
  });

  it("ignores malformed JSON payloads without throwing", () => {
    const bad: ThreadEventRecord = {
      id: "bad",
      threadId: "t1",
      seq: 1,
      actorId: "p1",
      type: "error",
      payloadJson: "{broken",
      createdAt: 100,
    };
    expect(foldTimeline([bad], false)).toEqual([]);
  });
});

describe("format helpers", () => {
  it("formats harness short labels, words, and previews", () => {
    expect(harnessShortLabel("antigravity")).toBe("agy");
    expect(harnessShortLabel("pi")).toBe("pi");
    expect(wordCount("  one   two\nthree ")).toBe(3);
    expect(wordCount("   ")).toBe(0);
    expect(previewText("hello   world\nagain", 10)).toBe("hello worl…");
    expect(previewText("short", 20)).toBe("short");
  });

  it("derives concise thread titles from the first message", () => {
    expect(deriveThreadTitle("Fix the sidebar collapse\nand more")).toBe("Fix the sidebar collapse");
    expect(deriveThreadTitle("\n\n  spaced   out  \nsecond line")).toBe("spaced out");
    expect(deriveThreadTitle("x".repeat(80))).toBe(`${"x".repeat(60)}…`);
    expect(deriveThreadTitle("   ")).toBe("New Thread");
    expect(deriveThreadTitle("")).toBe("New Thread");
  });
});
