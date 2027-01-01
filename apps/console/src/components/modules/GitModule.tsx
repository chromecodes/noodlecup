import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GitBranch, RefreshCw } from "lucide-react";
import type { GitStatus, ProjectGitGraph, ProjectGitPrs, GitWorktreeInfo } from "@noodlecup/domain";
import { api } from "../../api.js";
import { compactPath } from "../../lib/projects.js";
import { filterGitProjects, partitionGitProjects } from "../../lib/gitGraph.js";
import { cn } from "../../lib/cn.js";
import { GitBranchSelector } from "../GitBranchSelector.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";
import { GitBranchesPanel } from "./git/GitBranchesPanel.js";
import { GitGraphPanel } from "./git/GitGraphPanel.js";
import { GitPrsPanel } from "./git/GitPrsPanel.js";
import { GitWorktreesPanel } from "./git/GitWorktreesPanel.js";
import {
  GitContext,
  GIT_PANELS,
  useGitModule,
  type GitModuleCtx,
  type GitModuleState,
  type GitPanelId,
  type GraphFocusRequest,
} from "./git/GitModuleContext.js";

export { GIT_PANELS } from "./git/GitModuleContext.js";
export type { GitModuleCtx, GitPanelId } from "./git/GitModuleContext.js";

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Git module state: git statuses for every project (nav badges + branch
 * selector), the selected project, its fetched history graph, and the active
 * workspace panel. Statuses seed from the shell cache and refresh via
 * `GET /api/projects/:id/git/status`; the graph loads lazily for the selected
 * project only via `GET /api/projects/:id/git/graph`.
 */
