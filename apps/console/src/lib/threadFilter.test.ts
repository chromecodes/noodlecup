import { describe, expect, it } from "vitest";
import type { ThreadRecord } from "@noodlecup/domain";
import {
  filterThreads,
  hasActiveThreadFilter,
  matchesStatusFilter,
  matchesThreadQuery,
  THREAD_STATUS_FILTERS,
} from "./threadFilter.js";

function thread(over: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: over.id ?? "t1",
    actorId: "a1",
    projectId: null,
    profileId: "p1",
    title: over.title ?? "Thread",
    permissionMode: "prompt",
    status: "idle",
    lastReadAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

const threads: ThreadRecord[] = [
  thread({ id: "a", title: "Alpha refactor" }),
  thread({ id: "b", title: "beta bug", pinnedAt: 5 }),
  thread({ id: "c", title: "gamma", lastReadAt: 0, archivedAt: 9 }),
  thread({ id: "d", title: "alpha notes", profileId: "p2", lastReadAt: 3 }),
];

describe("matchesThreadQuery", () => {
  it("is a case-insensitive title substring match", () => {
    expect(matchesThreadQuery(threads[0]!, "ALPHA")).toBe(true);
    expect(matchesThreadQuery(threads[0]!, "refac")).toBe(true);
    expect(matchesThreadQuery(threads[1]!, "gamma")).toBe(false);
  });

  it("matches everything for an empty/whitespace query", () => {
    expect(matchesThreadQuery(threads[0]!, "")).toBe(true);
    expect(matchesThreadQuery(threads[0]!, "   ")).toBe(true);
  });
});

describe("matchesStatusFilter", () => {
  it("buckets pinned / unread / archived / all", () => {
    expect(matchesStatusFilter(thread({ pinnedAt: 1 }), "pinned")).toBe(true);
    expect(matchesStatusFilter(thread({ pinnedAt: null }), "pinned")).toBe(false);
    expect(matchesStatusFilter(thread({ lastReadAt: 0 }), "unread")).toBe(true);
    expect(matchesStatusFilter(thread({ lastReadAt: null }), "unread")).toBe(true);
    expect(matchesStatusFilter(thread({ lastReadAt: 4 }), "unread")).toBe(false);
    expect(matchesStatusFilter(thread({ lastReadAt: 4, updatedAt: 4 }), "unread")).toBe(false);
    expect(matchesStatusFilter(thread({ lastReadAt: 4, updatedAt: 10 }), "unread")).toBe(true);
    expect(matchesStatusFilter(thread({ archivedAt: 2 }), "archived")).toBe(true);
    expect(matchesStatusFilter(thread({}), "archived")).toBe(false);
    expect(matchesStatusFilter(thread({ archivedAt: 2 }), "all")).toBe(true);
  });
});

describe("filterThreads", () => {
  it("combines query + status + profile filters", () => {
    expect(filterThreads(threads, { query: "alpha" }).map((t) => t.id)).toEqual(["a", "d"]);
    expect(filterThreads(threads, { status: "pinned" }).map((t) => t.id)).toEqual(["b"]);
    expect(filterThreads(threads, { status: "unread" }).map((t) => t.id)).toEqual(["c"]);
    expect(filterThreads(threads, { status: "archived" }).map((t) => t.id)).toEqual(["c"]);
    expect(filterThreads(threads, { profileId: "p2" }).map((t) => t.id)).toEqual(["d"]);
    expect(filterThreads(threads, { query: "alpha", profileId: "p1" }).map((t) => t.id)).toEqual(["a"]);
  });

  it("defaults to no filtering", () => {
    expect(filterThreads(threads)).toHaveLength(threads.length);
  });

  it("exposes the four filter chips in order", () => {
    expect(THREAD_STATUS_FILTERS).toEqual(["all", "pinned", "unread", "archived"]);
  });
});

describe("hasActiveThreadFilter", () => {
  it("is true for a query or a non-all status", () => {
    expect(hasActiveThreadFilter({})).toBe(false);
    expect(hasActiveThreadFilter({ query: "  " })).toBe(false);
    expect(hasActiveThreadFilter({ query: "x" })).toBe(true);
    expect(hasActiveThreadFilter({ status: "pinned" })).toBe(true);
    expect(hasActiveThreadFilter({ status: "all" })).toBe(false);
  });
});
