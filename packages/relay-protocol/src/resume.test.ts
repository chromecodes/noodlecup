import { describe, expect, it } from "vitest";
import {
  IDEMPOTENT_ACTION_KINDS,
  NON_IDEMPOTENT_ACTION_KINDS,
  NonIdempotentActionError,
  OutboundQueue,
  classifyActionKind,
  evaluateResumeCursor,
} from "./resume.js";

describe("evaluateResumeCursor", () => {
  it("reports up-to-date when the client holds the host's latest seq", () => {
    expect(evaluateResumeCursor({ clientLastSeq: 5, hostOldestSeq: 1, hostLatestSeq: 5 })).toEqual({
      verdict: "up-to-date",
      clientLastSeq: 5,
      hostLatestSeq: 5,
    });
    expect(evaluateResumeCursor({ clientLastSeq: 0, hostOldestSeq: 0, hostLatestSeq: 0 })).toEqual({
      verdict: "up-to-date",
      clientLastSeq: 0,
      hostLatestSeq: 0,
    });
  });

  it("computes the exact contiguous replay range", () => {
    const decision = evaluateResumeCursor({ clientLastSeq: 2, hostOldestSeq: 1, hostLatestSeq: 5 });
    expect(decision).toEqual({ verdict: "replay", fromSeq: 3, toSeq: 5, count: 3 });
    // Client exactly one behind the retention window: contiguous replay.
    expect(evaluateResumeCursor({ clientLastSeq: 4, hostOldestSeq: 5, hostLatestSeq: 9 })).toEqual({
      verdict: "replay",
      fromSeq: 5,
      toSeq: 9,
      count: 5,
    });
    // Full history retained, fresh client.
    expect(evaluateResumeCursor({ clientLastSeq: 0, hostOldestSeq: 1, hostLatestSeq: 3 })).toEqual({
      verdict: "replay",
      fromSeq: 1,
      toSeq: 3,
      count: 3,
    });
  });

  it("requires resync when the client is behind the retention window (gap)", () => {
    expect(evaluateResumeCursor({ clientLastSeq: 2, hostOldestSeq: 5, hostLatestSeq: 9 })).toEqual({
      verdict: "resync-required",
      reason: "gap",
      clientLastSeq: 2,
      hostOldestSeq: 5,
      hostLatestSeq: 9,
    });
    expect(evaluateResumeCursor({ clientLastSeq: 0, hostOldestSeq: 3, hostLatestSeq: 9 })).toMatchObject({
      verdict: "resync-required",
      reason: "gap",
    });
  });

  it("requires resync when the client is ahead of the host", () => {
    expect(evaluateResumeCursor({ clientLastSeq: 10, hostOldestSeq: 1, hostLatestSeq: 5 })).toEqual({
      verdict: "resync-required",
      reason: "ahead-of-host",
      clientLastSeq: 10,
      hostOldestSeq: 1,
      hostLatestSeq: 5,
    });
  });

  it("rejects invalid inputs", () => {
    expect(() => evaluateResumeCursor({ clientLastSeq: -1, hostOldestSeq: 0, hostLatestSeq: 0 })).toThrow(
      RangeError,
    );
    expect(() => evaluateResumeCursor({ clientLastSeq: 1, hostOldestSeq: 1.5, hostLatestSeq: 2 })).toThrow(
      RangeError,
    );
    expect(() => evaluateResumeCursor({ clientLastSeq: 1, hostOldestSeq: 5, hostLatestSeq: 2 })).toThrow(
      RangeError,
    );
  });
});

describe("classifyActionKind", () => {
  it("knows the v1 idempotent and destructive sets", () => {
    expect(IDEMPOTENT_ACTION_KINDS.has("note-draft")).toBe(true);
    expect(IDEMPOTENT_ACTION_KINDS.has("note-edit")).toBe(true);
    expect(NON_IDEMPOTENT_ACTION_KINDS.has("permission-decision")).toBe(true);
    expect(NON_IDEMPOTENT_ACTION_KINDS.has("thread-delete")).toBe(true);
    expect(NON_IDEMPOTENT_ACTION_KINDS.has("thread-cancel")).toBe(true);
  });

  it("classifies unknown kinds as unknown (treated non-idempotent)", () => {
    expect(classifyActionKind("note-draft")).toBe("idempotent");
    expect(classifyActionKind("permission-decision")).toBe("non-idempotent");
    expect(classifyActionKind("mystery-action")).toBe("unknown");
  });
});

