import { describe, expect, it } from "vitest";
import type { ThreadEventRecord } from "@noodlecup/domain";
import {
  coalescePiTranscript,
  countRawEventTypes,
  filterRawEvents,
  formatPiToolArgs,
  formatPiUsageLine,
  formatRawPayload,
  previewLines,
  serializeRawEventsJson,
} from "./rawEventsInspector.js";

function makeRecord(overrides: Partial<ThreadEventRecord>): ThreadEventRecord {
  return {
    id: "ev-1",
    threadId: "thr-1",
    seq: 1,
    actorId: "u",
    type: "user_message",
    payloadJson: JSON.stringify({ type: "user_message", text: "hi" }),
    createdAt: 1000,
    ...overrides,
  };
}

describe("rawEventsInspector helpers", () => {
  it("pretty-prints valid JSON and preserves malformed strings honestly", () => {
    expect(formatRawPayload('{"a":1,"b":2}')).toEqual({
      formatted: '{\n  "a": 1,\n  "b": 2\n}',
      validJson: true,
    });
    expect(formatRawPayload("{not-json")).toEqual({
      formatted: "{not-json",
      validJson: false,
    });
  });

  it("counts event types dynamically sorted by count then name and filters cleanly", () => {
    const records = [
      makeRecord({ seq: 1, type: "user_message" }),
      makeRecord({ seq: 2, type: "tool_call" }),
      makeRecord({ seq: 3, type: "tool_call" }),
      makeRecord({ seq: 4, type: "assistant_message" }),
    ];
    expect(countRawEventTypes(records)).toEqual([
      { type: "tool_call", count: 2 },
      { type: "assistant_message", count: 1 },
      { type: "user_message", count: 1 },
    ]);
    expect(filterRawEvents(records, "all")).toHaveLength(4);
    expect(filterRawEvents(records, "tool_call").map((r) => r.seq)).toEqual([2, 3]);
  });

  it("serializes parsed payloads and keeps malformed strings verbatim", () => {
    const out = serializeRawEventsJson([
      makeRecord({ seq: 1, payloadJson: '{"text":"hello"}' }),
      makeRecord({ seq: 2, payloadJson: "raw-text" }),
    ]);
    const parsed = JSON.parse(out) as Array<{ seq: number; payload: unknown }>;
    expect(parsed[0]?.payload).toEqual({ text: "hello" });
    expect(parsed[1]?.payload).toBe("raw-text");
  });

  it("coalesces consecutive assistant_delta and thinking chunks into clean Pi blocks", () => {
    const records = [
      makeRecord({ seq: 1, type: "user_message", payloadJson: '{"text":"hi"}' }),
      makeRecord({ seq: 2, actorId: "a", type: "thinking", payloadJson: '{"text":"let "}' }),
      makeRecord({ seq: 3, actorId: "a", type: "thinking", payloadJson: '{"text":"me check"}' }),
      makeRecord({ seq: 4, actorId: "a", type: "tool_call", payloadJson: '{"name":"bash","input":{"command":"ls -la"}}' }),
      makeRecord({ seq: 5, actorId: "a", type: "assistant_delta", payloadJson: '{"text":"Done"}' }),
      makeRecord({ seq: 6, actorId: "a", type: "assistant_delta", payloadJson: '{"text":"!"}' }),
    ];
    const transcript = coalescePiTranscript(records);
    expect(transcript).toHaveLength(4);
    expect(transcript[1]).toMatchObject({ type: "thinking", text: "let me check", mergedCount: 2, seq: 2, endSeq: 3 });
    expect(transcript[3]).toMatchObject({ type: "assistant_delta", text: "Done!", mergedCount: 2, seq: 5, endSeq: 6 });
    expect(formatPiToolArgs({ command: "pnpm test" })).toBe("pnpm test");
    expect(formatPiUsageLine({ inputTokens: 1200, outputTokens: 300, costUsd: null })).toBe("in 1,200 · out 300");
    expect(previewLines("a\nb\nc\nd", 2)).toEqual({ shown: "a\nb", hiddenLines: 2 });
  });
});
