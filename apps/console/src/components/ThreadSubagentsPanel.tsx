import { useMemo, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight, GitBranch } from "lucide-react";
import {
  buildSubagentTree,
  countSubagentsByStatus,
  type SubagentSummary,
} from "../lib/subagents.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { SubagentStatusChips, SubagentTree } from "./SubagentTree.js";

export interface ThreadSubagentsPanelProps {
  parent: SubagentSummary | null;
  subagents: readonly SubagentSummary[];
  /**
   * Default row action (blueprint §7.4): open the subagent inside the Right
   * Panel `Subagents` tab, keeping the parent thread visible in the main
   * workspace. Falls back to `onOpenThread` when absent.
   */
  onOpenInPanel?: (threadId: string) => void;
  /** Row "Open full view" action: promote the subagent to the main workspace. */
  onOpenThread: (threadId: string) => void;
}

/**
 * First-class Subagents UI inside the active thread view (blueprint §7.4):
 * - When viewing a subagent thread: compact "Back to parent" breadcrumb bar.
 * - When viewing a parent thread with subagents: collapsible header bar with
 *   total + status counts and the shared recursive `<SubagentTree />`
 *   (connector guides, per-node expand/collapse, live API-driven rows).
 *
 * Uses strict 3-tone OKLCH zinc design tokens (zero hardcoded colors).
 */
export function ThreadSubagentsPanel({ parent, subagents, onOpenInPanel, onOpenThread }: ThreadSubagentsPanelProps) {
  const [expanded, setExpanded] = useState(false);

  const tree = useMemo(() => buildSubagentTree(subagents), [subagents]);
  const counts = useMemo(() => countSubagentsByStatus(subagents), [subagents]);

  if (!parent && tree.length === 0) return null;

  const handleRowSelect = (threadId: string) => {
    if (onOpenInPanel) onOpenInPanel(threadId);
    else onOpenThread(threadId);
  };

  return (
    <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-4 py-2">
      <div className="mx-auto max-w-3xl space-y-2">
        {parent ? (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onOpenThread(parent.id)}
              className="group inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0 transition group-hover:-translate-x-0.5" aria-hidden="true" />
              <span className="shrink-0 text-[var(--subtle-foreground)]">Back to parent:</span>
              <span className="truncate font-medium text-[var(--foreground)]">{parent.title}</span>
            </button>
            <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--subtle-foreground)]">
              <ProviderIcon harnessId={parent.harnessId} className="h-3 w-3" />
              <span className="font-mono">{parent.eventCount} events</span>
            </div>
          </div>
        ) : null}

        {tree.length > 0 ? (
          <div>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-[var(--state-hover)]"
            >
              <div className="flex min-w-0 items-center gap-2">
                {expanded ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                )}
                <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                <span className="text-xs font-medium text-[var(--foreground)]">
                  Subagents ({counts.total})
                </span>
                <SubagentStatusChips counts={counts} />
              </div>
              <span className="shrink-0 text-[11px] text-[var(--subtle-foreground)]">
                {expanded ? "Hide" : "Show"}
              </span>
            </button>

            {expanded ? (
              <SubagentTree
                nodes={tree}
                onSelect={handleRowSelect}
                onOpenFullView={onOpenThread}
                ariaLabel="Subagent threads"
                className="mt-1"
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
