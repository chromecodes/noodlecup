import { describe, expect, it } from "vitest";
import type { GitCommitNode, GitRef, GitStatus, GitWorktreeInfo, ProjectRecord } from "@noodlecup/domain";
import {
  assignGitGraphLanes,
  filterCommits,
  filterGitProjects,
  formatRelativeTime,
  GRAPH_LANE_COLOR_VARS,
  groupWorktreesByBranch,
  matchWorktreeProject,
  partitionGitProjects,
} from "./gitGraph.js";

function makeProject(id: string, name: string, rootPath = `/repos/${name}`): ProjectRecord {
  return { id, actorId: "actor", name, rootPath, createdAt: 1, updatedAt: 1 };
}

function makeStatus(overrides: Partial<GitStatus>): GitStatus {
  return {
    isGitRepo: true,
    branch: "main",
    detached: false,
    dirty: false,
    changedCount: 0,
    ahead: 0,
    behind: 0,
    isWorktree: false,
    worktreePath: null,
    worktreeLabel: null,
    branches: ["main"],
    ...overrides,
  };
}

function makeCommit(
  hash: string,
  parents: string[],
  refs: GitRef[] = [],
  overrides: Partial<GitCommitNode> = {},
): GitCommitNode {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    parents,
    author: "Test Author",
    authorDate: "2024-06-01T12:00:00+00:00",
    subject: `commit ${hash}`,
    refs,
    ...overrides,
  };
}

function lanesOf(rows: ReturnType<typeof assignGitGraphLanes>): number[] {
  return rows.map((row) => row.lane);
}

// ---- Git-only projects nav ----

describe("partitionGitProjects", () => {
  it("splits git, non-git, and unknown projects", () => {
    const projects = [makeProject("a", "alpha"), makeProject("b", "beta"), makeProject("c", "gamma")];
    const statuses: Record<string, GitStatus> = {
      a: makeStatus({}),
      b: makeStatus({ isGitRepo: false, branch: null, branches: [] }),
    };
    const partition = partitionGitProjects(projects, statuses);
    expect(partition.gitProjects.map((p) => p.id)).toEqual(["a"]);
    expect(partition.nonGitProjects.map((p) => p.id)).toEqual(["b"]);
    expect(partition.unknownProjects.map((p) => p.id)).toEqual(["c"]);
  });

  it("returns empty buckets for empty input", () => {
    expect(partitionGitProjects([], {})).toEqual({ gitProjects: [], nonGitProjects: [], unknownProjects: [] });
  });
});

describe("filterGitProjects", () => {
  const projects = [makeProject("a", "alpha", "/repos/alpha"), makeProject("b", "beta", "/repos/beta"), makeProject("c", "gamma", "/repos/gamma")];
  const statuses: Record<string, GitStatus> = {
    a: makeStatus({ branch: "main" }),
    b: makeStatus({ branch: "feature/one" }),
    c: makeStatus({ isGitRepo: false, branch: null, branches: [] }),
  };

  it("lists strictly git repos and never unknown or non-git ones", () => {
    expect(filterGitProjects(projects, statuses, "").map((p) => p.id)).toEqual(["a", "b"]);
    expect(filterGitProjects(projects, {}, "").map((p) => p.id)).toEqual([]);
  });

  it("matches the query against name, path, and branch", () => {
    expect(filterGitProjects(projects, statuses, "alp").map((p) => p.id)).toEqual(["a"]);
    expect(filterGitProjects(projects, statuses, "/repos/beta").map((p) => p.id)).toEqual(["b"]);
    expect(filterGitProjects(projects, statuses, "feature/on").map((p) => p.id)).toEqual(["b"]);
    expect(filterGitProjects(projects, statuses, "nope")).toEqual([]);
  });
});

// ---- Graph lane layout ----

