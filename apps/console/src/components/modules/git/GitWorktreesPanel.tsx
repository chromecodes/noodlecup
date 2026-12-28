import { useMemo } from "react";
import { Crosshair, FolderGit2, Lock, TriangleAlert } from "lucide-react";
import type { GitWorktreeInfo, ProjectGitGraph, ProjectGitPrs, ProjectRecord } from "@noodlecup/domain";
import {
  assignGitGraphLanes,
  branchLaneColors,
  buildWorktreeOverlay,
  groupWorktreesByBranch,
  laneColorVar,
  matchWorktreeProject,
  pullRequestForBranch,
  readGitGraphLaneMode,
  readPinnedBranches,
  type WorktreeOverlayEntry,
} from "../../../lib/gitGraph.js";
import { compactPath } from "../../../lib/projects.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { CopyButton } from "../../CopyButton.js";
import { AheadBehindBadge } from "./GitGraphPanel.js";
import { useGitModule } from "./GitModuleContext.js";

function WorktreeRow({
  entry,
  projects,
  startNewThread,
  aheadBehind,
  prNumber,
  prState,
  onFocus,
}: {
  entry: WorktreeOverlayEntry;
  projects: ProjectRecord[];
  startNewThread: (projectId?: string | null) => void;
  aheadBehind: { ahead: number; behind: number; baseBranch: string } | null;
  prNumber: number | null;
  prState: string | null;
  onFocus: (() => void) | null;
}) {
  const worktree = entry.worktree;
  const project = useMemo(() => matchWorktreeProject(worktree, projects), [worktree, projects]);
  return (
    <li className="flex items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-1.5 last:border-b-0 hover:bg-[var(--state-hover)]">
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: entry.colorVar }} aria-hidden />
      <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-[12px] text-[var(--foreground)]" title={worktree.path}>
          {compactPath(worktree.path)}
        </span>
        <span className="flex flex-wrap items-center gap-1 font-mono text-[10px] text-[var(--subtle-foreground)]">
          <span className="truncate">
            {worktree.branch ?? entry.shortHead ?? "bare"}
            {entry.shortHead && worktree.branch ? ` · ${entry.shortHead}` : ""}
            {project ? ` · ${project.name}` : ""}
          </span>
          {aheadBehind ? (
            <span className="inline-flex items-center gap-1">
              <AheadBehindBadge ahead={aheadBehind.ahead} behind={aheadBehind.behind} baseBranch={aheadBehind.baseBranch} />
              <span>vs {aheadBehind.baseBranch}</span>
            </span>
          ) : null}
        </span>
      </span>
      {worktree.isMain ? (
        <Badge variant="accent" className="shrink-0 px-1.5 py-0 text-[10px]">
          main
        </Badge>
      ) : worktree.bare ? null : (
        <Badge variant="muted" className="shrink-0 px-1.5 py-0 text-[10px]">
          linked
        </Badge>
      )}
      {prNumber ? (
        <Badge
          variant={prState === "OPEN" ? "success" : prState === "MERGED" ? "accent" : "muted"}
          className="shrink-0 px-1.5 py-0 font-mono text-[10px]"
          title={`Pull request #${prNumber} for ${worktree.branch ?? ""}`}
        >
          PR #{prNumber}
        </Badge>
      ) : null}
      {worktree.detached ? (
        <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px]">
          detached
        </Badge>
      ) : null}
      {worktree.bare ? (
        <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px]">
          bare
        </Badge>
      ) : null}
      {worktree.locked ? (
        <span
          className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-[var(--warning-text)]"
          title={worktree.lockReason ?? "locked"}
        >
          <Lock className="h-3 w-3" aria-hidden />
          locked
        </span>
      ) : null}
      {worktree.prunable ? (
        <span
          className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-[var(--warning-text)]"
          title="prunable — git worktree prune can clean this entry"
        >
          <TriangleAlert className="h-3 w-3" aria-hidden />
          prunable
        </span>
      ) : null}
      {onFocus ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          aria-label={`Focus ${worktree.branch ?? "worktree"} in graph`}
          title="Focus in graph"
          onClick={onFocus}
        >
          <Crosshair className="h-3.5 w-3.5" aria-hidden />
        </Button>
      ) : null}
      <CopyButton text={worktree.path} label="Copy worktree path" className="shrink-0" />
      {project ? (
        <Button variant="secondary" size="xs" className="shrink-0" onClick={() => startNewThread(project.id)}>
          <span>Start thread</span>
        </Button>
      ) : null}
    </li>
  );
}

/**
 * Worktrees panel (blueprint §4 + Addendum §3 polish): every worktree from
 * the project's fetched graph, grouped by checked-out branch, reusing the
 * exact lane color dots, honest ahead/behind vs the base branch, and PR
 * badges from the graph legend. Rows matched to registered projects get a
 * quick "Start thread" action; Focus jumps to the Graph tab lineage.
 */
