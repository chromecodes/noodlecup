import { describe, it, expect } from "vitest";
import type { ProjectGraph } from "@noodlecup/domain";
import {
  buildNeighborhood,
  clusterColorVar,
  CLUSTER_COLOR_VARS,
  computeClusterLayout,
  filterProjectGraph,
  hashUnit,
} from "./vaultGraph.js";

function makeNode(id: string, clusterId = "", degree = 0): ProjectGraph["nodes"][number] {
  return {
    id,
    path: id,
    name: id.split("/").pop() ?? id,
    folder: id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "",
    ext: ".ts",
    kind: "code",
    sizeBytes: 10,
    clusterId,
    clusterLabel: clusterId ? `cluster ${clusterId}` : "",
    degree,
    inDegree: degree,
    outDegree: 0,
  };
}

function makeGraph(): ProjectGraph {
  // a-b-c in cluster c0; d-e in cluster c1; f isolated; g isolated.
  return {
    projectId: "p",
    rootPath: "/tmp/p",
    nodes: [
      makeNode("a.ts", "c0", 2),
      makeNode("b.ts", "c0", 2),
      makeNode("c.ts", "c0", 2),
      makeNode("d.ts", "c1", 1),
      makeNode("e.ts", "c1", 1),
      makeNode("f.png", "", 0),
      makeNode("g.md", "", 0),
    ],
    edges: [
      { source: "a.ts", target: "b.ts", kind: "import", weight: 1 },
      { source: "b.ts", target: "c.ts", kind: "import", weight: 2 },
      { source: "d.ts", target: "e.ts", kind: "import", weight: 1 },
      { source: "a.ts", target: "a.md", kind: "markdown_link", weight: 1 }, // dangling by filter
    ],
    clusters: [
      { id: "c0", label: "src", nodeCount: 3, dominantFolder: "src", hubNodeId: "a.ts" },
      { id: "c1", label: "lib", nodeCount: 2, dominantFolder: "lib", hubNodeId: "d.ts" },
    ],
    stats: { totalFiles: 7, totalEdges: 4, isolatedFiles: 2, truncated: false, scannedAt: 0 },
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// Cluster colors
// ---------------------------------------------------------------------------

describe("CLUSTER_COLOR_VARS", () => {
  it("contains unique --chart-* token names present in theme.css", () => {
    const names = CLUSTER_COLOR_VARS.map((v) => v);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name.startsWith("--chart-")).toBe(true);
      expect(name).toBe(name.toLowerCase());
    }
  });

  it("cycles deterministically and falls back to muted", () => {
    expect(clusterColorVar(0)).toBe(CLUSTER_COLOR_VARS[0]);
    expect(clusterColorVar(CLUSTER_COLOR_VARS.length)).toBe(CLUSTER_COLOR_VARS[0]);
    expect(clusterColorVar(undefined)).toBe("--chart-muted");
    expect(clusterColorVar(-1)).toBe("--chart-muted");
  });
});