describe("assignGitGraphLanes", () => {
  it("returns [] for empty input", () => {
    expect(assignGitGraphLanes([])).toEqual([]);
  });

  it("lays a linear history in lane 0 with full-height passes", () => {
    const rows = assignGitGraphLanes([makeCommit("c1", ["c2"]), makeCommit("c2", ["c3"]), makeCommit("c3", [])]);
    expect(lanesOf(rows)).toEqual([0, 0, 0]);
    expect(rows.every((row) => row.maxLanes === 1)).toBe(true);
    // Middle rows carry a straight pass; the root connects up via an "in" stub.
    expect(rows[0]!.segments).toContainEqual({ kind: "pass", lane: 0, fromLane: 0 });
    expect(rows[2]!.segments).toContainEqual({ kind: "in", lane: 0, fromLane: 0 });
    expect(rows[2]!.segments.some((s) => s.kind === "pass")).toBe(false);
  });

  it("draws merge + fork curves for a branch-and-merge diamond", () => {
    const rows = assignGitGraphLanes([
      makeCommit("M", ["A", "B"]),
      makeCommit("B", ["A"]),
      makeCommit("A", ["P"]),
      makeCommit("P", []),
    ]);
    expect(lanesOf(rows)).toEqual([0, 1, 0, 0]);
    expect(rows.every((row) => row.maxLanes === 2)).toBe(true);
    // M's second parent opens a merge curve into lane 1.
    expect(rows[0]!.segments).toContainEqual({ kind: "merge", lane: 1, fromLane: 0 });
    // B's first parent is already tracked in lane 0 → fork curve back.
    expect(rows[1]!.segments).toContainEqual({ kind: "fork", lane: 0, fromLane: 1 });
    // B's lane no longer continues, so the arriving rail gets an "in" stub.
    expect(rows[1]!.segments).toContainEqual({ kind: "in", lane: 1, fromLane: 1 });
    expect(rows[1]!.activeLanesBefore).toBe(2);
    expect(rows[1]!.activeLanesAfter).toBe(1);
  });

  it("keeps parallel branches in separate lanes with pass-through rails", () => {
    const rows = assignGitGraphLanes([
      makeCommit("b1", ["root"], [{ kind: "branch", name: "feature" }]),
      makeCommit("a1", ["root"]),
      makeCommit("root", []),
    ]);
    expect(lanesOf(rows)).toEqual([0, 1, 0]);
    expect(rows[1]!.segments).toContainEqual({ kind: "fork", lane: 0, fromLane: 1 });
    // While a1 sits on lane 1, lane 0's rail passes straight through its row.
    expect(rows[1]!.segments).toContainEqual({ kind: "pass", lane: 0, fromLane: 0 });
  });

  it("places orphan roots in free lanes without loops", () => {
    const rows = assignGitGraphLanes([
      makeCommit("o2", [], [{ kind: "branch", name: "orphan" }]),
      makeCommit("o1", ["o2"]),
      makeCommit("l1", ["l2"]),
      makeCommit("l2", []),
    ]);
    expect(lanesOf(rows)).toEqual([0, 0, 1, 1]);
    expect(rows.every((row) => Number.isFinite(row.maxLanes))).toBe(true);
  });

  it("handles octopus merges with one merge curve per extra parent", () => {
    const rows = assignGitGraphLanes([
      makeCommit("M", ["A", "B", "C"]),
      makeCommit("A", ["P"]),
      makeCommit("B", ["P"]),
      makeCommit("C", ["P"]),
      makeCommit("P", []),
    ]);
    expect(rows[0]!.segments.filter((s) => s.kind === "merge")).toHaveLength(2);
    expect(rows[0]!.maxLanes).toBe(3);
    expect(lanesOf(rows)).toEqual([0, 0, 1, 2, 0]);
  });

  it("cycles lane colors deterministically", () => {
    const rows = assignGitGraphLanes([makeCommit("x", ["y"]), makeCommit("y", [])]);
    expect(rows[0]!.colorVar).toBe(GRAPH_LANE_COLOR_VARS[0]);
    // A lane beyond the palette wraps around the cycle.
    const many = assignGitGraphLanes([
      makeCommit("m", ["a", "b", "c", "d", "e", "f"]),
      makeCommit("a", []), makeCommit("b", []), makeCommit("c", []),
      makeCommit("d", []), makeCommit("e", []), makeCommit("f", []),
    ]);
    // Row 6 is the sixth parent (lane 5): the palette wraps past its 5 entries.
    expect(many[6]!.lane).toBe(5);
    expect(many[6]!.colorVar).toBe(GRAPH_LANE_COLOR_VARS[5 % GRAPH_LANE_COLOR_VARS.length]);
  });
});

