import { useEffect, useMemo, useRef, useState } from "react";
import { FolderGit2, GitCommitHorizontal, Loader2, Pin, Tag, X } from "lucide-react";
import type { GitRef, GitStatus, ProjectGitDiff, ProjectGitGraph, ProjectRecord } from "@noodlecup/domain";
import { api, ApiError } from "../../../api.js";
import { copyToClipboard } from "../../../lib/clipboard.js";
import {
  assignGitGraphLanes,
  authorInitials,
  branchLaneColors,
  buildWorktreeOverlay,
  filterCommits,
  formatAheadBehind,
  formatRelativeTime,
  laneBranchLabels,
  laneColorVar,
  mergeFlowLabel,
  orderBranchLegendBranches,
  pullRequestForBranch,
  pullRequestForMergeCommit,
  readGitGraphLaneMode,
  readGitGraphStyle,
  readPinnedBranches,
  segmentOnLineage,
  simplifyGitGraphRows,
  traceBranchLineage,
  traceCommitLineage,
  worktreeBasename,
  writeGitGraphLaneMode,
  writeGitGraphStyle,
  writePinnedBranches,
  type BranchLineage,
  type GitGraphLaneMode,
  type GitGraphRow,
  type GitGraphStyle,
  type WorktreeOverlayEntry,
} from "../../../lib/gitGraph.js";
import { openExternalUrl } from "../../../lib/desktopBridge.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Input } from "../../ui/input.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../ui/menu.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";
import { GitCommitDetailPane } from "./GitCommitDetailPane.js";
import { useGitModule } from "./GitModuleContext.js";

const LANE_WIDTH = 14;
const LANE_PAD = 10;
const ROW_HEIGHT = 28;
const DOT_RADIUS = 3.5;

const errText = (e: unknown): string => {
  if (e instanceof ApiError) {
    const fromJson = e.json?.error;
    return (typeof fromJson === "string" && fromJson) || e.bodyText || `Request failed (${e.status})`;
  }
  return e instanceof Error ? e.message : String(e);
};

/**
 * Rounded bracket curve (Addendum §5, matching the reference screenshot).
 * Both kinds end vertical at `(x2, height)`, aligning exactly with the next
 * row's `y=0` rail at the same x. `merge` exits horizontally from the merge
 * ring with a tight quarter-corner into the side lane; `fork` drops
 * vertically from the branch dot through a smooth cubic S into the parent
 * lane (its color is the branch's own — see `segment.colorVar`).
 */
function roundedPath(kind: "fork" | "merge", x1: number, x2: number, midY: number, height: number): string {
  if (x1 === x2) return `M ${x1} ${midY} L ${x1} ${height}`;
  if (kind === "merge") {
    const dx = x2 - x1;
    const sign = dx >= 0 ? 1 : -1;
    const r = Math.min(8, Math.abs(dx), height - midY);
    return `M ${x1} ${midY} L ${x2 - sign * r} ${midY} Q ${x2} ${midY} ${x2} ${midY + r} L ${x2} ${height}`;
  }
  const drop = height - midY;
  return `M ${x1} ${midY} C ${x1} ${midY + drop / 2}, ${x2} ${midY + drop / 2}, ${x2} ${height}`;
}

/** Angular rail: vertical stub, 45° chamfer, horizontal run, vertical into the lane. */
function angularPath(x1: number, x2: number, midY: number, height: number): string {
  const drop = height - midY;
  const dx = x2 - x1;
  const chamfer = Math.min(Math.abs(dx), drop * 0.6);
  const sign = dx >= 0 ? 1 : -1;
  const yStart = midY + (drop - chamfer) / 2;
  const yEnd = yStart + chamfer;
  return `M ${x1} ${midY} L ${x1} ${yStart} L ${x1 + sign * chamfer} ${yEnd} L ${x2} ${yEnd} L ${x2} ${height}`;
}

/**
 * One commit row's lane cell: rails, curves, and the dot, drawn as SVG.
 * Segments are drawn underneath (always `stroke={segment.colorVar}` — its
 * owning lineage's exact color, Addendum §5), dots/rings on top. Under
 * lineage focus, segments on the focused lineage illuminate (strokeWidth
 * 2.5) and unrelated segments dim to 0.25 opacity (base strokeWidth 2).
 * Merge commits get a clean double-ring node (outer ring r=5 + inner dot
 * r=2 in the spine/branch color). Width hugs the row's active lanes in
 * `compact` (Brackets) mode; `separate` uses the global `maxLanes`.
 */