describe("hashUnit", () => {
  it("is deterministic and within [0, 1)", () => {
    expect(hashUnit("a.ts")).toBe(hashUnit("a.ts"));
    expect(hashUnit("a.ts")).not.toBe(hashUnit("b.ts"));
    for (let i = 0; i < 50; i += 1) {
      const v = hashUnit(`node-${i}`);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

describe("computeClusterLayout", () => {
  const graph = makeGraph();

  it("is deterministic (two runs identical) with zero Math.random", () => {
    const l1 = computeClusterLayout(graph.nodes, graph.edges, { width: 800, height: 600 });
    const l2 = computeClusterLayout(graph.nodes, graph.edges, { width: 800, height: 600 });
    expect([...l1.entries()]).toEqual([...l2.entries()]);
  });

  it("places every node inside the padded bounds", () => {
    const layout = computeClusterLayout(graph.nodes, graph.edges, { width: 800, height: 600, padding: 40 });
    for (const [id, p] of layout) {
      expect(p.x).toBeGreaterThanOrEqual(40);
      expect(p.x).toBeLessThanOrEqual(760);
      expect(p.y).toBeGreaterThanOrEqual(40);
      expect(p.y).toBeLessThanOrEqual(560);
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
      expect(id.length).toBeGreaterThan(0);
    }
  });

  it("keeps connected endpoints reasonably close (springs pull)", () => {
    const layout = computeClusterLayout(graph.nodes, graph.edges, { width: 800, height: 600 });
    const a = layout.get("a.ts")!;
    const b = layout.get("b.ts")!;
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    expect(dist).toBeLessThan(300);
  });

  it("handles empty, single-node and disconnected graphs", () => {
    expect(computeClusterLayout([], []).size).toBe(0);
    const single = computeClusterLayout([makeNode("solo.ts", "c0", 0)], []);
    expect(single.get("solo.ts")).toBeDefined();
    expect(Number.isFinite(single.get("solo.ts")!.x)).toBe(true);
    const disconnected = computeClusterLayout(
      [makeNode("x.ts", "", 0), makeNode("y.ts", "", 0)],
      [],
      { width: 400, height: 300 },
    );
    expect(disconnected.size).toBe(2);
  });

  it("stays fast on a 600-node graph", () => {
    const nodes = Array.from({ length: 600 }, (_, i) => makeNode(`n${i}.ts`, `c${i % 8}`, i % 5));
    const edges = Array.from({ length: 900 }, (_, i) => ({
      source: `n${i % 600}.ts`,
      target: `n${(i * 7 + 3) % 600}.ts`,
    }));
    const started = performance.now();
    const layout = computeClusterLayout(nodes, edges, { width: 1000, height: 800 });
    const elapsed = performance.now() - started;
    expect(layout.size).toBe(600);
    expect(elapsed).toBeLessThan(1000);
  });

  it("constrains every node inside a circular disk rather than a square box", () => {
    const nodes = Array.from({ length: 120 }, (_, i) => makeNode(`c${i}.ts`, `k${i % 6}`, i % 4));
    const edges = Array.from({ length: 140 }, (_, i) => ({
      source: `c${i % 120}.ts`,
      target: `c${(i + 1) % 120}.ts`,
    }));
    const width = 800;
    const height = 600;
    const padding = 40;
    const outerRadius = Math.min(width, height) / 2 - padding;
    const cx = width / 2;
    const cy = height / 2;
    const layout = computeClusterLayout(nodes, edges, { width, height, padding });
    for (const p of layout.values()) {
      expect(Math.hypot(p.x - cx, p.y - cy)).toBeLessThanOrEqual(outerRadius + 0.01);
    }
  });
});

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

describe("filterProjectGraph", () => {
  const graph = makeGraph();

  it("filters by query (name or path, case-insensitive)", () => {
    expect(filterProjectGraph(graph, { query: "B.TS" }).nodes.map((n) => n.id)).toEqual(["b.ts"]);
    expect(filterProjectGraph(graph, { query: ".md" }).nodes.map((n) => n.id)).toEqual(["g.md"]);
    expect(filterProjectGraph(graph, { query: "zzz" }).nodes).toEqual([]);
  });

  it("filters by edge kinds and drops dangling edges", () => {
    const onlyImports = filterProjectGraph(graph, { kinds: ["import"] });
    expect(onlyImports.edges.map((e) => `${e.source}->${e.target}`)).toEqual(["a.ts->b.ts", "b.ts->c.ts", "d.ts->e.ts"]);
    const all = filterProjectGraph(graph, {});
    // dangling markdown edge to a.md (not a node) is dropped
    expect(all.edges.some((e) => e.target === "a.md")).toBe(false);
    expect(all.removedCount).toBe(0);
  });

  it("filters by cluster and hides isolated nodes", () => {
    const c0 = filterProjectGraph(graph, { clusterId: "c0" });
    expect(c0.nodes.map((n) => n.id).sort()).toEqual(["a.ts", "b.ts", "c.ts"]);
    const connected = filterProjectGraph(graph, { hideIsolated: true });
    expect(connected.nodes.map((n) => n.id).sort()).toEqual(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]);
    expect(connected.removedCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Neighborhood
// ---------------------------------------------------------------------------

describe("buildNeighborhood", () => {
  const graph = makeGraph();

  it("returns 1-hop neighbors and incident edges", () => {
    const hood = buildNeighborhood(graph, "b.ts", 1);
    expect(hood.nodeIds).toEqual(new Set(["a.ts", "c.ts"]));
    expect(hood.edgeIndices).toEqual([0, 1]);
  });

  it("expands transitively at 2 hops", () => {
    const hood = buildNeighborhood(graph, "a.ts", 2);
    expect(hood.nodeIds.has("c.ts")).toBe(true);
    expect(hood.nodeIds.has("d.ts")).toBe(false);
  });

  it("handles unknown nodes and isolated nodes", () => {
    expect(buildNeighborhood(graph, "nope.ts", 1).nodeIds.size).toBe(0);
    const isolated = buildNeighborhood(graph, "f.png", 2);
    expect(isolated.nodeIds.size).toBe(0);
    expect(isolated.edgeIndices).toEqual([]);
  });
});
