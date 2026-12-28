import { useEffect, useMemo, useRef, useState } from "react";
import { FolderGit2, GitCommitHorizontal, Loader2, Pin, Tag, X } from "lucide-react";
import type { GitRef, GitStatus, ProjectGitDiff, ProjectGitGraph, ProjectRecord } from "@noodlecup/domain";
import { api, ApiError } from "../../../api.js";
import { copyToClipboard } from "../../../lib/clipboard.js";
import {
  assignGitGraphLanes,
  authorInitials,
  filterCommits,
  formatRelativeTime,
  readGitGraphStyle,
  readPinnedBranches,
  simplifyGitGraphRows,
  writeGitGraphStyle,
  writePinnedBranches,
  type GitGraphRow,
  type GitGraphStyle,
} from "../../../lib/gitGraph.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { Input } from "../../ui/input.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../ui/menu.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";
import { GitCommitDetailPane } from "./GitCommitDetailPane.js";
import { useGitModule } from "./GitModuleContext.js";

const LANE_WIDTH = 18;
const LANE_PAD = 10;
const ROW_HEIGHT = 28;
const DOT_RADIUS = 4;

const errText = (e: unknown): string => {
  if (e instanceof ApiError) {
    const fromJson = e.json?.error;
    return (typeof fromJson === "string" && fromJson) || e.bodyText || `Request failed (${e.status})`;
  }
  return e instanceof Error ? e.message : String(e);
};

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