export function GitWorktreesPanel({
  projects,
  worktrees,
  loading,
  startNewThread,
  graph,
  prs,
  onFocusWorktree,
}: {
  projects: ProjectRecord[];
  worktrees: GitWorktreeInfo[];
  loading: boolean;
  startNewThread: (projectId?: string | null) => void;
  graph?: ProjectGitGraph | null;
  prs?: ProjectGitPrs | null;
  onFocusWorktree?: (worktree: GitWorktreeInfo) => void;
}) {
  const groups = useMemo(() => groupWorktreesByBranch(worktrees), [worktrees]);

  const overlayByPath = useMemo(() => {
    // Same lane computation as the Graph panel (persisted mode + priority
    // branches incl. the project's pins via its main worktree) so every dot
    // here matches the exact per-branch lane color in the graph.
    const mainWorktree = (graph?.worktrees ?? []).find((wt) => wt.isMain);
    const graphProject = mainWorktree ? matchWorktreeProject(mainWorktree, projects) : null;
    const pinned = graphProject ? readPinnedBranches(graphProject.id) : [];
    const laneColors = graph
      ? branchLaneColors(
          assignGitGraphLanes(graph.commits, pinned, {
            mode: readGitGraphLaneMode(),
            currentBranch: graph.currentBranch,
            baseBranch: graph.baseBranch,
          }),
        )
      : new Map<string, string>();
    const overlay = buildWorktreeOverlay(worktrees, graph?.branches ?? [], laneColors);
    return new Map(overlay.map((entry) => [entry.worktree.path, entry] as const));
  }, [graph, worktrees, projects]);

  const comparisonByBranch = useMemo(() => {
    const map = new Map<string, { ahead: number; behind: number; baseBranch: string }>();
    for (const comparison of graph?.branchComparisons ?? []) map.set(comparison.branch, comparison);
    return map;
  }, [graph?.branchComparisons]);

  // Fallback focus path when no explicit callback is supplied (provider ctx).
  const ctx = useGitModule();
  const focusEntry = (worktree: GitWorktreeInfo) => {
    if (onFocusWorktree) onFocusWorktree(worktree);
    else ctx?.requestGraphFocus({ branch: worktree.branch, hash: worktree.head });
  };

  if (loading && worktrees.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <p className="text-xs text-[var(--muted-foreground)]">Reading worktrees…</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-2">
        <span className="ml-auto font-mono text-[11px] text-[var(--subtle-foreground)]">
          {worktrees.length} worktree{worktrees.length === 1 ? "" : "s"}
          {graph?.baseBranch ? ` · vs ${graph.baseBranch}` : ""}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.size === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-[var(--muted-foreground)]">No worktrees reported.</p>
        ) : (
          [...groups.entries()].map(([branch, entries], groupIndex) => {
            const groupEntry = entries[0] ? overlayByPath.get(entries[0].path) : undefined;
            const comparison = branch ? (comparisonByBranch.get(branch) ?? null) : null;
            return (
              <section key={branch ?? "__detached__"}>
                <h3
                  className={cn(
                    "sticky top-0 z-10 flex items-center gap-1.5 bg-[var(--background)] px-3 py-1.5 font-mono text-[11px] font-medium text-[var(--muted-foreground)]",
                    "border-b border-[var(--border-hairline)]",
                  )}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor:
                        groupEntry?.colorVar ??
                        laneColorVar(
                          branch && (graph?.branches ?? []).indexOf(branch) >= 0
                            ? (graph?.branches ?? []).indexOf(branch)
                            : groupIndex,
                        ),
                    }}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate">{branch ?? "detached / bare"}</span>
                  {comparison ? (
                    <AheadBehindBadge ahead={comparison.ahead} behind={comparison.behind} baseBranch={comparison.baseBranch} />
                  ) : null}
                  <span className="shrink-0 text-[10px] text-[var(--subtle-foreground)]">
                    {entries.length} worktree{entries.length === 1 ? "" : "s"}
                  </span>
                </h3>
                <ul>
                  {entries.map((worktree) => {
                    const entry = overlayByPath.get(worktree.path);
                    const pr = pullRequestForBranch(prs?.prs, worktree.branch);
                    return entry ? (
                      <WorktreeRow
                        key={worktree.path}
                        entry={entry}
                        projects={projects}
                        startNewThread={startNewThread}
                        aheadBehind={worktree.branch ? (comparisonByBranch.get(worktree.branch) ?? null) : null}
                        prNumber={pr?.number ?? null}
                        prState={pr?.state ?? null}
                        onFocus={() => focusEntry(worktree)}
                      />
                    ) : null;
                  })}
                </ul>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
