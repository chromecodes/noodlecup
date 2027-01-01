import { describe, expect, it } from "vitest";
import {
  buildSubagentForest,
  filterThreads,
  formatElapsedSince,
  groupThreadsForMobileInbox,
  isThreadUnread,
  threadStatusTone,
} from "./threads.js";

const base: { id: string; status: "idle" | "running" | "error"; updatedAt: number; archivedAt: number | null } = { id: "t1", status: "idle", updatedAt: 100, archivedAt: null };

describe("groupThreadsForMobileInbox", () => {
  it("groups by approval/running/error/recent and skips archived", () => {
    const g = groupThreadsForMobileInbox(
      [
        { ...base, id: "a" },
        { ...base, id: "b", status: "running" },
        { ...base, id: "c", status: "error" },
        { ...base, id: "d" },
        { ...base, id: "e", archivedAt: 5 },
      ],
      new Set(["d"]),
    );
    expect(g.needsApproval.map((t) => t.id)).toEqual(["d"]);
    expect(g.running.map((t) => t.id)).toEqual(["b"]);
    expect(g.error.map((t) => t.id)).toEqual(["c"]);
    expect(g.recent.map((t) => t.id)).toEqual(["a"]);
  });
});

describe("unread / tone / elapsed", () => {
  it("unread when lastReadAt 0 or < updatedAt", () => {
    expect(isThreadUnread({ updatedAt: 10, lastReadAt: 0 })).toBe(true);
    expect(isThreadUnread({ updatedAt: 10, lastReadAt: 5 })).toBe(true);
    expect(isThreadUnread({ updatedAt: 10, lastReadAt: 10 })).toBe(false);
    expect(isThreadUnread({ updatedAt: 10, lastReadAt: null })).toBe(true);
  });
  it("tones map honestly", () => {
    expect(threadStatusTone("running")).toBe("running");
    expect(threadStatusTone("weird")).toBe("muted");
  });
  it("elapsed is honest em-dash for missing", () => {
    expect(formatElapsedSince(null, 1000)).toBe("—");
    expect(formatElapsedSince(0, 1000)).toBe("—");
    expect(formatElapsedSince(1_000_000 - 5 * 60_000, 1_000_000)).toBe("5m");
  });
});

describe("buildSubagentForest / filterThreads", () => {
  it("nests children by parentThreadId", () => {
    const forest = buildSubagentForest([
      { id: "root", status: "running", updatedAt: 3 },
      { id: "kid", parentThreadId: "root", status: "running", updatedAt: 2, depth: 1 },
      { id: "orphan", parentThreadId: "gone", status: "idle", updatedAt: 1 },
    ]);
    expect(forest.map((n) => n.thread.id)).toEqual(["root", "orphan"]);
    expect(forest[0]?.children.map((c) => c.thread.id)).toEqual(["kid"]);
    expect(forest[0]?.children[0]?.depth).toBe(1);
  });
  it("filters archived/project/search", () => {
    const rows = [
      { id: "1", title: "Alpha", archivedAt: null, projectId: "p1" },
      { id: "2", title: "Beta", archivedAt: 9, projectId: "p1" },
    ];
    expect(filterThreads(rows, "active").map((r) => r.id)).toEqual(["1"]);
    expect(filterThreads(rows, "archived").map((r) => r.id)).toEqual(["2"]);
    expect(filterThreads(rows, "project", { projectId: "p1", search: "alp" }).map((r) => r.id)).toEqual(["1"]);
  });
  it("all/project exclude archived unless includeArchived (mobile General/Project)", () => {
    const rows = [
      { id: "1", title: "Alpha", archivedAt: null, projectId: "p1", status: "idle" },
      { id: "2", title: "Beta", archivedAt: 9, projectId: "p1", status: "idle" },
    ] as const;
    expect(filterThreads(rows, "all").map((r) => r.id)).toEqual(["1"]);
    expect(filterThreads(rows, "all", { includeArchived: true }).map((r) => r.id)).toEqual(["1", "2"]);
    expect(filterThreads(rows, "project", { projectId: "p1", includeArchived: true }).map((r) => r.id)).toEqual(["1", "2"]);
    expect(filterThreads(rows, "project", { projectId: "p2", includeArchived: true })).toEqual([]);
  });
  it("working matches running + pending ids, never archived", () => {
    const rows = [
      { id: "1", title: "Alpha", archivedAt: null, projectId: "p1", status: "running" },
      { id: "2", title: "Beta", archivedAt: 9, projectId: "p1", status: "running" },
      { id: "3", title: "Gamma", archivedAt: null, projectId: "p1", status: "idle" },
      { id: "4", title: "Delta", archivedAt: null, projectId: "p1", status: "idle" },
    ] as const;
    expect(filterThreads(rows, "working").map((r) => r.id)).toEqual(["1"]);
    expect(filterThreads(rows, "working", { pendingThreadIds: new Set(["4"]) }).map((r) => r.id)).toEqual(["1", "4"]);
    expect(filterThreads(rows, "working", { search: "gam" })).toEqual([]);
  });
});
