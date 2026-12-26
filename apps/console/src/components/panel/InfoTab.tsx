import { useEffect, useState } from "react";
import { History, SlidersHorizontal } from "lucide-react";
import type { GitStatus, ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { api, type CheckpointRecord, type ThreadContext } from "../../api.js";
import { compactPath } from "../../lib/projects.js";
import { CopyButton } from "../CopyButton.js";
import { ProviderIcon } from "../ProviderIcon.js";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.js";
import { ThreadMcpOverridesPanel } from "./ThreadMcpOverridesPopover.js";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 py-1.5">
      <span className="w-24 shrink-0 pt-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">
        {label}
      </span>
      <span className="min-w-0 flex-1 text-xs text-[var(--foreground)]">{children}</span>
    </div>
  );
}

function Mono({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <span className="break-all font-mono text-[11px] text-[var(--muted-foreground)]" title={title}>
      {children}
    </span>
  );
}

/** Honest dash for anything the server does not report (never fabricated). */
function Dash() {
  return <span className="text-[var(--subtle-foreground)]">—</span>;
}

/**
 * Read-only metadata for the active thread: profile/model/effort, project/
 * branch/worktree, status, context fill, and the session id — with copy
 * actions for the identifiers. Reuses `<ProviderIcon>`, `<CopyButton>`, and
 * `compactPath`; every value traces back to a server record (nulls stay null).
 */
