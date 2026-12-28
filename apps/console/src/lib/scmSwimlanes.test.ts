import { describe, expect, it } from "vitest";
import type { GitCommitNode, GitRef } from "@noodlecup/domain";
import {
  branchColorsFromSwimlanes,
  buildScmSwimlanes,
  buildSwimlaneGeometry,
  SCM_GRAPH_BRANCH_COLORS,
  SCM_GRAPH_REF_COLOR,
  swimlaneHeadHash,
  SWIMLANE_HEIGHT,
  SWIMLANE_WIDTH,
  type SwimlaneViewModel,
} from "./scmSwimlanes.js";

function makeCommit(hash: string, parents: string[], refs: GitRef[] = []): GitCommitNode {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    parents,
    author: "Test Author",
    authorDate: "2024-06-01T12:00:00+00:00",
    subject: `commit ${hash}`,
    refs,
  };
}

const branch = (name: string): GitRef => ({ kind: "branch", name });

function vmOf(vms: SwimlaneViewModel[], hash: string): SwimlaneViewModel {
  const vm = vms.find((v) => v.commit.hash === hash);
  if (!vm) throw new Error(`no swimlane view model for ${hash}`);
  return vm;
}

/** ma (merge A) → a1 → mb (merge B) → b1 → base → old; B forks below base. */
function overlappingStack(): GitCommitNode[] {
  return [
    makeCommit("ma00001", ["mb00001", "a100001"], [branch("main")]),
    makeCommit("a100001", ["base001"], [branch("feat-a")]),
    makeCommit("mb00001", ["base001", "b100001"], [branch("main")]),
    makeCommit("b100001", ["old0001"], [branch("feat-b")]),
    makeCommit("base001", ["old0001"], [branch("main")]),
    makeCommit("old0001", [], [branch("main")]),
  ];
}

describe("buildScmSwimlanes — dense model", () => {
  it("returns [] for empty input and lays a linear history in lane 0", () => {
    expect(buildScmSwimlanes([])).toEqual([]);
    expect(swimlaneHeadHash([])).toBeNull();
    expect(swimlaneHeadHash([makeCommit("aaaa001", [])])).toBe("aaaa001");
    expect(
      swimlaneHeadHash([
        makeCommit("aaaa001", []),
        makeCommit("bbbb001", [], [{ kind: "head", name: "HEAD" }]),
      ]),
    ).toBe("bbbb001");
    const vms = buildScmSwimlanes(
      [
        makeCommit("aaaa001", ["bbbb001"], [{ kind: "head", name: "HEAD" }, branch("main")]),
        makeCommit("bbbb001", []),
      ],
      { currentBranch: "main", headHash: "aaaa001" },
    );
    expect(vms).toHaveLength(2);
    expect(vms[0]!.kind).toBe("HEAD");
    expect(vms[0]!.inputSwimlanes).toEqual([]);
    expect(vms[0]!.outputSwimlanes).toEqual([{ id: "bbbb001", colorVar: SCM_GRAPH_REF_COLOR }]);
    expect(vms[0]!.circleIndex).toBe(0);
    expect(vms[0]!.circleColorVar).toBe(SCM_GRAPH_REF_COLOR);
    expect(vms[0]!.width).toBe(SWIMLANE_WIDTH * 2);
    expect(vms[0]!.height).toBe(SWIMLANE_HEIGHT);
    // The root consumes its lane and emits no output lanes — densely, no holes.
    expect(vms[1]!.outputSwimlanes).toEqual([]);
    expect(vms[1]!.circleColorVar).toBe(SCM_GRAPH_REF_COLOR);
  });

  it("keeps lanes dense (zero holes) on every row of an overlapping stack", () => {
    const vms = buildScmSwimlanes(overlappingStack(), { currentBranch: "main", baseBranch: "main" });
    for (const vm of vms) {
      for (const node of [...vm.inputSwimlanes, ...vm.outputSwimlanes]) {
        expect(typeof node.id).toBe("string");
        expect(node.id.length).toBeGreaterThan(0);
        expect(node.colorVar.length).toBeGreaterThan(0);
      }
      expect(vm.width).toBe(
        SWIMLANE_WIDTH * (Math.max(vm.inputSwimlanes.length, vm.outputSwimlanes.length, 1) + 1),
      );
    }
  });

  it("shifts lanes left by one when a side lane closes at the base commit", () => {
    const vms = buildScmSwimlanes(overlappingStack(), { currentBranch: "main", baseBranch: "main" });
    const base = vmOf(vms, "base001");
    // Input: [main→base, feat-a→base, feat-b→old]. feat-a terminates here, so
    // feat-b's lane shifts left into column 1 with no hole left behind.
    expect(base.inputSwimlanes.map((n) => n.id)).toEqual(["base001", "base001", "old0001"]);
    expect(base.outputSwimlanes.map((n) => n.id)).toEqual(["old0001", "old0001"]);
    expect(base.outputSwimlanes[1]!.colorVar).toBe("var(--scm-graph-2)");
    expect(base.circleIndex).toBe(0);

    const geom = buildSwimlaneGeometry(base);
    const shift = geom.paths.find((p) => p.kind === "shift");
    expect(shift).toBeDefined();
    expect(shift!.d).toBe("M 33 0 V 6 A 5 5 0 0 1 28 11 H 27 A 5 5 0 0 0 22 16 V 22");
    expect(shift!.colorVar).toBe("var(--scm-graph-2)");
    expect(shift!.targetHash).toBe("old0001");
    expect(shift!.strokeWidth).toBe(1);
  });

  it("gives exact per-row hugging widths on the 3-lane overlapping stack", () => {
    const vms = buildScmSwimlanes(overlappingStack(), { currentBranch: "main", baseBranch: "main" });
    expect(vms.map((v) => v.width)).toEqual([33, 33, 44, 44, 44, 33]);
  });
});