/** One commit row's lane cell: rails, curves, and the dot, drawn as SVG. */
function LaneCell({ row, style, isHead, isMerge }: { row: GitGraphRow; style: GitGraphStyle; isHead: boolean; isMerge: boolean }) {
  const height = ROW_HEIGHT;
  const width = LANE_PAD + row.maxLanes * LANE_WIDTH;
  const x = (l: number) => LANE_PAD + l * LANE_WIDTH;
  const midY = height / 2;
  const hollow = isHead || isMerge;
  return (
    <svg aria-hidden className="shrink-0 self-stretch" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      {row.segments.map((segment, i) => {
        if (segment.kind === "pass" || segment.kind === "in") {
          return (
            <line
              key={i}
              x1={x(segment.lane)}
              y1={0}
              x2={x(segment.lane)}
              y2={segment.kind === "pass" ? height : midY}
              stroke={segment.colorVar}
              strokeWidth={1.5}
            />
          );
        }
        const x1 = x(segment.fromLane);
        const x2 = x(segment.lane);
        const d =
          style === "angular"
            ? angularPath(x1, x2, midY, height)
            : `M ${x1} ${midY} C ${x1} ${midY + height / 4}, ${x2} ${midY + height / 4}, ${x2} ${height}`;
        return <path key={i} d={d} fill="none" stroke={segment.colorVar} strokeWidth={1.5} />;
      })}
      {hollow ? (
        <>
          <circle cx={x(row.lane)} cy={midY} r={DOT_RADIUS} fill="var(--background)" stroke={row.colorVar} strokeWidth={2} />
          <circle cx={x(row.lane)} cy={midY} r={1.4} fill={row.colorVar} />
        </>
      ) : (
        <circle cx={x(row.lane)} cy={midY} r={DOT_RADIUS} fill={row.colorVar} />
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
      <line x1={x} y1={0} x2={x} y2={height} stroke={colorVar} strokeWidth={1.5} strokeDasharray="3 3" />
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
}: {
  branch: string;
  laneColor: string;
  pinned: boolean;
  isCurrent: boolean;
  onCheckout: (branch: string) => void;
  onTogglePin: (branch: string) => void;
  onFilter: (branch: string) => void;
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
  worktreeBranchSet,
  worktreePathByBranch,
  currentBranch,
  onCheckout,
  onTogglePin,
  onFilter,
}: {
  refs: GitRef[];
  laneColor: string;
  pinnedBranches: ReadonlySet<string>;
  worktreeBranchSet: ReadonlySet<string>;
  worktreePathByBranch: ReadonlyMap<string, string>;
  currentBranch: string | null;
  onCheckout: (branch: string) => void;
  onTogglePin: (branch: string) => void;
  onFilter: (branch: string) => void;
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
            <span key={`branch:${ref.name}`} className="inline-flex items-center gap-1">
              <BranchPill
                branch={ref.name}
                laneColor={laneColor}
                pinned={pinnedBranches.has(ref.name)}
                isCurrent={ref.name === currentBranch}
                onCheckout={onCheckout}
                onTogglePin={onTogglePin}
                onFilter={onFilter}
              />
              {worktreeBranchSet.has(ref.name) ? (
                <span
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--border-hairline)] px-1.5 py-px text-[10px] text-[var(--muted-foreground)]"
                  title={`Checked out in worktree ${worktreePathByBranch.get(ref.name) ?? ""}`}
                >
                  <FolderGit2 className="h-2.5 w-2.5" aria-hidden />
                  worktree
                </span>
              ) : null}
            </span>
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
  const { graphBranch, setGraphBranch, graphLimit, loadMoreGraph, applyStatus, onError, refresh } = useGitModule();
  const [commitQuery, setCommitQuery] = useState("");
  const [style, setStyle] = useState<GitGraphStyle>(() => readGitGraphStyle());
  const [simplify, setSimplify] = useState(false);
  const [pinnedBranches, setPinnedBranches] = useState<string[]>(() => readPinnedBranches(project.id));
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [workingDiff, setWorkingDiff] = useState<ProjectGitDiff | null>(null);
  const [workingDiffOpen, setWorkingDiffOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());

  useEffect(() => {
    setPinnedBranches(readPinnedBranches(project.id));
    setSelectedHash(null);
    setWorkingDiff(null);
    setWorkingDiffOpen(false);
    setCommitQuery("");
  }, [project.id]);

  const baseCommits = useMemo(
    () => (graph && simplify ? simplifyGitGraphRows(graph.commits) : (graph?.commits ?? [])),
    [graph, simplify],
  );
  const rows = useMemo(() => assignGitGraphLanes(baseCommits, pinnedBranches), [baseCommits, pinnedBranches]);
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
  const worktreePathByBranch = useMemo(() => {
    const map = new Map<string, string>();
    for (const wt of graph?.worktrees ?? []) {
      if (wt.branch) map.set(wt.branch, wt.path);
    }
    return map;
  }, [graph?.worktrees]);
  const pinnedSet = useMemo(() => new Set(pinnedBranches), [pinnedBranches]);

  const branchItems = useMemo(() => {
    const items = [{ value: "", label: "All branches" }];
    for (const branch of graph?.branches ?? []) items.push({ value: branch, label: branch });
    return items;
  }, [graph?.branches]);

  const graphColWidth = LANE_PAD + Math.max(1, rows[0]?.maxLanes ?? 1) * LANE_WIDTH;
  const headRow = rows[0] ?? null;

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

  const selectAndScroll = (hash: string) => {
    setSelectedHash(hash);
    setWorkingDiffOpen(false);
    requestAnimationFrame(() => {
      rowRefs.current.get(hash)?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  };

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

      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
        <div
          className="sticky top-0 z-10 flex items-center border-b border-[var(--border-hairline)] bg-[var(--background)] text-[10px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase"
          aria-hidden
        >
          <span className="shrink-0 px-2" style={{ width: graphColWidth }}>
            Graph
          </span>
          <span className="min-w-0 flex-1 px-2">Description</span>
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
            <UncommittedCell lane={headRow?.lane ?? 0} colorVar={headRow?.colorVar ?? "var(--chart-primary)"} width={graphColWidth} />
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
                  className={cn(
                    "flex h-7 cursor-pointer items-stretch border-b border-[var(--border-hairline)] last:border-b-0",
                    selected
                      ? "bg-[var(--surface-selected)]"
                      : index % 2 === 1
                        ? "bg-[var(--surface-recessed)] hover:bg-[var(--state-hover)]"
                        : "hover:bg-[var(--state-hover)]",
                  )}
                  title={row.commit.subject}
                >
                  <LaneCell row={row} style={style} isHead={isHead} isMerge={row.commit.parents.length > 1} />
                  <span className="flex min-w-0 flex-1 items-center gap-2 px-2">
                    <RefBadges
                      refs={row.commit.refs}
                      laneColor={row.colorVar}
                      pinnedBranches={pinnedSet}
                      worktreeBranchSet={worktreeBranchSet}
                      worktreePathByBranch={worktreePathByBranch}
                      currentBranch={graph.currentBranch}
                      onCheckout={checkout}
                      onTogglePin={togglePin}
                      onFilter={(branch) => setGraphBranch(branch)}
                    />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--foreground)]">{row.commit.subject}</span>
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

      {selectedHash && !workingDiffOpen ? (
        <GitCommitDetailPane
          projectId={project.id}
          hash={selectedHash}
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
