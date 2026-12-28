import type { GitCommitNode, GitStatus, GitWorktreeInfo, ProjectRecord } from "@noodlecup/domain";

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
