import { describe, expect, it } from "vitest";
import { foldTimeline, groupTimelineForDisplay, type TimelineItem } from "./timeline.js";

const user = (key: string): Extract<TimelineItem, { kind: "user" }> => ({ kind: "user", key, text: "hi" });
const assistant = (key: string): Extract<TimelineItem, { kind: "assistant" }> => ({ kind: "assistant", key, text: "answer", streaming: false });
const thinking = (key: string, streaming = false): Extract<TimelineItem, { kind: "thinking" }> => ({ kind: "thinking", key, text: `thought ${key}`, streaming });
const tool = (key: string, opts: { done?: boolean; error?: string } = {}): Extract<TimelineItem, { kind: "tool" }> => ({
  kind: "tool",
  key,
  toolCallId: `tc-${key}`,
  name: "bash",
  done: opts.done ?? true,
  ...(opts.error ? { error: opts.error } : {}),
});
const decidedPermission = (key: string, decision: "allow" | "deny"): Extract<TimelineItem, { kind: "permission" }> => ({
  kind: "permission",
  key,
  requestId: `r-${key}`,
  title: "Run command",
  decision,
});
const pendingPermission = (key: string): Extract<TimelineItem, { kind: "permission" }> => ({
  kind: "permission",
  key,
  requestId: `r-${key}`,
  title: "Run command",
});

describe("groupTimelineForDisplay", () => {
  it("returns [] for an empty array", () => {
    expect(groupTimelineForDisplay([])).toEqual([]);
  });

  it("groups thinking + multiple tools + decided permission into one process_loop", () => {
    const out = groupTimelineForDisplay([
      user("s1"),
      thinking("s2"),
      tool("s3"),
      decidedPermission("s4", "allow"),
      tool("s5"),
      assistant("s6"),
    ]);
    expect(out.map((i) => i.kind)).toEqual(["user", "process_loop", "assistant"]);
    const loop = out[1] as Extract<(typeof out)[number], { kind: "process_loop" }>;
    expect(loop.steps.map((s) => s.kind)).toEqual(["thinking", "tool", "permission", "tool"]);
    expect(loop.thoughtCount).toBe(1);
    expect(loop.toolCount).toBe(2);
    expect(loop.streaming).toBe(false);
  });

  it("splits loops cleanly across assistant and user messages", () => {
    const out = groupTimelineForDisplay([
      thinking("s1"),
      tool("s2"),
      assistant("s3"),
      thinking("s4"),
      user("s5"),
      tool("s6"),
    ]);
    expect(out.map((i) => i.kind)).toEqual(["process_loop", "assistant", "process_loop", "user", "process_loop"]);
    const loops = out.filter((i): i is Extract<(typeof out)[number], { kind: "process_loop" }> => i.kind === "process_loop");
    expect(loops).toHaveLength(3);
    expect(loops[0]!.steps.map((s) => s.key)).toEqual(["s1", "s2"]);
    expect(loops[1]!.steps.map((s) => s.key)).toEqual(["s4"]);
    expect(loops[2]!.steps.map((s) => s.key)).toEqual(["s6"]);
  });

  it("keeps pending permission cards top-level outside the loop", () => {
    const out = groupTimelineForDisplay([
      thinking("s1"),
      pendingPermission("s2"),
      tool("s3"),
    ]);
    expect(out.map((i) => i.kind)).toEqual(["process_loop", "permission", "process_loop"]);
    const loops = out.filter((i): i is Extract<(typeof out)[number], { kind: "process_loop" }> => i.kind === "process_loop");
    expect(loops).toHaveLength(2);
    expect(loops[0]!.steps.map((s) => s.key)).toEqual(["s1"]);
    expect(loops[1]!.steps.map((s) => s.key)).toEqual(["s3"]);
  });

  it("lets error, compaction, and handoff items break open loops", () => {
    const out = groupTimelineForDisplay([
      thinking("s1"),
      { kind: "error", key: "s2", message: "boom" },
      tool("s3"),
      { kind: "compaction", key: "s4", status: "completed" },
      tool("s5"),
      { kind: "handoff", key: "s6", profileName: "pi-work" },
      thinking("s7"),
    ]);
    expect(out.map((i) => i.kind)).toEqual([
      "process_loop",
      "error",
      "process_loop",
      "compaction",
      "process_loop",
      "handoff",
      "process_loop",
    ]);
  });

  it("computes thoughtCount, toolCount, errorCount, and streaming accurately", () => {
    const out = groupTimelineForDisplay([
      thinking("s1", true),
      tool("s2", { done: false }),
      tool("s3", { error: "exit 1" }),
      decidedPermission("s4", "deny"),
      thinking("s5", false),
    ]);
    const loop = out[0] as Extract<(typeof out)[number], { kind: "process_loop" }>;
    expect(loop.thoughtCount).toBe(2);
    expect(loop.toolCount).toBe(2);
    expect(loop.errorCount).toBe(1);
    expect(loop.streaming).toBe(true);
    expect(loop.key).toBe("s1");
  });

  it("marks a settled loop as not streaming", () => {
    const out = groupTimelineForDisplay([thinking("s1"), tool("s2"), decidedPermission("s3", "allow")]);
    const loop = out[0] as Extract<(typeof out)[number], { kind: "process_loop" }>;
    expect(loop.streaming).toBe(false);
  });
});

describe("foldTimeline status notices", () => {
  it("surfaces status events with detail text as visible notice rows and skips bare status", () => {
    const items = foldTimeline(
      [
        {
          id: "e1",
          threadId: "t1",
          seq: 1,
          actorId: "system",
          type: "status",
          payloadJson: JSON.stringify({ type: "status", status: "running" }),
          createdAt: 100,
        },
        {
          id: "e2",
          threadId: "t1",
          seq: 2,
          actorId: "system",
          type: "status",
          payloadJson: JSON.stringify({
            type: "status",
            status: "running",
            detail: "App restarted — auto-resuming interrupted turn.",
          }),
          createdAt: 200,
        },
      ],
      true,
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "notice",
      text: "App restarted — auto-resuming interrupted turn.",
      status: "running",
    });
  });
});