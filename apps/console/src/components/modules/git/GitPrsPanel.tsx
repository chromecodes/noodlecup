import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Crosshair, ExternalLink, GitPullRequest as GitPullRequestIcon, RefreshCw } from "lucide-react";
import type { GitPullRequest, ProjectGitPrs, ProjectRecord } from "@noodlecup/domain";
import { formatRelativeTime } from "../../../lib/gitGraph.js";
import {
  branchColorsFromSwimlanes,
  buildScmSwimlanes,
  SCM_GRAPH_BRANCH_COLORS,
  swimlaneHeadHash,
} from "../../../lib/scmSwimlanes.js";
import { openExternalUrl } from "../../../lib/desktopBridge.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { useGitModule } from "./GitModuleContext.js";

type PrFilter = "all" | "OPEN" | "MERGED" | "CLOSED";

const FILTERS: Array<{ id: PrFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "OPEN", label: "Open" },
  { id: "MERGED", label: "Merged" },
  { id: "CLOSED", label: "Closed" },
];

function PrStateBadges({ pr }: { pr: GitPullRequest }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Badge
        variant={pr.state === "OPEN" ? "success" : pr.state === "MERGED" ? "accent" : "muted"}
        className="px-1.5 py-0 font-mono text-[10px]"
      >
        {pr.state}
      </Badge>
      {pr.isDraft ? (
        <Badge variant="warning" className="px-1.5 py-0 font-mono text-[10px]">
          DRAFT
        </Badge>
      ) : null}
    </span>
  );
}

/**
 * Pull Requests panel (Addendum §3): real PRs from `GET /api/projects/:id/git/prs`
 * (`gh pr list`) with state filter pills, `head → base` flow in lane colors,
 * Focus-in-graph, and a safe `https:` external link. When `gh` is missing,
 * unauthenticated, or the repo is not on GitHub, the server reports
 * `available: false` with an honest reason — this panel never fakes PRs.
 */
