import { describe, expect, it } from "vitest";
import type { ThreadRecord, ThreadStatus } from "@noodlecup/domain";
import { isUnread, sortSidebarGroup } from "./sidebar.js";
import {
  computeReadTarget,
  evaluateThreadTransitions,
  reconcileThreadsWithPending,
  resolvePendingOnPatchError,
  resolvePendingOnPatchSuccess,
  shouldMarkReadOnSelect,
} from "./threadReadState.js";

function makeThread(over: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: over.id ?? "t1",
    actorId: "a1",
    projectId: "p1",
    profileId: "prof1",
    title: over.title ?? "Thread",
    permissionMode: "prompt",
    status: over.status ?? "idle",
    lastReadAt: over.lastReadAt ?? 100,
    createdAt: over.createdAt ?? 100,
    updatedAt: over.updatedAt ?? 100,
    notificationLevel: over.notificationLevel ?? "inherit",
    ...over,
  };
}

describe("computeReadTarget / shouldMarkReadOnSelect", () => {
  it("clamps target to max(now, updatedAt)", () => {
    expect(computeReadTarget(500, 300)).toBe(500);
    expect(computeReadTarget(300, 500)).toBe(500);
  });

  it("returns false for already-read threads and undefined, true for unread", () => {
    expect(shouldMarkReadOnSelect(undefined)).toBe(false);
    expect(shouldMarkReadOnSelect({ updatedAt: 100, lastReadAt: 100 })).toBe(false);
    expect(shouldMarkReadOnSelect({ updatedAt: 100, lastReadAt: 150 })).toBe(false);
    expect(shouldMarkReadOnSelect({ updatedAt: 100, lastReadAt: 0 })).toBe(true);
    expect(shouldMarkReadOnSelect({ updatedAt: 100, lastReadAt: null })).toBe(true);
    expect(shouldMarkReadOnSelect({ updatedAt: 120, lastReadAt: 100 })).toBe(true);
  });
});

describe("reconcileThreadsWithPending", () => {
  it("prevents a stale 4s poll with lastReadAt=0 from reverting an optimistic read", () => {
    const pending = new Map<string, number>([["t1", 200]]);
    const stale = [makeThread({ id: "t1", updatedAt: 150, lastReadAt: 0 })];
    const out = reconcileThreadsWithPending(stale, pending);
    expect(out[0]?.lastReadAt).toBe(200);
    expect(isUnread(out[0]!)).toBe(false);
    expect(pending.has("t1")).toBe(true);
  });

  it("prevents a stale 4s poll with lastReadAt>0 from reverting an optimistic mark-unread", () => {
    const pending = new Map<string, number>([["t1", 0]]);
    const stale = [makeThread({ id: "t1", updatedAt: 150, lastReadAt: 150 })];
    const out = reconcileThreadsWithPending(stale, pending);
    expect(out[0]?.lastReadAt).toBe(0);
    expect(isUnread(out[0]!)).toBe(true);
    expect(pending.has("t1")).toBe(true);

    // Server catches up with 0 -> pending clears.
    const confirmed = [makeThread({ id: "t1", updatedAt: 150, lastReadAt: 0 })];
    const out2 = reconcileThreadsWithPending(confirmed, pending);
    expect(out2[0]?.lastReadAt).toBe(0);
    expect(pending.has("t1")).toBe(false);
  });

  it("clears pending when server responds with clamped lastReadAt >= updatedAt", () => {
    const pending = new Map<string, number>([["t1", 200]]);
    const serverClamped = [makeThread({ id: "t1", updatedAt: 180, lastReadAt: 180 })];
    const out = reconcileThreadsWithPending(serverClamped, pending);
    expect(out[0]?.lastReadAt).toBe(180);
    expect(isUnread(out[0]!)).toBe(false);
    expect(pending.has("t1")).toBe(false);
  });

  it("does NOT hide genuine new background activity (updatedAt > target)", () => {
    const pending = new Map<string, number>([["t1", 200]]);
    const newActivity = [makeThread({ id: "t1", updatedAt: 250, lastReadAt: 150 })];
    const out = reconcileThreadsWithPending(newActivity, pending);
    expect(out[0]?.lastReadAt).toBe(150);
    expect(isUnread(out[0]!)).toBe(true);
    expect(pending.has("t1")).toBe(false);
  });
});

describe("resolvePendingOnPatchSuccess / Error", () => {
  it("does not let an older success wipe out a newer mark-read or mark-unread intent", () => {
    const pending = new Map<string, number>([["t1", 300]]);
    expect(resolvePendingOnPatchSuccess(pending, "t1", 200)).toBe(false);
    expect(pending.get("t1")).toBe(300);

    expect(resolvePendingOnPatchSuccess(pending, "t1", 300)).toBe(true);
    expect(pending.has("t1")).toBe(false);

    // Mark-unread superseded by mark-read
    pending.set("t1", 400);
    expect(resolvePendingOnPatchSuccess(pending, "t1", 0)).toBe(false);
    expect(pending.get("t1")).toBe(400);
  });

  it("clears pending on error only when it still matches the failed target", () => {
    const pending = new Map<string, number>([["t1", 250]]);
    expect(resolvePendingOnPatchError(pending, "t1", 200)).toBe(false);
    expect(pending.get("t1")).toBe(250);

    expect(resolvePendingOnPatchError(pending, "t1", 250)).toBe(true);
    expect(pending.has("t1")).toBe(false);
  });
});

