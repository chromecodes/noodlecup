import { describe, expect, it } from "vitest";
import type { ThreadEventRecord } from "@noodlecup/domain";
import { parseThreadEvent, pendingPermissionIds } from "./threadEvents.js";

function ev(seq: number, type: string, payload: unknown): ThreadEventRecord {
  return { id: `e${seq}`, threadId: "t1", seq, actorId: "a", type, payloadJson: JSON.stringify(payload), createdAt: seq };
}

describe("parseThreadEvent", () => {
  it("extracts text and tool name defensively", () => {
    const p = parseThreadEvent(ev(1, "tool_call", { type: "tool_call", toolName: "grep", text: "searching" }));
    expect(p.toolName).toBe("grep");
    expect(p.text).toBe("searching");
    expect(p.collapsible).toBe(true);
  });
  it("finds permission request ids", () => {
    const list = [parseThreadEvent(ev(2, "permission_request", { type: "permission_request", requestId: "r1" }))];
    expect(pendingPermissionIds(list)).toEqual(["r1"]);
  });
  it("tolerates malformed payloadJson", () => {
    const bad: ThreadEventRecord = { id: "x", threadId: "t", seq: 1, actorId: "a", type: "message", payloadJson: "{nope", createdAt: 0 };
    expect(parseThreadEvent(bad).text).toBeNull();
  });
});