export function GitPrsPanel({
  project,
  prs,
  loading,
}: {
  project: ProjectRecord;
  prs: ProjectGitPrs | null;
  loading: boolean;
}) {
  const { graph, prsLoading, refreshPrs, requestGraphFocus } = useGitModule();
  const [filter, setFilter] = useState<PrFilter>("all");

  useEffect(() => {
    setFilter("all");
  }, [project.id]);

  const laneColors = useMemo(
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
  const laneFor = (branch: string, fallbackIndex: number): string =>
    laneColors.get(branch) ?? SCM_GRAPH_BRANCH_COLORS[Math.abs(fallbackIndex) % SCM_GRAPH_BRANCH_COLORS.length]!;

  const counts = useMemo(() => {
    const list = prs?.prs ?? [];
    return {
      all: list.length,
      OPEN: list.filter((pr) => pr.state === "OPEN").length,
      MERGED: list.filter((pr) => pr.state === "MERGED").length,
      CLOSED: list.filter((pr) => pr.state === "CLOSED").length,
    };
  }, [prs?.prs]);

  const visible = useMemo(
    () => (prs?.prs ?? []).filter((pr) => filter === "all" || pr.state === filter),
    [prs?.prs, filter],
  );

  const focusInGraph = (pr: GitPullRequest) => {
    requestGraphFocus({
      branch: pr.headRefName || null,
      hash: pr.mergeCommitOid ?? pr.headRefName ?? null,
    });
  };

  const busy = loading || prsLoading;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border-hairline)] px-3 py-2">
        <span className="inline-flex overflow-hidden rounded-md border border-[var(--border-hairline)]" role="group" aria-label="Filter pull requests by state">
          {FILTERS.map((f) => (
            <Button
              key={f.id}
              variant={filter === f.id ? "secondary" : "ghost"}
              size="xs"
              className={cn("rounded-none border-0", filter === f.id && "bg-[var(--surface-selected)]")}
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              <span>
                {f.label} <span className="font-mono text-[10px] text-[var(--subtle-foreground)]">({counts[f.id]})</span>
              </span>
            </Button>
          ))}
        </span>
        <span className="ml-auto flex items-center gap-2">
          {prs?.available ? (
            <span className="font-mono text-[11px] text-[var(--subtle-foreground)]">
              {counts.all} PR{counts.all === 1 ? "" : "s"}
              {prs.defaultBranch ? ` · base ${prs.defaultBranch}` : ""}
            </span>
          ) : null}
          <Button variant="ghost" size="icon-sm" onClick={() => void refreshPrs(true)} aria-label="Refresh pull requests" title="Refresh (bypass cache)">
            <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} aria-hidden />
          </Button>
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {prs === null ? (
          <p className="px-4 py-6 text-center text-xs text-[var(--muted-foreground)]">Reading pull requests…</p>
        ) : !prs.available ? (
          <div className="flex flex-col items-center justify-center gap-1.5 px-6 py-10 text-center">
            <GitPullRequestIcon className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
            <p className="text-sm text-[var(--foreground)]">Pull requests unavailable for {project.name}.</p>
            <p className="max-w-sm text-xs text-[var(--muted-foreground)]">{prs.reason ?? "gh could not list pull requests."}</p>
            <p className="max-w-sm text-[11px] text-[var(--subtle-foreground)]">
              Install the GitHub CLI, run <span className="font-mono">gh auth login</span>, and make sure this repo has a GitHub remote — then refresh.
            </p>
            <Button variant="secondary" size="xs" className="mt-1" onClick={() => void refreshPrs(true)}>
              <span>Retry</span>
            </Button>
          </div>
        ) : visible.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-[var(--muted-foreground)]">
            No {filter === "all" ? "" : `${filter.toLowerCase()} `}pull requests{hints(filter)}.
          </p>
        ) : (
          <ul>
            {visible.map((pr, index) => (
              <li
                key={pr.number}
                className="flex items-start gap-2 border-b border-[var(--border-hairline)] px-3 py-2 last:border-b-0 hover:bg-[var(--state-hover)]"
              >
                <GitPullRequestIcon
                  className={cn(
                    "mt-0.5 h-4 w-4 shrink-0",
                    pr.state === "MERGED"
                      ? "text-[var(--file-accent)]"
                      : pr.state === "OPEN"
                        ? "text-[var(--success)]"
                        : "text-[var(--subtle-foreground)]",
                  )}
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--foreground)]" title={pr.title}>
                      {pr.title || `PR #${pr.number}`}
                    </span>
                    <PrStateBadges pr={pr} />
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--muted-foreground)]">
                    <span className="font-mono text-[var(--subtle-foreground)]">#{pr.number}</span>
                    <span className="inline-flex items-center gap-1" title={`Head branch ${pr.headRefName}`}>
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: laneFor(pr.headRefName, index) }} aria-hidden />
                      <span className="max-w-[160px] truncate font-mono">{pr.headRefName || "—"}</span>
                    </span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
                    <span className="inline-flex items-center gap-1" title={`Base branch ${pr.baseRefName}`}>
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: laneFor(pr.baseRefName, index + 2) }} aria-hidden />
                      <span className="max-w-[160px] truncate font-mono">{pr.baseRefName || "—"}</span>
                    </span>
                    {pr.author ? <span title={`Author ${pr.author}`}>by {pr.author}</span> : null}
                    {pr.updatedAt ? <span title={pr.updatedAt}>· {formatRelativeTime(pr.updatedAt)}</span> : null}
                    {pr.mergeCommitOid ? (
                      <span className="font-mono text-[10px] text-[var(--subtle-foreground)]" title={`Merge commit ${pr.mergeCommitOid}`}>
                        merge {pr.mergeCommitOid.slice(0, 7)}
                      </span>
                    ) : null}
                  </div>
                </div>
                <span className="flex shrink-0 items-center gap-1">
                  <Button variant="ghost" size="xs" onClick={() => focusInGraph(pr)} title="Focus in graph">
                    <Crosshair className="h-3 w-3" aria-hidden />
                    <span>Focus in graph</span>
                  </Button>
                  {pr.url ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Open PR #${pr.number} on GitHub`}
                      title={`Open PR #${pr.number} on GitHub`}
                      onClick={() => {
                        if (pr.url) void openExternalUrl(pr.url);
                      }}
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function hints(filter: PrFilter): string {
  return filter === "all" ? " in this repository" : "pull requests in this repository";
}
