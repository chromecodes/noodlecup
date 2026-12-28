import type { GitCommitNode, GitPullRequest, GitStatus, GitWorktreeInfo, ProjectRecord } from "@noodlecup/domain";

/**
 * Pure, React-free helpers for the Git module's nav filtering and history
 * graph layout. No DOM, no fetch, no git — everything here is unit-testable
 * against plain data (`gitGraph.test.ts`).
 */

// ---- Git-only projects nav (blueprint §4) ----

export interface GitProjectPartition {
  /** Projects whose fetched status says `isGitRepo === true`. */
  gitProjects: ProjectRecord[];
  /** Projects whose fetched status says they are not git repositories. */
  nonGitProjects: ProjectRecord[];
  /** Projects with no fetched status yet (still loading). */
  unknownProjects: ProjectRecord[];
}

/**
 * Split projects by their fetched git status. Unknown (not yet fetched) is its
 * own bucket so the nav can show an honest loading state instead of guessing.
 */
export function partitionGitProjects(
  projects: readonly ProjectRecord[],
  statuses: Readonly<Record<string, GitStatus>>,
): GitProjectPartition {
  const gitProjects: ProjectRecord[] = [];
  const nonGitProjects: ProjectRecord[] = [];
  const unknownProjects: ProjectRecord[] = [];
  for (const project of projects) {
    const status = statuses[project.id];
    if (!status) unknownProjects.push(project);
    else if (status.isGitRepo) gitProjects.push(project);
    else nonGitProjects.push(project);
  }
  return { gitProjects, nonGitProjects, unknownProjects };
}

/** Case-insensitive substring test against name, path, and active branch. */
function projectMatches(project: ProjectRecord, status: GitStatus | undefined, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return true;
  const haystacks = [project.name, project.rootPath, status?.branch ?? ""];
  return haystacks.some((value) => value.toLowerCase().includes(q));
}

/**
 * Projects the Git nav may list: strictly entries with a fetched status whose
 * `isGitRepo === true`, optionally narrowed by a search query (name, path, or
 * active branch). Never falls back to optimistic inclusion of unknown projects.
 */
export function filterGitProjects(
  projects: readonly ProjectRecord[],
  statuses: Readonly<Record<string, GitStatus>>,
  query: string,
): ProjectRecord[] {
  return projects.filter((project) => {
    const status = statuses[project.id];
    return status?.isGitRepo === true && projectMatches(project, status, query);
  });
}

// ---- Graph lane layout (blueprint §4) ----

/**
 * Theme-isolated lane colors, one per graph lane (cycled). Twelve concrete
 * `--chart-branch-*` token vars declared in all four themes in
 * `apps/console/src/theme.css` (`:root`/`.light`, `.dark`, `.light.theme-mono`,
 * `.dark.theme-mono`) — zero hex, vibrant even under the mono themes. Hues are
 * interleaved around the OKLCH wheel so adjacent lanes never look alike and
 * concurrent branches stay visually distinct far beyond the old 5-color cycle.
 */
export const GRAPH_LANE_COLOR_VARS = [
  "var(--chart-branch-1)",
  "var(--chart-branch-2)",
  "var(--chart-branch-3)",
  "var(--chart-branch-4)",
  "var(--chart-branch-5)",
  "var(--chart-branch-6)",
  "var(--chart-branch-7)",
  "var(--chart-branch-8)",
  "var(--chart-branch-9)",
  "var(--chart-branch-10)",
  "var(--chart-branch-11)",
  "var(--chart-branch-12)",
] as const;

/** Theme-isolated color var for a lane index (cycles the 12-color palette). */
export function laneColorVar(lane: number): string {
  const size = GRAPH_LANE_COLOR_VARS.length;
  return GRAPH_LANE_COLOR_VARS[((lane % size) + size) % size]!;
}

/** Dedicated branch color for a branch/lane index (same 12-color cycle as lanes). */
export function branchColorVar(index: number): string {
  return laneColorVar(index);
}

/** One drawable piece of the graph on a single commit row. */
export interface GitGraphSegment {
  /** `pass`: straight rail through the row. `fork`/`merge`: curve from the commit's dot into a parent lane. `in`: stub connecting the dot up to an arriving rail. */
  kind: "pass" | "fork" | "merge" | "in";
  /** Lane the segment runs in — the landing lane for curves. */
  lane: number;
  /** Starting lane for curves (`fork`/`merge`): the commit dot's lane. */
  fromLane: number;
  /**
   * The segment's OWN lineage color, never the row dot's color by accident
   * (Addendum §5): `fork` curves use the committing branch's color, `merge`
   * curves the target side branch's color, `pass`/`in` rails their lane's
   * current lineage color. Every segment of one side branch — merge-out
   * curve, vertical rail, dot, fork-in curve — shares that branch's exact
   * monotonic color; only the lane-0 spine lineage stays the base color.
   */
  colorVar: string;
  /**
   * Child commit at the top of this drawn edge. For curves it is always the
   * row's own commit; for pass rails it is the previous commit placed in the
   * lane (falling back to the row commit at the lane's first appearance).
   */
  fromHash?: string;
  /**
   * Commit this edge lands on: the parent hash for fork/merge curves, the
   * next expected commit in the lane for pass rails, the row commit for `in`
   * stubs. Together with `fromHash` this pins the exact parent edge, so
   * lineage highlighting never has to guess from lane numbers.
   */
  targetHash?: string;
  /** Branch owning the target commit when its refs name one, else null/undefined. */
  branchName?: string | null;
}

