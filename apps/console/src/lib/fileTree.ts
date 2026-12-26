import type { ProjectFileEntry } from "./projectFiles.js";

/**
 * Pure tree-building and filtering helpers for the right-panel File Manager.
 * React-free so sorting, search filtering, and ancestor expansion stay tested.
 */

export interface FileTreeNode {
  name: string;
  /** Normalized POSIX-style project-relative path. */
  path: string;
  type: "dir" | "file";
  children: FileTreeNode[];
}

export interface FlatTreeRow {
  node: FileTreeNode;
  depth: number;
  expanded: boolean;
}

function normalizePath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

function sortNodes(nodes: FileTreeNode[]): void {
  nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
  for (const n of nodes) {
    if (n.type === "dir") sortNodes(n.children);
  }
}

/** Build a sorted folder-first tree from flat `ProjectFileEntry[]` paths. */
export function buildFileTree(entries: readonly ProjectFileEntry[]): FileTreeNode[] {
  const root: FileTreeNode[] = [];
  const dirMap = new Map<string, FileTreeNode>();

  const ensureDir = (dirPath: string): FileTreeNode => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split("/");
    const name = parts[parts.length - 1] ?? dirPath;
    const node: FileTreeNode = { name, path: dirPath, type: "dir", children: [] };
    dirMap.set(dirPath, node);
    if (parts.length === 1) {
      root.push(node);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join("/"));
      parent.children.push(node);
    }
    return node;
  };

  for (const entry of entries) {
    const clean = normalizePath(entry.path);
    if (!clean) continue;
    if (entry.isDirectory) {
      ensureDir(clean);
      continue;
    }
    const parts = clean.split("/");
    const name = parts[parts.length - 1] ?? clean;
    const fileNode: FileTreeNode = { name, path: clean, type: "file", children: [] };
    if (parts.length === 1) {
      if (!root.some((n) => n.type === "file" && n.path === clean)) {
        root.push(fileNode);
      }
    } else {
      const parent = ensureDir(parts.slice(0, -1).join("/"));
      if (!parent.children.some((n) => n.type === "file" && n.path === clean)) {
        parent.children.push(fileNode);
      }
    }
  }

  sortNodes(root);
  return root;
}

/**
 * Filter a file tree by case-insensitive substring match against node name or
 * full path. Ancestor folders containing any matching descendant are preserved.
 */
export function filterFileTree(nodes: readonly FileTreeNode[], query: string): FileTreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...nodes];
  const out: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.type === "file") {
      if (node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q)) {
        out.push(node);
      }
      continue;
    }
    const matchingChildren = filterFileTree(node.children, q);
    if (
      matchingChildren.length > 0 ||
      node.name.toLowerCase().includes(q) ||
      node.path.toLowerCase().includes(q)
    ) {
      out.push({ ...node, children: matchingChildren.length > 0 ? matchingChildren : node.children });
    }
  }
  return out;
}

/** Return every ancestor folder path for a file path (`a/b/c.ts` → `["a", "a/b"]`). */
export function ancestorFolders(filePath: string): string[] {
  const parts = normalizePath(filePath).split("/");
  if (parts.length <= 1) return [];
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    out.push(parts.slice(0, i).join("/"));
  }
  return out;
}

/** Collect all directory paths in a tree (used to auto-expand during search). */
export function collectAllDirPaths(nodes: readonly FileTreeNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.type === "dir") {
      out.push(node.path);
      out.push(...collectAllDirPaths(node.children));
    }
  }
  return out;
}

/** Flatten visible rows in tree order for rendering. */
export function flattenVisibleTree(
  nodes: readonly FileTreeNode[],
  expanded: ReadonlySet<string>,
  depth = 0,
): FlatTreeRow[] {
  const out: FlatTreeRow[] = [];
  for (const node of nodes) {
    const isExpanded = node.type === "dir" && expanded.has(node.path);
    out.push({ node, depth, expanded: isExpanded });
    if (isExpanded) {
      out.push(...flattenVisibleTree(node.children, expanded, depth + 1));
    }
  }
  return out;
}
