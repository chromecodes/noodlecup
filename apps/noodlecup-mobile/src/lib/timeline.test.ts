import { describe, expect, it } from "vitest";
import type { ThreadEventRecord } from "@noodlecup/domain";
import {
  extractThreadStatus,
  foldTimeline,
  formatToolAction,
  getFallbackThreadError,
  groupTimelineForDisplay,
  mergeThreadEvents,
  relayEventToThreadEventRecord,
} from "./timeline.js";

function ev(seq: number, payload: Record<string, unknown>, createdAt = seq * 1000): ThreadEventRecord {
  return {
    id: `e${seq}`,
    threadId: "t1",
    seq,
    type: String(payload.type ?? "event"),
    payloadJson: JSON.stringify(payload),
    createdAt,
  } as ThreadEventRecord;
}

describe("timeline", () => {
  it("coalesces assistant_delta and settles on assistant_message", () => {
    const items = foldTimeline([
      ev(1, { type: "user_message", text: "Hi" }),
      ev(2, { type: "assistant_delta", text: "Hello " }),
      ev(3, { type: "assistant_delta", text: "world" }),
      ev(4, { type: "assistant_message", text: "Hello world!" }),
    ], false);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: "user", text: "Hi", seq: 1 });
    expect(items[1]).toMatchObject({ kind: "assistant", text: "Hello world!", streaming: false, seq: 2, upToSeq: 4 });
  });

  it("pairs tool_call and tool_result and folds thinking/tool/resolved permission into process_loop", () => {
    const folded = foldTimeline([
      ev(1, { type: "thinking", text: "Let me " }, 1000),
      ev(2, { type: "thinking", text: "check." }, 1500),
      ev(3, { type: "tool_call", toolCallId: "tc1", name: "read_file", input: { path: "/repo/a/foo.ts" } }, 2000),
      ev(4, { type: "tool_result", toolCallId: "tc1", output: "contents" }, 3000),
      ev(5, { type: "permission_request", requestId: "p1", title: "Run command" }, 3500),
      ev(6, { type: "permission_response", requestId: "p1", decision: "allow" }, 4000),
      ev(7, { type: "permission_request", requestId: "p2", title: "Delete file" }, 4500),
      ev(8, { type: "assistant_message", text: "Done." }, 5000),
    ], false);

    const grouped = groupTimelineForDisplay(folded);
    expect(grouped).toHaveLength(3);
    expect(grouped[0]).toMatchObject({
      kind: "process_loop",
      thoughtCount: 1,
      toolCount: 1,
      errorCount: 0,
      streaming: false,
      durationMs: 2500,
    });
    // Pending permission stays top-level actionable.
    expect(grouped[1]).toMatchObject({ kind: "permission", requestId: "p2" });
    expect((grouped[1] as { decision?: string }).decision).toBeUndefined();
    expect(grouped[2]).toMatchObject({ kind: "assistant", text: "Done." });
  });

  it("formats tool actions with category verbs and basenames", () => {
    expect(formatToolAction({ name: "read_file", input: JSON.stringify({ path: "/src/app.ts" }), done: true })).toEqual({
      verb: "Read",
      target: "app.ts",
      category: "read",
    });
    expect(formatToolAction({ name: "run_command", input: JSON.stringify({ command: "pnpm test" }), done: true })).toEqual({
      verb: "Ran",
      target: "pnpm test",
      category: "command",
    });
    expect(formatToolAction({ name: "edit_file", input: JSON.stringify({ path: "/src/x.ts" }), done: false })).toEqual({
      verb: "Editing",
      target: "x.ts",
      category: "edit",
    });
  });

  it("handles compaction, handoff, error, and status detail notices", () => {
    const items = foldTimeline([
      ev(1, { type: "compaction", compactionId: "c1", status: "started" }),
      ev(2, { type: "compaction", compactionId: "c1", status: "completed" }),
      ev(3, { type: "handoff", profileName: "Claude" }),
      ev(4, { type: "error", message: "boom" }),
      ev(5, { type: "status", status: "idle", detail: "Recovered" }),
    ], false);

    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({ kind: "compaction", compactionId: "c1", status: "completed" });
    expect(items[1]).toMatchObject({ kind: "handoff", profileName: "Claude" });
    expect(items[2]).toMatchObject({ kind: "error", message: "boom" });
    expect(items[3]).toMatchObject({ kind: "notice", text: "Recovered", status: "idle" });
  });

  it("mergeThreadEvents dedupes by seq and sorts ascending", () => {
    const merged = mergeThreadEvents(
      [ev(3, { type: "assistant_delta", text: "old" }), ev(1, { type: "user_message", text: "hi" })],
      [ev(2, { type: "status", status: "running" }), ev(3, { type: "assistant_delta", text: "new" })],
    );
    expect(merged.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(JSON.parse(merged[2]!.payloadJson)).toMatchObject({ text: "new" });
  });

  it("relayEventToThreadEventRecord converts both persisted records and bare events", () => {
    const r1 = relayEventToThreadEventRecord({
      kind: "user_message",
      payload: { id: "x", threadId: "t1", seq: 2, type: "user_message", payloadJson: '{"type":"user_message","text":"yo"}', createdAt: 99 },
    });
    expect(r1).toEqual({
      id: "x",
      threadId: "t1",
      seq: 2,
      type: "user_message",
      payloadJson: '{"type":"user_message","text":"yo"}',
      createdAt: 99,
    });

    const r2 = relayEventToThreadEventRecord({
      kind: "status",
      threadId: "t1",
      seq: 5,
      payload: { type: "status", status: "idle" },
    });
    expect(r2).not.toBeNull();
    expect(extractThreadStatus(r2!)).toBe("idle");

    expect(relayEventToThreadEventRecord({ kind: "status", payload: "bad" })).toBeNull();
  });

  it("returns fallback thread error only when missing from loaded timeline slice", () => {
    const items = foldTimeline([ev(1, { type: "error", message: "Existing error" })], false);
    expect(getFallbackThreadError({ status: "error", lastError: "Existing error" }, items)).toBeNull();
    expect(getFallbackThreadError({ status: "error", lastError: "  Existing error  " }, items)).toBeNull();
    expect(getFallbackThreadError({ status: "error", lastError: "Session open failed" }, items)).toBe("Session open failed");
    expect(getFallbackThreadError({ status: "idle", lastError: "Session open failed" }, items)).toBeNull();
    expect(getFallbackThreadError({ status: "error", lastError: "   " }, items)).toBeNull();
    expect(getFallbackThreadError(null, items)).toBeNull();
  });
});
