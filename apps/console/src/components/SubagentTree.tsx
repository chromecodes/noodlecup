import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Maximize2 } from "lucide-react";
import {
  collectSubagentTreeExpandableIds,
  flattenVisibleSubagentTree,
  subagentForkSourceLabel,
  subagentOriginBadgeLabel,
  type SubagentStatusCounts,
  type SubagentTreeNode,
} from "../lib/subagents.js";
import { cn } from "../lib/cn.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { Badge } from "./ui/badge.js";

/** Visible subtle zinc guide token for 1px tree connectors (blueprint §7.1). */
export const GUIDE_LINE = "bg-[var(--tree-guide)]";

/** Shared vertical + L/T elbow connector cells for recursive thread/subagent trees. */
export function TreeGuideCells({
  depth,
  isLast,
  ancestorContinues,
}: {
  depth: number;
  isLast: boolean;
  ancestorContinues: readonly boolean[];
}) {
  return (
    <>
      {ancestorContinues.map((continues, level) => (
        <span key={level} aria-hidden className="relative w-4 shrink-0">
          {continues ? <span className={cn("absolute inset-y-0 left-1/2 w-px", GUIDE_LINE)} /> : null}
        </span>
      ))}
      {depth > 0 ? (
        <span aria-hidden className="relative w-4 shrink-0">
          {isLast ? (
            <span className={cn("absolute left-1/2 top-0 h-1/2 w-px", GUIDE_LINE)} />
          ) : (
            <span className={cn("absolute inset-y-0 left-1/2 w-px", GUIDE_LINE)} />
          )}
          <span className={cn("absolute left-1/2 top-1/2 h-px w-1/2", GUIDE_LINE)} />
        </span>
      ) : null}
    </>
  );
}

/** Status → token dot class (pulsing when running) — shared across subagent UIs. */
export function subagentStatusDotClass(status: string): string {
  const normalized = (status ?? "").toLowerCase();
  if (normalized === "running" || normalized === "working" || normalized === "in_progress") {
    return "bg-[var(--success)] animate-pulse";
  }
  if (normalized === "error" || normalized === "failed") {
    return "bg-[var(--destructive)]";
  }
  return "bg-[var(--subtle-foreground)]";
}

/** Status → `Badge` variant, driven by the same normalization as the dots. */
export function subagentStatusBadgeVariant(status: string): "success" | "destructive" | "muted" {
  const normalized = (status ?? "").toLowerCase();
  if (normalized === "running" || normalized === "working" || normalized === "in_progress") return "success";
  if (normalized === "error" || normalized === "failed") return "destructive";
  return "muted";
}

/** Compact running/error/idle count chips shared by the panel and tab headers. */
export function SubagentStatusChips({ counts, className }: { counts: SubagentStatusCounts; className?: string }) {
  return (
    <div className={cn("flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]", className)}>
      {counts.running > 0 ? (
        <span className="inline-flex items-center gap-1">
          <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", subagentStatusDotClass("running"))} />
          {counts.running} running
        </span>
      ) : null}
      {counts.error > 0 ? (
        <span className="inline-flex items-center gap-1 text-[var(--destructive-text)]">
          <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", subagentStatusDotClass("error"))} />
          {counts.error} error
        </span>
      ) : null}
      {counts.idle > 0 ? (
        <span className="inline-flex items-center gap-1">
          <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", subagentStatusDotClass("idle"))} />
          {counts.idle} idle
        </span>
      ) : null}
    </div>
  );
}

const SECONDARY_BUTTON =
  "cursor-pointer rounded px-1.5 py-0.5 text-[10.5px] text-[var(--subtle-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

