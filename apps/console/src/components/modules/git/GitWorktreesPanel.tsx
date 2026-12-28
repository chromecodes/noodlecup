import { useMemo } from "react";
import { FolderGit2, Lock, TriangleAlert } from "lucide-react";
import type { GitWorktreeInfo, ProjectRecord } from "@noodlecup/domain";
import { groupWorktreesByBranch, laneColorVar, matchWorktreeProject } from "../../../lib/gitGraph.js";
import { compactPath } from "../../../lib/projects.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { CopyButton } from "../../CopyButton.js";
import { useGitModule } from "./GitModuleContext.js";

function WorktreeRow({
  worktree,
  projects,
  startNewThread,
}: {
  worktree: GitWorktreeInfo;
  projects: ProjectRecord[];
  startNewThread: (projectId?: string | null) => void;
}) {
  const project = useMemo(() => matchWorktreeProject(worktree, projects), [worktree, projects]);
  return (
    <li className="flex items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-1.5 last:border-b-0 hover:bg-[var(--state-hover)]">
      <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-[12px] text-[var(--foreground)]" title={worktree.path}>
          {compactPath(worktree.path)}
        </span>
        <span className="block truncate font-mono text-[10px] text-[var(--subtle-foreground)]">
          {worktree.branch ? `${worktree.branch} · ` : ""}
          {worktree.head ? worktree.head.slice(0, 7) : "no HEAD"}
          {project ? ` · ${project.name}` : ""}
        </span>
      </span>
      {worktree.isMain ? (
        <Badge variant="accent" className="shrink-0 px-1.5 py-0 text-[10px]">
          main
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
 * Worktrees panel (blueprint §4): every worktree from the project's fetched
 * graph, grouped by checked-out branch (detached/bare under their own group).
 * Rows matched to registered projects get a quick "Start thread" action;
 * unmatched paths stay honest — no guessed project links.
 */
export function GitWorktreesPanel({
  projects,
  worktrees,
  loading,
  startNewThread,
}: {
  projects: ProjectRecord[];
  worktrees: GitWorktreeInfo[];
  loading: boolean;
  startNewThread: (projectId?: string | null) => void;
}) {
  const groups = useMemo(() => groupWorktreesByBranch(worktrees), [worktrees]);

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
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.size === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-[var(--muted-foreground)]">No worktrees reported.</p>
        ) : (
          [...groups.entries()].map(([branch, entries], groupIndex) => (
            <section key={branch ?? "__detached__"}>
              <h3
                className={cn(
                  "sticky top-0 z-10 flex items-center gap-1.5 bg-[var(--background)] px-3 py-1.5 font-mono text-[11px] font-medium text-[var(--muted-foreground)]",
                  "border-b border-[var(--border-hairline)]",
                )}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: laneColorVar(groupIndex) }}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate">{branch ?? "detached / bare"}</span>
                <span className="shrink-0 text-[10px] text-[var(--subtle-foreground)]">
                  {entries.length} worktree{entries.length === 1 ? "" : "s"}
                </span>
              </h3>
              <ul>
                {entries.map((worktree) => (
                  <WorktreeRow key={worktree.path} worktree={worktree} projects={projects} startNewThread={startNewThread} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
