import { describe, expect, it } from "vitest";
import {
  ancestorFolders,
  buildFileTree,
  collectAllDirPaths,
  filterFileTree,
  flattenVisibleTree,
} from "./fileTree.js";

const sampleEntries = [
  { path: "README.md", name: "README.md" },
  { path: "src/index.ts", name: "index.ts" },
  { path: "src/lib/utils.ts", name: "utils.ts" },
  { path: "docs/plan.md", name: "plan.md" },
  { path: "package.json", name: "package.json" },
];

describe("buildFileTree", () => {
  it("puts folders first and sorts alphabetically at every level", () => {
    const tree = buildFileTree(sampleEntries);
    expect(tree.map((n) => `${n.type}:${n.name}`)).toEqual([
      "dir:docs",
      "dir:src",
      "file:package.json",
      "file:README.md",
    ]);
    const src = tree[1]!;
    expect(src.children.map((n) => `${n.type}:${n.name}`)).toEqual([
      "dir:lib",
      "file:index.ts",
    ]);
  });

  it("deduplicates duplicate file entries", () => {
    const tree = buildFileTree([
      { path: "src/a.ts", name: "a.ts" },
      { path: "src/a.ts", name: "a.ts" },
    ]);
    expect(tree[0]!.children).toHaveLength(1);
  });
});

describe("filterFileTree", () => {
  it("preserves ancestor folders of matching descendants", () => {
    const tree = buildFileTree(sampleEntries);
    const filtered = filterFileTree(tree, "utils");
    expect(filtered.map((n) => n.path)).toEqual(["src"]);
    expect(filtered[0]!.children.map((n) => n.path)).toEqual(["src/lib"]);
    expect(filtered[0]!.children[0]!.children.map((n) => n.path)).toEqual(["src/lib/utils.ts"]);
  });

  it("returns empty array when nothing matches", () => {
    const tree = buildFileTree(sampleEntries);
    expect(filterFileTree(tree, "nonexistent-xyz")).toEqual([]);
  });
});

describe("ancestorFolders & flattenVisibleTree", () => {
  it("returns parent folder chain", () => {
    expect(ancestorFolders("src/lib/utils.ts")).toEqual(["src", "src/lib"]);
    expect(ancestorFolders("README.md")).toEqual([]);
  });

  it("flattens only expanded directories", () => {
    const tree = buildFileTree(sampleEntries);
    const collapsedRows = flattenVisibleTree(tree, new Set());
    expect(collapsedRows.map((r) => r.node.path)).toEqual([
      "docs",
      "src",
      "package.json",
      "README.md",
    ]);
    const expandedRows = flattenVisibleTree(tree, new Set(["src"]));
    expect(expandedRows.map((r) => `${r.depth}:${r.node.path}`)).toEqual([
      "0:docs",
      "0:src",
      "1:src/lib",
      "1:src/index.ts",
      "0:package.json",
      "0:README.md",
    ]);
    expect(collectAllDirPaths(tree)).toEqual(["docs", "src", "src/lib"]);
  });
});
