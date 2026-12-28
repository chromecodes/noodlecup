import type { GitStatus, ProjectRecord } from "@noodlecup/domain";
import { GitModuleProvider, GitNavHeaderSlot, GitNavSlot, GitWorkspaceHeaderSlot, GitWorkspaceSlot } from "./GitModule.js";
import type { GitModuleCtx } from "./git/GitModuleContext.js";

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

/**
 * Back-compat entry point for the rebuilt Git module (blueprint §6): renders
 * the same 4-column shell the registry uses — Git-only Projects Nav Panel plus
 * the Graph / Branches / Worktrees workspace — from a standalone prop set.
 * The registry consumes the slots directly; this wrapper stays for any
 * external importer.
 */
export function GitView({
  projects,
  gitStatuses = {},
  startNewThread,
  onNewThread,
  refreshAll,
  onGitStatusChange,
  onError,
}: GitViewProps) {
  const ctx: GitModuleCtx = {
    projects,
    gitStatuses,
    startNewThread: onNewThread ?? startNewThread,
    refreshAll: async () => {
      await refreshAll?.();
    },
    onGitStatusChange,
    onError,
  };
  return (
    <GitModuleProvider ctx={ctx}>
      <GitNavHeaderSlot />
      <GitNavSlot />
      <GitWorkspaceHeaderSlot />
      <GitWorkspaceSlot />
    </GitModuleProvider>
  );
}
