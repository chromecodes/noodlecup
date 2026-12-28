import { useEffect, useMemo, useState } from "react";
import { GitBranch, Pin, PinOff } from "lucide-react";
import type { GitStatus, ProjectGitGraph, ProjectRecord } from "@noodlecup/domain";
import { api, ApiError } from "../../../api.js";
import {
  groupWorktreesByBranch,
  pullRequestForBranch,
  readPinnedBranches,
  sortBranchesPinnedFirst,
  worktreeBasename,
  writePinnedBranches,
} from "../../../lib/gitGraph.js";
import {
  branchColorsFromSwimlanes,
  buildScmSwimlanes,
  SCM_GRAPH_BRANCH_COLORS,
  swimlaneHeadHash,
} from "../../../lib/scmSwimlanes.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { GitBranchSelector } from "../../GitBranchSelector.js";
import { AheadBehindBadge } from "./GitGraphPanel.js";
import { useGitModule } from "./GitModuleContext.js";

const errText = (e: unknown): string => {
  if (e instanceof ApiError) {
    const fromJson = e.json?.error;
    return (typeof fromJson === "string" && fromJson) || e.bodyText || `Request failed (${e.status})`;
  }
  return e instanceof Error ? e.message : String(e);
};

/**
 * Branches panel (Git Graph+ polish): pinned branches float first with lane
 * color dots, HEAD/worktree badges, and per-row Checkout / Filter / Pin
 * actions over the same server data as the graph.
 */
