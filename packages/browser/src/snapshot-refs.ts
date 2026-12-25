/**
 * Pure helpers for token-tight accessibility snapshots with ephemeral element
 * refs (`@e1`, `@e2`, ...). Refs are tracked per snapshot and invalidated on
 * navigation so stale refs cannot be mistaken for selectors.
 */
import type { BrowserTabInfo, SnapshotNode, SnapshotResult } from "./types.js";

const ELEMENT_REF_RE = /^\[?@?(e\d+)\]?$/;

/** True when the raw value looks like an element ref (`e1`, `@e1`, `[e1]`). */
export function isElementRef(value: string): boolean {
  return ELEMENT_REF_RE.test(value.trim());
}

/** Normalize a compact/raw/bracketed element ref to its canonical `eN` form. */
export function stripCompactRef(ref: string): string {
  const trimmed = ref.trim();
  const match = ELEMENT_REF_RE.exec(trimmed);
  if (match?.[1]) return match[1];
  return trimmed;
}

/** Render an element ref in the compact `@eN` form used by compact snapshots. */
export function compactRef(ref: string): string {
  const trimmed = ref.trim();
  const canonical = stripCompactRef(trimmed);
  if (canonical && canonical !== trimmed) return `@${canonical}`;
  if (trimmed.startsWith("@")) return trimmed;
  return `@${trimmed}`;
}

export interface CompactSnapshotNode {
  ref: string;
  role: string;
  name?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  href?: string;
  depth: number;
}

export interface CompactSnapshot {
  url: string;
  title: string;
  nodes: CompactSnapshotNode[];
  nodeCount: number;
  /** Newline-separated accessibility lines using `@eN` refs (token-tight). */
  text: string;
}

/** Format one compact snapshot node as a single accessible line. */
export function formatCompactSnapshotNode(node: SnapshotNode | CompactSnapshotNode): string {
  const depth = Number.isFinite(node.depth) ? Math.max(0, Math.trunc(node.depth)) : 0;
  const indent = "  ".repeat(Math.max(0, depth - 1));
  const ref = compactRef(node.ref);
  const parts = [ref, node.role || "element"];
  if (node.name) parts.push(JSON.stringify(node.name));
  if (node.value) parts.push(`value=${JSON.stringify(node.value)}`);
  if (node.checked === true) parts.push("[checked]");
  if (node.disabled === true) parts.push("[disabled]");
  if (node.href) parts.push(node.href);
  return `${indent}${parts.join(" ")}`;
}

/** Build a compact snapshot (in `@eN` refs) from a driver SnapshotResult. */
export function buildCompactSnapshot(
  snapshot: Pick<SnapshotResult, "nodes"> & { tab?: Pick<BrowserTabInfo, "url" | "title"> },
): CompactSnapshot {
  const nodes: CompactSnapshotNode[] = snapshot.nodes.map((node) => ({
    ref: compactRef(node.ref),
    role: node.role,
    ...(node.name !== undefined ? { name: node.name } : {}),
    ...(node.value !== undefined ? { value: node.value } : {}),
    ...(node.checked !== undefined ? { checked: node.checked } : {}),
    ...(node.disabled !== undefined ? { disabled: node.disabled } : {}),
    ...(node.href !== undefined ? { href: node.href } : {}),
    depth: node.depth,
  }));
  const text = nodes.map((node) => formatCompactSnapshotNode(node)).join("\n");
  return {
    url: snapshot.tab?.url ?? "",
    title: snapshot.tab?.title ?? "",
    nodes,
    nodeCount: nodes.length,
    text,
  };
}

/**
 * Tracks live snapshot refs per tab and remembers refs invalidated by
 * navigation so stale refs can be rejected with a clear error.
 */
export class SnapshotRefRegistry {
  private readonly live = new Map<string, Map<string, SnapshotNode>>();
  private readonly stale = new Set<string>();
  private lastTabKey: string | null = null;

  /** Record the latest snapshot refs for a tab (replaces its previous refs). */
  record(
    snapshot: Pick<SnapshotResult, "nodes"> & { tab?: Pick<BrowserTabInfo, "id"> },
    tabId?: string,
  ): void {
    const key = tabId ?? snapshot.tab?.id ?? "active";
    const next = new Map<string, SnapshotNode>();
    for (const node of snapshot.nodes) {
      if (!isElementRef(node.ref)) continue;
      const canonical = stripCompactRef(node.ref);
      next.set(canonical, node);
      this.stale.delete(canonical);
    }
    const previous = this.live.get(key);
    if (previous) {
      for (const oldRef of previous.keys()) {
        if (!next.has(oldRef)) this.stale.add(oldRef);
      }
    }
    this.live.set(key, next);
    this.lastTabKey = key;
  }

  /** Resolve a live snapshot node by ref for the given (or most recent) tab. */
  lookup(ref: string, tabId?: string): SnapshotNode | undefined {
    if (!isElementRef(ref)) return undefined;
    const canonical = stripCompactRef(ref);
    const key = tabId ?? this.lastTabKey ?? "active";
    return this.live.get(key)?.get(canonical);
  }

  /** True when the ref belonged to an invalidated snapshot and is not live again. */
  isStale(ref: string, tabId?: string): boolean {
    if (!isElementRef(ref)) return false;
    const canonical = stripCompactRef(ref);
    if (this.lookup(ref, tabId)) return false;
    return this.stale.has(canonical);
  }

  /** Invalidate every live ref (navigation, tab close, new page). */
  invalidate(): void {
    for (const map of this.live.values()) {
      for (const ref of map.keys()) this.stale.add(ref);
    }
    this.live.clear();
    this.lastTabKey = null;
  }

  /** Number of live refs currently tracked. */
  size(): number {
    let total = 0;
    for (const map of this.live.values()) total += map.size;
    return total;
  }
}