export interface GitGraphRow {
  commit: GitCommitNode;
  /** Zero-based lane this commit's dot sits in. */
  lane: number;
  /** CSS color var for this lane (cycled from `GRAPH_LANE_COLOR_VARS`). */
  colorVar: string;
  segments: GitGraphSegment[];
  /** Occupied lane count before this row was placed. */
  activeLanesBefore: number;
  /** Occupied lane count after this row was placed. */
  activeLanesAfter: number;
  /** Final global widest lane span (identical on EVERY row; sizes the SVG). */
  maxLanes: number;
  /**
   * Lanes actually drawn on THIS row (row lane + every segment lane) + 1,
   * min 1 (Addendum §5). `"compact"` (Brackets) mode sizes each row by this so
   * text hugs the active rails; `maxLanes` above stays the true global span.
   */
  activeWidthLanes: number;
  /** Branch/remote ref naming this commit when present, else null. */
  branchName: string | null;
}

/** Lane-allocation strategy for `assignGitGraphLanes` (blueprint Addendum §4). */
export type GitGraphLaneMode = "separate" | "compact";

/** Optional trailing options for `assignGitGraphLanes`. */
export interface AssignGitGraphLanesOptions {
  /**
   * `"compact"` (default, Addendum §5 "Brackets"): freed lanes are reused and
   * each new branch still claims the next monotonic color. `"separate"`:
   * every distinct branch/lineage owns a dedicated, never-reused lane column.
   */
  mode?: GitGraphLaneMode;
  /** Checked-out branch — claims the leftmost lane. */
  currentBranch?: string | null;
  /** Base branch — claims the next lane after `currentBranch`. */
  baseBranch?: string | null;
  /** Pinned branches — claim the lanes after current/base, in array order. */
  pinnedBranches?: readonly string[];
}

/** First branch/remote ref name on a commit (its owning branch label), else null. */
function branchRefName(commit: GitCommitNode): string | null {
  return commit.refs.find((ref) => ref.kind === "branch" || ref.kind === "remote")?.name ?? null;
}

/**
 * Deterministic single-pass topological lane layout over `git log --topo-order`
 * output (newest first). Lanes are keyed by the parent hash each lane expects
 * next: a commit consumes the lane pointing at it, its first parent continues
 * that lane, and second+ parents open merge curves. Parents already tracked in
 * another lane produce fork curves.
 *
 * Modes (Addendum §4/§5): `compact` (default) reuses freed lanes first
 * (classic tight bracketing) while each fresh branch still claims the next
 * monotonic color; `separate` never recycles a freed lane for an unrelated
 * branch — every fresh tip (new branch, untracked merge parent, orphan)
 * appends a brand-new dedicated column, so each branch reads as its own
 * continuous line.
 * `currentBranch`, then `baseBranch`, then `pinnedBranches` reserve the
 * leftmost lanes. Every row is stamped with the FINAL global `maxLanes` in a
 * second pass, so headers/cells share one uniform width. Orphan roots,
 * octopus merges, and empty input are all safe — one pass, no loops.
 */
