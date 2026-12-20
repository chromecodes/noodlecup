import { Folder, GitBranch, Sparkles } from "lucide-react";
import type { PatchThreadInput, ProjectGitInfo, ProjectRecord, ThreadRecord, ThreadStats } from "@noodlecup/domain";
import { cn } from "../lib/cn.js";
import { formatCostUsd, formatTokens } from "../lib/format.js";
import type { WsState } from "../state/useWorkspace.js";
import { ContextDonut } from "./ContextDonut.js";

/**
 * Compact single-row status bar rendered directly beneath the chat composer:
 * permission toggle · project · git branch · tokens/cost · context donut ·
 * Thoughts toggle + wsState dot. Replaces the controls of the removed topbar.
 */
export function ComposerStatusBar({
  thread,
  project,
  gitInfo,
  stats,
  wsState,
  expandThoughts,
  onToggleExpandThoughts,
  onPatch,
}: {
  thread: ThreadRecord;
  project: ProjectRecord | null;
  gitInfo: ProjectGitInfo | null;
  stats: ThreadStats | null;
  wsState: WsState;
  expandThoughts: boolean;
  onToggleExpandThoughts: () => void;
  onPatch: (patch: PatchThreadInput) => void;
}) {
  const inputTokens = stats?.inputTokens ?? null;
  const outputTokens = stats?.outputTokens ?? null;
  const totalTokens = inputTokens === null && outputTokens === null ? null : (inputTokens ?? 0) + (outputTokens ?? 0);
  const costUsd = stats?.costUsd ?? null;
  const tokensReported = totalTokens !== null || costUsd !== null;

  const usedTokens = stats?.contextUsedTokens ?? null;
  const limitTokens = stats?.contextLimitTokens ?? null;
  const contextPct = stats?.contextUsedPct ?? null;
  const contextLabel =
    contextPct !== null && usedTokens !== null && limitTokens !== null
      ? `Context: ${Math.round(contextPct)}% · ${formatTokens(usedTokens)}/${formatTokens(limitTokens)} tokens`
      : contextPct !== null
        ? `Context: ${Math.round(contextPct)}%`
        : "Context: — (not reported)";

  return (
    <div className="bg-[var(--canvas)] px-4 pb-2.5">
      <div className="mx-auto flex max-w-3xl items-center gap-2 px-1 pt-1 text-[11px] text-[var(--muted-foreground)]">
        {/* Permission toggle: Ask | Auto */}
        <div
          className="flex shrink-0 overflow-hidden rounded-md border border-[var(--border)]"
          role="group"
          aria-label="Permission mode"
        >
          {(["prompt", "auto"] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              onClick={() => onPatch({ permissionMode: mode })}
              className={cn(
                "cursor-pointer px-1.5 py-0.5 transition",
                thread.permissionMode === mode
                  ? "bg-[var(--surface-selected)] font-medium text-[var(--foreground)]"
                  : "bg-transparent hover:bg-[var(--state-hover)]",
              )}
              title={mode === "prompt" ? "Ask before tools" : "Auto-approve tools"}
            >
              {mode === "prompt" ? "Ask" : "Auto"}
            </button>
          ))}
        </div>

        {/* Project (tooltip shows the full root path) */}
        {project ? (
          <span className="flex min-w-0 shrink items-center gap-1" title={project.rootPath}>
            <Folder className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" />
            <span className="max-w-[140px] truncate">{project.name}</span>
          </span>
        ) : null}

        {/* Live git branch (hidden for non-repos; short SHA when detached) */}
        {gitInfo?.isGitRepo ? (
          <span
            className="flex shrink-0 items-center gap-1"
            title={gitInfo.detached ? `Detached HEAD at ${gitInfo.branch}` : `Git branch: ${gitInfo.branch}`}
          >
            <GitBranch className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" />
            <span className="max-w-[120px] truncate font-mono">{gitInfo.branch}</span>
          </span>
        ) : null}

        {/* Token usage & cost — honest em dash when the harness reports nothing */}
        <span className="shrink-0 tabular-nums" title={tokensReported ? "Token usage & cost reported by harness" : "Token usage not reported by harness yet"}>
          {formatTokens(totalTokens)} tok{tokensReported ? ` · ${formatCostUsd(costUsd)}` : ""}
        </span>

        <ContextDonut pct={contextPct} label={contextLabel} />

        {/* Right edge: Thoughts toggle + wsState indicator dot */}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleExpandThoughts}
            aria-pressed={expandThoughts}
            title="Keep all thought blocks expanded"
            className={cn(
              "cursor-pointer rounded p-0.5 transition hover:bg-[var(--state-hover)]",
              expandThoughts ? "text-[var(--foreground)]" : "text-[var(--subtle-foreground)]",
            )}
          >
            <Sparkles className="h-3 w-3" />
            <span className="sr-only">Thoughts</span>
          </button>
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              wsState === "open" ? "bg-[var(--success)]" : "bg-[var(--warning)]",
            )}
            title={`WebSocket: ${wsState}`}
            aria-label={`WebSocket ${wsState}`}
          />
        </span>
      </div>
    </div>
  );
}