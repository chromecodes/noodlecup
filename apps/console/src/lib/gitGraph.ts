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
 * Theme-isolated lane colors, one per graph lane (cycled). Concrete `--chart-*`
 * token vars verified present in all four themes in `apps/console/src/theme.css`
 * (`:root`, `.dark`, `.light.theme-mono`, `.dark.theme-mono`) — zero hex, so
 * the graph stays colorful even under the mono themes.
 */
export const GRAPH_LANE_COLOR_VARS = [
  "var(--chart-primary)",
  "var(--chart-success)",
  "var(--chart-warning)",
  "var(--chart-destructive)",
  "var(--chart-file-accent)",
] as const;

/** Theme-isolated color var for a lane index (cycles the palette). */
export function laneColorVar(lane: number): string {
  const size = GRAPH_LANE_COLOR_VARS.length;
  return GRAPH_LANE_COLOR_VARS[((lane % size) + size) % size]!;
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
   * The segment's OWN lane color (`laneColorVar(lane)`), never the row dot's
   * color: every branch line keeps its exact consistent color continuously
   * down the graph, including fork/merge curves landing in their lane.
   */
  colorVar: string;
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
  /** Widest lane span reached so far (same on every row; sizes the SVG). */
  maxLanes: number;
}

/**
 * Deterministic single-pass topological lane layout over `git log --topo-order`
 * output (newest first). Lanes are keyed by the parent hash each lane expects
 * next: a commit consumes the lane pointing at it, its first parent continues
 * that lane, and second+ parents open merge curves. Parents already tracked in
 * another lane produce fork curves; free lanes are reused before new ones open.
 * Orphan roots, octopus merges, and empty input are all safe — one pass, no loops.
 */
export function assignGitGraphLanes(
  commits: readonly GitCommitNode[],
  pinnedBranches?: readonly string[],
): GitGraphRow[] {
  const rows: GitGraphRow[] = [];
  // Lane -> hash of the commit expected next in this lane, or null (free).
  const tips: (string | null)[] = [];
  let maxLanes = 0;

  // Pinned-branch tips (commits carrying a pinned local-branch ref) get
  // leftmost-lane priority: while any pinned tip is still unplaced, brand-new
  // non-pinned tips skip lane 0 so the pinned branch lands there when it
  // appears. With no pinned branches the layout is exactly the classic one.
  const pinnedSet = new Set(pinnedBranches ?? []);
  const remainingPinnedTips = new Set<string>();
  if (pinnedSet.size > 0) {
    for (const commit of commits) {
      if (commit.refs.some((ref) => ref.kind === "branch" && pinnedSet.has(ref.name))) {
        remainingPinnedTips.add(commit.hash);
      }
    }
  }

  const countActive = (): number => tips.reduce((n, tip) => (tip !== null ? n + 1 : n), 0);

  /** First free lane index, appending a new lane when none is free. */
  const allocateFreeLane = (): number => {
    const free = tips.indexOf(null);
    if (free >= 0) return free;
    tips.push(null);
    return tips.length - 1;
  };

  /** First free lane other than `skip` (used to reserve lane 0 for pinned tips). */
  const allocateFreeLaneSkipping = (skip: number): number => {
    for (let i = 0; i < tips.length; i += 1) {
      if (i !== skip && tips[i] === null) return i;
    }
    while (tips.length <= skip) tips.push(null);
    tips.push(null);
    return tips.length - 1;
  };

  for (const commit of commits) {
    const activeLanesBefore = countActive();
    const segments: GitGraphSegment[] = [];
    const isPinnedTip =
      pinnedSet.size > 0 && commit.refs.some((ref) => ref.kind === "branch" && pinnedSet.has(ref.name));
    remainingPinnedTips.delete(commit.hash);

    // Inbound lanes: every lane whose tip points at this commit. The first
    // becomes the commit's lane; extras (defensive — the layout only ever
    // leaves one tip per commit) are consumed silently.
    const inbound: number[] = [];
    for (let i = 0; i < tips.length; i += 1) {
      if (tips[i] === commit.hash) inbound.push(i);
    }
    let lane: number;
    if (inbound.length > 0) {
      lane = inbound[0]!;
    } else if (!isPinnedTip && remainingPinnedTips.size > 0) {
      // Reserve the leftmost lane for the upcoming pinned branch tip.
      lane = allocateFreeLaneSkipping(0);
    } else {
      lane = allocateFreeLane();
    }
    for (const idx of inbound) tips[idx] = null;

    // Parents in order: first parent continues the commit's lane when
    // untracked; any parent already tracked elsewhere draws a curve; further
    // parents open merge curves into free or new lanes. Every curve/pass
    // carries its OWN landing lane's color so lines stay continuous.
    let firstParentLane: number | null = null;
    commit.parents.forEach((parentHash, parentIdx) => {
      const existing = tips.findIndex((tip) => tip === parentHash);
      if (existing >= 0) {
        // Already expected in `existing`: connect the dot to that lane,
        // painted in that lane's color (the branch lane being joined).
        if (existing !== lane) {
          segments.push({
            kind: parentIdx === 0 ? "fork" : "merge",
            lane: existing,
            fromLane: lane,
            colorVar: laneColorVar(existing),
          });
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
      const target = allocateFreeLane();
      tips[target] = parentHash;
      segments.push({ kind: "merge", lane: target, fromLane: lane, colorVar: laneColorVar(target) });
    });
    // First parent already tracked elsewhere: the commit's lane dies here.
    if (firstParentLane !== null && firstParentLane !== lane) tips[lane] = null;

    // Straight rails for lanes that stay occupied through this row, each in
    // its own lane's persistent color.
    for (let i = 0; i < tips.length; i += 1) {
      if (tips[i] !== null) segments.push({ kind: "pass", lane: i, fromLane: i, colorVar: laneColorVar(i) });
    }
    // The dot connects up to an arriving rail only when its lane does not
    // continue downward (otherwise the pass already covers the full row).
    const laneContinues = firstParentLane === lane;
    if (inbound.length > 0 && !laneContinues) {
      segments.push({ kind: "in", lane, fromLane: lane, colorVar: laneColorVar(lane) });
    }

    const activeLanesAfter = countActive();
    maxLanes = Math.max(maxLanes, tips.length);
    rows.push({
      commit,
      lane,
      colorVar: laneColorVar(lane),
      segments,
      activeLanesBefore,
      activeLanesAfter,
      maxLanes,
    });
  }
  return rows;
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

/** Branch name → lane color var, from the first graph row carrying that ref. */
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