export function InfoTab({
  thread,
  project,
  profile,
  gitStatus,
  context,
}: {
  thread: ThreadRecord | null;
  project: ProjectRecord | null;
  profile: ProfileRecord | null;
  gitStatus: GitStatus | null;
  context: ThreadContext | null;
}) {
  // M0 Checkpoints (blueprint §4.4.5): read-only list; the section renders
  // nothing when the endpoint is absent (404/501) or the thread has none.
  // Hooks stay above the early return so the order never changes.
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[] | null>(null);
  // Phase T9.5: per-thread MCP override count badge (0 = inherits everything).
  const [mcpOverrideCount, setMcpOverrideCount] = useState(0);
  useEffect(() => {
    if (!thread) {
      setCheckpoints(null);
      setMcpOverrideCount(0);
      return;
    }
    let cancelled = false;
    void api
      .threadCheckpoints(thread.id)
      .then((res) => {
        if (cancelled) return;
        setCheckpoints(res.ok && res.data && res.data.length > 0 ? res.data : null);
      })
      .catch(() => {
        if (!cancelled) setCheckpoints(null);
      });
    return () => {
      cancelled = true;
    };
  }, [thread]);

  if (!thread) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
        No active thread — open one from the sidebar to inspect its details.
      </div>
    );
  }

  const contextLine =
    context && context.usedTokens !== null && context.limitTokens !== null
      ? `${context.usedTokens.toLocaleString()} / ${context.limitTokens.toLocaleString()} tok${context.usedPct !== null ? ` (${context.usedPct}%)` : ""}${context.estimated ? " · estimated" : ""}`
      : context?.usedTokens !== null && context?.usedTokens !== undefined
        ? `${context.usedTokens.toLocaleString()} tok (limit unknown)`
        : null;

  return (
    <div className="h-full overflow-y-auto px-4 py-3">
      <Row label="Thread">
        <span className="block truncate" title={thread.title}>{thread.title}</span>
        <span className="mt-0.5 flex items-center gap-1.5">
          <Mono>{thread.id}</Mono>
          <CopyButton text={thread.id} label="Copy thread ID" />
        </span>
      </Row>

      <Row label="Status">
        <span className="capitalize">{thread.status}</span>
        {thread.status === "running" ? (
          <span className="ml-2 text-[var(--subtle-foreground)]">streaming…</span>
        ) : null}
      </Row>

      <Row label="Profile">
        {profile ? (
          <span className="flex items-center gap-1.5">
            <ProviderIcon harnessId={profile.harnessId} />
            <span className="truncate">{profile.name}</span>
            <span className="text-[var(--subtle-foreground)]">({profile.harnessId})</span>
          </span>
        ) : (
          <Dash />
        )}
      </Row>

      <Row label="Model">
        {thread.model ? <Mono title={thread.model}>{thread.model}</Mono> : <Dash />}
      </Row>

      <Row label="Effort">
        {thread.effort ? <span className="capitalize">{thread.effort}</span> : <Dash />}
      </Row>

      <Row label="Permissions">
        <span className="capitalize">{thread.permissionMode}</span>
      </Row>

      <Row label="Project">
        {project ? (
          <span className="block">
            <span className="block truncate" title={project.rootPath}>{project.name}</span>
            <span className="mt-0.5 flex items-center gap-1.5">
              <Mono title={project.rootPath}>{compactPath(project.rootPath, 48)}</Mono>
              <CopyButton text={project.rootPath} label="Copy project path" />
            </span>
          </span>
        ) : (
          <span className="text-[var(--subtle-foreground)]">No project (scratch workspace)</span>
        )}
      </Row>

      {project && gitStatus?.isGitRepo ? (
        <Row label="Git">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono text-[11px]" title={gitStatus.detached ? "Detached HEAD" : "Current branch"}>
              {gitStatus.branch ?? "—"}
              {gitStatus.detached ? " (detached)" : ""}
            </span>
            {gitStatus.dirty ? (
              <span className="text-[var(--warning-text)]">{gitStatus.changedCount} changed</span>
            ) : (
              <span className="text-[var(--success)]">clean</span>
            )}
            {gitStatus.ahead > 0 || gitStatus.behind > 0 ? (
              <span className="text-[var(--subtle-foreground)]">↑{gitStatus.ahead} ↓{gitStatus.behind}</span>
            ) : null}
            {gitStatus.isWorktree && gitStatus.worktreeLabel ? (
              <span className="text-[var(--subtle-foreground)]" title={gitStatus.worktreePath ?? undefined}>
                worktree: {gitStatus.worktreeLabel}
              </span>
            ) : null}
          </span>
        </Row>
      ) : null}

      <Row label="Context">
        {contextLine ?? <Dash />}
        {context?.lastCompactedAt ? (
          <span className="mt-0.5 block text-[10px] text-[var(--subtle-foreground)]">
            last compacted {new Date(context.lastCompactedAt).toLocaleString()}
          </span>
        ) : null}
      </Row>

      <Row label="Session">
        {context?.harnessSessionId ? (
          <span className="flex items-center gap-1.5">
            <Mono>{context.harnessSessionId}</Mono>
            <CopyButton text={context.harnessSessionId} label="Copy session ID" />
          </span>
        ) : (
          <Dash />
        )}
      </Row>

      {/* Phase T9.5: per-thread MCP tool overrides */}
      <Row label="MCP Tools">
        <Popover>
          <PopoverTrigger
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-hairline)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            title="Per-thread MCP server & tool overrides"
            aria-label="Open per-thread MCP overrides"
          >
            <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
            <span>Overrides…</span>
            {mcpOverrideCount > 0 ? (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--surface-selected)] px-1 text-[9.5px] font-semibold text-[var(--primary)]">
                {mcpOverrideCount}
              </span>
            ) : null}
          </PopoverTrigger>
          <PopoverContent side="bottom" align="start" className="p-0">
            <ThreadMcpOverridesPanel
              threadId={thread.id}
              projectId={project?.id ?? null}
              onOverrideCountChange={setMcpOverrideCount}
            />
          </PopoverContent>
        </Popover>
        <span className="mt-1 block text-[10px] text-[var(--subtle-foreground)]">
          {mcpOverrideCount > 0
            ? `${mcpOverrideCount} server override${mcpOverrideCount === 1 ? "" : "s"} on this thread.`
            : "Inherits the global/project MCP policy."}
        </span>
      </Row>

      {checkpoints ? (
        <Row label="Checkpoints">
          <ul className="space-y-1">
            {checkpoints.map((cp) => (
              <li key={cp.turn} className="flex items-center gap-1.5">
                <History className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
                <span className="min-w-0 flex-1 truncate" title={cp.title ?? cp.turn}>
                  {cp.title ?? `Turn at seq ${cp.seq}`}
                </span>
                <span className="shrink-0 text-[10px] text-[var(--subtle-foreground)]">
                  {new Date(cp.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        </Row>
      ) : null}
    </div>
  );
}