describe("full 10-step read/unread/notification/ordering scenario", () => {
  it("handles seed -> background finish -> stale poll -> read -> stale poll -> unread -> read again without hopping or duplicate alerts", () => {
    const prevStatuses = new Map<string, ThreadStatus>();
    const notifiedKeys = new Set<string>();
    const pending = new Map<string, number>();
    let seeded = false;

    // 1. Initial threads: C (newest), B (middle), A (oldest)
    let threads: ThreadRecord[] = [
      makeThread({ id: "A", title: "Alpha", createdAt: 10, updatedAt: 100, lastReadAt: 100 }),
      makeThread({ id: "B", title: "Beta", createdAt: 20, updatedAt: 200, lastReadAt: 200 }),
      makeThread({ id: "C", title: "Gamma", createdAt: 30, updatedAt: 300, lastReadAt: 300 }),
    ];

    // 2. Initial seed -> zero notifications
    let res = evaluateThreadTransitions(prevStatuses, notifiedKeys, seeded, threads, "C", true);
    seeded = res.seeded;
    expect(seeded).toBe(true);
    expect(res.notifications).toEqual([]);
    expect(sortSidebarGroup(threads).map((t) => t.id)).toEqual(["C", "B", "A"]);

    // 3. Thread B starts running in background
    threads = threads.map((t) => (t.id === "B" ? { ...t, status: "running", updatedAt: 250 } : t));
    res = evaluateThreadTransitions(prevStatuses, notifiedKeys, seeded, threads, "C", true);
    expect(res.notifications).toEqual([]);

    // 4. Thread B finishes in background -> 1 notification + unread true
    threads = threads.map((t) => (t.id === "B" ? { ...t, status: "idle", updatedAt: 400 } : t));
    res = evaluateThreadTransitions(prevStatuses, notifiedKeys, seeded, threads, "C", true);
    expect(res.notifications).toHaveLength(1);
    expect(res.notifications[0]?.threadId).toBe("B");
    expect(res.notifications[0]?.kind).toBe("completed");
    expect(isUnread(threads.find((t) => t.id === "B")!)).toBe(true);
    const orderAfterFinish = sortSidebarGroup(threads).map((t) => t.id);
    expect(orderAfterFinish).toEqual(["B", "C", "A"]);

    // 5. Stale poll with same B idle snapshot -> no duplicate notification, still unread
    res = evaluateThreadTransitions(prevStatuses, notifiedKeys, seeded, threads, "C", true);
    expect(res.notifications).toEqual([]);
    expect(isUnread(threads.find((t) => t.id === "B")!)).toBe(true);

    // 6. User clicks B -> should mark read, flip unread false, keep exact order
    const b = threads.find((t) => t.id === "B")!;
    expect(shouldMarkReadOnSelect(b)).toBe(true);
    const readTarget = computeReadTarget(b.updatedAt, 450);
    pending.set("B", readTarget);
    threads = threads.map((t) => (t.id === "B" ? { ...t, lastReadAt: readTarget } : t));
    expect(isUnread(threads.find((t) => t.id === "B")!)).toBe(false);
    expect(sortSidebarGroup(threads).map((t) => t.id)).toEqual(orderAfterFinish);

    // 7. Stale poll arrives before PATCH completes -> stays read, stays at same position
    const stalePoll = threads.map((t) => (t.id === "B" ? { ...t, lastReadAt: 200 } : t));
    threads = reconcileThreadsWithPending(stalePoll, pending);
    expect(isUnread(threads.find((t) => t.id === "B")!)).toBe(false);
    expect(sortSidebarGroup(threads).map((t) => t.id)).toEqual(orderAfterFinish);

    // 8. User clicks already-read B -> no redundant PATCH needed
    expect(shouldMarkReadOnSelect(threads.find((t) => t.id === "B"))).toBe(false);

    // 9. User marks B unread manually -> unread true, stays at exact same position
    pending.set("B", 0);
    threads = threads.map((t) => (t.id === "B" ? { ...t, lastReadAt: 0 } : t));
    expect(isUnread(threads.find((t) => t.id === "B")!)).toBe(true);
    expect(sortSidebarGroup(threads).map((t) => t.id)).toEqual(orderAfterFinish);

    // 10. User clicks B again -> read again, stays at exact same position
    const bAgain = threads.find((t) => t.id === "B")!;
    expect(shouldMarkReadOnSelect(bAgain)).toBe(true);
    threads = threads.map((t) => (t.id === "B" ? { ...t, lastReadAt: computeReadTarget(bAgain.updatedAt, 500) } : t));
    expect(isUnread(threads.find((t) => t.id === "B")!)).toBe(false);
    expect(sortSidebarGroup(threads).map((t) => t.id)).toEqual(orderAfterFinish);
  });

  it("suppresses completion notifications for user-cancelled turns", () => {
    const prevStatuses = new Map<string, ThreadStatus>([["A", "running"]]);
    const notifiedKeys = new Set<string>();
    const cancelled = new Set<string>(["A"]);
    const threads = [makeThread({ id: "A", status: "idle", updatedAt: 500, lastReadAt: 100 })];

    const res = evaluateThreadTransitions(prevStatuses, notifiedKeys, true, threads, "B", true, cancelled);
    expect(res.notifications).toEqual([]);
    expect(cancelled.has("A")).toBe(false);
  });

  it("emits errored notification (never completed) when running transitions to error", () => {
    const prevStatuses = new Map<string, ThreadStatus>([["A", "running"]]);
    const notifiedKeys = new Set<string>();
    const cancelled = new Set<string>(["A"]);
    const threads = [makeThread({ id: "A", status: "error", lastError: "HTTP 404 model not found", updatedAt: 500, lastReadAt: 100 })];

    const res = evaluateThreadTransitions(prevStatuses, notifiedKeys, true, threads, "B", true, cancelled);
    expect(res.notifications).toHaveLength(1);
    expect(res.notifications[0]?.kind).toBe("errored");
    expect(res.notifications[0]?.body).toContain("HTTP 404");
  });
});
