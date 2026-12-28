import { describe, expect, it } from "vitest";
import type { GitCommitNode, GitRef, GitStatus, GitWorktreeInfo, ProjectRecord } from "@noodlecup/domain";
import {
  assignGitGraphLanes,
  authorInitials,
  buildWorktreeOverlay,
  filterCommits,
  filterGitProjects,
  formatAheadBehind,
  formatRelativeTime,
  GRAPH_LANE_COLOR_VARS,
  groupWorktreesByBranch,
  laneColorVar,
  matchWorktreeProject,
  mergeFlowLabel,
  orderBranchLegendBranches,
  partitionGitProjects,
  pinnedBranchesKey,
  pullRequestForBranch,
  pullRequestForMergeCommit,
  readGitGraphStyle,
  readPinnedBranches,
  simplifyGitGraphRows,
  sortBranchesPinnedFirst,
  splitUnifiedPatchByFile,
  traceBranchLineage,
  worktreeBasename,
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

// ---- Addendum §3: ahead/behind, lineage, merge labels, worktree overlay ----

describe("formatAheadBehind", () => {
  it("formats ahead-only, behind-only, both, and even", () => {
    expect(formatAheadBehind(3, 0)).toBe("↑3");
    expect(formatAheadBehind(0, 2)).toBe("↓2");
    expect(formatAheadBehind(3, 2)).toBe("↑3 ↓2");
    expect(formatAheadBehind(0, 0)).toBe("=");
  });

  it("sanitizes negative, fractional, and non-finite counts", () => {
    expect(formatAheadBehind(-1, 0)).toBe("=");
    expect(formatAheadBehind(2.9, 0)).toBe("↑2");
    expect(formatAheadBehind(Number.NaN, Number.POSITIVE_INFINITY)).toBe("=");
  });
});

describe("traceBranchLineage", () => {
  it("traces an unmerged branch back to its fork point on the base spine", () => {
    const commits = [
      makeCommit("f2", ["f1"], [{ kind: "branch", name: "feature" }], { subject: "feat 2" }),
      makeCommit("m2", ["a"], [{ kind: "branch", name: "main" }], { subject: "main 2" }),
      makeCommit("f1", ["a"], [], { subject: "feat 1" }),
      makeCommit("a", ["p"], [], { subject: "fork point" }),
      makeCommit("p", [], [], { subject: "root" }),
    ];
    const lineage = traceBranchLineage(commits, "feature", { baseBranch: "main" });
    expect([...lineage.commitHashes].sort()).toEqual(["a", "f1", "f2"]);
    expect(lineage.edgeKeys).toContain("f2->f1");
    expect(lineage.edgeKeys).toContain("f1->a");
    expect(lineage.edgeKeys.has("a->p")).toBe(false); // base spine beyond the fork stays dim
    expect(lineage.commitHashes.has("m2")).toBe(false);
  });

  it("includes the merge-back commit for an already-merged branch", () => {
    const commits = [
      makeCommit("M", ["A", "B"], [{ kind: "branch", name: "main" }], { subject: "merge feature" }),
      makeCommit("B", ["A"], [{ kind: "branch", name: "feature" }], { subject: "feature work" }),
      makeCommit("A", ["P"], [], { subject: "main work" }),
      makeCommit("P", [], [], { subject: "root" }),
    ];
    const lineage = traceBranchLineage(commits, "feature", { baseBranch: "main" });
    expect(lineage.commitHashes.has("B")).toBe(true);
    expect(lineage.commitHashes.has("M")).toBe(true); // merged back in here
    expect(lineage.edgeKeys).toContain("M->B");
    expect(lineage.edgeKeys).toContain("B->A");
    expect(lineage.commitHashes.has("P")).toBe(false);
  });

  it("follows the first-parent spine when the base branch itself is focused", () => {
    const commits = [
      makeCommit("M", ["A", "B"], [{ kind: "branch", name: "main" }]),
      makeCommit("B", ["A"], [{ kind: "branch", name: "feature" }]),
      makeCommit("A", ["P"]),
      makeCommit("P", []),
    ];
    const lineage = traceBranchLineage(commits, "main", { baseBranch: "main" });
    expect([...lineage.commitHashes].sort()).toEqual(["A", "M", "P"]);
    expect(lineage.edgeKeys).toContain("M->A");
    expect(lineage.edgeKeys.has("M->B")).toBe(false);
  });

  it("returns empty sets for unknown refs and empty input", () => {
    expect(traceBranchLineage([], "feature").commitHashes.size).toBe(0);
    const lineage = traceBranchLineage([makeCommit("a", [])], "nope");
    expect(lineage.commitHashes.size).toBe(0);
    expect(lineage.edgeKeys.size).toBe(0);
  });
});

describe("mergeFlowLabel", () => {
  it("names source and target refs when both are derivable", () => {
    const commits = [
      makeCommit("M", ["A", "B"], [{ kind: "branch", name: "main" }]),
      makeCommit("B", ["A"], [{ kind: "branch", name: "feature" }]),
      makeCommit("A", ["P"]),
      makeCommit("P", []),
    ];
    expect(mergeFlowLabel(commits[0]!, commits)).toBe("merged feature → main");
  });

  it("falls back to real parent hashes when refs are unknown", () => {
    const merge = { parents: ["aaaaaaa1111", "bbbbbbb2222"], refs: [] };
    expect(mergeFlowLabel(merge)).toBe("2 parents: aaaaaaa + bbbbbbb");
  });

  it("returns null for non-merge commits", () => {
    expect(mergeFlowLabel({ parents: ["a"], refs: [] })).toBeNull();
    expect(mergeFlowLabel({ parents: [], refs: [] })).toBeNull();
  });
});

describe("buildWorktreeOverlay + worktreeBasename", () => {
  it("maps each worktree to its lane color, short SHA, and state", () => {
    const worktrees = [
      makeWorktree({ path: "/repos/main", branch: "main", isMain: true }),
      makeWorktree({ path: "/repos/wt-feature", branch: "feature", isMain: false, locked: true, lockReason: "busy" }),
      makeWorktree({ path: "/repos/detached", branch: null, detached: true, isMain: false, prunable: true }),
    ];
    const overlay = buildWorktreeOverlay(worktrees, ["main", "feature"], new Map([["feature", "var(--chart-success)"]]));
    expect(overlay[0]).toMatchObject({ branch: "main", kind: "main", isMain: true, shortHead: "aaaaaaa" });
    expect(overlay[1]).toMatchObject({ branch: "feature", kind: "linked", colorVar: "var(--chart-success)", locked: true, lockReason: "busy" });
    expect(overlay[2]).toMatchObject({ branch: null, kind: "linked", prunable: true, detached: true });
    expect(worktreeBasename("/repos/wt-feature")).toBe("wt-feature");
    expect(worktreeBasename("/repos/wt-feature/")).toBe("wt-feature");
    expect(worktreeBasename("/")).toBe("/");
  });
});

describe("orderBranchLegendBranches + PR matching helpers", () => {
  it("orders HEAD/base first, then pinned, then worktree branches", () => {
    const ordered = orderBranchLegendBranches(["dev", "feature", "main", "spike"], {
      currentBranch: "dev",
      baseBranch: "main",
      pinnedBranches: ["spike"],
      worktreeBranches: ["feature"],
    });
    expect(ordered).toEqual(["dev", "main", "spike", "feature"]);
    expect(orderBranchLegendBranches(["a", "a", "b"], {})).toEqual(["a", "b"]);
  });

  it("prefers OPEN PRs for a branch and matches merge commits by OID", () => {
    const prs = [
      { number: 7, title: "t", state: "MERGED" as const, isDraft: false, headRefName: "feature", baseRefName: "main", url: null, mergeCommitOid: "abc1234deadbeef", author: null, updatedAt: null },
      { number: 9, title: "u", state: "OPEN" as const, isDraft: false, headRefName: "feature", baseRefName: "main", url: null, mergeCommitOid: null, author: null, updatedAt: null },
    ];
    expect(pullRequestForBranch(prs, "feature")?.number).toBe(9);
    expect(pullRequestForBranch(prs, "other")).toBeNull();
    expect(pullRequestForBranch(null, "feature")).toBeNull();
    expect(pullRequestForMergeCommit(prs, "ABC1234DEADBEEF")?.number).toBe(7);
    expect(pullRequestForMergeCommit(prs, "zzz")).toBeNull();
  });
});