export function GitModuleProvider({ children, ctx }: { children: ReactNode; ctx: GitModuleCtx }) {
  const [statuses, setStatuses] = useState<Record<string, GitStatus>>(() => ({ ...ctx.gitStatuses }));
  const [loadingStatuses, setLoadingStatuses] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [navQuery, setNavQuery] = useState("");
  const [view, setView] = useState<GitPanelId>("graph");
  const [graph, setGraph] = useState<ProjectGitGraph | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [graphBranch, setGraphBranchState] = useState("");
  const [graphLimit, setGraphLimit] = useState(80);
  const [prs, setPrs] = useState<ProjectGitPrs | null>(null);
  const [prsLoading, setPrsLoading] = useState(false);
  const [graphFocus, setGraphFocus] = useState<GraphFocusRequest | null>(null);

  const setGraphBranch = useCallback((branch: string) => {
    setGraphBranchState(branch);
    setGraphLimit(80);
  }, []);
  const loadMoreGraph = useCallback(() => {
    setGraphLimit((cur) => Math.min(500, cur + 80));
  }, []);

  const onErrorRef = useRef(ctx.onError);
  onErrorRef.current = ctx.onError;
  const projectsRef = useRef(ctx.projects);
  projectsRef.current = ctx.projects;

  const applyStatus = useCallback(
    (projectId: string, status: GitStatus) => {
      setStatuses((cur) => (cur[projectId] === status ? cur : { ...cur, [projectId]: status }));
      ctx.onGitStatusChange?.(projectId, status);
    },
    [ctx.onGitStatusChange],
  );
  const applyStatusRef = useRef(applyStatus);
  applyStatusRef.current = applyStatus;

  const projectIdsKey = ctx.projects.map((p) => p.id).join(",");

  // Keep local statuses in sync when the shell cache learns new ones.
  useEffect(() => {
    setStatuses((cur) => {
      const next = { ...cur };
      let changed = false;
      for (const [id, status] of Object.entries(ctx.gitStatuses)) {
        if (next[id] !== status) {
          next[id] = status;
          changed = true;
        }
      }
      return changed ? next : cur;
    });
  }, [ctx.gitStatuses]);

  // Fetch every project's status once per project-set (the nav needs them
  // all); seed from the shell cache first so switching back is instant.
  useEffect(() => {
    const projects = projectsRef.current;
    if (projects.length === 0) return;
    let cancelled = false;
    setLoadingStatuses(true);
    void (async () => {
      const results = await Promise.allSettled(projects.map((p) => api.projectGitStatus(p.id)));
      if (cancelled) return;
      results.forEach((result, index) => {
        const project = projects[index];
        if (project && result.status === "fulfilled") applyStatusRef.current(project.id, result.value);
      });
      setLoadingStatuses(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectIdsKey]);

  // Auto-select the first git project once statuses are known.
  useEffect(() => {
    if (selectedProjectId !== null && statuses[selectedProjectId] !== undefined) return;
    const firstGit = ctx.projects.find((p) => statuses[p.id]?.isGitRepo === true);
    if (firstGit) setSelectedProjectId(firstGit.id);
  }, [ctx.projects, statuses, selectedProjectId]);

  // Load the selected project's graph (optionally filtered to one branch).
  useEffect(() => {
    if (selectedProjectId === null) {
      setGraph(null);
      return;
    }
    let cancelled = false;
    setGraphLoading(true);
    void (async () => {
      try {
        const result = await api.projectGitGraph(selectedProjectId, {
          limit: graphLimit,
          branch: graphBranch.length > 0 ? graphBranch : undefined,
        });
        if (!cancelled) setGraph(result);
      } catch (e) {
        if (!cancelled) {
          setGraph(null);
          onErrorRef.current?.(errText(e));
        }
      } finally {
        if (!cancelled) setGraphLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedProjectId, graphBranch, graphLimit]);

  const refreshPrs = useCallback(
    async (force = false) => {
      if (selectedProjectId === null) return;
      setPrsLoading(true);
      try {
        setPrs(await api.projectGitPrs(selectedProjectId, { refresh: force }));
      } catch (e) {
        setPrs({ available: false, reason: errText(e), defaultBranch: null, prs: [] });
      } finally {
        setPrsLoading(false);
      }
    },
    [selectedProjectId],
  );

  // Load the selected project's real PRs (server caches 60s; honest unavailable otherwise).
  useEffect(() => {
    if (selectedProjectId === null) {
      setPrs(null);
      return;
    }
    let cancelled = false;
    setPrs(null);
    setPrsLoading(true);
    void (async () => {
      try {
        const result = await api.projectGitPrs(selectedProjectId);
        if (!cancelled) setPrs(result);
      } catch (e) {
        if (!cancelled) setPrs({ available: false, reason: errText(e), defaultBranch: null, prs: [] });
      } finally {
        if (!cancelled) setPrsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedProjectId]);

  const requestGraphFocus = useCallback((focus: { branch?: string | null; hash?: string | null }) => {
    setGraphFocus((cur) => ({ branch: focus.branch ?? null, hash: focus.hash ?? null, nonce: (cur?.nonce ?? 0) + 1 }));
    setView("graph");
  }, []);

  const refresh = useCallback(async () => {
    const projects = projectsRef.current;
    setLoadingStatuses(true);
    try {
      const results = await Promise.allSettled(projects.map((p) => api.projectGitStatus(p.id)));
      results.forEach((result, index) => {
        const project = projects[index];
        if (project && result.status === "fulfilled") applyStatusRef.current(project.id, result.value);
      });
      if (selectedProjectId !== null) {
        setGraph(
          await api.projectGitGraph(selectedProjectId, {
            limit: graphLimit,
            branch: graphBranch.length > 0 ? graphBranch : undefined,
          }),
        );
        await refreshPrs(true);
      }
    } catch (e) {
      onErrorRef.current?.(errText(e));
    } finally {
      setLoadingStatuses(false);
    }
  }, [selectedProjectId, graphBranch, graphLimit, refreshPrs]);

  const selectProject = useCallback((id: string) => {
    setSelectedProjectId(id);
    setGraphBranchState("");
    setGraphLimit(80);
    setPrs(null);
    setGraphFocus(null);
  }, []);

  const state: GitModuleState = useMemo(
    () => ({
      projects: ctx.projects,
      statuses,
      loadingStatuses,
      selectedProjectId,
      selectProject,
      navQuery,
      setNavQuery,
      view,
      setView,
      graph,
      graphLoading,
      graphBranch,
      setGraphBranch,
      graphLimit,
      loadMoreGraph,
      prs,
      prsLoading,
      refreshPrs,
      graphFocus,
      requestGraphFocus,
      applyStatus,
      startNewThread: ctx.startNewThread,
      onError: ctx.onError,
      refresh,
    }),
    [
      ctx.projects,
      ctx.startNewThread,
      ctx.onError,
      statuses,
      loadingStatuses,
      selectedProjectId,
      selectProject,
      navQuery,
      view,
      graph,
      graphLoading,
      graphBranch,
      setGraphBranch,
      graphLimit,
      loadMoreGraph,
      prs,
      prsLoading,
      refreshPrs,
      graphFocus,
      requestGraphFocus,
      applyStatus,
      refresh,
    ],
  );

  return <GitContext.Provider value={state}>{children}</GitContext.Provider>;
}

// ---------------------------------------------------------------------------
// Module Nav Column — Git-only Projects Panel
// ---------------------------------------------------------------------------

/**
 * Universal rule (blueprint §1.4): the module title lives on the Module
 * Workspace Column header. The Nav header slot stays empty & calm.
 */
export function GitNavHeaderSlot() {
  return null;
}

/** Git-only Projects Nav Panel: strictly projects whose fetched status says
 * `isGitRepo === true`, each with branch, dirty, and ahead/behind pills.
 * Non-git folders and not-yet-fetched projects group collapsed at the bottom
 * — never listed as repos. */
export function GitNavSlot() {
  const { projects, statuses, loadingStatuses, selectedProjectId, selectProject, navQuery, setNavQuery } =
    useGitModule();

  const visible = useMemo(() => filterGitProjects(projects, statuses, navQuery), [projects, statuses, navQuery]);
  const partition = useMemo(() => partitionGitProjects(projects, statuses), [projects, statuses]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-2 pt-2 pb-1">
        <Input
          value={navQuery}
          onChange={(e) => setNavQuery(e.target.value)}
          placeholder="Filter repos, paths, branches…"
          aria-label="Filter git repositories"
          className="h-7 text-xs"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {loadingStatuses && Object.keys(statuses).length === 0 ? (
          <p className="px-2 py-3 text-xs text-[var(--muted-foreground)]">Reading git status…</p>
        ) : projects.length === 0 ? (
          <p className="px-2 py-3 text-xs text-[var(--muted-foreground)]">
            No projects yet. Add one from the thread sidebar.
          </p>
        ) : visible.length === 0 ? (
          <p className="px-2 py-3 text-xs text-[var(--muted-foreground)]">No git repositories match.</p>
        ) : (
          <ul className="space-y-0.5">
            {visible.map((project) => {
              const status = statuses[project.id];
              const selected = project.id === selectedProjectId;
              const ahead = status?.ahead ?? 0;
              const behind = status?.behind ?? 0;
              return (
                <li key={project.id}>
                  <button
                    type="button"
                    onClick={() => selectProject(project.id)}
                    aria-current={selected ? "true" : undefined}
                    title={project.rootPath}
                    className={cn(
                      "flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                      selected
                        ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                        : "text-[var(--foreground)] hover:bg-[var(--state-hover)]",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <GitBranch className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{project.name}</span>
                      {status?.dirty ? (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--warning)]"
                          aria-label={`${status.changedCount} changed files`}
                          title={`${status.changedCount} changed file${status.changedCount === 1 ? "" : "s"}`}
                        />
                      ) : null}
                    </span>
                    <span className="flex min-w-0 items-center gap-1.5 pl-[18px] text-[11px] text-[var(--muted-foreground)]">
                      <span className="min-w-0 flex-1 truncate font-mono">{status?.branch ?? "detached"}</span>
                      {ahead > 0 || behind > 0 ? (
                        <span className="shrink-0 font-mono text-[10px] text-[var(--subtle-foreground)]">
                          {behind > 0 ? `↓${behind}` : ""}
                          {ahead > 0 ? `↑${ahead}` : ""}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {partition.nonGitProjects.length > 0 || partition.unknownProjects.length > 0 ? (
        <details className="shrink-0 border-t border-[var(--border-hairline)] px-2 py-1.5">
          <summary className="cursor-pointer text-[11px] text-[var(--muted-foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
            Not git repos ({partition.nonGitProjects.length})
            {partition.unknownProjects.length > 0 ? ` · pending (${partition.unknownProjects.length})` : ""}
          </summary>
          <ul className="mt-1 space-y-0.5">
            {partition.nonGitProjects.map((project) => (
              <li
                key={project.id}
                className="truncate px-2 text-[11px] text-[var(--subtle-foreground)]"
                title={project.rootPath}
              >
                {project.name} · {compactPath(project.rootPath)}
              </li>
            ))}
            {partition.unknownProjects.map((project) => (
              <li
                key={project.id}
                className="truncate px-2 text-[11px] text-[var(--subtle-foreground)]"
                title={project.rootPath}
              >
                {project.name} · …
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Module Workspace Column
// ---------------------------------------------------------------------------

/** Workspace header: title + live branch checkout + view tabs + refresh. */
export function GitWorkspaceHeaderSlot() {
  const { projects, statuses, selectedProjectId, view, setView, refresh, loadingStatuses, applyStatus, onError, prs } =
    useGitModule();
  const openPrCount = prs?.available ? prs.prs.filter((pr) => pr.state === "OPEN").length : 0;
  const project = projects.find((p) => p.id === selectedProjectId) ?? null;
  const status = selectedProjectId !== null ? (statuses[selectedProjectId] ?? null) : null;

  return (
    // Strictly inside the section bounds: full-width wrapping row that never
    // escapes the workspace header on narrow screens (mobile shell lets the
    // bar grow via `h-auto min-h-10`); desktop keeps the nowrap single row.
    <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-2 overflow-x-hidden px-3 py-1 md:flex-nowrap">
      <span
        className="min-w-0 max-w-[50%] truncate text-[13px] font-semibold text-[var(--foreground)] md:max-w-none md:shrink-0"
        title={project ? `Git · ${project.name}` : "Git"}
      >
        Git{project ? ` · ${project.name}` : ""}
      </span>
      {project ? (
        <div className="ml-1 flex min-w-0 max-w-full items-center gap-1.5 sm:max-w-none">
          <GitBranchSelector
            projectId={project.id}
            status={status}
            loading={loadingStatuses && status === null}
            onStatusChange={(next) => {
              if (selectedProjectId !== null) applyStatus(selectedProjectId, next);
            }}
            onError={onError}
          />
        </div>
      ) : null}
      <div className="ml-auto flex max-w-full shrink-0 items-center gap-1 overflow-x-auto" role="tablist" aria-label="Git workspace views">
        {GIT_PANELS.map((panel) => (
          <button
            key={panel.id}
            type="button"
            role="tab"
            aria-selected={view === panel.id}
            onClick={() => setView(panel.id)}
            className={cn(
              "cursor-pointer rounded-md px-2.5 py-1 text-xs transition",
              view === panel.id
                ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
            )}
          >
            {panel.label}
            {panel.id === "prs" && prs?.available === true ? (
              <span className="ml-1 font-mono text-[10px] text-[var(--muted-foreground)]">({openPrCount} open)</span>
            ) : null}
          </button>
        ))}
        <Button variant="ghost" size="icon-sm" onClick={() => void refresh()} aria-label="Refresh git data">
          <RefreshCw className={cn("h-3.5 w-3.5", loadingStatuses && "animate-spin")} />
        </Button>
      </div>
    </div>
  );
}

/** Workspace body: the active panel (Graph / Branches / Worktrees). */
export function GitWorkspaceSlot() {
  const { projects, statuses, selectedProjectId, view, graph, graphLoading, startNewThread, prs, requestGraphFocus } =
    useGitModule();
  const project = projects.find((p) => p.id === selectedProjectId) ?? null;
  const status = selectedProjectId !== null ? (statuses[selectedProjectId] ?? null) : null;

  if (!project) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center md:px-6">
        <GitBranch className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm text-[var(--muted-foreground)]">Select a git repository in the Module Nav Column.</p>
        <p className="max-w-sm text-xs text-[var(--subtle-foreground)]">
          The Git panel lists only real repositories — non-git folders stay grouped at the bottom of the nav.
        </p>
      </div>
    );
  }

  if (status && !status.isGitRepo) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center md:px-6">
        <GitBranch className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm text-[var(--muted-foreground)]">{project.name} is not a git repository.</p>
        <p className="max-w-sm text-xs text-[var(--subtle-foreground)]" title={project.rootPath}>
          {compactPath(project.rootPath)}
        </p>
      </div>
    );
  }

  if (view === "branches") {
    return <GitBranchesPanel project={project} status={status} graph={graph} loading={graphLoading} />;
  }
  if (view === "worktrees") {
    return (
      <GitWorktreesPanel
        projects={projects}
        worktrees={graph?.worktrees ?? []}
        loading={graphLoading}
        startNewThread={startNewThread}
        graph={graph}
        prs={prs}
        onFocusWorktree={(worktree: GitWorktreeInfo) =>
          requestGraphFocus({ branch: worktree.branch, hash: worktree.head })
        }
      />
    );
  }
  if (view === "prs") {
    return <GitPrsPanel project={project} prs={prs} loading={graphLoading} />;
  }
  return <GitGraphPanel project={project} status={status} graph={graph} loading={graphLoading} />;
}
