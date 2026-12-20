import { type ReactNode } from "react";
import { Folder, GitBranch, Layers } from "lucide-react";
import type { PatchThreadInput, ProjectGitInfo, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { cn } from "../lib/cn.js";
import type { WsState } from "../state/useWorkspace.js";
import { PermissionSelector } from "./PermissionSelector.js";

/**
 * Compact single-row status bar rendered directly beneath the chat composer:
 * left → project · branch selector slot · worktree info; right → permission
 * selector · context meter slot (right-most).
 */
export function ComposerStatusBar({
  thread,
  project,
  gitInfo,
  wsState,
  branchSlot,
  worktreeLabel,
  contextSlot,
  onPatch,
}: {
  thread: ThreadRecord;
  project: ProjectRecord | null;
  gitInfo: ProjectGitInfo | null;
  wsState: WsState;
  /** Branch selector rendered by the Git Flow agent; falls back to a read-only pill. */
  branchSlot?: ReactNode;
  /** Worktree description for git repos (e.g. branch worktree name). */
  worktreeLabel?: string | null;
  /** Right-most slot: the ContextMeter. */
  contextSlot?: ReactNode;
  onPatch: (patch: PatchThreadInput) => void;
}) {
  const worktreeText =
    worktreeLabel ??
    (gitInfo?.branch ? (gitInfo.detached ? `detached at ${gitInfo.branch}` : "main checkout") : null);

  return (
    <div className="bg-[var(--canvas)] px-4 pb-2.5">
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-1 pt-1 text-[11px] text-[var(--muted-foreground)]">
        {/* Left: project → branch selector slot → worktree info */}
        <div className="flex min-w-0 items-center gap-2">
          {project ? (
            <span className="flex min-w-0 shrink items-center gap-1" title={project.rootPath}>
              <Folder className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" />
              <span className="max-w-[140px] truncate">{project.name}</span>
            </span>
          ) : (
            <span className="shrink-0 text-[var(--subtle-foreground)]">No project</span>
          )}

          {branchSlot ??
            (gitInfo?.isGitRepo && gitInfo.branch ? (
              <span
                className="flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-1.5 py-0.5"
                title={gitInfo.detached ? `Detached HEAD at ${gitInfo.branch}` : `Git branch: ${gitInfo.branch}`}
              >
                <GitBranch className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" />
                <span className="max-w-[120px] truncate font-mono">{gitInfo.branch}</span>
              </span>
            ) : null)}

          {gitInfo?.isGitRepo && worktreeText ? (
            <span
              className="flex shrink-0 items-center gap-1 text-[var(--subtle-foreground)]"
              title={worktreeLabel ? `Worktree: ${worktreeLabel}` : "Checkout location"}
            >
              <Layers className="h-3 w-3 shrink-0" />
              <span className="max-w-[140px] truncate">{worktreeText}</span>
            </span>
          ) : null}
        </div>

        {/* Right: permission selector → context meter (right-most) */}
        <div className="flex shrink-0 items-center gap-1.5">
          <PermissionSelector value={thread.permissionMode} onChange={(m) => onPatch({ permissionMode: m })} />
          {contextSlot}
          {wsState !== "open" ? (
            <span
              className={cn("h-1.5 w-1.5 rounded-full bg-[var(--warning)]")}
              title={`WebSocket disconnected (${wsState}) — reconnecting…`}
              aria-label={`WebSocket ${wsState}`}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}