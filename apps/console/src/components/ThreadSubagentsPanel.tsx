import { useMemo, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight, GitBranch, MessageSquare } from "lucide-react";
import {
  countSubagentsByStatus,
  orderSubagentTree,
  subagentForkSourceLabel,
  type SubagentSummary,
} from "../lib/subagents.js";
import { cn } from "../lib/cn.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";
import { Card } from "./ui/card.js";

function statusBadgeVariant(status: string): "success" | "warning" | "destructive" | "muted" {
  const normalized = (status ?? "").toLowerCase();
  if (normalized === "running" || normalized === "working" || normalized === "in_progress") return "success";
  if (normalized === "error" || normalized === "failed") return "destructive";
  return "muted";
}

function statusDotClass(status: string): string {
  const normalized = (status ?? "").toLowerCase();
  if (normalized === "running" || normalized === "working" || normalized === "in_progress") {
    return "bg-[var(--success)] animate-pulse";
  }
  if (normalized === "error" || normalized === "failed") {
    return "bg-[var(--destructive)]";
  }
  return "bg-[var(--subtle-foreground)]";
}

export interface ThreadSubagentsPanelProps {
  parent: SubagentSummary | null;
  subagents: readonly SubagentSummary[];
  onOpenThread: (threadId: string) => void;
}

/**
 * First-class Subagents UI inside the active thread view:
 * - When viewing a subagent thread: compact "Back to parent" breadcrumb bar.
 * - When viewing a parent thread with subagents: collapsible header bar with
 *   total count, status counts/dots, and clickable subagent cards.
 *
 * Uses strict 3-tone OKLCH zinc design tokens (zero hardcoded colors).
 */
export function ThreadSubagentsPanel({ parent, subagents, onOpenThread }: ThreadSubagentsPanelProps) {
  const [expanded, setExpanded] = useState(false);

  const ordered = useMemo(() => orderSubagentTree(subagents), [subagents]);
  const counts = useMemo(() => countSubagentsByStatus(subagents), [subagents]);

  if (!parent && ordered.length === 0) return null;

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

        {ordered.length > 0 ? (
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
                <div className="flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                  {counts.running > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)] animate-pulse" aria-hidden="true" />
                      {counts.running} running
                    </span>
                  ) : null}
                  {counts.error > 0 ? (
                    <span className="inline-flex items-center gap-1 text-[var(--destructive-text)]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--destructive)]" aria-hidden="true" />
                      {counts.error} error
                    </span>
                  ) : null}
                  {counts.idle > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--subtle-foreground)]" aria-hidden="true" />
                      {counts.idle} idle
                    </span>
                  ) : null}
                </div>
              </div>
              <span className="shrink-0 text-[11px] text-[var(--subtle-foreground)]">
                {expanded ? "Hide" : "Show"}
              </span>
            </button>

            {expanded ? (
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {ordered.map((sub) => {
                  const forkLabel = subagentForkSourceLabel(sub.forkSourceJson);
                  const indentPx = sub.depth > 1 ? Math.min(sub.depth - 1, 3) * 14 : 0;
                  return (
                    <div key={sub.id} style={indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined}>
                      <Card className="flex items-start justify-between gap-2 border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={cn("h-1.5 w-1.5 shrink-0 rounded-full", statusDotClass(sub.status))}
                              aria-hidden="true"
                            />
                            <ProviderIcon harnessId={sub.harnessId} className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate text-xs font-medium text-[var(--foreground)]">
                              {sub.title}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--subtle-foreground)]">
                            <Badge variant={statusBadgeVariant(sub.status)}>{sub.status}</Badge>
                            {sub.model ? <span className="truncate font-mono">{sub.model}</span> : null}
                            <span className="inline-flex items-center gap-0.5">
                              <MessageSquare className="h-3 w-3" aria-hidden="true" />
                              {sub.eventCount.toLocaleString()}
                            </span>
                            {forkLabel ? <span>{forkLabel}</span> : null}
                          </div>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => onOpenThread(sub.id)}
                          className="shrink-0"
                        >
                          Open
                        </Button>
                      </Card>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
