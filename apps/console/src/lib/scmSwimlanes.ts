import type { GitCommitNode } from "@noodlecup/domain";

/**
 * Dense swimlane layout + circular-arc SVG geometry for the Git Graph.
 *
 * Clean port of the layout model of VS Code's Source Control History graph
 * (`microsoft/vscode`, `scmHistory.ts`, MIT Licensed): the previous row's
 * output swimlanes become the next row's input swimlanes verbatim (dense —
 * zero empty lane slots), a consumed lane is replaced by the commit's first
 * parent or dropped so lanes to its right shift left one column, and each
 * row hugs its own lane count. Pure and React/DOM-free; rendering lives in
 * `GitGraphRowSvg.tsx`. No AGPL-3.0 code is used.
 */

export const SWIMLANE_HEIGHT = 22;
export const SWIMLANE_WIDTH = 11;
export const SWIMLANE_CURVE_RADIUS = 5;
export const CIRCLE_RADIUS = 4;
export const CIRCLE_STROKE_WIDTH = 2;

/** Spine (primary/current/HEAD) lane color token. */
export const SCM_GRAPH_REF_COLOR = "var(--scm-graph-ref)";
/** Base-branch lane color token. */
export const SCM_GRAPH_BASE_COLOR = "var(--scm-graph-base)";

/** Rotating side-branch colors, in assignment order. */
export const SCM_GRAPH_BRANCH_COLORS = [
  "var(--scm-graph-1)",
  "var(--scm-graph-2)",
  "var(--scm-graph-3)",
  "var(--scm-graph-4)",
  "var(--scm-graph-5)",
] as const;

export interface SwimlaneNode {
  /** Hash of the next commit expected in this lane (its parent target). */
  id: string;
  /** CSS color var for this lane's lineage. */
  colorVar: string;
}

export interface SwimlaneViewModel {
  commit: GitCommitNode;
  kind: "HEAD" | "node";
  inputSwimlanes: SwimlaneNode[];
  outputSwimlanes: SwimlaneNode[];
  circleIndex: number;
  circleColorVar: string;
  width: number;
  height: number;
}

export interface SwimlanePath {
  d: string;
  colorVar: string;
  strokeWidth: number;
  kind: "pass" | "shift" | "base" | "merge" | "in" | "out";
  fromHash?: string;
  targetHash?: string;
}

export interface SwimlaneCircle {
  cx: number;
  cy: number;
  r: number;
  fill: string;
  stroke?: string;
  strokeWidth: number;
  dashArray?: string;
}

export interface SwimlaneGeometry {
  width: number;
  height: number;
  paths: SwimlanePath[];
  circles: SwimlaneCircle[];
}

export interface BuildScmSwimlanesOptions {
  currentBranch?: string | null;
  baseBranch?: string | null;
  headHash?: string | null;
}

function branchRefNames(commit: GitCommitNode): string[] {
  return commit.refs
    .filter((ref) => ref.kind === "branch" || ref.kind === "remote")
    .map((ref) => ref.name);
}

/** True when a ref name denotes the given branch, allowing `origin/<branch>`. */
function refMatchesBranch(refName: string, branch: string | null | undefined): boolean {
  if (!branch) return false;
  return refName === branch || refName.endsWith(`/${branch}`);
}

function firstBranchName(commit: GitCommitNode): string | null {
  return branchRefNames(commit)[0] ?? null;
}

/**
 * HEAD hash for the swimlane `headHash` option: the commit carrying a `head`
 * ref when present, else the newest commit (the usual `git log` tip), else
 * null for an empty history. Shared by every git panel so the HEAD ring and
 * spine color agree everywhere.
 */
export function swimlaneHeadHash(commits: readonly GitCommitNode[]): string | null {
  return commits.find((c) => c.refs.some((ref) => ref.kind === "head"))?.hash ?? commits[0]?.hash ?? null;
}

/**
 * Dense swimlane layout over newest-first `git log --topo-order` commits.
 * Each row's input lanes are the previous row's output lanes; the lane
 * expecting this commit is replaced by its first parent (or dropped, shifting
 * right-hand lanes left), and remaining parents append/reuse lanes as
 * described in the blueprint Addendum §6.
 */
