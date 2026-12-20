import { describe, it, expect } from "vitest";
import type { ThreadEventRecord } from "@noodlecup/domain";
import { deriveThreadTitle, TITLE_FALLBACK } from "./title-gen.js";

let seq = 0;
function userEvent(text: string): ThreadEventRecord {
  return {
    id: `e${++seq}`, threadId: "t1", seq, actorId: "user",
    type: "user_message", payloadJson: JSON.stringify({ type: "user_message", text }),
    createdAt: Date.now(),
  };
}
function otherEvent(type: string): ThreadEventRecord {
  return {
    id: `e${++seq}`, threadId: "t1", seq, actorId: "agent",
    type, payloadJson: JSON.stringify({ type }), createdAt: Date.now(),
  };
}

describe("deriveThreadTitle", () => {
  it("falls back when there are no events or no user message", () => {
    expect(deriveThreadTitle([])).toBe(TITLE_FALLBACK);
    expect(deriveThreadTitle([otherEvent("assistant_message"), otherEvent("tool_call")])).toBe(TITLE_FALLBACK);
  });

  it("falls back on malformed or non-string payloads", () => {
    const bad: ThreadEventRecord = { ...userEvent("x"), payloadJson: "{not json" };
    expect(deriveThreadTitle([bad])).toBe(TITLE_FALLBACK);
    const noText: ThreadEventRecord = { ...userEvent("x"), payloadJson: JSON.stringify({ type: "user_message" }) };
    expect(deriveThreadTitle([noText])).toBe(TITLE_FALLBACK);
    const blank: ThreadEventRecord = { ...userEvent("x"), payloadJson: JSON.stringify({ type: "user_message", text: "   \n " }) };
    expect(deriveThreadTitle([blank])).toBe(TITLE_FALLBACK);
  });

  it("derives a concise title from the first user message", () => {
    const title = deriveThreadTitle([userEvent("please refactor the billing module tonight")]);
    expect(title).toBe("Please refactor the billing module tonight");
  });

  it("uses the first user message even when other events come first", () => {
    const title = deriveThreadTitle([otherEvent("status"), userEvent("fix the flaky deploy pipeline"), userEvent("second message ignored")]);
    expect(title).toBe("Fix the flaky deploy pipeline");
  });

  it("caps titles at 7 words", () => {
    const title = deriveThreadTitle([userEvent("one two three four five six seven eight nine ten")]);
    expect(title).toBe("One two three four five six seven");
  });

  it("strips URLs", () => {
    const title = deriveThreadTitle([userEvent("check https://example.com/some/very/long/path out please")]);
    expect(title).toBe("Check out please");
  });

  it("strips markdown fences, inline code, links, and syntax", () => {
    const title = deriveThreadTitle([userEvent("```python\nprint('hi')\n```\nfix this **bold** `code` [link](https://x.y)")]);
    expect(title).toBe("Fix this bold code link");
  });

  it("strips list bullets and headings", () => {
    const title = deriveThreadTitle([userEvent("# Plan\n- first item\n- second item")]);
    expect(title).toBe("Plan first item second item");
  });

  it("truncates long messages to at most 60 chars at a word boundary", () => {
    const long = "supercalifragilistic ".repeat(10).trim(); // 7 words would be ~125 chars
    const title = deriveThreadTitle([userEvent(long)]);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.endsWith("…")).toBe(true);
    // No mid-word truncation: everything before the ellipsis is whole words.
    const body = title.slice(0, -1);
    expect(body.split(" ").every((w) => w.toLowerCase() === "supercalifragilistic")).toBe(true);
  });

  it("keeps short messages intact and capitalizes the first letter", () => {
    expect(deriveThreadTitle([userEvent("hello there")])).toBe("Hello there");
  });
});