export function assignGitGraphLanes(
  commits: readonly GitCommitNode[],
  pinnedBranches?: readonly string[] | AssignGitGraphLanesOptions | null,
  options?: AssignGitGraphLanesOptions,
): GitGraphRow[] {
  // Flexible trailing args: (commits, pinned?, opts?) or (commits, opts).
  let opts: AssignGitGraphLanesOptions = options ?? {};
  let pinnedList: readonly string[] = [];
  if (Array.isArray(pinnedBranches)) {
    pinnedList = pinnedBranches;
  } else if (pinnedBranches && typeof pinnedBranches === "object") {
    opts = { ...pinnedBranches, ...opts };
  }
  if (opts.pinnedBranches) pinnedList = opts.pinnedBranches;
  const mode: GitGraphLaneMode = opts.mode === "separate" ? "separate" : "compact";

  const byHash = new Map(commits.map((c) => [c.hash, c] as const));
  const branchNameOfHash = (hash: string): string | null => {
    const target = byHash.get(hash);
    return target ? branchRefName(target) : null;
  };

  // Priority branches (current → base → pinned) reserve the leftmost lanes,
  // but only when they actually appear as refs inside the loaded window.
  const priorityNames: string[] = [];
  for (const name of [opts.currentBranch ?? null, opts.baseBranch ?? null, ...pinnedList]) {
    if (name && !priorityNames.includes(name)) priorityNames.push(name);
  }
  const refNamesPresent = new Set<string>();
  for (const commit of commits) {
    for (const ref of commit.refs) {
      if (ref.kind === "branch" || ref.kind === "remote") refNamesPresent.add(ref.name);
    }
  }
  const priorityLaneByBranch = new Map<string, number>();
  for (const name of priorityNames) {
    if (refNamesPresent.has(name)) priorityLaneByBranch.set(name, priorityLaneByBranch.size);
  }
  const reservedCount = priorityLaneByBranch.size;
  const claimedReserved = new Set<number>();

  const rows: GitGraphRow[] = [];
  // Lane -> hash of the commit expected next in this lane, or null (free/dead/reserved).
  const tips: (string | null)[] = [];
  // Lane -> hash of the last commit placed in that lane (top of its next pass rail).
  const laneLastHash: (string | null)[] = [];
  // Lane -> monotonic color index of the lineage currently occupying the lane
  // (Addendum §5). Fresh allocations claim the next index even when a freed
  // lane column is reused, so sequential brackets never repeat a color;
  // priority lanes claim their reserved lane index. Null = never assigned.
  const laneColorIndex: (number | null)[] = [];
  let nextColorIndex = reservedCount;

  const countActive = (): number => tips.reduce((n, tip) => (tip !== null ? n + 1 : n), 0);
  const ensureLane = (index: number): void => {
    while (tips.length <= index) {
      tips.push(null);
      laneLastHash.push(null);
      laneColorIndex.push(null);
    }
  };
  /** CSS color var of the lineage currently occupying `lane` (lane index fallback). */
  const colorForLane = (lane: number): string => {
    const index = laneColorIndex[lane];
    return laneColorVar(index ?? lane);
  };

  /** Reserved lane for a commit/parent hash's priority branch ref, if unclaimed+free. */
  const reservedLaneFor = (hash: string): number | null => {
    const target = byHash.get(hash);
    if (!target) return null;
    const names = target.refs
      .filter((ref) => ref.kind === "branch" || ref.kind === "remote")
      .map((ref) => ref.name);
    let best: number | null = null;
    for (const name of names) {
      const lane = priorityLaneByBranch.get(name);
      if (lane !== undefined && !claimedReserved.has(lane) && (best === null || lane < best)) best = lane;
    }
    if (best !== null) {
      ensureLane(best);
      if (tips[best] !== null) return null; // occupied — lineage continuity wins
    }
    return best;
  };

  /**
   * Allocate a lane for a fresh (non-inbound) branch tip or merge parent and
   * claim its monotonic branch color (Addendum §5): priority branches take
   * their reserved lane index as the color index; every other fresh lineage
   * takes `nextColorIndex++` — including when `compact` reuses a freed
   * column, so recycled lanes never repeat an earlier branch's color.
   * Separate mode always appends a new column (beyond reserved lanes);
   * compact mode reuses the first freed lane outside unclaimed reservations.
   */
  const allocateFreshLane = (forHash: string): number => {
    const reserved = reservedLaneFor(forHash);
    if (reserved !== null) {
      claimedReserved.add(reserved);
      ensureLane(reserved);
      laneColorIndex[reserved] = reserved;
      return reserved;
    }
    const claimNextColor = (lane: number): number => {
      laneColorIndex[lane] = nextColorIndex;
      nextColorIndex += 1;
      return lane;
    };
    if (mode === "separate") {
      ensureLane(reservedCount - 1);
      tips.push(null);
      laneLastHash.push(null);
      laneColorIndex.push(null);
      return claimNextColor(tips.length - 1);
    }
    ensureLane(reservedCount - 1);
    for (let i = 0; i < tips.length; i += 1) {
      // Reuse any freed lane except a still-unclaimed reservation.
      if (tips[i] === null && (i >= reservedCount || claimedReserved.has(i))) return claimNextColor(i);
    }
    // No reusable slot outside reservations: append (past any reserved lanes).
    while (tips.length < reservedCount) {
      tips.push(null);
      laneLastHash.push(null);
      laneColorIndex.push(null);
    }
    tips.push(null);
    laneLastHash.push(null);
    laneColorIndex.push(null);
    return claimNextColor(tips.length - 1);
  };

  for (const commit of commits) {
    const activeLanesBefore = countActive();
    const segments: GitGraphSegment[] = [];

    // Inbound lanes: every lane whose tip points at this commit. The first
    // becomes the commit's lane; extras (defensive — the layout only ever
    // leaves one tip per commit) are consumed silently.
    const inbound: number[] = [];
    for (let i = 0; i < tips.length; i += 1) {
      if (tips[i] === commit.hash) inbound.push(i);
    }
    const previousInLane = inbound.length > 0 ? laneLastHash[inbound[0]!] ?? null : null;
    let lane: number;
    if (inbound.length > 0) {
      lane = inbound[0]!;
      // An inbound priority branch keeps its arriving lane (lineage continuity)
      // but still claims its reservation so compact mode may reuse the slot.
      for (const ref of commit.refs) {
        const reserved = priorityLaneByBranch.get(ref.name);
        if (reserved !== undefined) claimedReserved.add(reserved);
      }
    } else {
      lane = allocateFreshLane(commit.hash);
    }
    for (const idx of inbound) tips[idx] = null;

    // Parents in order: first parent continues the commit's lane when
    // untracked; any parent already tracked elsewhere draws a curve; further
    // parents open merge curves (fresh dedicated lane in separate mode,
    // reused/free lane in compact mode). Every curve/pass carries its owning
    // lineage's monotonic color (§5 fork exception above) and exact hashes.
    let firstParentLane: number | null = null;
    const curvedInto = new Set<number>();
    commit.parents.forEach((parentHash, parentIdx) => {
      const existing = tips.findIndex((tip) => tip === parentHash);
      if (existing >= 0) {
        // Already expected in `existing`: connect the dot to that lane.
        // Addendum §5 curve coloring: a fork-in (first parent tracked
        // elsewhere) is painted in the COMMITTING branch's own color — the
        // side branch closing into the spine keeps its color all the way
        // into the blue parent dot, never the spine's blue. A merge into an
        // already-tracked lane uses that target lineage's current color.
        if (existing !== lane) {
          segments.push({
            kind: parentIdx === 0 ? "fork" : "merge",
            lane: existing,
            fromLane: lane,
            colorVar: parentIdx === 0 ? colorForLane(lane) : colorForLane(existing),
            fromHash: commit.hash,
            targetHash: parentHash,
            branchName: branchNameOfHash(parentHash),
          });
          curvedInto.add(existing);
        }
        if (parentIdx === 0) firstParentLane = existing;
        return;
      }
      if (parentIdx === 0) {
        // First parent takes over the commit's own lane — straight rail.
        tips[lane] = parentHash;
        firstParentLane = lane;
        return;
      }
      const target = allocateFreshLane(parentHash);
      tips[target] = parentHash;
      segments.push({
        kind: "merge",
        lane: target,
        fromLane: lane,
        // Merge-out curve carries the fresh side lineage's monotonic color.
        colorVar: colorForLane(target),
        fromHash: commit.hash,
        targetHash: parentHash,
        branchName: branchNameOfHash(parentHash),
      });
      curvedInto.add(target);
    });
    // First parent already tracked elsewhere: the commit's lane dies here.
    if (firstParentLane !== null && firstParentLane !== lane) tips[lane] = null;

    // Straight rails for lanes that stay occupied through this row, each in
    // its occupying lineage's monotonic color (Addendum §5 — a recycled lane
    // paints its CURRENT branch's color, not `lane % palette`), pinned to
    // the exact edge it draws (previous commit in the lane -> next expected).
    for (let i = 0; i < tips.length; i += 1) {
      const nextHash = tips[i];
      if (nextHash) {
        segments.push({
          kind: "pass",
          lane: i,
          fromLane: i,
          colorVar: colorForLane(i),
          fromHash: laneLastHash[i] ?? commit.hash,
          targetHash: nextHash,
          branchName: branchNameOfHash(nextHash),
        });
      }
    }
    // The dot connects up to an arriving rail only when its lane does not
    // continue downward (otherwise the pass already covers the full row).
    const laneContinues = firstParentLane === lane;
    if (inbound.length > 0 && !laneContinues) {
      segments.push({
        kind: "in",
        lane,
        fromLane: lane,
        colorVar: colorForLane(lane),
        fromHash: previousInLane ?? commit.hash,
        targetHash: commit.hash,
        branchName: branchRefName(commit),
      });
    }

    // This commit becomes the last placed commit of its own lane and of any
    // lane it curved into, so the next row's pass rails start exactly here.
    ensureLane(lane);
    laneLastHash[lane] = commit.hash;
    for (const target of curvedInto) laneLastHash[target] = commit.hash;

    const activeLanesAfter = countActive();
    // Lanes actually drawn on this row (dot lane + every segment endpoint),
    // min 1 — the per-row hug width for "compact" (Brackets) mode (§5).
    const activeWidthLanes = Math.max(
      1,
      lane + 1,
      ...segments.map((segment) => Math.max(segment.lane, segment.fromLane) + 1),
    );
    rows.push({
      commit,
      lane,
      colorVar: colorForLane(lane),
      segments,
      activeLanesBefore,
      activeLanesAfter,
      maxLanes: tips.length, // provisional — rewritten with the global max below
      activeWidthLanes,
      branchName: branchRefName(commit),
    });
  }

  // Second pass: stamp the FINAL global maxLanes on every row so the sticky
  // Graph header, the uncommitted cell, and every lane SVG share one width.
  // `activeWidthLanes` stays per-row (compact hugging); only `maxLanes` is
  // uniform — the Addendum §4 invariant, deliberately not regressed in §5.
  const globalMaxLanes = Math.max(
    1,
    ...rows.map((row) => row.maxLanes),
    ...rows.map((row) => row.activeWidthLanes),
  );
  for (const row of rows) row.maxLanes = globalMaxLanes;
  return rows;
}

