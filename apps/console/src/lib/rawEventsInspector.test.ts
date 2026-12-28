import { describe, expect, it } from "vitest";
import type { ThreadEventRecord } from "@noodlecup/domain";
import {
  countRawEventTypes,
  filterRawEvents,
  formatRawPayload,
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
});