// ---- Formatting ----

describe("formatRelativeTime", () => {
  const now = Date.parse("2024-06-01T12:00:00Z");

  it("formats sub-minute, minutes, hours, days, and months", () => {
    expect(formatRelativeTime("2024-06-01T11:59:40Z", now)).toBe("just now");
    expect(formatRelativeTime("2024-06-01T11:35:00Z", now)).toBe("25m ago");
    expect(formatRelativeTime("2024-06-01T06:00:00Z", now)).toBe("6h ago");
    expect(formatRelativeTime("2024-05-30T12:00:00Z", now)).toBe("2d ago");
    expect(formatRelativeTime("2024-04-02T12:00:00Z", now)).toBe("2mo ago");
  });

  it("falls back to a locale date for old commits and — for invalid input", () => {
    const old = formatRelativeTime("2020-01-01T00:00:00Z", now);
    expect(old).not.toBe("—");
    expect(old).toMatch(/2020|Jan/);
    expect(formatRelativeTime("not-a-date", now)).toBe("—");
  });
});

// ---- Worktrees ----

function makeWorktree(overrides: Partial<GitWorktreeInfo>): GitWorktreeInfo {
  return {
    path: "/repos/main",
    head: "a".repeat(40),
    branch: "main",
    detached: false,
    bare: false,
    locked: false,
    lockReason: null,
    prunable: false,
    isMain: true,
    ...overrides,
  };
}

describe("groupWorktreesByBranch", () => {
  it("groups by branch and parks detached/bare worktrees under null", () => {
    const worktrees = [
      makeWorktree({ path: "/repos/main", branch: "main", isMain: true }),
      makeWorktree({ path: "/repos/feat-a", branch: "feature" }),
      makeWorktree({ path: "/repos/feat-b", branch: "feature" }),
      makeWorktree({ path: "/repos/detached", branch: null, detached: true }),
      makeWorktree({ path: "/repos/bare", branch: null, bare: true, head: null }),
    ];
    const groups = groupWorktreesByBranch(worktrees);
    expect(groups.get("main")).toHaveLength(1);
    expect(groups.get("feature")!.map((w) => w.path)).toEqual(["/repos/feat-a", "/repos/feat-b"]);
    expect(groups.get(null)!.map((w) => w.path)).toEqual(["/repos/detached", "/repos/bare"]);
    expect(groups.size).toBe(3);
  });
});

describe("matchWorktreeProject", () => {
  it("matches exact paths and tolerates trailing slashes", () => {
    const projects = [makeProject("a", "alpha", "/repos/alpha"), makeProject("b", "beta", "/repos/beta/")];
    expect(matchWorktreeProject(makeWorktree({ path: "/repos/alpha" }), projects)?.id).toBe("a");
    expect(matchWorktreeProject(makeWorktree({ path: "/repos/beta/" }), projects)?.id).toBe("b");
    expect(matchWorktreeProject(makeWorktree({ path: "/repos/alpha-sub" }), projects)).toBeNull();
    expect(matchWorktreeProject(makeWorktree({ path: "" }), projects)).toBeNull();
  });
});

// ---- Commit search ----

describe("filterCommits", () => {
  const commits = [
    makeCommit("abc1234def", [], [{ kind: "branch", name: "main" }], { subject: "feat: add graph", author: "Ada" }),
    makeCommit("99ff8811aa", [], [{ kind: "tag", name: "v1.2.0" }], { subject: "fix: lane math", author: "Bob" }),
  ];

  it("returns everything for empty or whitespace queries", () => {
    expect(filterCommits(commits, "")).toHaveLength(2);
    expect(filterCommits(commits, "   ")).toHaveLength(2);
  });

  it("matches hash, subject, author, and ref names case-insensitively", () => {
    expect(filterCommits(commits, "ABC123")).toHaveLength(1);
    expect(filterCommits(commits, "lane")).toHaveLength(1);
    expect(filterCommits(commits, "ada")).toHaveLength(1);
    expect(filterCommits(commits, "v1.2")).toHaveLength(1);
    expect(filterCommits(commits, "zzz")).toEqual([]);
  });
});
