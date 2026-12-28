import { describe, expect, it } from "vitest";
import type { GitCommitNode, GitRef, GitStatus, GitWorktreeInfo, ProjectRecord } from "@noodlecup/domain";
import {
  assignGitGraphLanes,
  authorInitials,
  filterCommits,
  filterGitProjects,
  formatRelativeTime,
  GRAPH_LANE_COLOR_VARS,
  groupWorktreesByBranch,
  laneColorVar,
  matchWorktreeProject,
  partitionGitProjects,
  pinnedBranchesKey,
  readGitGraphStyle,
  readPinnedBranches,
  simplifyGitGraphRows,
  sortBranchesPinnedFirst,
  splitUnifiedPatchByFile,
  writeGitGraphStyle,
  writePinnedBranches,
  type GitGraphStorage,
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
    expect(rows[0]!.segments).toContainEqual({
      kind: "pass",
      lane: 0,
      fromLane: 0,
      colorVar: GRAPH_LANE_COLOR_VARS[0],
    });
    expect(rows[2]!.segments).toContainEqual({
      kind: "in",
      lane: 0,
      fromLane: 0,
      colorVar: GRAPH_LANE_COLOR_VARS[0],
    });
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
    // M's second parent opens a merge curve into lane 1, in lane 1's color.
    expect(rows[0]!.segments).toContainEqual({
      kind: "merge",
      lane: 1,
      fromLane: 0,
      colorVar: GRAPH_LANE_COLOR_VARS[1],
    });
    // B's first parent is already tracked in lane 0 → fork curve back, lane 0's color.
    expect(rows[1]!.segments).toContainEqual({
      kind: "fork",
      lane: 0,
      fromLane: 1,
      colorVar: GRAPH_LANE_COLOR_VARS[0],
    });
    // B's lane no longer continues, so the arriving rail gets an "in" stub.
    expect(rows[1]!.segments).toContainEqual({
      kind: "in",
      lane: 1,
      fromLane: 1,
      colorVar: GRAPH_LANE_COLOR_VARS[1],
    });
    // Every segment carries its OWN lane color, never the row dot's color:
    // lane 1's pass-through on M's row differs from M's lane-0 dot color.
    expect(rows[0]!.colorVar).toBe(GRAPH_LANE_COLOR_VARS[0]);
    expect(rows[0]!.segments).toContainEqual({
      kind: "pass",
      lane: 1,
      fromLane: 1,
      colorVar: GRAPH_LANE_COLOR_VARS[1],
    });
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
    expect(rows[1]!.segments).toContainEqual({
      kind: "fork",
      lane: 0,
      fromLane: 1,
      colorVar: GRAPH_LANE_COLOR_VARS[0],
    });
    // While a1 sits on lane 1, lane 0's rail passes straight through its row —
    // painted in lane 0's color, not a1's lane-1 dot color.
    expect(rows[1]!.segments).toContainEqual({
      kind: "pass",
      lane: 0,
      fromLane: 0,
      colorVar: GRAPH_LANE_COLOR_VARS[0],
    });
    expect(rows[1]!.colorVar).toBe(GRAPH_LANE_COLOR_VARS[1]);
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

// ---- Git Graph+ addendum: pinned lanes, simplify, persistence ----

describe("assignGitGraphLanes with pinned branches", () => {
  const commits = () => [
    makeCommit("m2", ["m1"], [{ kind: "branch", name: "main" }]),
    makeCommit("p1", ["p0"], [{ kind: "branch", name: "feature-pinned" }]),
    makeCommit("m1", ["root"]),
    makeCommit("p0", ["root"]),
    makeCommit("root", []),
  ];

  it("leaves the classic layout untouched without pinned branches", () => {
    expect(lanesOf(assignGitGraphLanes(commits()))).toEqual([0, 1, 0, 1, 0]);
    expect(lanesOf(assignGitGraphLanes(commits(), []))).toEqual([0, 1, 0, 1, 0]);
  });

  it("floats the pinned branch tip into the leftmost lane", () => {
    const rows = assignGitGraphLanes(commits(), ["feature-pinned"]);
    // Root lands in lane 1: p0 forked into m1's lane there, freeing lane 0.
    expect(lanesOf(rows)).toEqual([1, 0, 1, 0, 1]);
    expect(rows[3]!.segments).toContainEqual({
      kind: "fork",
      lane: 1,
      fromLane: 0,
      colorVar: GRAPH_LANE_COLOR_VARS[1],
    });
    // The pinned branch keeps lane 0's color all the way down its rail.
    expect(rows[1]!.colorVar).toBe(GRAPH_LANE_COLOR_VARS[0]);
    expect(rows[1]!.segments).toContainEqual({
      kind: "pass",
      lane: 0,
      fromLane: 0,
      colorVar: GRAPH_LANE_COLOR_VARS[0],
    });
  });

  it("exposes per-lane colors via laneColorVar (cycling, negative-safe)", () => {
    expect(laneColorVar(0)).toBe(GRAPH_LANE_COLOR_VARS[0]);
    expect(laneColorVar(GRAPH_LANE_COLOR_VARS.length)).toBe(GRAPH_LANE_COLOR_VARS[0]);
    expect(laneColorVar(-1)).toBe(GRAPH_LANE_COLOR_VARS[GRAPH_LANE_COLOR_VARS.length - 1]);
  });
});

describe("simplifyGitGraphRows", () => {
  it("collapses straight pass-throughs, preserving tips, refs, and roots", () => {
    const commits = [
      makeCommit("c5", ["c4"], [{ kind: "branch", name: "main" }]),
      makeCommit("c4", ["c3"]),
      makeCommit("c3", ["c2"]),
      makeCommit("c2", ["c1"]),
      makeCommit("c1", [], [{ kind: "tag", name: "v1" }]),
    ];
    expect(simplifyGitGraphRows(commits).map((c) => c.hash)).toEqual(["c5", "c1"]);
  });

  it("preserves merges, branch forks, and merge targets in a diamond", () => {
    const commits = [
      makeCommit("M", ["A", "B"], [{ kind: "head", name: "HEAD" }]),
      makeCommit("B", ["A"]),
      makeCommit("A", ["P"]),
      makeCommit("P", []),
    ];
    expect(simplifyGitGraphRows(commits).map((c) => c.hash)).toEqual(["M", "B", "A", "P"]);
  });

  it("returns short inputs unchanged", () => {
    expect(simplifyGitGraphRows([])).toEqual([]);
    expect(simplifyGitGraphRows([makeCommit("a", [])]).map((c) => c.hash)).toEqual(["a"]);
  });
});

function fakeStorage(initial: Record<string, string> = {}): GitGraphStorage & { map: Map<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("pinned branch persistence", () => {
  it("round-trips per-project pins under the documented key", () => {
    const storage = fakeStorage();
    writePinnedBranches("proj-1", ["main", "dev"], storage);
    expect(storage.map.get(pinnedBranchesKey("proj-1"))).toBe(JSON.stringify(["main", "dev"]));
    expect(readPinnedBranches("proj-1", storage)).toEqual(["main", "dev"]);
    expect(readPinnedBranches("other", storage)).toEqual([]);
  });

  it("degrades corrupt or malformed storage to []", () => {
    expect(readPinnedBranches("p", fakeStorage({ [pinnedBranchesKey("p")]: "{nope" }))).toEqual([]);
    expect(readPinnedBranches("p", fakeStorage({ [pinnedBranchesKey("p")]: JSON.stringify({ a: 1 }) }))).toEqual([]);
    expect(readPinnedBranches("p", fakeStorage({ [pinnedBranchesKey("p")]: JSON.stringify(["ok", 7, null, "ok", ""]) }))).toEqual(["ok"]);
    expect(readPinnedBranches("p", null)).toEqual([]);
  });

  it("sorts pinned branches first, stably", () => {
    expect(sortBranchesPinnedFirst(["main", "dev", "feat"], ["feat", "main"])).toEqual(["main", "feat", "dev"]);
    expect(sortBranchesPinnedFirst(["a"], [])).toEqual(["a"]);
  });
});

describe("graph style persistence", () => {
  it("defaults to rounded and round-trips angular", () => {
    const storage = fakeStorage();
    expect(readGitGraphStyle(storage)).toBe("rounded");
    writeGitGraphStyle("angular", storage);
    expect(readGitGraphStyle(storage)).toBe("angular");
    writeGitGraphStyle("rounded", storage);
    expect(readGitGraphStyle(storage)).toBe("rounded");
  });

  it("falls back to rounded on corrupt values or missing storage", () => {
    expect(readGitGraphStyle(fakeStorage({ "noodlecup:git-graph-style": "wobbly" }))).toBe("rounded");
    expect(readGitGraphStyle(null)).toBe("rounded");
  });
});

describe("splitUnifiedPatchByFile + authorInitials", () => {
  it("splits a two-file patch by destination path", () => {
    const patch = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "+one",
      "diff --git a/dir/b.txt b/dir/b.txt",
      "--- a/dir/b.txt",
      "+++ b/dir/b.txt",
      "+two",
    ].join("\n");
    const byPath = splitUnifiedPatchByFile(patch);
    expect([...byPath.keys()]).toEqual(["a.txt", "dir/b.txt"]);
    expect(byPath.get("a.txt")).toContain("+one");
    expect(byPath.get("dir/b.txt")).toContain("+two");
    expect(splitUnifiedPatchByFile("garbage\n").size).toBe(0);
  });

  it("derives one/two-letter author initials honestly", () => {
    expect(authorInitials("Ada Lovelace")).toBe("AL");
    expect(authorInitials("ada byron lovelace")).toBe("AL");
    expect(authorInitials("  Bob ")).toBe("BO");
    expect(authorInitials("")).toBe("?");
  });
});