/**
 * Whether a drawn segment belongs to a traced lineage (Addendum §4): curves
 * are on the lineage iff their exact parent edge was traced; pass/in rails
 * iff the commit they land on is in the lineage. Pure.
 */
export function segmentOnLineage(
  segment: Pick<GitGraphSegment, "kind" | "fromHash" | "targetHash">,
  lineage: { commitHashes: ReadonlySet<string>; edgeKeys: ReadonlySet<string> },
): boolean {
  if (!segment.targetHash) return false;
  if (segment.kind === "fork" || segment.kind === "merge") {
    return segment.fromHash != null && lineage.edgeKeys.has(`${segment.fromHash}->${segment.targetHash}`);
  }
  return lineage.commitHashes.has(segment.targetHash);
}

/**
 * Lane index → owning branch label: the first branch/remote ref seen on a
 * commit in that lane, falling back to the branch a curve/pass lands on.
 * Used for per-lane tooltips (`title` / `data-branch`) in the graph. In
 * `compact` mode a recycled lane necessarily keeps its first label here;
 * per-row tooltips prefer the row's own `branchName`/`segment.branchName`.
 */
export function laneBranchLabels(rows: readonly GitGraphRow[]): Map<number, string> {
  const labels = new Map<number, string>();
  for (const row of rows) {
    if (!labels.has(row.lane) && row.branchName) labels.set(row.lane, row.branchName);
  }
  for (const row of rows) {
    for (const segment of row.segments) {
      if (labels.has(segment.lane)) continue;
      const label = segment.branchName ?? (segment.targetHash ? segment.targetHash.slice(0, 7) : null);
      if (label) labels.set(segment.lane, label);
    }
  }
  return labels;
}