describe("buildSwimlaneGeometry — exact VS Code arcs", () => {
  it("draws the base/fork-in arc on the parent row in the closing branch's color", () => {
    const vms = buildScmSwimlanes(overlappingStack(), { currentBranch: "main", baseBranch: "main" });
    const geom = buildSwimlaneGeometry(vmOf(vms, "base001"));
    const base = geom.paths.find((p) => p.kind === "base");
    expect(base).toBeDefined();
    // From the top of the closing (feat-a, amber) lane, quarter-arc into the
    // base dot at circleIndex 0 — reaching H at the dot's x.
    expect(base!.d).toBe("M 22 0 A 11 11 0 0 1 11 11 H 11");
    expect(base!.colorVar).toBe("var(--scm-graph-1)");
    expect(base!.targetHash).toBe("base001");
  });

  it("draws the merge-out arc on the merge row in the side branch's color", () => {
    const vms = buildScmSwimlanes(overlappingStack(), { currentBranch: "main", baseBranch: "main" });
    const mergeVm = vmOf(vms, "mb00001");
    expect(mergeVm.commit.parents).toHaveLength(2);
    const geom = buildSwimlaneGeometry(mergeVm);
    const merge = geom.paths.find((p) => p.kind === "merge");
    expect(merge).toBeDefined();
    expect(merge!.d).toBe("M 22 11 A 11 11 0 0 1 33 22 M 22 11 H 11");
    expect(merge!.colorVar).toBe("var(--scm-graph-2)");
    expect(merge!.fromHash).toBe("mb00001");
    expect(merge!.targetHash).toBe("b100001");
    // Merge node: hollow double ring (outer r5 stroke 2, inner ring r2.5 stroke 1.5).
    expect(geom.circles).toEqual([
      { cx: 11, cy: 11, r: 5, fill: "var(--background)", stroke: "var(--scm-graph-ref)", strokeWidth: 2 },
      { cx: 11, cy: 11, r: 2.5, fill: "var(--background)", stroke: "var(--scm-graph-ref)", strokeWidth: 1.5 },
    ]);
  });

  it("draws pass/in/out stubs and a HEAD ringed node", () => {
    const vms = buildScmSwimlanes(
      [
        makeCommit("aaaa001", ["bbbb001"], [{ kind: "head", name: "HEAD" }, branch("main")]),
        makeCommit("bbbb001", []),
      ],
      { currentBranch: "main", headHash: "aaaa001" },
    );
    const headGeom = buildSwimlaneGeometry(vms[0]!);
    expect(headGeom.paths).toEqual([
      { kind: "out", d: "M 11 11 V 22", colorVar: SCM_GRAPH_REF_COLOR, strokeWidth: 1, fromHash: "aaaa001", targetHash: "bbbb001" },
    ]);
    expect(headGeom.circles).toEqual([
      { cx: 11, cy: 11, r: 5, fill: "var(--background)", stroke: SCM_GRAPH_REF_COLOR, strokeWidth: 2 },
      { cx: 11, cy: 11, r: 2, fill: SCM_GRAPH_REF_COLOR, strokeWidth: 0 },
    ]);
    // Root commit: in-stub only — no `out` path without parents.
    const rootGeom = buildSwimlaneGeometry(vms[1]!);
    expect(rootGeom.paths.map((p) => p.kind)).toEqual(["in"]);
    expect(rootGeom.paths[0]!.d).toBe("M 11 0 V 11");
    expect(rootGeom.circles).toEqual([
      { cx: 11, cy: 11, r: 3.5, fill: SCM_GRAPH_REF_COLOR, stroke: "var(--background)", strokeWidth: 1.25 },
    ]);
  });

  it("mirrors a reversed merge (parentOutputIndex < circleIndex) with no negative coordinates", () => {
    const commits = [
      makeCommit("t100001", ["pExist1"], [branch("feat-t")]),
      makeCommit("mrg0001", ["pNew001", "pExist1"], [branch("feat-m")]),
      makeCommit("pExist1", []),
      makeCommit("pNew001", []),
    ];
    const vms = buildScmSwimlanes(commits, { currentBranch: "main" });
    const vm = vmOf(vms, "mrg0001");
    expect(vm.circleIndex).toBe(1);
    expect(vm.outputSwimlanes.map((n) => n.id)).toEqual(["pExist1", "pNew001"]);
    const geom = buildSwimlaneGeometry(vm);
    const merge = geom.paths.find((p) => p.kind === "merge");
    expect(merge).toBeDefined();
    expect(merge!.d).toBe("M 11 11 A 11 11 0 0 0 0 22 M 11 11 H 22");
    expect(merge!.colorVar).toBe("var(--scm-graph-1)");
    for (const path of geom.paths) {
      expect(path.d).not.toMatch(/-\d/);
    }
  });
});

