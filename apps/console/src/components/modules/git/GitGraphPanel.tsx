import { useMemo, useState } from "react";
import { GitCommitHorizontal, Tag } from "lucide-react";
import type { GitRef, GitStatus, ProjectGitGraph, ProjectRecord } from "@noodlecup/domain";
import {
  assignGitGraphLanes,
  filterCommits,
  formatRelativeTime,
  type GitGraphSegment,
  type GitGraphRow,
} from "../../../lib/gitGraph.js";
import { Badge } from "../../ui/badge.js";
import { Input } from "../../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../../ui/select.js";
import { useGitModule } from "./GitModuleContext.js";

const LANE_WIDTH = 18;
const LANE_PAD = 10;
const ROW_HEIGHT = 30;
const DOT_RADIUS = 4;

/** One commit row's lane cell: rails, curves, and the dot, drawn as SVG. */
function LaneCell({ row, isHead }: { row: GitGraphRow; isHead: boolean }) {
  const height = ROW_HEIGHT;
  const width = LANE_PAD + row.maxLanes * LANE_WIDTH;
  const x = (l: number) => LANE_PAD + l * LANE_WIDTH;
  const midY = height / 2;
  return (
    <svg
      aria-hidden
      className="shrink-0 self-stretch"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
    >
      {row.segments.map((segment, i) => {
        if (segment.kind === "pass" || segment.kind === "in") {
          return (
            <line
              key={i}
              x1={x(segment.lane)}
              y1={0}
              x2={x(segment.lane)}
              y2={segment.kind === "pass" ? height : midY}
              stroke={row.colorVar}
              strokeWidth={1.5}
            />
          );
        }
        // fork/merge: vertical-tangent cubic from the dot down into the
        // parent's lane, landing exactly at the next row's top edge.
        const x1 = x(segment.fromLane);
        const x2 = x(segment.lane);
        const d = `M ${x1} ${midY} C ${x1} ${midY + height / 4}, ${x2} ${midY + height / 4}, ${x2} ${height}`;
        return <path key={i} d={d} fill="none" stroke={row.colorVar} strokeWidth={1.5} />;
      })}
      <circle
        cx={x(row.lane)}
        cy={midY}
        r={DOT_RADIUS}
        fill={row.colorVar}
        stroke={isHead ? "var(--foreground)" : "none"}
        strokeWidth={isHead ? 1.5 : 0}
      />
    </svg>
  );
}

function RefBadges({ refs }: { refs: GitRef[] }) {
  if (refs.length === 0) return null;
  return (
    <span className="inline-flex shrink-0 flex-wrap items-center gap-1">
      {refs.map((ref) => (
        <Badge
          key={`${ref.kind}:${ref.name}`}
          variant={ref.kind === "head" ? "accent" : ref.kind === "branch" ? "muted" : "outline"}
          className="gap-0.5 px-1.5 py-0 text-[10px]"
        >
          {ref.kind === "tag" ? <Tag className="h-2.5 w-2.5" aria-hidden /> : null}
          {ref.kind === "head" ? `HEAD → ${ref.name}` : ref.name}
        </Badge>
      ))}
    </span>
  );
}

/**
 * History Graph panel (blueprint §4): lane-routed commit graph from the
 * project's fetched `ProjectGitGraph` — deterministic lanes colored with theme
 * `--chart-*` tokens, a branch filter, and commit search. Strictly
 * data-driven: nothing is synthesized beyond the lane layout itself.
 */
export function GitGraphPanel({
  project,
  status,
  graph,
  loading,
}: {
  project: ProjectRecord;
  status: GitStatus | null;
  graph: ProjectGitGraph | null;
  loading: boolean;
}) {
  const { graphBranch, setGraphBranch } = useGitModule();
  const [commitQuery, setCommitQuery] = useState("");

  const rows = useMemo(() => (graph ? assignGitGraphLanes(graph.commits) : []), [graph]);
  const visibleRows = useMemo(
    () => (commitQuery.trim().length === 0 ? rows : filterCommits(graph?.commits ?? [], commitQuery)
      .map((commit) => rows.find((row) => row.commit.hash === commit.hash))
      .filter((row): row is GitGraphRow => row !== undefined)),
    [rows, graph?.commits, commitQuery],
  );

  const branchItems = useMemo(() => {
    const items = [{ value: "", label: "All branches" }];
    for (const branch of graph?.branches ?? []) {
      items.push({ value: branch, label: branch });
    }
    return items;
  }, [graph?.branches]);

  if (loading && !graph) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <p className="text-xs text-[var(--muted-foreground)]">Reading history…</p>
      </div>
    );
  }

  if (!graph || !graph.isGitRepo) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
        <GitCommitHorizontal className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm text-[var(--muted-foreground)]">No git history available for {project.name}.</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] px-3 py-2">
        <Select
          value={graphBranch}
          items={toSelectItems(branchItems)}
          onValueChange={(next) => {
            if (typeof next === "string") setGraphBranch(next);
          }}
        >
          <SelectTrigger aria-label="Filter graph by branch" className="h-7 w-44 text-xs">
            <SelectValue placeholder="All branches" />
          </SelectTrigger>
          <SelectContent>
            {branchItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          value={commitQuery}
          onChange={(e) => setCommitQuery(e.target.value)}
          placeholder="Search commits (hash, subject, author, ref)…"
          aria-label="Search commits"
          className="h-7 w-56 text-xs"
        />
        <span className="ml-auto font-mono text-[11px] text-[var(--subtle-foreground)]">
          {visibleRows.length === graph.commits.length
            ? `${graph.commits.length} commit${graph.commits.length === 1 ? "" : "s"}`
            : `${visibleRows.length} of ${graph.commits.length} commits`}
          {graph.truncated ? " · truncated" : ""}
        </span>
      </div>
      {graph.truncated ? (
        <p className="shrink-0 bg-[var(--surface-warning)] px-3 py-1 text-[11px] text-[var(--warning-text)]">
          Showing the newest {graph.commits.length} commits — older history is not loaded.
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {visibleRows.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-[var(--muted-foreground)]">No commits match.</p>
        ) : (
          <ul>
            {visibleRows.map((row) => (
              <li
                key={row.commit.hash}
                className="flex items-stretch border-b border-[var(--border-hairline)] last:border-b-0"
              >
                <LaneCell row={row} isHead={row.commit.hash === graph.commits[0]?.hash} />
                <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 py-1 pr-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="min-w-0 flex-1 truncate text-[13px] text-[var(--foreground)]"
                      title={row.commit.subject}
                    >
                      {row.commit.subject}
                    </span>
                    <RefBadges refs={row.commit.refs} />
                  </div>
                  <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-[var(--muted-foreground)]">
                    <span className="shrink-0">{row.commit.shortHash}</span>
                    <span className="min-w-0 truncate">{row.commit.author}</span>
                    <span className="shrink-0 text-[var(--subtle-foreground)]" title={row.commit.authorDate}>
                      {formatRelativeTime(row.commit.authorDate)}
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {status?.detached ? (
        <p className="shrink-0 border-t border-[var(--border-hairline)] px-3 py-1.5 text-[11px] text-[var(--warning-text)]">
          HEAD is detached — checkout a branch to continue here.
        </p>
      ) : null}
    </div>
  );
}