describe("OutboundQueue", () => {
  it("enqueues and flushes idempotent actions in FIFO order", async () => {
    const queue = new OutboundQueue();
    queue.enqueue({ id: "a", kind: "note-draft", payload: { text: "first" }, enqueuedAt: 100 });
    queue.enqueue({ id: "b", kind: "note-edit", payload: { text: "second" }, enqueuedAt: 200 });
    expect(queue.size).toBe(2);
    const seen: string[] = [];
    const summary = await queue.flush((action) => {
      seen.push(action.id);
      return true;
    });
    expect(seen).toEqual(["a", "b"]);
    expect(summary).toEqual({ flushed: 2, kept: 0, reconfirmRequired: 0 });
    expect(queue.size).toBe(0);
  });

  it("keeps actions the handler rejects", async () => {
    const queue = new OutboundQueue();
    queue.enqueue({ id: "a", kind: "note-draft", payload: null });
    queue.enqueue({ id: "b", kind: "note-draft", payload: null });
    let calls = 0;
    const summary = await queue.flush(() => (calls += 1) === 2);
    expect(summary.flushed).toBe(1);
    expect(summary.kept).toBe(1);
    expect(queue.pending().map((a) => a.id)).toEqual(["a"]);
  });

  it("rejects non-idempotent actions outright", () => {
    const queue = new OutboundQueue();
    for (const kind of ["permission-decision", "thread-delete", "thread-cancel"]) {
      expect(() => queue.enqueue({ id: kind, kind, payload: null })).toThrow(
        NonIdempotentActionError,
      );
    }
    expect(() => queue.enqueue({ id: "u", kind: "mystery-action", payload: null })).toThrow(
      NonIdempotentActionError,
    );
    expect(queue.size).toBe(0);
  });

  it("stores reconfirm-flagged destructive actions but never auto-flushes them", async () => {
    const queue = new OutboundQueue();
    queue.enqueue({ id: "draft", kind: "note-draft", payload: { text: "x" } });
    queue.enqueueReconfirm({ id: "perm", kind: "permission-decision", payload: { decision: "allow" } });
    queue.enqueueReconfirm({ id: "del", kind: "thread-delete", payload: { threadId: "t1" } });
    const handled: string[] = [];
    const summary = await queue.flush((action) => {
      handled.push(action.id);
      return true;
    });
    expect(handled).toEqual(["draft"]);
    expect(summary).toEqual({ flushed: 1, kept: 0, reconfirmRequired: 2 });
    expect(queue.reconfirmPending().map((a) => a.id)).toEqual(["perm", "del"]);
    expect(queue.reconfirmPending().every((a) => a.requiresReconfirm)).toBe(true);
  });

  it("supports remove and clear", () => {
    const queue = new OutboundQueue();
    queue.enqueue({ id: "a", kind: "note-draft", payload: null });
    queue.enqueue({ id: "b", kind: "note-draft", payload: null });
    expect(queue.remove("a")).toBe(true);
    expect(queue.remove("missing")).toBe(false);
    expect(queue.size).toBe(1);
    queue.clear();
    expect(queue.size).toBe(0);
  });

  it("reports pending snapshots defensively", () => {
    const queue = new OutboundQueue();
    queue.enqueue({ id: "a", kind: "note-edit", payload: { id: 1 }, enqueuedAt: 42 });
    const snapshot = queue.pending();
    snapshot[0]!.id = "mutated";
    expect(queue.pending()[0]?.id).toBe("a");
    expect(queue.pending()[0]?.enqueuedAt).toBe(42);
  });
});