describe("branch colors", () => {
  it("rotates side branches 1→5 while main stays on the spine ref color", () => {
    const commits: GitCommitNode[] = [];
    for (let i = 1; i <= 5; i += 1) {
      commits.push(makeCommit(`mg0000${i}`, [`mg0000${i + 1}`, `s${i}00001`], [branch("main")]));
      commits.push(makeCommit(`s${i}00001`, [`mg0000${i + 1}`], [branch(`feat-${i}`)]));
    }
    commits.push(makeCommit("mg00006", [], [branch("main")]));
    const vms = buildScmSwimlanes(commits, { currentBranch: "main", baseBranch: "main" });

    expect(SCM_GRAPH_BRANCH_COLORS).toEqual([
      "var(--scm-graph-1)",
      "var(--scm-graph-2)",
      "var(--scm-graph-3)",
      "var(--scm-graph-4)",
      "var(--scm-graph-5)",
    ]);
    for (let i = 1; i <= 5; i += 1) {
      expect(vmOf(vms, `s${i}00001`).circleColorVar).toBe(SCM_GRAPH_BRANCH_COLORS[i - 1]);
      expect(vmOf(vms, `mg0000${i}`).circleColorVar).toBe(SCM_GRAPH_REF_COLOR);
    }
  });

  it("branchColorsFromSwimlanes matches each graph node's exact color", () => {
    const vms = buildScmSwimlanes(overlappingStack(), { currentBranch: "main", baseBranch: "main" });
    const colors = branchColorsFromSwimlanes(vms);
    expect(colors.get("main")).toBe(SCM_GRAPH_REF_COLOR);
    expect(colors.get("main")).toBe(vmOf(vms, "ma00001").circleColorVar);
    expect(colors.get("feat-a")).toBe(vmOf(vms, "a100001").circleColorVar);
    expect(colors.get("feat-a")).toBe("var(--scm-graph-1)");
    expect(colors.get("feat-b")).toBe(vmOf(vms, "b100001").circleColorVar);
    expect(colors.get("feat-b")).toBe("var(--scm-graph-2)");
  });
});
