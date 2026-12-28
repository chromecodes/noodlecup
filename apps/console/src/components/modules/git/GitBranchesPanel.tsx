import { useMemo } from "react";
import { GitBranch } from "lucide-react";
import type { GitStatus, ProjectGitGraph, ProjectRecord } from "@noodlecup/domain";
import { groupWorktreesByBranch } from "../../../lib/gitGraph.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { GitBranchSelector } from "../../GitBranchSelector.js";
import { useGitModule } from "./GitModuleContext.js";

/**
 * Branches panel (blueprint §4): every branch reported by the project's
 * fetched graph, marked for HEAD, tags, and which worktree (if any) has it
 * checked out. Checkout runs through the shared `GitBranchSelector` in the
 * header — this panel stays read-only over server data.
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
  const { applyStatus, onError, loadingStatuses } = useGitModule();

  // Branch -> worktrees checked out on it (from the same graph payload).
  const worktreeBranches = useMemo(
    () => new Set(groupWorktreesByBranch(graph?.worktrees ?? []).keys()),
    [graph?.worktrees],
  );

  const branches = graph?.branches ?? [];
  const currentBranch = graph?.currentBranch ?? null;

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
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {branches.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-[var(--muted-foreground)]">No branches reported.</p>
        ) : (
          <ul>
            {branches.map((branch) => {
              const isCurrent = branch === currentBranch;
              const checkedOutSomewhere = worktreeBranches.has(branch);
              return (
                <li
                  key={branch}
                  className="flex items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-2 last:border-b-0"
                >
                  <GitBranch
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      isCurrent ? "text-[var(--primary)]" : "text-[var(--subtle-foreground)]",
                    )}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-[var(--foreground)]" title={branch}>
                    {branch}
                  </span>
                  {isCurrent ? (
                    <Badge variant="accent" className="shrink-0 px-1.5 py-0 text-[10px]">
                      HEAD
                    </Badge>
                  ) : null}
                  {checkedOutSomewhere ? (
                    <Badge variant="muted" className="shrink-0 px-1.5 py-0 text-[10px]">
                      worktree
                    </Badge>
                  ) : null}
                </li>
              );
            })}
          </ul>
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
