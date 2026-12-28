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
  visibility?: string | null;
  notifyParent?: string | null;
  originKind?: string | null;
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

// ---------------------------------------------------------------------------
// Recursive tree model (blueprint §7.2)
// ---------------------------------------------------------------------------

/** A node in the recursive subagent tree (blueprint §7.2). */
export interface SubagentTreeNode {
  item: SubagentSummary;
  children: SubagentTreeNode[];
  /** Total number of descendants below this node (children + grandchildren…). */
  descendantCount: number;
  hasChildren: boolean;
}

/** One visible row of the flattened tree, with connector-line metadata. */
export interface SubagentTreeRow {
  node: SubagentTreeNode;
  /** Nesting depth (0 = top level). */
  depth: number;
  /** True when this node is the last visible child among its siblings. */
  isLast: boolean;
  /**
   * Per-ancestor-level guide flags (length === depth): `ancestorContinues[i]`
   * is true when the ancestor at level `i` still has visible rows below this
   * row, so the UI draws that ancestor's vertical connector through this row.
   */
  ancestorContinues: boolean[];
}

interface TreeBuildIndex {
  byId: Map<string, SubagentSummary>;
  /** Insertion order for the deterministic tiebreak. */
  index: Map<string, number>;
}

function indexSubagents(subagents: readonly SubagentSummary[]): TreeBuildIndex {
  const byId = new Map<string, SubagentSummary>();
  const index = new Map<string, number>();
  subagents.forEach((s, i) => {
    if (!byId.has(s.id)) {
      byId.set(s.id, s);
      index.set(s.id, i);
    }
  });
  return { byId, index };
}

/** Deterministic sibling order: `updatedAt` ascending, insertion order on ties. */
function siblingComparator(index: Map<string, number>) {
  return (a: SubagentSummary, b: SubagentSummary): number => {
    if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
    return (index.get(a.id) ?? 0) - (index.get(b.id) ?? 0);
  };
}

/**
 * Build the recursive subagent tree (blueprint §7.2):
 * - Siblings order deterministically by `updatedAt` ascending (insertion order
 *   on ties).
 * - Orphans (missing or self `parentThreadId`) become top-level roots.
 * - Cycle-guarded via a `visited` set: nodes inside a parent cycle are
 *   promoted to top level instead of recursing forever.
 * - Duplicate ids dedupe to the first occurrence.
 */
export function buildSubagentTree(subagents: readonly SubagentSummary[]): SubagentTreeNode[] {
  const { byId, index } = indexSubagents(subagents);
  const compare = siblingComparator(index);

  const childrenOf = new Map<string, SubagentSummary[]>();
  const roots: SubagentSummary[] = [];
  for (const s of byId.values()) {
    const parent = s.parentThreadId;
    if (parent && parent !== s.id && byId.has(parent)) {
      const list = childrenOf.get(parent) ?? [];
      list.push(s);
      childrenOf.set(parent, list);
    } else {
      roots.push(s);
    }
  }
  for (const list of childrenOf.values()) list.sort(compare);
  roots.sort(compare);

  const visited = new Set<string>();
  const buildNode = (item: SubagentSummary): SubagentTreeNode => {
    visited.add(item.id);
    const children = (childrenOf.get(item.id) ?? [])
      .filter((child) => !visited.has(child.id))
      .map(buildNode);
    const descendantCount = children.reduce((acc, child) => acc + child.descendantCount + 1, 0);
    return { item, children, descendantCount, hasChildren: children.length > 0 };
  };

  const nodes = roots.map(buildNode);
  // Cycle members are unreachable from any root: promote them to top level
  // (the visited guard keeps their descendants from re-entering the tree).
  for (const s of byId.values()) {
    if (!visited.has(s.id)) nodes.push(buildNode(s));
  }
  return nodes;
}

/**
 * Flatten a subagent tree into visible rows with connector metadata
 * (blueprint §7.2). Collapsed nodes hide their entire subtree. Rows render
 * depth guide cells from `ancestorContinues` plus an L/T elbow from `isLast`.
 */
export function flattenVisibleSubagentTree(
  nodes: readonly SubagentTreeNode[],
  collapsedIds: ReadonlySet<string>,
): SubagentTreeRow[] {
  const rows: SubagentTreeRow[] = [];
  const walk = (list: readonly SubagentTreeNode[], depth: number, inherited: boolean[]): void => {
    list.forEach((node, i) => {
      const isLast = i === list.length - 1;
      // Rows at this depth carry flags for ancestor levels 0..depth-1; the
      // immediate-parent flag is this row's own `!isLast` (its parent's guide
      // continues below it exactly when it is not the last sibling).
      const ancestorContinues = depth === 0 ? [] : [...inherited, !isLast];
      rows.push({ node, depth, isLast, ancestorContinues });
      if (node.children.length > 0 && !collapsedIds.has(node.item.id)) {
        walk(node.children, depth + 1, ancestorContinues);
      }
    });
  };
  walk(nodes, 0, []);
  return rows;
}

/** Every node id in the tree that has children (for Expand all / Collapse all). */
export function collectSubagentTreeExpandableIds(nodes: readonly SubagentTreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (list: readonly SubagentTreeNode[]): void => {
    for (const node of list) {
      if (node.children.length > 0) {
        ids.push(node.item.id);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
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

/**
 * Monochrome origin badge label driven purely by live provenance fields.
 * Returns `null` when an imported row already carries a more specific fork label
 * (e.g. `bb` / `t3`) so badges stay clean and non-redundant.
 */
export function subagentOriginBadgeLabel(
  item: Pick<SubagentSummary, "originKind" | "forkSourceJson">,
): string | null {
  if (item.originKind === "spawn") return "Spawned";
  if (item.originKind === "import" && !subagentForkSourceLabel(item.forkSourceJson)) return "Imported";
  return null;
}

export type NoticeTextSegment =
  | { kind: "text"; text: string }
  | { kind: "thread_link"; label: string; threadId: string };

const NOTICE_THREAD_LINK_RE = /\[([^\[\]]+)\]\((noodlecup-thread:\/\/[^\s)]+)\)/g;

/** Split a system notice string into plain text and clickable `noodlecup-thread://<id>` segments. */
export function splitNoticeThreadLinks(text: string): NoticeTextSegment[] {
  if (!text || !text.includes(`${THREAD_LINK_SCHEME}://`)) {
    return [{ kind: "text", text }];
  }
  const segments: NoticeTextSegment[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(NOTICE_THREAD_LINK_RE)) {
    const start = match.index ?? 0;
    const raw = match[0] ?? "";
    const label = match[1] ?? "";
    const href = match[2] ?? "";
    const threadId = parseThreadLinkHref(href);
    if (!threadId) continue;
    if (start > lastIndex) {
      segments.push({ kind: "text", text: text.slice(lastIndex, start) });
    }
    segments.push({ kind: "thread_link", label, threadId });
    lastIndex = start + raw.length;
  }
  if (lastIndex < text.length) {
    segments.push({ kind: "text", text: text.slice(lastIndex) });
  }
  return segments.length > 0 ? segments : [{ kind: "text", text }];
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