export interface SubagentTreeProps {
  nodes: readonly SubagentTreeNode[];
  /** Currently selected/open subagent thread id (highlighted row). */
  selectedThreadId?: string | null;
  /** Row click action (default: open the subagent in the Right Panel tab). */
  onSelect: (threadId: string) => void;
  /** Optional per-row "Open full view" action (promote to the main workspace). */
  onOpenFullView?: (threadId: string) => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * Recursive, collapsible subagent tree shared by `ThreadSubagentsPanel` and
 * the Right Panel `SubagentsTab` (blueprint §7.3). Renders IDE/git-style
 * hairline vertical guides + L/T elbows driven purely by
 * `flattenVisibleSubagentTree` metadata — no fragile CSS hacks. All node
 * fields (status, model, counts, provenance) come straight from the live API
 * summary; nothing is hardcoded.
 */
export function SubagentTree({
  nodes,
  selectedThreadId = null,
  onSelect,
  onOpenFullView,
  ariaLabel = "Subagents",
  className,
}: SubagentTreeProps) {
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const rows = useMemo(() => flattenVisibleSubagentTree(nodes, collapsedIds), [nodes, collapsedIds]);
  const expandableIds = useMemo(() => collectSubagentTreeExpandableIds(nodes), [nodes]);
  const anyCollapsed = expandableIds.some((id) => collapsedIds.has(id));
  const anyExpanded = expandableIds.some((id) => !collapsedIds.has(id));

  const toggle = (id: string) => {
    setCollapsedIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const expandAll = () => setCollapsedIds(new Set());
  const collapseAll = () => setCollapsedIds(new Set(expandableIds));

  return (
    <div className={className} aria-label={ariaLabel}>
      {expandableIds.length > 0 ? (
        <div className="flex items-center justify-end gap-1 pb-1 pr-1">
          {anyCollapsed ? (
            <button type="button" onClick={expandAll} className={SECONDARY_BUTTON}>
              Expand all
            </button>
          ) : null}
          {anyExpanded ? (
            <button type="button" onClick={collapseAll} className={SECONDARY_BUTTON}>
              Collapse all
            </button>
          ) : null}
        </div>
      ) : null}

      <div>
        {rows.map(({ node, depth, isLast, ancestorContinues }) => {
          const item = node.item;
          const collapsed = collapsedIds.has(item.id);
          const selected = item.id === selectedThreadId;
          const forkLabel = subagentForkSourceLabel(item.forkSourceJson);
          const originLabel = subagentOriginBadgeLabel(item);
          const isHidden = item.visibility === "hidden";
          return (
            <div key={item.id} className="group/row flex items-stretch">
              <TreeGuideCells depth={depth} isLast={isLast} ancestorContinues={ancestorContinues} />
              {/* Chevron only on expandable rows; spacer keeps siblings aligned */}
              {node.hasChildren ? (
                <button
                  type="button"
                  onClick={() => toggle(item.id)}
                  aria-expanded={!collapsed}
                  aria-label={`${collapsed ? "Expand" : "Collapse"} ${item.title}`}
                  className="inline-flex w-4 shrink-0 cursor-pointer items-center justify-center self-stretch rounded text-[var(--subtle-foreground)] transition outline-none hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                  {collapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>
              ) : (
                <span aria-hidden className="w-4 shrink-0" />
              )}
              <button
                type="button"
                onClick={() => onSelect(item.id)}
                aria-current={selected ? "true" : undefined}
                title={item.title}
                className={cn(
                  "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  selected ? "bg-[var(--surface-selected)]" : "hover:bg-[var(--state-hover)]",
                )}
              >
                <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", subagentStatusDotClass(item.status))} />
                <ProviderIcon harnessId={item.harnessId} className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--foreground)]">{item.title}</span>
                {item.model ? (
                  <span className="hidden shrink-0 font-mono text-[10px] text-[var(--subtle-foreground)] sm:inline">
                    {item.model}
                  </span>
                ) : null}
                {forkLabel ? <Badge variant="outline" className="hidden sm:inline-flex">{forkLabel}</Badge> : null}
                {originLabel ? <Badge variant="outline" className="hidden sm:inline-flex">{originLabel}</Badge> : null}
                {isHidden ? <Badge variant="muted" className="hidden sm:inline-flex">Hidden</Badge> : null}
                <span
                  className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)]"
                  title={`${item.eventCount.toLocaleString()} events`}
                >
                  {item.eventCount.toLocaleString()}
                </span>
              </button>
              {onOpenFullView ? (
                <button
                  type="button"
                  onClick={() => onOpenFullView(item.id)}
                  aria-label={`Open full view: ${item.title}`}
                  title="Open full view"
                  className={cn(
                    "ml-0.5 inline-flex w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] opacity-0 outline-none transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--ring)] group-hover/row:opacity-100",
                    selected && "opacity-100",
                  )}
                >
                  <Maximize2 className="h-3 w-3" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