function LaneCell({
  row,
  style,
  laneMode,
  isHead,
  isMerge,
  focused = false,
  dimmed = false,
  lineage = null,
  laneLabels,
}: {
  row: GitGraphRow;
  style: GitGraphStyle;
  laneMode: GitGraphLaneMode;
  isHead: boolean;
  isMerge: boolean;
  focused?: boolean;
  dimmed?: boolean;
  lineage?: BranchLineage | null;
  laneLabels?: ReadonlyMap<number, string>;
}) {
  const height = ROW_HEIGHT;
  const widthLanes = laneMode === "compact" ? (row.activeWidthLanes ?? row.maxLanes) : row.maxLanes;
  const width = LANE_PAD + Math.max(1, widthLanes) * LANE_WIDTH;
  const x = (l: number) => LANE_PAD + l * LANE_WIDTH;
  const midY = height / 2;
  const segStyle = (segment: GitGraphRow["segments"][number]): { strokeWidth: number; opacity: number } => {
    if (dimmed) return { strokeWidth: 2, opacity: 0.25 };
    // Exact lineage membership (Addendum §4): curves by their traced parent
    // edge, pass/in rails by the commit they land on — never by lane number.
    if (lineage) return segmentOnLineage(segment, lineage) ? { strokeWidth: 2.5, opacity: 1 } : { strokeWidth: 2, opacity: 0.25 };
    if (!focused) return { strokeWidth: 2, opacity: 1 };
    const onLineage =
      segment.kind === "pass" || segment.kind === "in"
        ? segment.lane === row.lane
        : segment.fromLane === row.lane;
    return onLineage ? { strokeWidth: 2.5, opacity: 1 } : { strokeWidth: 2, opacity: 0.25 };
  };
  const dotOpacity = dimmed ? 0.25 : 1;
  const laneLabel = row.branchName ?? laneLabels?.get(row.lane) ?? undefined;
  const segmentLabel = (segment: GitGraphRow["segments"][number]): string | undefined =>
    segment.branchName ?? laneLabels?.get(segment.lane) ?? undefined;
  return (
    <svg
      aria-hidden
      className="shrink-0 self-stretch"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      data-branch={laneLabel}
    >
      {row.segments.map((segment, i) => {
        const s = segStyle(segment);
        const label = segmentLabel(segment);
        if (segment.kind === "pass" || segment.kind === "in") {
          return (
            <line
              key={i}
              x1={x(segment.lane)}
              y1={0}
              x2={x(segment.lane)}
              y2={segment.kind === "pass" ? height : midY}
              stroke={segment.colorVar}
              strokeWidth={s.strokeWidth}
              strokeLinecap="round"
              opacity={s.opacity}
            >
              {label ? <title>{label}</title> : null}
            </line>
          );
        }
        const x1 = x(segment.fromLane);
        const x2 = x(segment.lane);
        const d =
          style === "angular" ? angularPath(x1, x2, midY, height) : roundedPath(segment.kind, x1, x2, midY, height);
        return (
          <path
            key={i}
            d={d}
            fill="none"
            stroke={segment.colorVar}
            strokeWidth={s.strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={s.opacity}
          >
            {label ? <title>{label}</title> : null}
          </path>
        );
      })}
      {isMerge || isHead ? (
        <>
          <circle cx={x(row.lane)} cy={midY} r={5} fill="var(--background)" stroke={row.colorVar} strokeWidth={2} opacity={dotOpacity}>
            {laneLabel ? <title>{laneLabel}</title> : null}
          </circle>
          <circle cx={x(row.lane)} cy={midY} r={2} fill={row.colorVar} opacity={dotOpacity} />
        </>
      ) : (
        <circle
          cx={x(row.lane)}
          cy={midY}
          r={DOT_RADIUS}
          fill={row.colorVar}
          stroke="var(--background)"
          strokeWidth={1.5}
          opacity={dotOpacity}
        >
          {laneLabel ? <title>{laneLabel}</title> : null}
        </circle>
      )}
    </svg>
  );
}

/** Dashed hollow node for the pinned uncommitted-changes row. */
function UncommittedCell({ lane, colorVar, width }: { lane: number; colorVar: string; width: number }) {
  const height = ROW_HEIGHT;
  const x = LANE_PAD + lane * LANE_WIDTH;
  const midY = height / 2;
  return (
    <svg aria-hidden className="shrink-0 self-stretch" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <line x1={x} y1={0} x2={x} y2={height} stroke={colorVar} strokeWidth={2} strokeLinecap="round" strokeDasharray="3 3" />
      <circle cx={x} cy={midY} r={DOT_RADIUS} fill="var(--background)" stroke={colorVar} strokeWidth={2} strokeDasharray="2.5 1.8" />
    </svg>
  );
}

/** Local-branch pill with a quick action menu (click or right-click). */
function BranchPill({
  branch,
  laneColor,
  pinned,
  isCurrent,
  onCheckout,
  onTogglePin,
  onFilter,
  onHoverBranch,
}: {
  branch: string;
  laneColor: string;
  pinned: boolean;
  isCurrent: boolean;
  onCheckout: (branch: string) => void;
  onTogglePin: (branch: string) => void;
  onFilter: (branch: string) => void;
  onHoverBranch?: (branch: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <span
        className="inline-flex shrink-0"
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <MenuTrigger
          aria-label={`Branch ${branch} actions`}
          title={branch}
          onMouseEnter={() => onHoverBranch?.(branch)}
          onMouseLeave={() => onHoverBranch?.(null)}
          onFocus={() => onHoverBranch?.(branch)}
          onBlur={() => onHoverBranch?.(null)}
          className={cn(
            "inline-flex cursor-pointer items-center gap-1 rounded-full border px-1.5 py-px text-[10px] font-medium whitespace-nowrap transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
            isCurrent
              ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
              : "border-[var(--border-hairline)] bg-[var(--surface-selected)] text-[var(--foreground)] hover:bg-[var(--state-hover)]",
          )}
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: laneColor }} aria-hidden />
          <span className="max-w-[130px] truncate font-mono">{branch}</span>
          {pinned ? <Pin className="h-2.5 w-2.5 shrink-0" aria-hidden /> : null}
        </MenuTrigger>
      </span>
      <MenuContent side="bottom" align="start">
        <MenuItem
          disabled={isCurrent}
          onClick={() => {
            setOpen(false);
            onCheckout(branch);
          }}
        >
          {isCurrent ? "Current branch" : "Checkout"}
        </MenuItem>
        <MenuItem
          onClick={() => {
            setOpen(false);
            onTogglePin(branch);
          }}
        >
          {pinned ? "Unpin branch" : "Pin branch"}
        </MenuItem>
        <MenuItem
          onClick={() => {
            setOpen(false);
            onFilter(branch);
          }}
        >
          Filter graph to branch
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          onClick={() => {
            setOpen(false);
            void copyToClipboard(branch);
          }}
        >
          Copy branch name
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function RefBadges({
  refs,
  laneColor,
  pinnedBranches,
  currentBranch,
  onCheckout,
  onTogglePin,
  onFilter,
  onHoverBranch,
}: {
  refs: GitRef[];
  laneColor: string;
  pinnedBranches: ReadonlySet<string>;
  currentBranch: string | null;
  onCheckout: (branch: string) => void;
  onTogglePin: (branch: string) => void;
  onFilter: (branch: string) => void;
  onHoverBranch?: (branch: string | null) => void;
}) {
  if (refs.length === 0) return null;
  const ordered = [...refs].sort((a, b) => {
    const rank = (k: GitRef["kind"]) => (k === "head" ? 0 : k === "branch" ? 1 : k === "remote" ? 2 : 3);
    return rank(a.kind) - rank(b.kind);
  });
  return (
    <span className="inline-flex shrink-0 flex-wrap items-center gap-1">
      {ordered.map((ref) => {
        if (ref.kind === "head") {
          return (
            <span
              key="head"
              className="inline-flex shrink-0 items-center rounded-full bg-[var(--primary)] px-1.5 py-px text-[10px] font-semibold text-[var(--primary-foreground)]"
            >
              HEAD
            </span>
          );
        }
        if (ref.kind === "branch") {
          return (
            <BranchPill
              key={`branch:${ref.name}`}
              branch={ref.name}
              laneColor={laneColor}
              pinned={pinnedBranches.has(ref.name)}
              isCurrent={ref.name === currentBranch}
              onCheckout={onCheckout}
              onTogglePin={onTogglePin}
              onFilter={onFilter}
              onHoverBranch={onHoverBranch}
            />
          );
        }
        if (ref.kind === "remote") {
          return (
            <Badge key={`remote:${ref.name}`} variant="outline" className="rounded-full px-1.5 py-px text-[10px]" title={ref.name}>
              <span className="max-w-[130px] truncate font-mono">{ref.name}</span>
            </Badge>
          );
        }
        return (
          <Badge key={`tag:${ref.name}`} variant="outline" className="gap-0.5 rounded-full px-1.5 py-px text-[10px]" title={ref.name}>
            <Tag className="h-2.5 w-2.5 shrink-0" aria-hidden />
            <span className="max-w-[130px] truncate font-mono">{ref.name}</span>
          </Badge>
        );
      })}
    </span>
  );
}

/** Honest ↑ahead (success) / ↓behind (warning) / `=` vs-base badge. */
export function AheadBehindBadge({ ahead, behind, baseBranch }: { ahead: number; behind: number; baseBranch?: string | null }) {
  const title = baseBranch
    ? `${formatAheadBehind(ahead, behind)} vs ${baseBranch} (${ahead} ahead, ${behind} behind)`
    : `${ahead} ahead, ${behind} behind`;
  if (ahead === 0 && behind === 0) {
    return (
      <span className="shrink-0 font-mono text-[10px] text-[var(--subtle-foreground)]" title={title} aria-label={title}>
        =
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px]" title={title} aria-label={title}>
      {ahead > 0 ? <span className="text-[var(--success-text)]">↑{ahead}</span> : null}
      {behind > 0 ? <span className="text-[var(--warning-text)]">↓{behind}</span> : null}
    </span>
  );
}

/** Outlined worktree pill (`wt: <basename>`) tinted with its lane color. */
function WorktreePill({ entry }: { entry: WorktreeOverlayEntry }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-selected)] px-1.5 py-px text-[10px] text-[var(--muted-foreground)]"
      title={`Worktree ${entry.worktree.path}${entry.locked ? " (locked)" : ""}${entry.prunable ? " (prunable)" : ""}`}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: entry.colorVar }} aria-hidden />
      <FolderGit2 className="h-2.5 w-2.5 shrink-0" aria-hidden />
      <span className="max-w-[110px] truncate font-mono">wt: {worktreeBasename(entry.worktree.path)}</span>
    </span>
  );
}

