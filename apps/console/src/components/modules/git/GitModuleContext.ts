import { createContext, useContext } from "react";
import type { GitStatus, ProjectGitGraph, ProjectGitPrs, ProjectRecord } from "@noodlecup/domain";
import type { ModuleContext } from "../../../modules/types.js";

/** Everything the Git module slots need from the shell — a subset of
 * `ModuleContext` so the legacy `GitView` wrapper can also feed it. */
export type GitModuleCtx = Pick<
  ModuleContext,
  "projects" | "gitStatuses" | "startNewThread" | "refreshAll" | "onError" | "onGitStatusChange"
>;

export type GitPanelId = "graph" | "branches" | "worktrees" | "prs";

export const GIT_PANELS: Array<{ id: GitPanelId; label: string }> = [
  { id: "graph", label: "Graph" },
  { id: "branches", label: "Branches" },
  { id: "worktrees", label: "Worktrees" },
  { id: "prs", label: "PRs" },
];

/** Cross-panel graph focus request (PR/worktree/branch panels → Graph lineage). */
export interface GraphFocusRequest {
  branch?: string | null;
  hash?: string | null;
  /** Monotonic nonce so repeating the same focus still re-triggers. */
  nonce: number;
}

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
  /** Commits requested from the server (grows by 80 per on-scroll page, max 500). */
  graphLimit: number;
  /** Fetch the next larger graph page (no-op at the 500 cap). */
  loadMoreGraph: () => void;
  /** Real pull requests for the selected project (`available:false` stays honest). */
  prs: ProjectGitPrs | null;
  prsLoading: boolean;
  /** Reload PRs; `force` bypasses the server 60s cache (`?refresh=1`). */
  refreshPrs: (force?: boolean) => Promise<void>;
  /** Latest cross-panel focus request for the graph (branch lineage and/or hash). */
  graphFocus: GraphFocusRequest | null;
  /** Switch to Graph and illuminate a branch lineage / scroll to a commit. */
  requestGraphFocus: (focus: { branch?: string | null; hash?: string | null }) => void;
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