/** Owning branch label for one lane, or null when the lane never got a name. */
export function branchNameForLane(rows: readonly GitGraphRow[], lane: number): string | null {
  return laneBranchLabels(rows).get(lane) ?? null;
}

// ---- Formatting (blueprint §4) ----

/** Human-readable relative time for git author dates; honest `"—"` for garbage. */
export function formatRelativeTime(isoDate: string, nowMs: number = Date.now()): string {
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return "—";
  const diffSec = Math.round((nowMs - ts) / 1000);
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return `${diffMonths}mo ago`;
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return "—";
  }
}

// ---- Worktrees (blueprint §4) ----

/**
 * Group worktrees by their checked-out branch; detached and bare worktrees
 * group under `null`. Insertion order is preserved inside each group.
 */
export function groupWorktreesByBranch(worktrees: readonly GitWorktreeInfo[]): Map<string | null, GitWorktreeInfo[]> {
  const groups = new Map<string | null, GitWorktreeInfo[]>();
  for (const worktree of worktrees) {
    const key = worktree.bare || worktree.branch === null ? null : worktree.branch;
    const group = groups.get(key);
    if (group) group.push(worktree);
    else groups.set(key, [worktree]);
  }
  return groups;
}

function normalizeDirPath(path: string): string {
  return path.replace(/\/+$/, "");
}

/**
 * The registered Noodlecup project a worktree path belongs to, or `null`.
 * Exact path match only (trailing slashes normalized) — never a fuzzy guess.
 */
export function matchWorktreeProject(
  worktree: GitWorktreeInfo,
  projects: readonly ProjectRecord[],
): ProjectRecord | null {
  const worktreePath = normalizeDirPath(worktree.path);
  if (worktreePath.length === 0) return null;
  return projects.find((project) => normalizeDirPath(project.rootPath) === worktreePath) ?? null;
}

// ---- Commit search (blueprint §4) ----

/**
 * Commits matching the query across short hash, full hash, subject, author,
 * and ref names. Empty/whitespace queries return everything.
 */
export function filterCommits(commits: readonly GitCommitNode[], query: string): GitCommitNode[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [...commits];
  return commits.filter((commit) => {
    if (commit.shortHash.toLowerCase().includes(q)) return true;
    if (commit.hash.toLowerCase().includes(q)) return true;
    if (commit.subject.toLowerCase().includes(q)) return true;
    if (commit.author.toLowerCase().includes(q)) return true;
    return commit.refs.some((ref) => ref.name.toLowerCase().includes(q));
  });
}

// ---- Graph simplification (Git Graph+ addendum) ----

/**
 * Collapse intermediate straight pass-through commits, preserving every
 * graph-meaningful node: the newest commit (HEAD area), any commit carrying
 * refs, merges, roots, fork points (multiple children), merge targets, and
 * the oldest shown commit (its parent is outside the loaded window). Pure.
 */
export function simplifyGitGraphRows(commits: readonly GitCommitNode[]): GitCommitNode[] {
  if (commits.length <= 2) return [...commits];
  const byHash = new Map(commits.map((c) => [c.hash, c] as const));
  const childCount = new Map<string, number>();
  for (const commit of commits) {
    for (const parent of commit.parents) {
      childCount.set(parent, (childCount.get(parent) ?? 0) + 1);
    }
  }
  return commits.filter((commit, index) => {
    if (index === 0) return true;
    if (commit.refs.length > 0) return true;
    if (commit.parents.length !== 1) return true; // root or merge
    if ((childCount.get(commit.hash) ?? 0) !== 1) return true; // fork point / tip
    const parentHash = commit.parents[0]!;
    if (!byHash.has(parentHash)) return true; // oldest shown in window
    // The single child: if it is a merge landing here, keep the junction.
    const child = commits.find((c) => c.parents.includes(commit.hash));
    if (child && child.parents.length !== 1) return true;
    return false;
  });
}

// ---- Pinned branches + graph style persistence (Git Graph+ addendum) ----

