import { describe, expect, it } from "vitest";
import type { ThreadRecord } from "@noodlecup/domain";
import {
  DEFAULT_SIDEBAR_FILTERS,
  buildThreadTree,
  groupActivity,
  groupThreadsForSidebar,
  sortSidebarGroup,
  toggleLifecycleFilter,
} from "./sidebar.js";

function thread(id: string, overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id,
    actorId: "a1",
    projectId: null,
    profileId: "pr1",
    title: `Thread ${id}`,
    permissionMode: "prompt",
    status: "idle",
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

const ids = (list: readonly ThreadRecord[]) => list.map((t) => t.id);

describe("groupThreadsForSidebar — lifecycle filter", () => {
  const threads = [
    thread("active", { projectId: "p1" }),
    thread("archived", { projectId: "p1", archivedAt: 5 }),
  ];

  it("hides archived threads by default (showActive only)", () => {
    const grouped = groupThreadsForSidebar(threads, DEFAULT_SIDEBAR_FILTERS);
    expect(ids(grouped.byProject.get("p1") ?? [])).toEqual(["active"]);
  });

  it("shows archived threads when showArchived is on", () => {
    const grouped = groupThreadsForSidebar(threads, {
      ...DEFAULT_SIDEBAR_FILTERS,
      showArchived: true,
    });
    expect(new Set(ids(grouped.byProject.get("p1") ?? []))).toEqual(new Set(["active", "archived"]));
  });

  it("hides active threads when showActive is off", () => {
    const grouped = groupThreadsForSidebar(threads, {
      ...DEFAULT_SIDEBAR_FILTERS,
      showActive: false,
      showArchived: true,
    });
    expect(ids(grouped.byProject.get("p1") ?? [])).toEqual(["archived"]);
  });

  it("returns empty groups when both lifecycle filters are off", () => {
    const grouped = groupThreadsForSidebar(threads, {
      ...DEFAULT_SIDEBAR_FILTERS,
      showActive: false,
      showArchived: false,
    });
    expect(grouped.pinned).toEqual([]);
    expect(grouped.general).toEqual([]);
    expect(grouped.byProject.size).toBe(0);
  });
});

describe("groupThreadsForSidebar — pinning dedup", () => {
  it("puts pinned threads in `pinned` and never duplicates them in general/byProject", () => {
    const threads = [
      thread("pinned-project", { projectId: "p1", pinnedAt: 3 }),
      thread("pinned-general", { projectId: null, pinnedAt: 1 }),
      thread("plain", { projectId: "p1" }),
    ];
    const grouped = groupThreadsForSidebar(threads, DEFAULT_SIDEBAR_FILTERS);
    expect(new Set(ids(grouped.pinned))).toEqual(new Set(["pinned-project", "pinned-general"]));
    expect(ids(grouped.general)).toEqual([]);
    expect(ids(grouped.byProject.get("p1") ?? [])).toEqual(["plain"]);
  });

  it("does not duplicate pinned threads even when archived threads are shown", () => {
    const threads = [thread("pinned-archived", { projectId: "p2", pinnedAt: 2, archivedAt: 9 })];
    const grouped = groupThreadsForSidebar(threads, { ...DEFAULT_SIDEBAR_FILTERS, showArchived: true });
    expect(ids(grouped.pinned)).toEqual(["pinned-archived"]);
    expect(grouped.byProject.size).toBe(0);
  });

  it("routes unpinned projectless threads to `general` and the rest to `byProject`", () => {
    const threads = [
      thread("g1", { projectId: null }),
      thread("g2", { projectId: null }),
      thread("p1a", { projectId: "p1" }),
      thread("p2a", { projectId: "p2" }),
    ];
    const grouped = groupThreadsForSidebar(threads, DEFAULT_SIDEBAR_FILTERS);
    expect(new Set(ids(grouped.general))).toEqual(new Set(["g1", "g2"]));
    expect(ids(grouped.byProject.get("p1") ?? [])).toEqual(["p1a"]);
    expect(ids(grouped.byProject.get("p2") ?? [])).toEqual(["p2a"]);
  });
});

describe("sortSidebarGroup", () => {
  it("puts running threads first, newest createdAt first", () => {
    const threads = [
      thread("idle-old", { updatedAt: 100 }),
      thread("run-old", { status: "running", createdAt: 10, updatedAt: 0 }),
      thread("run-new", { status: "running", createdAt: 50, updatedAt: 0 }),
      thread("idle-new", { updatedAt: 200 }),
    ];
    expect(ids(sortSidebarGroup(threads))).toEqual(["run-new", "run-old", "idle-new", "idle-old"]);
  });

  it("sorts inactive threads by updatedAt desc when nothing is running", () => {
    const threads = [
      thread("a", { updatedAt: 1 }),
      thread("b", { updatedAt: 3 }),
      thread("c", { updatedAt: 2 }),
    ];
    expect(ids(sortSidebarGroup(threads))).toEqual(["b", "c", "a"]);
  });

  it("does not mutate the input array", () => {
    const threads = [thread("a", { updatedAt: 1 }), thread("b", { updatedAt: 2 })];
    const snapshot = threads.map((t) => t.id);
    sortSidebarGroup(threads);
    expect(ids(threads)).toEqual(snapshot);
  });

  it("applies the sort inside every grouped bucket", () => {
    const threads = [
      thread("p-idle", { projectId: "p1", updatedAt: 5 }),
      thread("p-run", { projectId: "p1", status: "running", createdAt: 7 }),
      thread("g-idle", { projectId: null, updatedAt: 5 }),
      thread("g-run", { projectId: null, status: "running", createdAt: 9 }),
      thread("pin-a", { pinnedAt: 1, updatedAt: 5 }),
      thread("pin-run", { pinnedAt: 2, status: "running", createdAt: 3 }),
    ];
    const grouped = groupThreadsForSidebar(threads, DEFAULT_SIDEBAR_FILTERS);
    expect(ids(grouped.pinned)).toEqual(["pin-run", "pin-a"]);
    expect(ids(grouped.general)).toEqual(["g-run", "g-idle"]);
    expect(ids(grouped.byProject.get("p1") ?? [])).toEqual(["p-run", "p-idle"]);
  });

  it("keeps exact index across a 5-thread group when marking threads read/unread and breaks ties deterministically", () => {
    const group = [
      thread("t1", { updatedAt: 100, createdAt: 10, lastReadAt: 100 }),
      thread("t2", { updatedAt: 200, createdAt: 20, lastReadAt: 0 }),
      thread("t3", { updatedAt: 300, createdAt: 30, lastReadAt: 150 }),
      thread("t4", { updatedAt: 400, createdAt: 40, lastReadAt: 400 }),
      thread("t5", { updatedAt: 500, createdAt: 50, lastReadAt: 500 }),
    ];
    const before = ids(sortSidebarGroup(group));
    expect(before).toEqual(["t5", "t4", "t3", "t2", "t1"]);
    const afterRead = group.map((t) => (t.id === "t2" || t.id === "t3" ? { ...t, lastReadAt: t.updatedAt } : t));
    expect(ids(sortSidebarGroup(afterRead))).toEqual(before);

    // Deterministic tie-breaker when updatedAt and createdAt match
    const tied = [
      thread("z-id", { updatedAt: 100, createdAt: 50 }),
      thread("a-id", { updatedAt: 100, createdAt: 50 }),
    ];
    expect(ids(sortSidebarGroup(tied))).toEqual(["a-id", "z-id"]);
  });
});

describe("groupActivity", () => {
  it("reports no activity for an all-read idle group", () => {
    const threads = [thread("a", { lastReadAt: 5 }), thread("b", { lastReadAt: 6 })];
    expect(groupActivity(threads)).toEqual({ hasRunning: false, hasUnread: false });
  });

  it("flips hasUnread from true to false once all unread threads are read", () => {
    const unreadGroup = [
      thread("a", { updatedAt: 10, lastReadAt: 10 }),
      thread("b", { updatedAt: 20, lastReadAt: 0 }),
    ];
    expect(groupActivity(unreadGroup).hasUnread).toBe(true);
    const readGroup = unreadGroup.map((t) => ({ ...t, lastReadAt: t.updatedAt }));
    expect(groupActivity(readGroup).hasUnread).toBe(false);
  });

  it("detects a running thread", () => {
    const threads = [thread("a", { status: "running", lastReadAt: 5 })];
    expect(groupActivity(threads)).toEqual({ hasRunning: true, hasUnread: false });
  });

  it("detects an unread thread (lastReadAt null, 0, or older than updatedAt)", () => {
    expect(groupActivity([thread("a")])).toEqual({ hasRunning: false, hasUnread: true });
    expect(groupActivity([thread("a", { lastReadAt: 0 })])).toEqual({ hasRunning: false, hasUnread: true });
    expect(groupActivity([thread("a", { lastReadAt: 10, updatedAt: 20 })])).toEqual({ hasRunning: false, hasUnread: true });
    expect(groupActivity([thread("a", { lastReadAt: 20, updatedAt: 20 })])).toEqual({ hasRunning: false, hasUnread: false });
  });

  it("reports both flags when both conditions hold", () => {
    const threads = [thread("a", { lastReadAt: 5 }), thread("b", { status: "running" })];
    expect(groupActivity(threads)).toEqual({ hasRunning: true, hasUnread: true });
  });

  it("is false for an empty group", () => {
    expect(groupActivity([])).toEqual({ hasRunning: false, hasUnread: false });
  });
});

describe("toggleLifecycleFilter", () => {
  it("toggles the requested filter when the other stays on", () => {
    const next = toggleLifecycleFilter(
      { showActive: true, showArchived: true, showEmptyProjects: true },
      "showActive",
    );
    expect(next.showActive).toBe(false);
  });

  it("refuses to turn off the last remaining lifecycle filter", () => {
    const only = { showActive: true, showArchived: false, showEmptyProjects: true };
    expect(toggleLifecycleFilter(only, "showActive")).toEqual(only);
    const archivedOnly = { showActive: false, showArchived: true, showEmptyProjects: true };
    expect(toggleLifecycleFilter(archivedOnly, "showArchived")).toEqual(archivedOnly);
  });

  it("never mutates the input filters", () => {
    const filters = { showActive: true, showArchived: true, showEmptyProjects: true };
    const snapshot = { ...filters };
    toggleLifecycleFilter(filters, "showActive");
    expect(filters).toEqual(snapshot);
  });
});

describe("groupThreadsForSidebar — snoozed & settled", () => {
  it("routes snoozed and settled threads to dedicated buckets without duplicating in active groups", () => {
    const now = 1_000_000;
    const threads = [
      thread("active", { projectId: "p1" }),
      thread("snoozed-timed", { projectId: "p1", snoozedUntil: now + 60_000 }),
      thread("snoozed-indef", { projectId: null, snoozedUntil: -1 }),
      thread("snoozed-expired", { projectId: "p1", snoozedUntil: now - 1000 }),
      thread("settled", { projectId: "p1", settledAt: now - 5000 }),
    ];
    const grouped = groupThreadsForSidebar(threads, DEFAULT_SIDEBAR_FILTERS, now);
    expect(new Set(ids(grouped.snoozed))).toEqual(new Set(["snoozed-timed", "snoozed-indef"]));
    expect(ids(grouped.settled)).toEqual(["settled"]);
    expect(new Set(ids(grouped.byProject.get("p1") ?? []))).toEqual(new Set(["active", "snoozed-expired"]));
  });
});

describe("buildThreadTree", () => {
  it("nests child/subagent threads beneath their parent and keeps orphans as roots", () => {
    const list = [
      thread("root"),
      thread("child", { parentThreadId: "root" }),
      thread("grandchild", { parentThreadId: "child" }),
      thread("orphan", { parentThreadId: "missing-parent" }),
    ];
    const tree = buildThreadTree(list);
    expect(ids(tree.roots)).toEqual(["root", "orphan"]);
    expect(ids(tree.childrenByParent.get("root") ?? [])).toEqual(["child"]);
    expect(ids(tree.childrenByParent.get("child") ?? [])).toEqual(["grandchild"]);
  });

  it("ignores self-parent edges", () => {
    const tree = buildThreadTree([thread("self", { parentThreadId: "self" })]);
    expect(ids(tree.roots)).toEqual(["self"]);
    expect(tree.childrenByParent.size).toBe(0);
  });
});