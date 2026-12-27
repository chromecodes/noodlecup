import { formatForkSourceLabel } from "./sessionImport.js";

/**
 * Pure, React-free helpers for the in-thread Subagents UI
 * (docs/bb-and-t3-fork-import-blueprint.md §6.2).
 */

export interface SubagentSummary {
  id: string;
  parentThreadId: string | null;
  title: string;
  status: string;
  model: string | null;
  profileId: string;
  harnessId: string | null;
  updatedAt: number;
  eventCount: number;
  forkSourceJson: string | null;
  depth: number;
}

export interface ThreadSubagentsResponse {
  parent: SubagentSummary | null;
  subagents: SubagentSummary[];
}

export interface SubagentStatusCounts {
  total: number;
  running: number;
  idle: number;
  error: number;
}

export const THREAD_LINK_SCHEME = "noodlecup-thread";

/** Count subagents grouped by normalized status (`running` / `idle` / `error`). */
export function countSubagentsByStatus(subagents: readonly Pick<SubagentSummary, "status">[]): SubagentStatusCounts {
  let running = 0;
  let error = 0;
  let idle = 0;
  for (const s of subagents) {
    const normalized = (s.status ?? "").toLowerCase();
    if (normalized === "running" || normalized === "working" || normalized === "in_progress") {
      running += 1;
    } else if (normalized === "error" || normalized === "failed") {
      error += 1;
    } else {
      idle += 1;
    }
  }
  return { total: subagents.length, running, idle, error };
}

/**
 * Build a deterministic flat ordered list of subagents in depth-first tree
 * order so nested grandchildren stay grouped directly under their parent.
 */
export function orderSubagentTree(subagents: readonly SubagentSummary[]): SubagentSummary[] {
  if (subagents.length <= 1) return [...subagents];
  const byId = new Map<string, SubagentSummary>();
  const childrenByParent = new Map<string, SubagentSummary[]>();
  for (const s of subagents) {
    byId.set(s.id, s);
  }
  const roots: SubagentSummary[] = [];
  for (const s of subagents) {
    if (s.parentThreadId && s.parentThreadId !== s.id && byId.has(s.parentThreadId)) {
      const list = childrenByParent.get(s.parentThreadId) ?? [];
      list.push(s);
      childrenByParent.set(s.parentThreadId, list);
    } else {
      roots.push(s);
    }
  }
  const ordered: SubagentSummary[] = [];
  const visited = new Set<string>();
  const visit = (node: SubagentSummary) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    ordered.push(node);
    const kids = childrenByParent.get(node.id);
    if (kids) {
      for (const kid of kids) visit(kid);
    }
  };
  for (const root of roots) visit(root);
  for (const s of subagents) {
    if (!visited.has(s.id)) visit(s);
  }
  return ordered;
}

/** Safe, concise provenance label for a subagent's `forkSourceJson`. */
export function subagentForkSourceLabel(forkSourceJson: string | null | undefined): string | null {
  return formatForkSourceLabel(forkSourceJson);
}

/** Parse a `noodlecup-thread://<id>` href into a thread ID, or `null`. */
export function parseThreadLinkHref(href: string | undefined | null): string | null {
  if (!href) return null;
  const prefix = `${THREAD_LINK_SCHEME}://`;
  if (!href.startsWith(prefix)) return null;
  const id = href.slice(prefix.length).trim();
  if (!id || id.includes("/") || id.includes("?")) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

const LEGACY_CLONED_LINE_RE = /^([-*]\s+)(.+?)\s+\(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)\s*$/i;

/**
 * Convert legacy plain-text cloned-subagent summary lines
 * (`- Title (<uuid>)`) into clickable `noodlecup-thread://<uuid>` links
 * without touching lines that are already markdown links or non-matching prose.
 */
export function linkifyThreadReferences(markdown: string): string {
  if (!markdown || (!markdown.includes("subagent thread") && !markdown.includes("Cloned ") && !markdown.includes("Backfilled "))) {
    return markdown;
  }
  return markdown
    .split("\n")
    .map((line) => {
      if (line.includes(`${THREAD_LINK_SCHEME}://`)) return line;
      const match = line.match(LEGACY_CLONED_LINE_RE);
      if (!match) return line;
      const [, bullet, title, uuid] = match;
      const safeTitle = (title ?? "").replace(/[\[\]]/g, "");
      return `${bullet}[${safeTitle}](${THREAD_LINK_SCHEME}://${uuid})`;
    })
    .join("\n");
}