/**
 * History Graph panel (Git Graph+ redesign): tabular multi-column commit
 * graph with continuous per-lane colors, ref pills before the subject,
 * rounded/angular rails, a pinned uncommitted row, on-scroll history
 * loading, and a commit-detail split drawer. Data-driven end to end.
 */
export function GitGraphPanel({
  project,
  status,
  graph,
  loading,
}: {
  project: ProjectRecord;
  status: GitStatus | null;
  graph: ProjectGitGraph | null;
  loading: boolean;
}) {
  const { graphBranch, setGraphBranch, graphLimit, loadMoreGraph, applyStatus, onError, refresh, prs, graphFocus } =
    useGitModule();
  const [commitQuery, setCommitQuery] = useState("");
  const [style, setStyle] = useState<GitGraphStyle>(() => readGitGraphStyle());
  const [laneMode, setLaneMode] = useState<GitGraphLaneMode>(() => readGitGraphLaneMode());
  const [simplify, setSimplify] = useState(false);
  const [pinnedBranches, setPinnedBranches] = useState<string[]>(() => readPinnedBranches(project.id));
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [workingDiff, setWorkingDiff] = useState<ProjectGitDiff | null>(null);
  const [workingDiffOpen, setWorkingDiffOpen] = useState(false);
  const [focusedBranch, setFocusedBranch] = useState<string | null>(null);
  const [hoverBranch, setHoverBranch] = useState<string | null>(null);
  const [hoverMergeStartHash, setHoverMergeStartHash] = useState<string | null>(null);
  const [worktreesExpanded, setWorktreesExpanded] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const handledFocusNonce = useRef<number | null>(null);

  useEffect(() => {
    setPinnedBranches(readPinnedBranches(project.id));
    setSelectedHash(null);
    setWorkingDiff(null);
    setWorkingDiffOpen(false);
    setCommitQuery("");
    setFocusedBranch(null);
    setHoverBranch(null);
    setHoverMergeStartHash(null);
    setWorktreesExpanded(false);
  }, [project.id]);

  const baseCommits = useMemo(
    () => (graph && simplify ? simplifyGitGraphRows(graph.commits) : (graph?.commits ?? [])),
    [graph, simplify],
  );
  const rows = useMemo(
    () =>
      assignGitGraphLanes(baseCommits, pinnedBranches, {
        mode: laneMode,
        currentBranch: graph?.currentBranch ?? null,
        baseBranch: graph?.baseBranch ?? null,
      }),
    [baseCommits, pinnedBranches, laneMode, graph?.currentBranch, graph?.baseBranch],
  );
  const laneLabels = useMemo(() => laneBranchLabels(rows), [rows]);
  const visibleRows = useMemo(() => {
    if (commitQuery.trim().length === 0) return rows;
    const matched = filterCommits(baseCommits, commitQuery);
    const byHash = new Map(rows.map((r) => [r.commit.hash, r] as const));
    return matched.map((c) => byHash.get(c.hash)).filter((r): r is GitGraphRow => r !== undefined);
  }, [rows, baseCommits, commitQuery]);

  const matchCount = commitQuery.trim().length === 0 ? null : visibleRows.length;

  const worktreeBranchSet = useMemo(() => {
    const set = new Set<string>();
    for (const wt of graph?.worktrees ?? []) {
      if (wt.branch) set.add(wt.branch);
    }
    return set;
  }, [graph?.worktrees]);
  const pinnedSet = useMemo(() => new Set(pinnedBranches), [pinnedBranches]);

  const baseBranch = graph?.baseBranch ?? null;
  const prList = useMemo(() => prs?.prs ?? [], [prs?.prs]);
  const laneColorByBranch = useMemo(() => branchLaneColors(rows), [rows]);
  const comparisonByBranch = useMemo(() => {
    const map = new Map<string, { ahead: number; behind: number; baseBranch: string }>();
    for (const comparison of graph?.branchComparisons ?? []) map.set(comparison.branch, comparison);
    return map;
  }, [graph?.branchComparisons]);
  const worktreeOverlay = useMemo(
    () => buildWorktreeOverlay(graph?.worktrees ?? [], graph?.branches ?? [], laneColorByBranch),
    [graph?.worktrees, graph?.branches, laneColorByBranch],
  );
  const legendBranches = useMemo(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      for (const ref of row.commit.refs) {
        if ((ref.kind === "branch" || ref.kind === "remote") && !seen.has(ref.name)) {
          seen.add(ref.name);
          names.push(ref.name);
        }
      }
    }
    // Local branches that never got a lane (not in the loaded window) still
    // get a legend chip so their ahead/behind + PR state stay visible.
    for (const branch of graph?.branches ?? []) {
      if (!seen.has(branch)) {
        seen.add(branch);
        names.push(branch);
      }
    }
    return orderBranchLegendBranches(names, {
      currentBranch: graph?.currentBranch ?? null,
      baseBranch,
      pinnedBranches,
      worktreeBranches: [...worktreeBranchSet],
    });
  }, [rows, graph?.branches, graph?.currentBranch, baseBranch, pinnedBranches, worktreeBranchSet]);

  const lineage = useMemo(() => {
    if (!graph) return null;
    if (hoverBranch) return traceBranchLineage(graph.commits, hoverBranch, { baseBranch });
    if (hoverMergeStartHash) return traceCommitLineage(graph.commits, hoverMergeStartHash, { baseBranch });
    if (focusedBranch) return traceBranchLineage(graph.commits, focusedBranch, { baseBranch });
    return null;
  }, [graph, hoverBranch, hoverMergeStartHash, focusedBranch, baseBranch]);
  const focusActive = lineage !== null && lineage.commitHashes.size > 0;

  const branchItems = useMemo(() => {
    const items = [{ value: "", label: "All branches" }];
    for (const branch of graph?.branches ?? []) items.push({ value: branch, label: branch });
    return items;
  }, [graph?.branches]);

  // maxLanes is the final global span on every row (Addendum §4), so this
  // global width sizes the sticky header and the scroll min-width. Individual
  // LaneCells hug per-row `activeWidthLanes` in compact (Brackets) mode (§5);
  // the flex-1 Description absorbs the slack so Date/Author/Commit stay
  // flush-right at the same positions on every row.
  const graphColWidth = LANE_PAD + Math.max(1, rows[0]?.maxLanes ?? 1) * LANE_WIDTH;
  // Bounded horizontal scroll: text columns keep their widths
  // (Description ≥180, Date 92, Author 150, Commit 84) and scroll instead
  // of crushing when a dense repo needs 30+ separate lanes.
  const graphMinWidth = graphColWidth + 180 + 92 + 150 + 84;
  const headRow = rows[0] ?? null;
  const uncommittedWidth = headRow
    ? laneMode === "compact"
      ? LANE_PAD + Math.max(1, headRow.activeWidthLanes ?? headRow.maxLanes) * LANE_WIDTH
      : graphColWidth
    : graphColWidth;

  const togglePin = (branch: string) => {
    setPinnedBranches((cur) => {
      const next = cur.includes(branch) ? cur.filter((b) => b !== branch) : [...cur, branch];
      writePinnedBranches(project.id, next);
      return next;
    });
  };

  const checkout = (branch: string) => {
    void (async () => {
      try {
        const next = await api.checkoutProjectBranch(project.id, branch);
        applyStatus(project.id, next);
        await refresh();
      } catch (e) {
        onError?.(errText(e));
      }
    })();
  };

  const changeStyle = (next: GitGraphStyle) => {
    setStyle(next);
    writeGitGraphStyle(next);
  };

  const changeLaneMode = (next: GitGraphLaneMode) => {
    setLaneMode(next);
    writeGitGraphLaneMode(next);
  };

  const selectAndScroll = (hash: string) => {
    setSelectedHash(hash);
    setWorkingDiffOpen(false);
    requestAnimationFrame(() => {
      rowRefs.current.get(hash)?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  };

  /** Resolve a (possibly short) hash against the loaded commits. */
  const resolveCommitHash = (hash: string): string | null => {
    const target = hash.toLowerCase();
    return graph?.commits.find((c) => c.hash.toLowerCase() === target || c.hash.toLowerCase().startsWith(target))?.hash ?? null;
  };

  /** Worktree chip click: focus its branch lineage and scroll to its HEAD. */
  const focusWorktreeEntry = (entry: WorktreeOverlayEntry) => {
    if (entry.branch) setFocusedBranch(entry.branch);
    setSimplify(false);
    setCommitQuery("");
    const target = (entry.head ? resolveCommitHash(entry.head) : null) ??
      (entry.branch
        ? graph?.commits.find((c) => c.refs.some((r) => r.kind === "branch" && r.name === entry.branch))?.hash ?? null
        : null);
    if (target) selectAndScroll(target);
  };

  // Cross-panel focus (PRs tab / Worktrees tab → Graph): set lineage focus
  // and scroll to the requested commit once its row exists.
  useEffect(() => {
    if (!graphFocus || handledFocusNonce.current === graphFocus.nonce) return;
    if (graphFocus.branch) setFocusedBranch(graphFocus.branch);
    if (graphFocus.hash) {
      const target = resolveCommitHash(graphFocus.hash);
      if (!target) return; // graph still loading / commit outside the window
      setSimplify(false);
      handledFocusNonce.current = graphFocus.nonce;
      selectAndScroll(target);
    } else {
      handledFocusNonce.current = graphFocus.nonce;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphFocus, graph]);

  const openWorkingDiff = () => {
    setSelectedHash(null);
    setWorkingDiffOpen(true);
    if (workingDiff) return;
    void (async () => {
      try {
        setWorkingDiff(await api.projectGitDiff(project.id));
      } catch (e) {
        onError?.(errText(e));
      }
    })();
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el || !graph?.truncated || loading || graphLimit >= 500) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 160) loadMoreGraph();
  };

  if (loading && !graph) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <p className="text-xs text-[var(--muted-foreground)]">Reading history…</p>
      </div>
    );
  }

  if (!graph || !graph.isGitRepo) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
        <GitCommitHorizontal className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm text-[var(--muted-foreground)]">No git history available for {project.name}.</p>
      </div>
    );
  }

  const dirty = status?.dirty === true;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-2">
        <Select
          value={graphBranch}
          items={toSelectItems(branchItems)}
          onValueChange={(next) => {
            if (typeof next === "string") setGraphBranch(next);
          }}
        >
          <SelectTrigger aria-label="Filter graph by branch" className="h-7 w-44 text-xs">
            <SelectValue placeholder="All branches" />
          </SelectTrigger>
          <SelectContent>
            {branchItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          value={commitQuery}
          onChange={(e) => setCommitQuery(e.target.value)}
          placeholder="Search commits (hash, subject, author, ref)…"
          aria-label="Search commits"
          className="h-7 w-52 text-xs"
        />
        {matchCount !== null ? (
          <span className="font-mono text-[11px] text-[var(--subtle-foreground)]">
            {matchCount} match{matchCount === 1 ? "" : "es"}
          </span>
        ) : null}
        <span className="inline-flex overflow-hidden rounded-md border border-[var(--border-hairline)]" role="group" aria-label="Graph rail style">
          {(["rounded", "angular"] as const).map((s) => (
            <Button
              key={s}
              variant={style === s ? "secondary" : "ghost"}
              size="xs"
              className={cn("rounded-none border-0 capitalize", style === s && "bg-[var(--surface-selected)]")}
              aria-pressed={style === s}
              onClick={() => changeStyle(s)}
            >
              <span>{s}</span>
            </Button>
          ))}
        </span>
        <span
          className="inline-flex overflow-hidden rounded-md border border-[var(--border-hairline)]"
          role="group"
          aria-label="Graph lane layout"
          title="Brackets: tight stacking with a fresh color per branch. Separate: every branch gets its own lane."
        >
          {(
            [
              ["compact", "Brackets"],
              ["separate", "Separate"],
            ] as const
          ).map(([m, label]) => (
            <Button
              key={m}
              variant={laneMode === m ? "secondary" : "ghost"}
              size="xs"
              className={cn("rounded-none border-0", laneMode === m && "bg-[var(--surface-selected)]")}
              aria-pressed={laneMode === m}
              onClick={() => changeLaneMode(m)}
            >
              <span>{label}</span>
            </Button>
          ))}
        </span>
        <Button
          variant={simplify ? "secondary" : "ghost"}
          size="xs"
          className={cn(simplify && "bg-[var(--surface-selected)]")}
          aria-pressed={simplify}
          onClick={() => setSimplify((v) => !v)}
        >
          <span>Simplify</span>
        </Button>
        <span className="ml-auto font-mono text-[11px] text-[var(--subtle-foreground)]">
          {simplify
            ? `Simplified: ${baseCommits.length} of ${graph.commits.length} commits`
            : visibleRows.length === graph.commits.length
              ? `${graph.commits.length} commit${graph.commits.length === 1 ? "" : "s"}`
              : `${visibleRows.length} of ${graph.commits.length} commits`}
          {graph.truncated && graphLimit < 500 ? " · scroll for older" : ""}
        </span>
      </div>

      <div className="shrink-0 border-b border-[var(--border-hairline)] px-3 py-1.5" aria-label="Branch and worktree color legend">
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-[10px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
            Branches{baseBranch ? ` vs ${baseBranch}` : ""}
          </span>
          {legendBranches.map((name) => {
            const comparison = comparisonByBranch.get(name);
            const pr = pullRequestForBranch(prList, name);
            const focused = focusedBranch === name;
            const branchWorktree = worktreeBranchSet.has(name);
            return (
              <button
                key={name}
                type="button"
                aria-pressed={focused}
                title={`${name}${comparison ? ` — ${formatAheadBehind(comparison.ahead, comparison.behind)} vs ${comparison.baseBranch}` : ""}${pr ? ` · PR #${pr.number} (${pr.state})` : ""}${branchWorktree ? " · checked out in a worktree" : ""}. Click to ${focused ? "clear" : "focus"} lineage.`}
                onClick={() => setFocusedBranch((cur) => (cur === name ? null : name))}
                onMouseEnter={() => setHoverBranch(name)}
                onMouseLeave={() => setHoverBranch(null)}
                onFocus={() => setHoverBranch(name)}
                onBlur={() => setHoverBranch(null)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-full border px-1.5 py-px text-[11px] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  focused
                    ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                    : "border-[var(--border-hairline)] bg-[var(--background)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                )}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      laneColorByBranch.get(name) ?? laneColorVar(Math.max(0, (graph?.branches ?? []).indexOf(name))),
                  }}
                  aria-hidden
                />
                <span className="max-w-[150px] truncate font-mono">{name}</span>
                {name === graph.currentBranch ? (
                  <span className="shrink-0 text-[9px] font-bold text-[var(--primary)]">HEAD</span>
                ) : null}
                {pinnedSet.has(name) ? <Pin className="h-2.5 w-2.5 shrink-0" aria-hidden /> : null}
                {comparison ? <AheadBehindBadge ahead={comparison.ahead} behind={comparison.behind} baseBranch={comparison.baseBranch} /> : null}
                {branchWorktree ? <FolderGit2 className="h-2.5 w-2.5 shrink-0" aria-hidden /> : null}
                {pr ? (
                  <span
                    className={cn(
                      "shrink-0 rounded px-1 py-px font-mono text-[9px] font-semibold",
                      pr.state === "OPEN"
                        ? "bg-[color-mix(in_oklch,var(--success)_16%,transparent)] text-[var(--success)]"
                        : pr.state === "MERGED"
                          ? "bg-[var(--surface-selected)] text-[var(--file-accent)]"
                          : "bg-[var(--muted)] text-[var(--muted-foreground)]",
                    )}
                  >
                    #{pr.number}
                  </span>
                ) : null}
              </button>
            );
          })}
          {focusedBranch ? (
            <button
              type="button"
              onClick={() => setFocusedBranch(null)}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded-full px-1.5 py-px text-[10px] text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <X className="h-3 w-3" aria-hidden /> clear focus
            </button>
          ) : null}
          <span className="ml-auto hidden items-center gap-2 text-[10px] text-[var(--subtle-foreground)] xl:inline-flex" aria-hidden>
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--chart-primary)]" /> commit
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-flex h-2.5 w-2.5 items-center justify-center rounded-full border border-[var(--chart-primary)]">
                <span className="h-1.5 w-1.5 rounded-full border border-[var(--chart-primary)] bg-[var(--background)]" />
              </span>{" "}
              merge
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full border-2 border-[var(--chart-primary)] bg-[var(--background)]" /> HEAD
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full border-2 border-dashed border-[var(--chart-primary)] bg-[var(--background)]" /> uncommitted
            </span>
            <span>wt: worktree</span>
            <span>PR #n merged</span>
          </span>
        </div>
        {worktreeOverlay.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            <span className="mr-1 text-[10px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">Worktrees</span>
            {(worktreesExpanded || worktreeOverlay.length <= 4 ? worktreeOverlay : worktreeOverlay.slice(0, 4)).map((entry) => (
              <button
                key={entry.worktree.path}
                type="button"
                title={`${entry.worktree.path} — click to focus in graph`}
                onClick={() => focusWorktreeEntry(entry)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--background)] px-1.5 py-px text-[10px] text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: entry.colorVar }} aria-hidden />
                <span className={cn("shrink-0 rounded px-1 font-semibold", entry.isMain ? "bg-[var(--surface-selected)] text-[var(--file-accent)]" : "bg-[var(--muted)] text-[var(--muted-foreground)]")}>
                  {entry.kind}
                </span>
                <span className="max-w-[140px] truncate font-mono">{entry.branch ?? entry.shortHead ?? "bare"}</span>
                <span className="max-w-[120px] truncate font-mono text-[var(--subtle-foreground)]">{worktreeBasename(entry.worktree.path)}</span>
                {entry.locked ? <span className="text-[var(--warning-text)]">locked</span> : null}
                {entry.prunable ? <span className="text-[var(--warning-text)]">prunable</span> : null}
              </button>
            ))}
            {worktreeOverlay.length > 4 ? (
              <button
                type="button"
                onClick={() => setWorktreesExpanded((v) => !v)}
                className="cursor-pointer rounded-full px-1.5 py-px text-[10px] text-[var(--muted-foreground)] transition outline-none hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              >
                {worktreesExpanded ? "show less" : `+${worktreeOverlay.length - 4} more`}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-auto">
        <div style={{ minWidth: graphMinWidth }}>
        <div
          className="sticky top-0 z-10 flex items-center border-b border-[var(--border-hairline)] bg-[var(--background)] text-[10px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase"
          aria-hidden
        >
          <span className="shrink-0 px-2" style={{ width: graphColWidth }}>
            Graph
          </span>
          <span className="min-w-[180px] flex-1 px-2">Description</span>
          <span className="w-[92px] shrink-0 px-2 text-right">Date</span>
          <span className="w-[150px] shrink-0 px-2">Author</span>
          <span className="w-[84px] shrink-0 px-2 text-right">Commit</span>
        </div>

        {dirty ? (
          <button
            type="button"
            onClick={openWorkingDiff}
            className={cn(
              "flex h-7 w-full cursor-pointer items-stretch border-b border-[var(--border-hairline)] text-left transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
              workingDiffOpen ? "bg-[var(--surface-selected)]" : "hover:bg-[var(--state-hover)]",
            )}
          >
            <UncommittedCell lane={headRow?.lane ?? 0} colorVar={headRow?.colorVar ?? "var(--chart-primary)"} width={uncommittedWidth} />
            <span className="flex min-w-0 flex-1 items-center gap-2 px-2 text-[12px] text-[var(--muted-foreground)] italic">
              Uncommitted changes ({status?.changedCount ?? 0})
            </span>
            <span className="w-[92px] shrink-0" />
            <span className="w-[150px] shrink-0" />
            <span className="w-[84px] shrink-0" />
          </button>
        ) : null}

        {visibleRows.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-[var(--muted-foreground)]">No commits match.</p>
        ) : (
          <ul>
            {visibleRows.map((row, index) => {
              const selected = row.commit.hash === selectedHash;
              const isHead = row.commit.hash === graph.commits[0]?.hash;
              const isMerge = row.commit.parents.length > 1;
              const inLineage = focusActive && (lineage?.commitHashes.has(row.commit.hash) ?? false);
              const mergedPr = pullRequestForMergeCommit(prList, row.commit.hash);
              const flowLabel = isMerge ? mergeFlowLabel(row.commit, graph.commits) : null;
              const rowWorktrees = worktreeOverlay.filter(
                (entry) =>
                  (entry.head !== null && entry.head.toLowerCase() === row.commit.hash.toLowerCase()) ||
                  (entry.branch !== null && row.commit.refs.some((r) => r.kind === "branch" && r.name === entry.branch)),
              );
              return (
                <li
                  key={row.commit.hash}
                  ref={(el) => {
                    if (el) rowRefs.current.set(row.commit.hash, el);
                    else rowRefs.current.delete(row.commit.hash);
                  }}
                  onClick={() => {
                    setWorkingDiffOpen(false);
                    setSelectedHash(row.commit.hash);
                  }}
                  onMouseEnter={() => {
                    if (isMerge) setHoverMergeStartHash(row.commit.parents[1] ?? null);
                  }}
                  onMouseLeave={() => setHoverMergeStartHash(null)}
                  style={focusActive && !inLineage ? { opacity: 0.25 } : undefined}
                  className={cn(
                    "flex h-7 cursor-pointer items-stretch border-b border-[var(--border-hairline)] last:border-b-0",
                    selected
                      ? "bg-[var(--surface-selected)]"
                      : index % 2 === 1
                        ? "bg-[var(--surface-recessed)] hover:bg-[var(--state-hover)]"
                        : "hover:bg-[var(--state-hover)]",
                  )}
                  title={flowLabel ? `${flowLabel} — ${row.commit.subject}` : row.commit.subject}
                >
                  <LaneCell
                    row={row}
                    style={style}
                    laneMode={laneMode}
                    isHead={isHead}
                    isMerge={isMerge}
                    focused={inLineage}
                    dimmed={focusActive && !inLineage}
                    lineage={focusActive ? lineage : null}
                    laneLabels={laneLabels}
                  />
                  <span className="flex min-w-0 flex-1 items-center gap-2 px-2">
                    <RefBadges
                      refs={row.commit.refs}
                      laneColor={row.colorVar}
                      pinnedBranches={pinnedSet}
                      currentBranch={graph.currentBranch}
                      onCheckout={checkout}
                      onTogglePin={togglePin}
                      onFilter={(branch) => setGraphBranch(branch)}
                      onHoverBranch={setHoverBranch}
                    />
                    {isMerge ? (
                      <Badge variant="muted" className="shrink-0 rounded-full px-1.5 py-px text-[10px]" title={flowLabel ?? undefined}>
                        Merge
                      </Badge>
                    ) : null}
                    {mergedPr && mergedPr.state === "MERGED" ? (
                      <button
                        type="button"
                        title={mergedPr.url ? `Open PR #${mergedPr.number}: ${mergedPr.title}` : `PR #${mergedPr.number} merged`}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (mergedPr.url) void openExternalUrl(mergedPr.url);
                        }}
                        className="inline-flex shrink-0 cursor-pointer items-center rounded-full bg-[color-mix(in_oklch,var(--success)_16%,transparent)] px-1.5 py-px text-[10px] font-semibold text-[var(--success)] transition outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                      >
                        PR #{mergedPr.number} merged
                      </button>
                    ) : null}
                    {rowWorktrees.map((entry) => (
                      <WorktreePill key={entry.worktree.path} entry={entry} />
                    ))}
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-[12px] text-[var(--foreground)]",
                        isHead && "font-semibold",
                      )}
                    >
                      {row.commit.subject}
                    </span>
                  </span>
                  <span className="flex w-[92px] shrink-0 items-center justify-end px-2 text-[11px] text-[var(--muted-foreground)]" title={row.commit.authorDate}>
                    {formatRelativeTime(row.commit.authorDate)}
                  </span>
                  <span className="flex w-[150px] shrink-0 items-center gap-1.5 px-2" title={row.commit.author}>
                    <span
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--muted)] text-[8px] font-semibold text-[var(--muted-foreground)]"
                      aria-hidden
                    >
                      {authorInitials(row.commit.author)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--muted-foreground)]">{row.commit.author}</span>
                  </span>
                  <span className="flex w-[84px] shrink-0 items-center justify-end px-2">
                    <button
                      type="button"
                      title={`Copy ${row.commit.hash}`}
                      aria-label={`Copy full hash ${row.commit.hash}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void copyToClipboard(row.commit.hash);
                      }}
                      className="cursor-pointer font-mono text-[11px] text-[var(--muted-foreground)] transition outline-none hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                    >
                      {row.commit.shortHash}
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {loading ? (
          <div className="flex items-center justify-center gap-1.5 py-2 text-[11px] text-[var(--muted-foreground)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            Loading older commits…
          </div>
        ) : null}
        </div>
      </div>

      {selectedHash && !workingDiffOpen ? (
        <GitCommitDetailPane
          projectId={project.id}
          hash={selectedHash}
          commits={graph.commits}
          prs={prList}
          onClose={() => setSelectedHash(null)}
          onSelectCommit={selectAndScroll}
        />
      ) : null}

      {workingDiffOpen ? (
        <section aria-label="Working tree changes" className="flex max-h-[42%] shrink-0 flex-col border-t border-[var(--border-hairline)] bg-[var(--background)]">
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--foreground)]">
              Working tree{workingDiff ? ` — ${workingDiff.files.length} changed file${workingDiff.files.length === 1 ? "" : "s"}` : "…"}
            </span>
            <button
              type="button"
              onClick={() => setWorkingDiffOpen(false)}
              aria-label="Close working tree changes"
              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-1.5">
            {!workingDiff ? (
              <p className="text-[11px] text-[var(--muted-foreground)]">Reading working tree…</p>
            ) : workingDiff.files.length === 0 ? (
              <p className="text-[11px] text-[var(--muted-foreground)]">Working tree is clean.</p>
            ) : (
              <ul>
                {workingDiff.files.map((file) => (
                  <li key={file.path} className="flex items-center gap-1.5 py-0.5" title={file.path}>
                    <Badge
                      variant={file.status === "added" || file.status === "untracked" ? "success" : file.status === "deleted" ? "destructive" : "muted"}
                      className="px-1 py-0 text-[9px]"
                    >
                      {file.status}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--foreground)]">{file.path}</span>
                    <span className="shrink-0 font-mono text-[10px] whitespace-nowrap">
                      <span className="text-[var(--success)]">+{file.additions}</span>{" "}
                      <span className="text-[var(--destructive)]">-{file.deletions}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {workingDiff?.truncated ? (
              <p className="pt-1 text-[11px] text-[var(--warning-text)]">Patch preview truncated — counts remain honest.</p>
            ) : null}
          </div>
        </section>
      ) : null}

      {status?.detached ? (
        <p className="shrink-0 border-t border-[var(--border-hairline)] px-3 py-1.5 text-[11px] text-[var(--warning-text)]">
          HEAD is detached — checkout a branch to continue here.
        </p>
      ) : null}
    </div>
  );
}
