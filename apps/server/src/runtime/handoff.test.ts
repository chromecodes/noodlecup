import { describe, expect, it } from "vitest";
import type { NormalizedEvent, ThreadEventRecord } from "@noodlecup/domain";
import { buildHandoffPrompt } from "./handoff.js";

let seq = 0;
function ev(event: NormalizedEvent): ThreadEventRecord {
  return {
    id: `e-${++seq}`,
    threadId: "t1",
    seq,
    actorId: "p1",
    type: event.type,
    payloadJson: JSON.stringify(event),
    createdAt: seq * 10,
  };
}

const SECRET = "sk-LEAK-ME-1234567890abcdef";

describe("buildHandoffPrompt", () => {
  it("summarizes recent turns and tool names/outcomes", () => {
    const events = [
      ev({ type: "user_message", text: "inspect the repo" }),
      ev({ type: "tool_call", toolCallId: "tc1", name: "bash", input: { cmd: "ls" } }),
      ev({ type: "tool_result", toolCallId: "tc1", output: "huge output ".repeat(100) }),
      ev({ type: "assistant_message", text: "The repo has two packages." }),
      ev({ type: "user_message", text: "now fix the bug" }),
      ev({ type: "tool_call", toolCallId: "tc2", name: "edit" }),
      ev({ type: "tool_result", toolCallId: "tc2", isError: true, output: "boom" }),
    ];
    const prompt = buildHandoffPrompt(events);
    expect(prompt).toContain("handoff summary");
    expect(prompt).toContain("inspect the repo");
    expect(prompt).toContain("fix the bug");
    expect(prompt).toContain("The repo has two packages.");
    expect(prompt).toContain("- bash (ok)");
    expect(prompt).toContain("- edit (failed)");
    // Giant tool outputs never ride along.
    expect(prompt).not.toContain("huge output");
    expect(prompt.length).toBeLessThanOrEqual(6000);
  });

  it("is bounded to maxChars even with giant inputs", () => {
    const events: ThreadEventRecord[] = [];
    for (let i = 0; i < 50; i++) {
      events.push(ev({ type: "user_message", text: `question ${i} ${"x".repeat(2000)}` }));
      events.push(ev({ type: "assistant_message", text: `answer ${i} ${"y".repeat(2000)}` }));
    }
    const bounded = buildHandoffPrompt(events, { maxChars: 1500 });
    expect(bounded.length).toBeLessThanOrEqual(1500);
    const defaultBounded = buildHandoffPrompt(events);
    expect(defaultBounded.length).toBeLessThanOrEqual(6000);
  });

  it("redacts credential-shaped content", () => {
    const events = [
      ev({ type: "user_message", text: `my key is ${SECRET} please use it` }),
      ev({ type: "assistant_message", text: `using Bearer ghd_XXXXYYYZZZZ1234567890abcd now` }),
    ];
    const prompt = buildHandoffPrompt(events);
    expect(prompt).not.toContain(SECRET);
    expect(prompt).not.toContain("ghd_XXXXYYYZZZZ1234567890abcd");
    expect(prompt).toContain("[redacted]");
  });

  it("handles empty and malformed history", () => {
    expect(buildHandoffPrompt([])).toContain("handoff summary");
    const bad: ThreadEventRecord = { id: "b", threadId: "t1", seq: 1, actorId: "a", type: "error", payloadJson: "{broken", createdAt: 1 };
    expect(() => buildHandoffPrompt([bad])).not.toThrow();
  });
});