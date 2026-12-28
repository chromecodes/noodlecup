import { describe, it, expect, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildProjectGraph,
  buildProjectGraphContext,
  clampMaxFiles,
  detectCommunities,
  extractJsRefs,
  extractMarkdownRefs,
  extractPythonRefs,
  invalidateGraphCache,
  readCachedGraph,
  resolveJsSpecifier,
  resolveMarkdownHref,
  resolvePythonModule,
  resolveWikiTarget,
  storeGraph,
  walkProjectFiles,
} from "./project-graph.js";
import { getOrBuildGraph } from "./project-graph-routes.js";

const dirs: string[] = [];
afterEach(() => {
  invalidateGraphCache();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeTempProject(prefix = "nc-proj-graph-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function writeFile(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

function edgeSet(graph: ReturnType<typeof buildProjectGraph>): Set<string> {
  return new Set(graph.edges.map((e) => `${e.source}->${e.target}:${e.kind}`));
}

// ---------------------------------------------------------------------------
// Walker guards
// ---------------------------------------------------------------------------

describe("walkProjectFiles", () => {
  it("skips node_modules, .git, dist, build, .next, .turbo, coverage", () => {
    const root = makeTempProject();
    writeFile(root, "src/a.ts", "export {};");
    writeFile(root, "node_modules/pkg/index.js", "module.exports = 1;");
    writeFile(root, ".git/config", "[core]");
    writeFile(root, "dist/out.js", "console.log(1);");
    writeFile(root, "build/out.js", "console.log(2);");
    writeFile(root, ".next/x.js", "1;");
    writeFile(root, ".turbo/y.js", "1;");
    writeFile(root, "coverage/lcov.info", "TN:");
    const walk = walkProjectFiles(root, 100);
    expect(walk.files).toEqual(["src/a.ts"]);
    expect(walk.truncated).toBe(false);
  });

  it("rejects a symlink escaping the project root (target files never listed)", () => {
    const root = makeTempProject();
    const outside = makeTempProject();
    writeFile(outside, "secret.txt", "outside");
    writeFile(root, "src/a.ts", "export {};");
    symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));
    symlinkSync(join(root, "src"), join(root, "inside-link"));
    const walk = walkProjectFiles(root, 100);
    // Neither the escaping symlink nor the inside-root one is traversed.
    expect(walk.files).toEqual(["src/a.ts"]);
  });

  it("skips oversize (>512KB) and binary files", () => {
    const root = makeTempProject();
    writeFile(root, "big.ts", "x".repeat(513 * 1024));
    writeFile(root, "bin.ts", "a\u0000b");
    writeFile(root, "logo.png", "\u0000\u0001\u0002fakepng");
    writeFile(root, "ok.ts", "export {};");
    const walk = walkProjectFiles(root, 100);
    expect(walk.files).toEqual(["ok.ts"]);
  });

  it("reports truncation when the file cap is hit and clamps maxFiles", () => {
    const root = makeTempProject();
    for (let i = 0; i < 5; i += 1) writeFile(root, `f${i}.ts`, "export {};");
    expect(walkProjectFiles(root, 3).truncated).toBe(true);
    expect(walkProjectFiles(root, 3).files.length).toBe(3);
    expect(walkProjectFiles(root, 100).truncated).toBe(false);
    expect(clampMaxFiles(undefined)).toBe(600);
    expect(clampMaxFiles(10)).toBe(50);
    expect(clampMaxFiles(99_999)).toBe(1500);
  });
});

// ---------------------------------------------------------------------------
// Extractors + resolution
// ---------------------------------------------------------------------------

describe("extractJsRefs", () => {
  it("captures static imports, re-exports, dynamic imports and require", () => {
    const refs = extractJsRefs([
      'import a from "./a";',
      'import { b } from "../lib/b.js";',
      'import type { T } from "./types";',
      'export { helper } from "./helper";',
      'export * from "./everything";',
      'const lazy = import("./lazy");',
      'const p = require("./legacy");',
      '// import commented from "./nope";',
      "/* import block from \"./also-nope\"; */",
    ].join("\n"));
    const raws = refs.map((r) => r.raw);
    expect(raws).toContain("./a");
    expect(raws).toContain("../lib/b.js");
    expect(raws).toContain("./types");
    expect(raws).toContain("./helper");
    expect(raws).toContain("./everything");
    expect(raws).toContain("./lazy");
    expect(raws).toContain("./legacy");
    expect(raws).not.toContain("./nope");
    expect(raws).not.toContain("./also-nope");
  });
});

describe("extractPythonRefs", () => {
  it("captures module and name-level candidates with relative dots", () => {
    const refs = extractPythonRefs(
      ["from .core import run", "from ..pkg.mod import Thing as T", "import tools.util", "import x, y", ""].join("\n"),
    );
    const raws = refs.map((r) => r.raw);
    expect(raws).toContain(".core");
    expect(raws).toContain(".core.run");
    expect(raws).toContain("..pkg.mod");
    expect(raws).toContain("tools.util");
    expect(raws).toContain("x");
    expect(raws).toContain("y");
  });
});

describe("extractMarkdownRefs", () => {
  it("extracts links and wikilinks, skipping fences and external hrefs", () => {
    const refs = extractMarkdownRefs(
      [
        "[guide](./docs/guide.md#usage)",
        "[sibling](../README.md)",
        "![chart](assets/chart.png)",
        "[[Other Note|alias]]",
        "[[folder/Target#Heading]]",
        "https://example.com",
        "[external](https://example.com/x.md)",
        "```",
        "[[InFence]]",
        "```",
      ].join("\n"),
    );
    const raws = refs.filter((r) => r.kind === "markdown_link").map((r) => r.raw);
    expect(raws).toContain("./docs/guide.md");
    expect(raws).toContain("../README.md");
    expect(raws).toContain("assets/chart.png");
    expect(raws).not.toContain("https://example.com/x.md");
    const wikis = refs.filter((r) => r.kind === "wikilink").map((r) => r.raw);
    expect(wikis).toContain("Other Note");
    expect(wikis).toContain("folder/Target");
    expect(wikis).not.toContain("InFence");
  });
});

describe("resolveJsSpecifier", () => {
  const fileSet = new Set([
    "src/a.ts",
    "src/b.tsx",
    "src/util/index.ts",
    "src/data.json",
    "src/legacy.cjs",
  ]);
  it("resolves exact, extension, index and .js→.ts/.tsx mappings", () => {
    expect(resolveJsSpecifier("./a.ts", "src/main.ts", fileSet)).toBe("src/a.ts");
    expect(resolveJsSpecifier("./a", "src/main.ts", fileSet)).toBe("src/a.ts");
    expect(resolveJsSpecifier("./b.js", "src/main.ts", fileSet)).toBe("src/b.tsx");
    expect(resolveJsSpecifier("./util", "src/main.ts", fileSet)).toBe("src/util/index.ts");
    expect(resolveJsSpecifier("./data.json", "src/main.ts", fileSet)).toBe("src/data.json");
    expect(resolveJsSpecifier("@/a", "src/main.ts", fileSet)).toBe("src/a.ts");
  });
  it("rejects bare specifiers, escapes and unresolved paths", () => {
    expect(resolveJsSpecifier("react", "src/main.ts", fileSet)).toBeNull();
    expect(resolveJsSpecifier("../outside", "src/main.ts", fileSet)).toBeNull();
    expect(resolveJsSpecifier("./missing", "src/main.ts", fileSet)).toBeNull();
  });
});

describe("resolvePythonModule", () => {
  const fileSet = new Set(["pkg/core.py", "pkg/__init__.py", "app.py"]);
  it("resolves relative and absolute module candidates", () => {
    expect(resolvePythonModule(".core", "pkg/main.py", fileSet)).toBe("pkg/core.py");
    expect(resolvePythonModule(".pkg", "app.py", fileSet)).toBe("pkg/__init__.py");
    expect(resolvePythonModule("pkg", "app.py", fileSet)).toBe("pkg/__init__.py");
    expect(resolvePythonModule("app", "pkg/core.py", fileSet)).toBe("app.py");
    expect(resolvePythonModule(".missing", "pkg/core.py", fileSet)).toBeNull();
    expect(resolvePythonModule(".....deep", "pkg/core.py", fileSet)).toBeNull();
  });
});

describe("markdown + wikilink resolution", () => {
  const fileSet = new Set(["docs/guide.md", "README.md", "notes/Target.md"]);
  it("resolves markdown links relative to the source file", () => {
    expect(resolveMarkdownHref("./guide.md", "docs/index.md", fileSet)).toBe("docs/guide.md");
    expect(resolveMarkdownHref("../README.md", "docs/index.md", fileSet)).toBe("README.md");
    expect(resolveMarkdownHref("guide", "docs/index.md", fileSet)).toBe("docs/guide.md");
    expect(resolveMarkdownHref("../missing.md", "docs/index.md", fileSet)).toBeNull();
  });
  it("resolves wikilinks by extensionless path then basename", () => {
    expect(resolveWikiTarget("notes/Target", ["docs/guide.md", "notes/Target.md"])).toBe("notes/Target.md");
    expect(resolveWikiTarget("Target", ["docs/guide.md", "notes/Target.md"])).toBe("notes/Target.md");
    expect(resolveWikiTarget("Absent", ["docs/guide.md"])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Full graph on a synthetic multi-cluster project
// ---------------------------------------------------------------------------

function buildSyntheticProject(): string {
  const root = makeTempProject();
  writeFile(
    root,
    "src/cluster-a/main.ts",
    ['import { helper } from "./helper.js";', 'import data from "./data.json";', 'export type { T } from "./types";', ""].join("\n"),
  );
  writeFile(root, "src/cluster-a/helper.ts", 'import lazy from "@/cluster-a/types";\nexport const helper = 1;\n');
  writeFile(root, "src/cluster-a/types.ts", "export type T = string;\n");
  writeFile(root, "src/cluster-a/data.json", '{"k": 1}\n');
  writeFile(
    root,
    "src/cluster-b/app.py",
    "from .core import run\nfrom ..cluster_a import main\n",
  );
  writeFile(root, "src/cluster-b/core.py", "def run():\n    pass\n");
  writeFile(
    root,
    "docs/overview.md",
    ["# Overview", "", "[Cluster A](../src/cluster-a/main.ts)", "See [[Overview]] and [[missing-note]].", ""].join("\n"),
  );
  writeFile(
    root,
    "docs/details.md",
    ["# Details", "", "Link to [[overview]] page.", ""].join("\n"),
  );
  writeFile(root, "lonely.txt", "no links here\n");
  writeFile(root, "node_modules/dep.js", "module.exports = 1;");
  return root;
}

describe("buildProjectGraph", () => {
  it("extracts real TS (.js→.ts), json, alias, python, markdown and wikilink edges", () => {
    const root = buildSyntheticProject();
    const graph = buildProjectGraph({ projectId: "p1", rootPath: root });
    const edges = edgeSet(graph);
    // TS static import with .js → .ts mapping
    expect(edges.has("src/cluster-a/main.ts->src/cluster-a/helper.ts:import")).toBe(true);
    // json import resolves
    expect(edges.has("src/cluster-a/main.ts->src/cluster-a/data.json:import")).toBe(true);
    // export ... from resolves
    expect(edges.has("src/cluster-a/main.ts->src/cluster-a/types.ts:import")).toBe(true);
    // @/ alias resolves to src/
    expect(edges.has("src/cluster-a/helper.ts->src/cluster-a/types.ts:import")).toBe(true);
    // python relative + cross-package name import (main is a module file)
    expect(edges.has("src/cluster-b/app.py->src/cluster-b/core.py:import")).toBe(true);
    // markdown link resolves relative to the source file
    expect(edges.has("docs/overview.md->src/cluster-a/main.ts:markdown_link")).toBe(true);
    // wikilinks: exact-extensionless + basename; unresolved target → no edge
    expect(edges.has("docs/overview.md->docs/overview.md:wikilink")).toBe(false);
    expect(edges.has("docs/details.md->docs/overview.md:wikilink")).toBe(true);
    // node_modules never enters the graph
    expect(graph.nodes.some((n) => n.path.includes("node_modules"))).toBe(false);
    // no fabricated edges: every edge endpoint is a node
    for (const e of graph.edges) {
      expect(graph.nodes.some((n) => n.id === e.source)).toBe(true);
      expect(graph.nodes.some((n) => n.id === e.target)).toBe(true);
    }
    // hub: types.ts is imported twice (helper + main), helper imports it too → highest degree in cluster-a
    const types = graph.nodes.find((n) => n.path === "src/cluster-a/types.ts")!;
    expect(types.inDegree).toBeGreaterThanOrEqual(2);
    // lonely.txt has no edges → isolated
    const lonely = graph.nodes.find((n) => n.path === "lonely.txt")!;
    expect(lonely.degree).toBe(0);
    expect(graph.stats.isolatedFiles).toBeGreaterThanOrEqual(1);
    expect(graph.stats.totalFiles).toBe(9); // 8 real files + lonely.txt, node_modules excluded
    expect(graph.truncated).toBe(false);
  });

  it("clusters connected files deterministically and labels by dominant folder", () => {
    const root = buildSyntheticProject();
    const g1 = buildProjectGraph({ projectId: "p1", rootPath: root });
    const g2 = buildProjectGraph({ projectId: "p1", rootPath: root });
    // Determinism: identical output across runs
    expect(JSON.stringify(g1.nodes)).toBe(JSON.stringify(g2.nodes));
    expect(JSON.stringify(g1.clusters)).toBe(JSON.stringify(g2.clusters));
    // The two TS cluster-a files + json + types form one community; python pair another.
    const main = g1.nodes.find((n) => n.path === "src/cluster-a/main.ts")!;
    const helper = g1.nodes.find((n) => n.path === "src/cluster-a/helper.ts")!;
    expect(main.clusterId).not.toBe("");
    expect(main.clusterId).toBe(helper.clusterId);
    const app = g1.nodes.find((n) => n.path === "src/cluster-b/app.py")!;
    const core = g1.nodes.find((n) => n.path === "src/cluster-b/core.py")!;
    expect(app.clusterId).not.toBe("");
    expect(app.clusterId).toBe(core.clusterId);
    expect(app.clusterId).not.toBe(main.clusterId);
    // Cluster records: nodeCount >= 2, hub is a member, label non-empty
    const cluster = g1.clusters.find((c) => c.id === main.clusterId)!;
    expect(cluster.nodeCount).toBeGreaterThanOrEqual(2);
    expect(cluster.label.length).toBeGreaterThan(0);
    expect(g1.nodes.some((n) => n.id === cluster.hubNodeId && n.clusterId === cluster.id)).toBe(true);
    // details→overview wikilink puts both docs in one community
    const details = g1.nodes.find((n) => n.path === "docs/details.md")!;
    const overview = g1.nodes.find((n) => n.path === "docs/overview.md")!;
    expect(details.clusterId).toBe(overview.clusterId);
    // isolated files are unclustered
    const lonely = g1.nodes.find((n) => n.path === "lonely.txt")!;
    expect(lonely.clusterId).toBe("");
  });

  it("honors maxFiles truncation honestly (cap clamped to [50, 1500])", () => {
    const root = makeTempProject();
    for (let i = 0; i < 60; i += 1) writeFile(root, `gen/mod${i}.ts`, "export {};");
    const graph = buildProjectGraph({ projectId: "p1", rootPath: root, maxFiles: 50 });
    expect(graph.stats.totalFiles).toBe(50);
    expect(graph.truncated).toBe(true);
    expect(graph.stats.truncated).toBe(true);
    expect(clampMaxFiles(3)).toBe(50);
  });
});

describe("detectCommunities", () => {
  it("groups two connected pairs and leaves isolated nodes unclustered", () => {
    const paths = ["a", "b", "c", "d", "e"];
    const adjacency = new Map([
      ["a", [{ to: "b", weight: 1 }, { to: "c", weight: 1 }]],
      ["b", [{ to: "a", weight: 1 }, { to: "c", weight: 1 }]],
      ["c", [{ to: "a", weight: 1 }, { to: "b", weight: 1 }]],
      ["d", [{ to: "e", weight: 2 }]],
      ["e", [{ to: "d", weight: 2 }]],
    ]);
    const result = detectCommunities(paths, adjacency);
    expect(result.get("a")).toBe(result.get("b"));
    expect(result.get("a")).toBe(result.get("c"));
    expect(result.get("d")).toBe(result.get("e"));
    expect(result.get("a")).not.toBe(result.get("d"));
  });
});

// ---------------------------------------------------------------------------
// N-hop context (local-search seam)
// ---------------------------------------------------------------------------

describe("buildProjectGraphContext", () => {
  it("returns 1-hop neighbors, incident edges, and cluster peers", () => {
    const root = buildSyntheticProject();
    const graph = buildProjectGraph({ projectId: "p1", rootPath: root });
    const ctx = buildProjectGraphContext(graph, "src/cluster-a/main.ts", 1);
    expect(ctx).not.toBeNull();
    const ids = ctx!.neighbors.map((n) => n.id).sort();
    expect(ids).toContain("src/cluster-a/helper.ts");
    expect(ids).toContain("src/cluster-a/data.json");
    expect(ids).toContain("src/cluster-a/types.ts");
    // every context edge touches the center or a neighbor
    const include = new Set(["src/cluster-a/main.ts", ...ids]);
    for (const e of ctx!.edges) {
      expect(include.has(e.source)).toBe(true);
      expect(include.has(e.target)).toBe(true);
    }
    // cluster peers: same cluster, not center/neighbors
    for (const peer of ctx!.clusterPeers) {
      expect(peer.clusterId).toBe(ctx && graph.nodes.find((n) => n.id === ctx.center)!.clusterId);
      expect(include.has(peer.id)).toBe(false);
    }
  });

  it("expands transitively at 2 hops and clamps hops", () => {
    const root = buildSyntheticProject();
    const graph = buildProjectGraph({ projectId: "p1", rootPath: root });
    const oneHop = buildProjectGraphContext(graph, "docs/details.md", 1)!;
    expect(oneHop.neighbors.map((n) => n.id)).toEqual(["docs/overview.md"]);
    const twoHop = buildProjectGraphContext(graph, "docs/details.md", 2)!;
    // 2-hop from details reaches overview's markdown-link target main.ts
    expect(twoHop.neighbors.some((n) => n.id === "src/cluster-a/main.ts")).toBe(true);
    expect(twoHop.hops).toBe(2);
    expect(buildProjectGraphContext(graph, "docs/details.md", 99)!.hops).toBe(2);
    // unknown path → null
    expect(buildProjectGraphContext(graph, "nope.ts", 1)).toBeNull();
    // isolated node: empty neighbors, no peers
    const lonelyCtx = buildProjectGraphContext(graph, "lonely.txt", 2)!;
    expect(lonelyCtx.neighbors).toEqual([]);
    expect(lonelyCtx.clusterPeers).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// TTL cache + route-level getOrBuildGraph
// ---------------------------------------------------------------------------

describe("graph cache", () => {
  it("caches by project+maxFiles, honors refresh, and isolates keys", () => {
    const rootA = buildSyntheticProject();
    const graphA = buildProjectGraph({ projectId: "pA", rootPath: rootA });
    storeGraph(graphA, 600);
    expect(readCachedGraph("pA", 600)).toBeDefined();
    expect(readCachedGraph("pA", 1500)).toBeUndefined();
    expect(readCachedGraph("pB", 600)).toBeUndefined();
    // getOrBuildGraph serves the cache unless refresh=true
    const { graph: served, fromCache } = getOrBuildGraph("pA", rootA, 600, false);
    expect(fromCache).toBe(true);
    expect(served).toBe(graphA);
    const { graph: refreshed, fromCache: refreshedFromCache } = getOrBuildGraph("pA", rootA, 600, true);
    expect(refreshedFromCache).toBe(false);
    expect(refreshed.projectId).toBe("pA");
  });
});

describe("gitignore, package & virtualenv exclusions", () => {
  it("excludes package manifests, lockfiles, Python venvs, and .gitignore entries", () => {
    const root = mkdtempSync(join(tmpdir(), "nc-graph-ignore-"));
    dirs.push(root);
    writeFile(root, ".gitignore", "ignored_dir/\n*.log\n");
    writeFile(root, "src/index.ts", "import { x } from './util';\nexport const y = x;\n");
    writeFile(root, "src/util.ts", "export const x = 1;\n");
    writeFile(root, "package.json", '{"name":"demo"}');
    writeFile(root, "package-lock.json", "{}");
    writeFile(root, "pnpm-lock.yaml", "");
    writeFile(root, "Cargo.lock", "");
    writeFile(root, "requirements.txt", "flask\n");
    writeFile(root, ".venv/lib/python3.12/site-packages/pkg.py", "x = 1\n");
    writeFile(root, "venv/bin/activate", "");
    writeFile(root, "__pycache__/util.cpython-312.pyc", "x");
    writeFile(root, "ignored_dir/secret.ts", "export const s = 1;\n");
    writeFile(root, "debug.log", "hello\n");

    const init = spawnSync("git", ["init", "-q"], { cwd: root });
    expect(init.status).toBe(0);

    const graph = buildProjectGraph({ projectId: "pIgnore", rootPath: root });
    const paths = graph.nodes.map((n) => n.path);
    expect(paths).toContain("src/index.ts");
    expect(paths).toContain("src/util.ts");
    for (const excluded of [
      "package.json",
      "package-lock.json",
      "pnpm-lock.yaml",
      "Cargo.lock",
      "requirements.txt",
      ".gitignore",
      ".venv/lib/python3.12/site-packages/pkg.py",
      "venv/bin/activate",
      "__pycache__/util.cpython-312.pyc",
      "ignored_dir/secret.ts",
      "debug.log",
    ]) {
      expect(paths, excluded).not.toContain(excluded);
    }
  });
});
