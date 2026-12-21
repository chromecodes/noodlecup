import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, RefreshCw } from "lucide-react";
import type { GitStatus, ProjectRecord } from "@noodlecup/domain";
import { api } from "../../api.js";
import { compactPath } from "../../lib/projects.js";
import { cn } from "../../lib/cn.js";
import { GitBranchSelector } from "../GitBranchSelector.js";
import { Button } from "../ui/button.js";

export interface GitViewProps {
  projects: ProjectRecord[];
  /** Shell-fetched statuses used to seed local state; missing entries are fetched on mount. */
  gitStatuses?: Record<string, GitStatus>;
  startNewThread: (projectId?: string | null) => void;
  /** Also accepted under the `ModuleContext` name. */
  onNewThread?: (projectId?: string | null) => void;
  refreshAll?: () => Promise<void> | void;
  onGitStatusChange?: (projectId: string, status: GitStatus) => void;
  onError?: (message: string) => void;
}

type GitFilter = "all" | "dirty" | "worktrees";

const FILTERS: { id: GitFilter; label: string }[] = [
  { id: "all", label: "All repos" },
  { id: "dirty", label: "Dirty only" },
  { id: "worktrees", label: "Worktrees" },
];

/**
 * Git module: one card per project repo (live branch selector, dirty /
 * ahead-behind pills, worktree badge, quick new-thread action) with the
 * non-git folders quietly grouped at the bottom. Statuses seed from the
 * shell cache and refresh via `GET /api/projects/:id/git/status`.
 * Phase-2 seam (diff viewer, stage/commit, push/pull, worktree admin)
 * plugs into these same cards later.
 */
export function GitView({
  projects,
  gitStatuses: seededStatuses = {},
  startNewThread,
  onNewThread,
  refreshAll,
  onGitStatusChange,
  onError,
}: GitViewProps) {
  const newThread = onNewThread ?? startNewThread;
  const [statuses, setStatuses] = useState<Record<string, GitStatus>>(() => ({ ...seededStatuses }));
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<GitFilter>("all");

  const applyStatus = useCallback(
    (projectId: string, status: GitStatus) => {
      setStatuses((cur) => (cur[projectId] === status ? cur : { ...cur, [projectId]: status }));
      onGitStatusChange?.(projectId, status);
    },
    [onGitStatusChange],
  );

  // Refetch only when the project set changes, not on identity swaps.
  const projectIdsKey = projects.map((p) => p.id).join(",");

  const loadStatuses = useCallback(async () => {
    if (projects.length === 0) return;
    setLoading(true);
    try {
      const results = await Promise.allSettled(projects.map((p) => api.projectGitStatus(p.id)));
      results.forEach((result, index) => {
        const project = projects[index];
        if (project && result.status === "fulfilled") applyStatus(project.id, result.value);
      });
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectIdsKey, applyStatus]);

  useEffect(() => {
    void loadStatuses();
  }, [loadStatuses]);

  // Keep the local cards in sync when the shell cache learns new statuses.
  useEffect(() => {
    setStatuses((cur) => {
      let changed = false;
      const next = { ...cur };
      for (const [id, status] of Object.entries(seededStatuses)) {
        if (next[id] !== status) {
          next[id] = status;
          changed = true;
        }
      }
      return changed ? next : cur;
    });
  }, [seededStatuses]);

  const handleRefresh = () => {
    void loadStatuses();
    void refreshAll?.();
  };

  const { gitProjects, nonGitProjects } = useMemo(() => {
    const git: ProjectRecord[] = [];
    const nonGit: ProjectRecord[] = [];
    for (const project of projects) {
      const status = statuses[project.id];
      if (status?.isGitRepo) git.push(project);
      else if (status) nonGit.push(project);
      else git.push(project); // unknown yet — card shows its loading state
    }
    return { gitProjects: git, nonGitProjects: nonGit };
  }, [projects, statuses]);

  const visibleGitProjects = useMemo(() => {
    if (filter === "all") return gitProjects;
    return gitProjects.filter((project) => {
      const status = statuses[project.id];
      if (!status?.isGitRepo) return false;
      return filter === "dirty" ? status.dirty : status.isWorktree;
    });
  }, [gitProjects, filter, statuses]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--background)]">
      <div className="mx-auto w-full max-w-5xl px-5 py-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Git</h1>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1" role="group" aria-label="Filter repositories">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  aria-pressed={filter === f.id}
                  className={cn(
                    "cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    filter === f.id
                      ? "bg-[var(--state-active)] text-[var(--foreground)]"
                      : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <Button variant="secondary" size="sm" onClick={handleRefresh} disabled={loading}>
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              <span>Refresh all</span>
            </Button>
          </div>
        </div>

        {projects.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
            No projects yet. Add one from the thread sidebar.
          </div>
        ) : visibleGitProjects.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
            {filter === "dirty" ? "No dirty repositories." : filter === "worktrees" ? "No worktree checkouts." : "No repositories yet."}
          </div>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {visibleGitProjects.map((project) => {
              const status = statuses[project.id] ?? null;
              const ahead = status?.ahead ?? 0;
              const behind = status?.behind ?? 0;
              return (
                <div
                  key={project.id}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--foreground)]" title={project.rootPath}>
                      {project.name}
                    </span>
                    {status?.isGitRepo ? (
                      <span
                        className={cn(
                          "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                          status.dirty
                            ? "bg-[var(--surface-warning)] text-[var(--warning-text)]"
                            : "bg-[var(--muted)] text-[var(--muted-foreground)]",
                        )}
                      >
                        {status.dirty ? `${status.changedCount} changed file${status.changedCount === 1 ? "" : "s"}` : "Clean"}
                      </span>
                    ) : status ? (
                      <span className="shrink-0 rounded-full bg-[var(--muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
                        Not a git repo
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] text-[var(--muted-foreground)]" title={project.rootPath}>
                    {compactPath(project.rootPath)}
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <GitBranchSelector
                      projectId={project.id}
                      status={status}
                      loading={loading && status === null}
                      onStatusChange={(next) => applyStatus(project.id, next)}
                      onError={onError}
                    />
                    {status?.isGitRepo ? (
                      <span className="rounded bg-[var(--muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
                        {status.isWorktree ? `worktree: ${status.worktreeLabel ?? "linked"}` : "main checkout"}
                      </span>
                    ) : null}
                    {ahead > 0 || behind > 0 ? (
                      <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-[var(--subtle-foreground)]">
                        {ahead > 0 ? (
                          <span className="inline-flex items-center gap-0.5" title={`${ahead} ahead`}>
                            <ArrowUp className="h-3 w-3" aria-hidden />{ahead}
                          </span>
                        ) : null}
                        {behind > 0 ? (
                          <span className="inline-flex items-center gap-0.5" title={`${behind} behind`}>
                            <ArrowDown className="h-3 w-3" aria-hidden />{behind}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-3">
                    <Button variant="secondary" size="xs" onClick={() => newThread(project.id)}>
                      <span>Start thread here</span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {nonGitProjects.length > 0 ? (
          <details className="mt-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-3.5 py-2.5">
            <summary className="cursor-pointer text-xs font-medium text-[var(--muted-foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
              Non-git folders ({nonGitProjects.length})
            </summary>
            <ul className="mt-2 space-y-1">
              {nonGitProjects.map((project) => (
                <li key={project.id} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate font-medium text-[var(--foreground)]" title={project.rootPath}>
                    {project.name}
                  </span>
                  <span className="truncate font-mono text-[11px] text-[var(--subtle-foreground)]" title={project.rootPath}>
                    {compactPath(project.rootPath)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </div>
  );
}
