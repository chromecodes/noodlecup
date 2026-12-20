import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import {
  SELECTED_PROJECT_KEY,
  compactPath,
  filterProjects,
  projectThreadStats,
  readSelectedProjectPref,
  writeSelectedProjectPref,
} from "./projects.js";

function project(id: string, name: string, rootPath: string): ProjectRecord {
  return { id, actorId: "a1", name, rootPath, createdAt: 0, updatedAt: 0 };
}

function thread(id: string, projectId: string | null, status: ThreadRecord["status"] = "idle"): ThreadRecord {
  return {
    id,
    actorId: "a1",
    projectId,
    profileId: "pr1",
    title: `Thread ${id}`,
    permissionMode: "prompt",
    status,
    createdAt: 0,
    updatedAt: 0,
  };
}

describe("filterProjects", () => {
  const projects = [
    project("p1", "noodlecup", "/home/u/projects/ai_software_development/noodlecup"),
    project("p2", "testsite", "/home/u/testsite"),
    project("p3", "Docs Portal", "/srv/docs-portal"),
  ];

  it("returns all projects for an empty or whitespace query", () => {
    expect(filterProjects(projects, "")).toHaveLength(3);
    expect(filterProjects(projects, "   ")).toHaveLength(3);
  });

  it("matches names case-insensitively", () => {
    expect(filterProjects(projects, "NOODLE").map((p) => p.id)).toEqual(["p1"]);
    expect(filterProjects(projects, "docs").map((p) => p.id)).toEqual(["p3"]);
  });

  it("matches rootPath case-insensitively", () => {
    expect(filterProjects(projects, "AI_SOFTWARE").map((p) => p.id)).toEqual(["p1"]);
    expect(filterProjects(projects, "/srv").map((p) => p.id)).toEqual(["p3"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(filterProjects(projects, "nonexistent")).toHaveLength(0);
  });
});

describe("projectThreadStats", () => {
  it("rolls up counts, running and error status per project plus the total", () => {
    const projects = [project("p1", "a", "/a"), project("p2", "b", "/b")];
    const threads = [
      thread("t1", "p1", "running"),
      thread("t2", "p1", "idle"),
      thread("t3", "p2", "error"),
      thread("t4", "p2", "idle"),
    ];
    const stats = projectThreadStats(projects, threads);
    expect(stats.total).toBe(4);
    expect(stats.byProject["p1"]).toEqual({ count: 2, hasRunning: true, hasError: false });
    expect(stats.byProject["p2"]).toEqual({ count: 2, hasRunning: false, hasError: true });
  });

  it("gives every project an entry, even with zero threads", () => {
    const stats = projectThreadStats([project("p1", "a", "/a"), project("p2", "b", "/b")], []);
    expect(stats.total).toBe(0);
    expect(stats.byProject["p1"]).toEqual({ count: 0, hasRunning: false, hasError: false });
    expect(stats.byProject["p2"]).toEqual({ count: 0, hasRunning: false, hasError: false });
  });

  it("counts orphan threads toward the total without crashing", () => {
    const stats = projectThreadStats([project("p1", "a", "/a")], [thread("t1", "deleted-project", "running")]);
    expect(stats.total).toBe(1);
    expect(stats.byProject["p1"]?.count).toBe(0);
  });

  it("counts projectless threads toward the total but no project", () => {
    const stats = projectThreadStats(
      [project("p1", "a", "/a")],
      [thread("t1", null, "running"), thread("t2", "p1", "idle")],
    );
    expect(stats.total).toBe(2);
    expect(stats.byProject["p1"]).toEqual({ count: 1, hasRunning: false, hasError: false });
  });
});

describe("compactPath", () => {
  it("leaves short paths unchanged", () => {
    expect(compactPath("/home/u/testsite")).toBe("/home/u/testsite");
    expect(compactPath("/a/b", 36)).toBe("/a/b");
  });

  it("shortens long paths from the left, keeping the trailing folder readable", () => {
    expect(compactPath("/home/hameed/projects/ai_software_development/noodlecup")).toBe(
      ".../ai_software_development/noodlecup",
    );
  });

  it("honours a custom maxLen", () => {
    const long = "/home/hameed/projects/ai_software_development/noodlecup";
    expect(compactPath(long, 12)).toBe(".../noodlecup");
    expect(compactPath(long, 200)).toBe(long);
  });

  it("always keeps the final segment even when it exceeds maxLen", () => {
    const deep = "/very/long/root/with/a/superlongfinalfoldername";
    expect(compactPath(deep, 5)).toBe(".../superlongfinalfoldername");
  });

  it("handles relative paths and paths without separators", () => {
    expect(compactPath("relative/only")).toBe("relative/only");
    // A single segment has nothing to cut from the left, so it stays intact.
    const blob = "x".repeat(40);
    expect(compactPath(blob, 10)).toBe(blob);
  });
});

describe("selected project pref", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("round-trips through localStorage under the noodlecup key", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    expect(readSelectedProjectPref()).toBeNull();
    writeSelectedProjectPref("p1");
    expect(store.get(SELECTED_PROJECT_KEY)).toBe("p1");
    expect(readSelectedProjectPref()).toBe("p1");
    writeSelectedProjectPref(null);
    expect(readSelectedProjectPref()).toBeNull();
  });

  it("degrades gracefully when localStorage throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
      removeItem: () => { throw new Error("denied"); },
    });
    expect(() => writeSelectedProjectPref("p1")).not.toThrow();
    expect(readSelectedProjectPref()).toBeNull();
  });
});