export function buildScmSwimlanes(
  commits: readonly GitCommitNode[],
  opts: BuildScmSwimlanesOptions = {},
): SwimlaneViewModel[] {
  const currentBranch = opts.currentBranch ?? null;
  const baseBranch = opts.baseBranch ?? null;
  const headHash = opts.headHash ?? null;
  const byHash = new Map(commits.map((c) => [c.hash, c] as const));

  const isHeadCommit = (commit: GitCommitNode): boolean =>
    (headHash !== null && commit.hash.toLowerCase() === headHash.toLowerCase()) ||
    commit.refs.some((ref) => ref.kind === "head");

  /** Spine color when the commit carries HEAD/current/base (or main/master) refs. */
  const refColorFor = (commit: GitCommitNode | undefined): string | null => {
    if (!commit) return null;
    if (isHeadCommit(commit)) return SCM_GRAPH_REF_COLOR;
    for (const name of branchRefNames(commit)) {
      if (refMatchesBranch(name, currentBranch) || refMatchesBranch(name, baseBranch)) {
        return SCM_GRAPH_REF_COLOR;
      }
      const bare = name.replace(/^[^/]+\//, "");
      if (bare === "main" || bare === "master") return SCM_GRAPH_REF_COLOR;
    }
    return null;
  };

  let colorIndex = -1;
  const nextRotatingColor = (): string => {
    colorIndex = (colorIndex + 1) % SCM_GRAPH_BRANCH_COLORS.length;
    return SCM_GRAPH_BRANCH_COLORS[colorIndex]!;
  };

  const branchColorByName = new Map<string, string>();
  const viewModels: SwimlaneViewModel[] = [];
  let prev: SwimlaneViewModel | null = null;

  for (const commit of commits) {
    const inputSwimlanes: SwimlaneNode[] = prev ? prev.outputSwimlanes.map((n) => ({ ...n })) : [];
    const outputSwimlanes: SwimlaneNode[] = [];
    let firstParentAdded = false;

    for (const node of inputSwimlanes) {
      if (node.id === commit.hash) {
        if (!firstParentAdded && commit.parents.length > 0) {
          outputSwimlanes.push({
            id: commit.parents[0]!,
            colorVar: refColorFor(commit) ?? node.colorVar,
          });
          firstParentAdded = true;
        }
        // Otherwise the lane terminates here: it is dropped, so every lane to
        // its right shifts LEFT by one column on this row (dense — no holes).
      } else {
        outputSwimlanes.push({ ...node });
      }
    }

    const startParent = firstParentAdded ? 1 : 0;
    for (let i = startParent; i < commit.parents.length; i += 1) {
      const parentId = commit.parents[i]!;
      // Already tracked in an output lane: reuse that lane (and its color);
      // the merge-out geometry is drawn against the existing lane.
      if (outputSwimlanes.some((n) => n.id === parentId)) continue;
      const parentCommit = byHash.get(parentId);
      const parentBranch = parentCommit ? firstBranchName(parentCommit) : null;
      const knownByBranch = parentBranch ? branchColorByName.get(parentBranch) : undefined;
      let colorVar: string;
      if (i === 0) {
        colorVar = refColorFor(commit) ?? refColorFor(parentCommit) ?? knownByBranch ?? nextRotatingColor();
      } else {
        colorVar = refColorFor(parentCommit) ?? knownByBranch ?? nextRotatingColor();
      }
      outputSwimlanes.push({ id: parentId, colorVar });
      if (parentBranch && !branchColorByName.has(parentBranch)) branchColorByName.set(parentBranch, colorVar);
    }

    const inputIndex = inputSwimlanes.findIndex((n) => n.id === commit.hash);
    const circleIndex = inputIndex !== -1 ? inputIndex : inputSwimlanes.length;
    const circleColorVar =
      outputSwimlanes[circleIndex]?.colorVar ?? inputSwimlanes[circleIndex]?.colorVar ?? SCM_GRAPH_REF_COLOR;
    const width = SWIMLANE_WIDTH * (Math.max(inputSwimlanes.length, outputSwimlanes.length, 1) + 1);

    const viewModel: SwimlaneViewModel = {
      commit,
      kind: isHeadCommit(commit) ? "HEAD" : "node",
      inputSwimlanes,
      outputSwimlanes,
      circleIndex,
      circleColorVar,
      width,
      height: SWIMLANE_HEIGHT,
    };
    viewModels.push(viewModel);
    prev = viewModel;

    for (const name of branchRefNames(commit)) {
      if (!branchColorByName.has(name)) branchColorByName.set(name, circleColorVar);
    }
  }

  return viewModels;
}

/**
 * Exact circular-arc SVG geometry for one row (VS Code `scmHistory.ts`
 * grammar): pass/shift rails from the input lanes, base fork-in arcs in the
 * closing branch's color, merge-out arcs in the side branch's color, vertical
 * in/out stubs to the dot, then the node circles. All paths strokeWidth 1.
 */
export function buildSwimlaneGeometry(vm: SwimlaneViewModel): SwimlaneGeometry {
  const W = SWIMLANE_WIDTH;
  const H = SWIMLANE_HEIGHT;
  const R = SWIMLANE_CURVE_RADIUS;
  const midY = H / 2;
  const { commit, circleIndex } = vm;
  const paths: SwimlanePath[] = [];

  let outputSwimlaneIndex = 0;
  vm.inputSwimlanes.forEach((node, index) => {
    if (node.id === commit.hash) {
      if (index !== circleIndex) {
        // Base / fork-in: an extra lane expecting this commit closes into the
        // parent dot, drawn in that lane's own (closing branch) color.
        paths.push({
          kind: "base",
          d: `M ${W * (index + 1)} 0 A ${W} ${W} 0 0 1 ${W * index} ${midY} H ${W * (circleIndex + 1)}`,
          colorVar: node.colorVar,
          strokeWidth: 1,
          targetHash: commit.hash,
        });
      } else {
        outputSwimlaneIndex += 1;
      }
      return;
    }
    if (vm.outputSwimlanes[outputSwimlaneIndex]?.id === node.id) {
      if (index === outputSwimlaneIndex) {
        paths.push({
          kind: "pass",
          d: `M ${W * (index + 1)} 0 V ${H}`,
          colorVar: node.colorVar,
          strokeWidth: 1,
          targetHash: node.id,
        });
      } else {
        // Shift-left S-bend: the lane compacts into a column freed on its left.
        paths.push({
          kind: "shift",
          d: `M ${W * (index + 1)} 0 V ${midY - R} A ${R} ${R} 0 0 1 ${W * (index + 1) - R} ${midY} H ${W * (outputSwimlaneIndex + 1) + R} A ${R} ${R} 0 0 0 ${W * (outputSwimlaneIndex + 1)} ${midY + R} V ${H}`,
          colorVar: node.colorVar,
          strokeWidth: 1,
          targetHash: node.id,
        });
      }
      outputSwimlaneIndex += 1;
    }
  });

  // Additional parents (merge-out arcs), in each side branch's own color.
  commit.parents.forEach((parentId, parentIdx) => {
    if (parentIdx < 1) return;
    let parentOutputIndex = -1;
    for (let i = vm.outputSwimlanes.length - 1; i >= 0; i -= 1) {
      if (vm.outputSwimlanes[i]?.id === parentId) {
        parentOutputIndex = i;
        break;
      }
    }
    if (parentOutputIndex === -1 || parentOutputIndex === circleIndex) return;
    const colorVar = vm.outputSwimlanes[parentOutputIndex]!.colorVar;
    if (parentOutputIndex > circleIndex) {
      paths.push({
        kind: "merge",
        d: `M ${W * parentOutputIndex} ${midY} A ${W} ${W} 0 0 1 ${W * (parentOutputIndex + 1)} ${H} M ${W * parentOutputIndex} ${midY} H ${W * (circleIndex + 1)}`,
        colorVar,
        strokeWidth: 1,
        fromHash: commit.hash,
        targetHash: parentId,
      });
    } else {
      // Reversed merge (parent lane left of the dot): mirror with sweep 0 so
      // the arc curves cleanly down-left and never inverts or goes negative.
      paths.push({
        kind: "merge",
        d: `M ${W * (parentOutputIndex + 1)} ${midY} A ${W} ${W} 0 0 0 ${W * parentOutputIndex} ${H} M ${W * (parentOutputIndex + 1)} ${midY} H ${W * (circleIndex + 1)}`,
        colorVar,
        strokeWidth: 1,
        fromHash: commit.hash,
        targetHash: parentId,
      });
    }
  });

  const inputIndex = vm.inputSwimlanes.findIndex((n) => n.id === commit.hash);
  if (inputIndex !== -1) {
    paths.push({
      kind: "in",
      d: `M ${W * (circleIndex + 1)} 0 V ${midY}`,
      colorVar: vm.inputSwimlanes[inputIndex]!.colorVar,
      strokeWidth: 1,
      targetHash: commit.hash,
    });
  }
  if (commit.parents.length > 0) {
    paths.push({
      kind: "out",
      d: `M ${W * (circleIndex + 1)} ${midY} V ${H}`,
      colorVar: vm.circleColorVar,
      strokeWidth: 1,
      fromHash: commit.hash,
      targetHash: commit.parents[0]!,
    });
  }

  const cx = W * (circleIndex + 1);
  const cy = midY;
  const circles: SwimlaneCircle[] = [];
  if (vm.kind === "HEAD") {
    circles.push({
      cx,
      cy,
      r: 5,
      fill: "var(--background)",
      stroke: vm.circleColorVar,
      strokeWidth: CIRCLE_STROKE_WIDTH,
    });
    circles.push({ cx, cy, r: 2, fill: vm.circleColorVar, strokeWidth: 0 });
  } else if (commit.parents.length > 1) {
    circles.push({
      cx,
      cy,
      r: 5,
      fill: "var(--background)",
      stroke: vm.circleColorVar,
      strokeWidth: CIRCLE_STROKE_WIDTH,
    });
    circles.push({
      cx,
      cy,
      r: 2.5,
      fill: "var(--background)",
      stroke: vm.circleColorVar,
      strokeWidth: 1.5,
    });
  } else {
    circles.push({
      cx,
      cy,
      r: 3.5,
      fill: vm.circleColorVar,
      stroke: "var(--background)",
      strokeWidth: 1.25,
    });
  }

  return { width: vm.width, height: vm.height, paths, circles };
}

/**
 * Deterministic branch -> graph color map from the swimlane view models, so
 * Legend, Branches, Worktrees, and PRs dots match the graph nodes 1:1.
 * The first row carrying a branch/remote ref owns its color.
 */
export function branchColorsFromSwimlanes(
  viewModels: readonly SwimlaneViewModel[],
): Map<string, string> {
  const colors = new Map<string, string>();
  for (const vm of viewModels) {
    for (const name of branchRefNames(vm.commit)) {
      if (!colors.has(name)) colors.set(name, vm.circleColorVar);
    }
  }
  return colors;
}