/** Minimal storage seam so the helpers stay unit-testable without a DOM. */
export interface GitGraphStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultGitGraphStorage(): GitGraphStorage | null {
  try {
    const storage = (globalThis as { localStorage?: GitGraphStorage }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

/** Per-project pinned-branch storage key. */
export function pinnedBranchesKey(projectId: string): string {
  return `noodlecup:git-pinned-branches:${projectId}`;
}

/**
 * Pinned branch names for a project. Corrupt storage, non-array payloads,
 * and non-string entries degrade to `[]` (entries filtered + de-duplicated).
 */
export function readPinnedBranches(projectId: string, storage?: GitGraphStorage | null): string[] {
  const store = storage === undefined ? defaultGitGraphStorage() : storage;
  if (!store || !projectId) return [];
  try {
    const raw = store.getItem(pinnedBranchesKey(projectId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      if (typeof entry === "string" && entry.length > 0) seen.add(entry);
    }
    return [...seen];
  } catch {
    return [];
  }
}

/** Persist pinned branch names for a project; storage failures are swallowed. */
export function writePinnedBranches(projectId: string, branches: readonly string[], storage?: GitGraphStorage | null): void {
  const store = storage === undefined ? defaultGitGraphStorage() : storage;
  if (!store || !projectId) return;
  try {
    store.setItem(pinnedBranchesKey(projectId), JSON.stringify([...branches]));
  } catch {
    /* storage unavailable (private mode / quota) — pins simply do not persist */
  }
}

/** Branches with pinned ones first (stable within each group). Pure. */
export function sortBranchesPinnedFirst(branches: readonly string[], pinned: readonly string[]): string[] {
  const pinnedSet = new Set(pinned);
  const pinnedOnes = branches.filter((b) => pinnedSet.has(b));
  const rest = branches.filter((b) => !pinnedSet.has(b));
  return [...pinnedOnes, ...rest];
}

export type GitGraphStyle = "rounded" | "angular";

/** Global graph rail style storage key. */
export const GIT_GRAPH_STYLE_KEY = "noodlecup:git-graph-style";

/** Persisted rail style; missing/corrupt values fall back to `"rounded"`. */
export function readGitGraphStyle(storage?: GitGraphStorage | null): GitGraphStyle {
  const store = storage === undefined ? defaultGitGraphStorage() : storage;
  if (!store) return "rounded";
  try {
    return store.getItem(GIT_GRAPH_STYLE_KEY) === "angular" ? "angular" : "rounded";
  } catch {
    return "rounded";
  }
}

/** Persist the rail style; storage failures are swallowed. */
export function writeGitGraphStyle(style: GitGraphStyle, storage?: GitGraphStorage | null): void {
  const store = storage === undefined ? defaultGitGraphStorage() : storage;
  if (!store) return;
  try {
    store.setItem(GIT_GRAPH_STYLE_KEY, style);
  } catch {
    /* storage unavailable — style simply does not persist */
  }
}

/**
 * Global graph lane-mode storage key. Bumped to `:v2` in Addendum §5 so
 * users with a cached `"separate"` under the old key get the reference
 * bracket layout immediately; the old key is intentionally never read.
 */
export const GIT_GRAPH_LANE_MODE_KEY = "noodlecup:git-graph-lane-mode:v2";

/** Persisted lane mode; missing/corrupt values fall back to `"compact"` (Brackets, §5). */
export function readGitGraphLaneMode(storage?: GitGraphStorage | null): GitGraphLaneMode {
  const store = storage === undefined ? defaultGitGraphStorage() : storage;
  if (!store) return "compact";
  try {
    return store.getItem(GIT_GRAPH_LANE_MODE_KEY) === "separate" ? "separate" : "compact";
  } catch {
    return "compact";
  }
}

/** Persist the lane mode; storage failures are swallowed. */
export function writeGitGraphLaneMode(mode: GitGraphLaneMode, storage?: GitGraphStorage | null): void {
  const store = storage === undefined ? defaultGitGraphStorage() : storage;
  if (!store) return;
  try {
    store.setItem(GIT_GRAPH_LANE_MODE_KEY, mode);
  } catch {
    /* storage unavailable — mode simply does not persist */
  }
}

/**
 * Split a whole-commit unified patch into per-file patch texts keyed by the
 * destination path from each `diff --git a/x b/y` header. Pure; preamble
 * before the first header is dropped and garbage yields an empty map.
 */
export function splitUnifiedPatchByFile(patch: string): Map<string, string> {
  const byPath = new Map<string, string[]>();
  let currentPath: string | null = null;
  for (const line of patch.split("\n")) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header) {
      currentPath = (header[2] ?? "").trim() || null;
      if (currentPath && !byPath.has(currentPath)) byPath.set(currentPath, []);
    }
    if (currentPath) byPath.get(currentPath)?.push(line);
  }
  const out = new Map<string, string>();
  for (const [path, lines] of byPath) out.set(path, lines.join("\n"));
  return out;
}

/** Up to two-letter author initials for the graph's author column chip. */
export function authorInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter((p) => p.length > 0);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]!.charAt(0)}${parts[parts.length - 1]!.charAt(0)}`.toUpperCase();
}

// ---- Branch legend, lineage, merges, worktrees & PRs (Addendum §3) ----

function sanitizeCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

/**
 * Compact honest ahead/behind label vs the base branch: `↑3`, `↓2`,
 * `↑3 ↓2`, or `=` when even. Non-finite/negative counts sanitize to 0.
 */
export function formatAheadBehind(ahead: number, behind: number): string {
  const a = sanitizeCount(ahead);
  const b = sanitizeCount(behind);
  if (a === 0 && b === 0) return "=";
  const parts: string[] = [];
  if (a > 0) parts.push(`↑${a}`);
  if (b > 0) parts.push(`↓${b}`);
  return parts.join(" ");
}

/**
 * Branch name → exact bracket color var, from the first graph row carrying
 * that ref (its dot color = its lineage's monotonic color, Addendum §5), so
 * legend/Branches/Worktrees/PRs dots match the drawn brackets 1:1.
 */
export function branchLaneColors(rows: readonly GitGraphRow[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of rows) {
    for (const ref of row.commit.refs) {
      if ((ref.kind === "branch" || ref.kind === "remote") && !map.has(ref.name)) map.set(ref.name, row.colorVar);
    }
  }
  return map;
}

/**
 * Legend ordering: HEAD/default first, then pinned, then branches checked
 * out in a worktree, then the rest — stable within each group, de-duplicated.
 */
export function orderBranchLegendBranches(
  activeBranches: readonly string[],
  opts: {
    currentBranch?: string | null;
    baseBranch?: string | null;
    pinnedBranches?: readonly string[];
    worktreeBranches?: readonly string[];
  } = {},
): string[] {
  const pinned = new Set(opts.pinnedBranches ?? []);
  const withWorktree = new Set(opts.worktreeBranches ?? []);
  const rank = (name: string): number => {
    if (name === opts.baseBranch || name === opts.currentBranch) return 0;
    if (pinned.has(name)) return 1;
    if (withWorktree.has(name)) return 2;
    return 3;
  };
  const seen = new Set<string>();
  const deduped = activeBranches.filter((name) => {
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
  return deduped
    .map((name, index) => ({ name, index }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index)
    .map((entry) => entry.name);
}

export interface BranchLineage {
  commitHashes: Set<string>;
  /** `${childHash}->${parentHash}` for every highlighted parent edge. */
  edgeKeys: Set<string>;
}

function reachableFrom(commitsByHash: ReadonlyMap<string, GitCommitNode>, startHash: string): Set<string> {
  const seen = new Set<string>();
  const queue = [startHash];
  while (queue.length > 0) {
    const hash = queue.shift()!;
    if (seen.has(hash)) continue;
    const commit = commitsByHash.get(hash);
    if (!commit) continue;
    seen.add(hash);
    for (const parent of commit.parents) {
      if (!seen.has(parent)) queue.push(parent);
    }
  }
  return seen;
}

/**
 * Trace the real lineage starting at `startHash` (usually a branch tip or a
 * merge commit's source parent) back to where it forks from the base spine,
 * plus any merge commit that merged this lineage back in. Bounded and
 * cycle-safe. Boundary rule: with a base branch, commits reachable from the
 * base tip are included once as the fork point and not expanded; without
 * one, the first multi-child (fork) commit is the boundary. Focusing the
 * base branch itself follows its first-parent spine.
 */
export function traceCommitLineage(
  commits: readonly GitCommitNode[],
  startHash: string,
  opts: { baseBranch?: string | null; focusedRefName?: string | null } = {},
): BranchLineage {
  const empty: BranchLineage = { commitHashes: new Set(), edgeKeys: new Set() };
  const byHash = new Map(commits.map((c) => [c.hash, c] as const));
  if (!byHash.has(startHash)) return empty;

  const baseBranch = opts.baseBranch ?? null;
  const baseTip = baseBranch
    ? commits.find((c) => c.refs.some((r) => (r.kind === "branch" || r.kind === "remote") && r.name === baseBranch))
    : undefined;
  const baseAncestors = baseTip ? reachableFrom(byHash, baseTip.hash) : new Set<string>();
  const childCount = new Map<string, number>();
  for (const commit of commits) {
    for (const parent of commit.parents) childCount.set(parent, (childCount.get(parent) ?? 0) + 1);
  }
  const focusedIsBase =
    baseBranch !== null && opts.focusedRefName != null && String(opts.focusedRefName) === baseBranch;

  const lineage = new Set<string>();
  const queue = [startHash];
  while (queue.length > 0) {
    const hash = queue.shift()!;
    if (lineage.has(hash)) continue;
    const commit = byHash.get(hash);
    if (!commit) continue;
    lineage.add(hash);
    if (hash !== startHash && !focusedIsBase) {
      const isBoundary = baseAncestors.size > 0 ? baseAncestors.has(hash) : (childCount.get(hash) ?? 0) > 1;
      if (isBoundary) continue;
    }
    const parentsToFollow = focusedIsBase ? commit.parents.slice(0, 1) : commit.parents;
    for (const parent of parentsToFollow) {
      if (!lineage.has(parent)) queue.push(parent);
    }
  }

  // Merge-back: real merge commits that took this lineage in as a parent.
  for (const commit of commits) {
    if (lineage.has(commit.hash)) continue;
    if (commit.parents.length >= 2 && commit.parents.some((p) => lineage.has(p))) lineage.add(commit.hash);
  }

  const edgeKeys = new Set<string>();
  for (const hash of lineage) {
    for (const parent of byHash.get(hash)?.parents ?? []) {
      if (lineage.has(parent)) edgeKeys.add(`${hash}->${parent}`);
    }
  }
  return { commitHashes: lineage, edgeKeys };
}

/**
 * Lineage of a branch ref (local or remote name): finds the branch tip in
 * `commits` and traces it to the fork point, including the merge-back
 * commit when the branch was merged. Unknown refs yield empty sets.
 */
export function traceBranchLineage(
  commits: readonly GitCommitNode[],
  refName: string,
  opts: { baseBranch?: string | null } = {},
): BranchLineage {
  const tip =
    commits.find((c) => c.refs.some((r) => (r.kind === "branch" || r.kind === "remote") && r.name === refName)) ??
    commits.find((c) => c.refs.some((r) => r.name === refName));
  if (!tip) return { commitHashes: new Set(), edgeKeys: new Set() };
  return traceCommitLineage(commits, tip.hash, { baseBranch: opts.baseBranch ?? null, focusedRefName: refName });
}

/**
 * Honest merge-flow label from real parents + refs only: `merged <source> →
 * <target>` when both ref names are derivable, `merged <source>` with just
 * the source, else `N parents: <short> + <short>`. `null` for non-merges.
 */
export function mergeFlowLabel(
  commit: Pick<GitCommitNode, "parents" | "refs">,
  commits?: readonly GitCommitNode[],
  opts: { targetRef?: string | null; sourceRef?: string | null } = {},
): string | null {
  if (commit.parents.length < 2) return null;
  const byHash = commits ? new Map(commits.map((c) => [c.hash, c] as const)) : null;
  const targetRef =
    opts.targetRef ??
    commit.refs.find((r) => r.kind === "branch")?.name ??
    null;
  const secondParent = commit.parents[1]!;
  const sourceRef =
    opts.sourceRef ??
    byHash?.get(secondParent)?.refs.find((r) => r.kind === "branch" || r.kind === "remote")?.name ??
    null;
  if (sourceRef && targetRef && sourceRef !== targetRef) return `merged ${sourceRef} → ${targetRef}`;
  if (sourceRef) return `merged ${sourceRef}`;
  return `${commit.parents.length} parents: ${commit.parents.map((p) => p.slice(0, 7)).join(" + ")}`;
}

/** Display basename of a worktree path (`/a/b/wt-x` → `wt-x`); `/` stays `/`. */
export function worktreeBasename(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed.length === 0) return "/";
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export interface WorktreeOverlayEntry {
  worktree: GitWorktreeInfo;
  branch: string | null;
  /** Exact lane color for the checked-out branch (falls back to a stable lane). */
  colorVar: string;
  head: string | null;
  shortHead: string | null;
  isMain: boolean;
  kind: "main" | "linked";
  locked: boolean;
  lockReason: string | null;
  prunable: boolean;
  detached: boolean;
  bare: boolean;
}

/**
 * Map each real worktree onto its branch lane color, HEAD SHA, and
 * locked/prunable state. `laneColorByBranch` accepts a `Map` or a record.
 */
export function buildWorktreeOverlay(
  worktrees: readonly GitWorktreeInfo[],
  branches: readonly string[],
  laneColorByBranch: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): WorktreeOverlayEntry[] {
  const colorFor = (branch: string | null, index: number): string => {
    if (branch) {
      const fromMap =
        laneColorByBranch instanceof Map
          ? laneColorByBranch.get(branch)
          : (laneColorByBranch as Readonly<Record<string, string>>)[branch];
      if (fromMap) return fromMap;
      const branchIndex = branches.indexOf(branch);
      if (branchIndex >= 0) return laneColorVar(branchIndex);
    }
    return laneColorVar(index);
  };
  return worktrees.map((worktree, index) => ({
    worktree,
    branch: worktree.branch,
    colorVar: colorFor(worktree.branch, index),
    head: worktree.head,
    shortHead: worktree.head ? worktree.head.slice(0, 7) : null,
    isMain: worktree.isMain,
    kind: worktree.isMain ? "main" : "linked",
    locked: worktree.locked,
    lockReason: worktree.lockReason,
    prunable: worktree.prunable,
    detached: worktree.detached,
    bare: worktree.bare,
  }));
}

/** Best PR for a branch head: an OPEN one wins, then MERGED, then CLOSED. */
export function pullRequestForBranch(
  prs: readonly GitPullRequest[] | null | undefined,
  branch: string | null | undefined,
): GitPullRequest | null {
  if (!prs || !branch) return null;
  const matches = prs.filter((pr) => pr.headRefName === branch);
  if (matches.length === 0) return null;
  return matches.find((pr) => pr.state === "OPEN") ?? matches.find((pr) => pr.state === "MERGED") ?? matches[0] ?? null;
}

/** PR whose real merge-commit OID names this commit (exact or prefix match). */
export function pullRequestForMergeCommit(
  prs: readonly GitPullRequest[] | null | undefined,
  commitHash: string,
): GitPullRequest | null {
  if (!prs || !commitHash) return null;
  const hash = commitHash.toLowerCase();
  return (
    prs.find((pr) => {
      if (!pr.mergeCommitOid) return false;
      const oid = pr.mergeCommitOid.toLowerCase();
      return oid === hash || oid.startsWith(hash) || hash.startsWith(oid);
    }) ?? null
  );
}
