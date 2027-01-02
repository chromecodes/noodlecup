import { describe, expect, it } from "vitest";
import type { ThreadRecord } from "@noodlecup/domain";
import { collectPriorityThreads } from "./priority.js";

function thread(overrides: Partial<ThreadRecord> & Pick<ThreadRecord, "id">): ThreadRecord {
  return {
    projectId: null,
    profileId: "p1",
    harnessId: "claude-code",
    model: null,
    effort: null,
    status: "idle",
    createdAt: 1000,
    updatedAt: 2000,
    archivedAt: null,
    lastReadAt: null,
    ...overrides,
  } as ThreadRecord;
}

describe("collectPriorityThreads", () => {
  it("collects approvals, questions, and errors with reason precedence", () => {
    const threads = [
      thread({ id: "a", updatedAt: 10 }),
      thread({ id: "b", updatedAt: 20 }),
      thread({ id: "c", updatedAt: 30, status: "error" }),
    ];
    const items = collectPriorityThreads(threads, new Set(["a"]), new Set(["b"]), new Set(["a", "c"]));
    expect(items.map((i) => [i.thread.id, i.reason])).toEqual([
      ["c", "error"],
      ["b", "question"],
      ["a", "approval"], // approval wins over error for the same thread
    ]);
  });

  it("skips archived and unknown ids honestly", () => {
    const threads = [thread({ id: "arch", archivedAt: 5 }), thread({ id: "live", status: "error" })];
    const items = collectPriorityThreads(threads, new Set(["arch", "ghost"]), new Set(), new Set(["live"]));
    expect(items.map((i) => i.thread.id)).toEqual(["live"]);
  });

  it("sorts newest activity first", () => {
    const threads = [thread({ id: "old", updatedAt: 1, status: "error" }), thread({ id: "new", updatedAt: 2, status: "error" })];
    const items = collectPriorityThreads(threads, new Set(), new Set());
    expect(items.map((i) => i.thread.id)).toEqual(["new", "old"]);
  });

  it("falls back to scanning thread status when no error ids are provided", () => {
    const threads = [thread({ id: "x", status: "error" }), thread({ id: "y", status: "running" })];
    const items = collectPriorityThreads(threads, new Set(), new Set());
    expect(items.map((i) => i.thread.id)).toEqual(["x"]);
  });

  it("returns empty for empty inputs", () => {
    expect(collectPriorityThreads([], new Set(), new Set(), new Set())).toEqual([]);
  });
});
