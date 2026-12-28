import { createContext, useContext } from "react";
import type { GitStatus, ProjectGitGraph, ProjectRecord } from "@noodlecup/domain";
import type { ModuleContext } from "../../../modules/types.js";

/** Everything the Git module slots need from the shell — a subset of
 * `ModuleContext` so the legacy `GitView` wrapper can also feed it. */
export type GitModuleCtx = Pick<
  ModuleContext,
  "projects" | "gitStatuses" | "startNewThread" | "refreshAll" | "onError" | "onGitStatusChange"
>;

export type GitPanelId = "graph" | "branches" | "worktrees";

export const GIT_PANELS: Array<{ id: GitPanelId; label: string }> = [
  { id: "graph", label: "Graph" },
  { id: "branches", label: "Branches" },
  { id: "worktrees", label: "Worktrees" },
];

export interface GitModuleState {
  projects: ProjectRecord[];
  statuses: Record<string, GitStatus>;
  loadingStatuses: boolean;
  selectedProjectId: string | null;
  selectProject: (id: string) => void;
  navQuery: string;
  setNavQuery: (q: string) => void;
  view: GitPanelId;
  setView: (v: GitPanelId) => void;
  /** History payload for the selected project (commits, branches, worktrees). */
  graph: ProjectGitGraph | null;
  graphLoading: boolean;
  /** `""` = all branches. */
  graphBranch: string;
  setGraphBranch: (b: string) => void;
  /** Fold a freshly fetched status into module state + the shell seam. */
  applyStatus: (projectId: string, status: GitStatus) => void;
  startNewThread: GitModuleCtx["startNewThread"];
  onError: GitModuleCtx["onError"];
  refresh: () => Promise<void>;
}

export const GitContext = createContext<GitModuleState | null>(null);

export function useGitModule(): GitModuleState {
  const ctx = useContext(GitContext);
  if (!ctx) throw new Error("Git module slots must render inside GitModuleProvider");
  return ctx;
}