export function GitBranchesPanel({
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
  const { applyStatus, onError, loadingStatuses, setGraphBranch, setView, refresh, prs, requestGraphFocus } = useGitModule();
  const [pinnedBranches, setPinnedBranches] = useState<string[]>(() => readPinnedBranches(project.id));

  useEffect(() => {
    setPinnedBranches(readPinnedBranches(project.id));
  }, [project.id]);

  const worktreeBranches = useMemo(
    () => new Set(groupWorktreesByBranch(graph?.worktrees ?? []).keys()),
    [graph?.worktrees],
  );

  const laneColorByBranch = useMemo(
    () =>
      graph
        ? branchColorsFromSwimlanes(
            buildScmSwimlanes(graph.commits, {
              currentBranch: graph.currentBranch,
              baseBranch: graph.baseBranch,
              headHash: swimlaneHeadHash(graph.commits),
            }),
          )
        : new Map<string, string>(),
    [graph],
  );

  const comparisonByBranch = useMemo(() => {
    const map = new Map<string, { ahead: number; behind: number; baseBranch: string }>();
    for (const comparison of graph?.branchComparisons ?? []) map.set(comparison.branch, comparison);
    return map;
  }, [graph?.branchComparisons]);

  const worktreeByBranch = useMemo(() => groupWorktreesByBranch(graph?.worktrees ?? []), [graph?.worktrees]);

  const branches = graph?.branches ?? [];
  const currentBranch = graph?.currentBranch ?? null;
  const pinnedSet = useMemo(() => new Set(pinnedBranches), [pinnedBranches]);
  const sorted = useMemo(() => sortBranchesPinnedFirst(branches, pinnedBranches), [branches, pinnedBranches]);
  const pinnedList = sorted.filter((b) => pinnedSet.has(b));
  const restList = sorted.filter((b) => !pinnedSet.has(b));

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

  const filterToBranch = (branch: string) => {
    setGraphBranch(branch);
    setView("graph");
  };

  /** One-click Focus: full graph (filter cleared) with this branch's lineage lit. */
  const focusInGraph = (branch: string) => {
    setGraphBranch("");
    requestGraphFocus({ branch });
  };

  if (loading && !graph) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <p className="text-xs text-[var(--muted-foreground)]">Reading branches…</p>
      </div>
    );
  }

  if (!graph || !graph.isGitRepo) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
        <GitBranch className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm text-[var(--muted-foreground)]">No branches available for {project.name}.</p>
      </div>
    );
  }

  const renderRow = (branch: string, index: number) => {
    const isCurrent = branch === currentBranch;
    const pinned = pinnedSet.has(branch);
    const checkedOutSomewhere = worktreeBranches.has(branch);
    const comparison = comparisonByBranch.get(branch);
    const branchPr = pullRequestForBranch(prs?.prs, branch);
    const checkoutEntry = worktreeByBranch.get(branch)?.[0] ?? null;
    return (
      <li
        key={branch}
        className={cn(
          "flex items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-1.5 last:border-b-0",
          isCurrent && "bg-[var(--surface-selected)]",
        )}
      >
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          title={branch}
          style={{
            backgroundColor:
              laneColorByBranch.get(branch) ??
              SCM_GRAPH_BRANCH_COLORS[
                (branches.indexOf(branch) >= 0 ? branches.indexOf(branch) : index) % SCM_GRAPH_BRANCH_COLORS.length
              ],
          }}
          aria-hidden
        />
        <GitBranch
          className={cn("h-3.5 w-3.5 shrink-0", isCurrent ? "text-[var(--primary)]" : "text-[var(--subtle-foreground)]")}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--foreground)]" title={branch}>
          {branch}
        </span>
        {pinned ? <Pin className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-hidden /> : null}
        {isCurrent ? (
          <Badge variant="accent" className="shrink-0 px-1.5 py-0 text-[10px]">
            HEAD
          </Badge>
        ) : null}
        {checkedOutSomewhere ? (
          <Badge
            variant="muted"
            className="shrink-0 px-1.5 py-0 text-[10px]"
            title={checkoutEntry ? `Checked out in ${checkoutEntry.path}` : "Checked out in a worktree"}
          >
            {checkoutEntry ? `wt: ${worktreeBasename(checkoutEntry.path)}` : "worktree"}
          </Badge>
        ) : null}
        {comparison ? (
          <span className="inline-flex shrink-0 items-center gap-1">
            <AheadBehindBadge ahead={comparison.ahead} behind={comparison.behind} baseBranch={comparison.baseBranch} />
            <span className="font-mono text-[10px] text-[var(--subtle-foreground)]">vs {comparison.baseBranch}</span>
          </span>
        ) : null}
        {branchPr ? (
          <Badge
            variant={branchPr.state === "OPEN" ? "success" : branchPr.state === "MERGED" ? "accent" : "muted"}
            className="shrink-0 px-1.5 py-0 font-mono text-[10px]"
            title={`PR #${branchPr.number}: ${branchPr.title} (${branchPr.headRefName} → ${branchPr.baseRefName})`}
          >
            PR #{branchPr.number}
            {branchPr.isDraft ? " draft" : ""}
          </Badge>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          aria-label={pinned ? `Unpin ${branch}` : `Pin ${branch}`}
          title={pinned ? "Unpin branch" : "Pin branch"}
          onClick={() => togglePin(branch)}
        >
          {pinned ? <PinOff className="h-3.5 w-3.5" aria-hidden /> : <Pin className="h-3.5 w-3.5" aria-hidden />}
        </Button>
        <Button variant="ghost" size="xs" className="shrink-0" onClick={() => focusInGraph(branch)} title={`Focus ${branch} in graph`}>
          <span>Focus</span>
        </Button>
        <Button variant="ghost" size="xs" className="shrink-0" onClick={() => filterToBranch(branch)} title={`Filter graph to ${branch}`}>
          <span>Filter</span>
        </Button>
        <Button variant="secondary" size="xs" className="shrink-0" disabled={isCurrent} onClick={() => checkout(branch)}>
          <span>{isCurrent ? "Current" : "Checkout"}</span>
        </Button>
      </li>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-2">
        <span className="text-xs text-[var(--muted-foreground)]">Checkout:</span>
        <GitBranchSelector
          projectId={project.id}
          status={status}
          loading={loadingStatuses && status === null}
          onStatusChange={(next) => applyStatus(project.id, next)}
          onError={onError}
        />
        <span className="ml-auto font-mono text-[11px] text-[var(--subtle-foreground)]">
          {branches.length} branch{branches.length === 1 ? "" : "es"}
          {pinnedList.length > 0 ? ` · ${pinnedList.length} pinned` : ""}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {branches.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-[var(--muted-foreground)]">No branches reported.</p>
        ) : pinnedList.length > 0 ? (
          <>
            <h3 className="sticky top-0 z-10 border-b border-[var(--border-hairline)] bg-[var(--background)] px-3 py-1.5 text-[10px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
              Pinned
            </h3>
            <ul>{pinnedList.map((b, i) => renderRow(b, i))}</ul>
            <h3 className="sticky top-0 z-10 border-b border-[var(--border-hairline)] bg-[var(--background)] px-3 py-1.5 text-[10px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
              All branches
            </h3>
            <ul>{restList.map((b, i) => renderRow(b, i + pinnedList.length))}</ul>
          </>
        ) : (
          <ul>{sorted.map((b, i) => renderRow(b, i))}</ul>
        )}
      </div>
      {graph.detachedHead ? (
        <p className="shrink-0 border-t border-[var(--border-hairline)] px-3 py-1.5 text-[11px] text-[var(--warning-text)]">
          HEAD is detached — checkout a branch above to reattach.
        </p>
      ) : null}
    </div>
  );
}
