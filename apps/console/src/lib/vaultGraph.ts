/**
 * Pure, React-free helpers for the Vault Cluster Map (Graph RAG phase 1 —
 * blueprint §6): deterministic seeded cluster layout, graph filtering, N-hop
 * neighborhood extraction, and the cluster→CSS-var color mapping. Zero DOM,
 * zero API, zero `Math.random` — everything derives from input + path hashes.
 *
 * Colors are CSS custom property NAMES here; resolving their live values (so
 * all four themes incl. mono-dark/mono-light stay correct) is the canvas
 * component's job via getComputedStyle at draw time.
 */
import type { ProjectGraph, ProjectGraphEdge, ProjectGraphNode } from "@noodlecup/domain";

// ---------------------------------------------------------------------------
// Cluster colors (theme-isolated --chart-* tokens only, blueprint §6)
// ---------------------------------------------------------------------------

/**
 * Cycle of CSS variable names for cluster coloring. Every entry is an
 * existing token in `apps/console/src/theme.css` (all four themes define the
 * full set; graphs stay vibrant under .theme-mono by design).
 */
export const CLUSTER_COLOR_VARS = [
  "--chart-primary",
  "--chart-success",
  "--chart-warning",
  "--chart-destructive",
  "--chart-file-accent",
  "--chart-primary-dim",
] as const;

/** Color var for a cluster index (cycles); unclustered → --chart-muted. */
export function clusterColorVar(clusterIndex: number | undefined): string {
  if (clusterIndex === undefined || !Number.isInteger(clusterIndex) || clusterIndex < 0) {
    return "--chart-muted";
  }
  return CLUSTER_COLOR_VARS[clusterIndex % CLUSTER_COLOR_VARS.length]!;
}

// ---------------------------------------------------------------------------
// Deterministic hashing (no Math.random anywhere)
// ---------------------------------------------------------------------------

/** FNV-1a 32-bit hash of a string → [0, 1) float. Stable across runs. */
export function hashUnit(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h / 0x1_0000_0000;
}

// ---------------------------------------------------------------------------
// Layout (blueprint §6)
// ---------------------------------------------------------------------------

export interface ClusterLayoutPoint {
  x: number;
  y: number;
}

export interface ClusterLayoutOptions {
  width?: number;
  height?: number;
  padding?: number;
  iterations?: number;
}

interface LayoutNode {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  clusterIndex: number;
  degree: number;
}

const LAYOUT_DEFAULTS = {
  width: 900,
  height: 640,
  padding: 48,
  iterations: 150,
};
const REPULSION = 5200;
const REPULSION_RADIUS = 120;
const SPRING_LENGTH_BASE = 150;
const SPRING_STRENGTH = 0.015;
const CLUSTER_COHESION = 0.012;
const CENTER_GRAVITY = 0.004;
const DAMPING = 0.85;
const MAX_DISPLACEMENT = 26;
const ENERGY_EPSILON = 0.4;

/**
 * Deterministic force-directed layout grouped by cluster: seeded wedge
 * placement (hash of the node path — no Math.random), then a bounded
 * simulation with grid-accelerated repulsion, spring edges, cluster-centroid
 * cohesion, gentle center gravity, and velocity damping. Output points are
 * strictly inside the canvas bounds (padding respected).
 */
export function computeClusterLayout(
  nodes: ReadonlyArray<Pick<ProjectGraphNode, "id" | "degree" | "clusterId">>,
  edges: ReadonlyArray<Pick<ProjectGraphEdge, "source" | "target">>,
  opts: ClusterLayoutOptions = {},
): Map<string, ClusterLayoutPoint> {
  const out = new Map<string, ClusterLayoutPoint>();
  if (nodes.length === 0) return out;
  const width = opts.width ?? LAYOUT_DEFAULTS.width;
  const height = opts.height ?? LAYOUT_DEFAULTS.height;
  const padding = Math.max(8, opts.padding ?? LAYOUT_DEFAULTS.padding);
  const iterations = Math.max(1, Math.min(400, opts.iterations ?? LAYOUT_DEFAULTS.iterations));

  // Cluster index order: sorted unique clusterId ("" last), stable.
  const clusterIds = [...new Set(nodes.map((n) => n.clusterId))].sort((a, b) => {
    if (a === "") return 1;
    if (b === "") return -1;
    return a.localeCompare(b);
  });
  const clusterIndexOf = new Map(clusterIds.map((id, i) => [id, id === "" ? clusterIds.length - 1 : i]));

  // Seeded circular placement: cluster centers sit evenly on a ring around
  // the canvas center; nodes inside each cluster fan out in a golden-angle
  // Fibonacci disk so clusters (and the full map) always read organically
  // circular instead of square.
  const cx = width / 2;
  const cy = height / 2;
  const outerRadius = Math.max(24, Math.min(width, height) / 2 - padding);
  const clusterCount = Math.max(1, clusterIds.length);
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  const membersByCluster = new Map<number, typeof nodes[number][]>();
  for (const n of nodes) {
    const ci = clusterIndexOf.get(n.clusterId) ?? clusterIds.length - 1;
    const list = membersByCluster.get(ci);
    if (list) list.push(n);
    else membersByCluster.set(ci, [n]);
  }
  const rankInCluster = new Map<string, { rank: number; total: number }>();
  for (const list of membersByCluster.values()) {
    const ordered = [...list].sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));
    ordered.forEach((n, idx) => rankInCluster.set(n.id, { rank: idx, total: ordered.length }));
  }
  const ringRadius = clusterCount === 1 ? 0 : outerRadius * 0.56;
  const layoutNodes: LayoutNode[] = nodes.map((n) => {
    const clusterIndex = clusterIndexOf.get(n.clusterId) ?? clusterIds.length - 1;
    const baseAngle = (clusterIndex / clusterCount) * Math.PI * 2;
    const centerX = cx + Math.cos(baseAngle) * ringRadius;
    const centerY = cy + Math.sin(baseAngle) * ringRadius;
    const { rank, total } = rankInCluster.get(n.id) ?? { rank: 0, total: 1 };
    const maxDiskRadius = clusterCount === 1 ? outerRadius * 0.88 : outerRadius * Math.min(0.42, (Math.PI * 0.62) / clusterCount + 0.14);
    const localR = total === 1 ? 0 : maxDiskRadius * Math.sqrt((rank + 0.5) / total);
    const jitter = (hashUnit(`${n.id}:angle`) - 0.5) * 0.18;
    const localAngle = rank * GOLDEN_ANGLE + jitter;
    return {
      id: n.id,
      x: centerX + Math.cos(localAngle) * localR,
      y: centerY + Math.sin(localAngle) * localR,
      vx: 0,
      vy: 0,
      clusterIndex,
      degree: n.degree,
    };
  });
  const byId = new Map(layoutNodes.map((n) => [n.id, n]));

  // Uniform spatial grid for repulsion: O(n·k) instead of O(n²).
  const grid = new Map<string, LayoutNode[]>();
  const cellSize = REPULSION_RADIUS;
  const cellKey = (x: number, y: number) => `${Math.floor(x / cellSize)}:${Math.floor(y / cellSize)}`;
  const rebuildGrid = () => {
    grid.clear();
    for (const n of layoutNodes) {
      const key = cellKey(n.x, n.y);
      const bucket = grid.get(key);
      if (bucket) bucket.push(n);
      else grid.set(key, [n]);
    }
  };

  const springs = edges
    .map((e) => ({ a: byId.get(e.source), b: byId.get(e.target) }))
    .filter((s): s is { a: LayoutNode; b: LayoutNode } => s.a !== undefined && s.b !== undefined);

  for (let iter = 0; iter < iterations; iter += 1) {
    rebuildGrid();
    let energy = 0;
    // Cluster centroids (live) for cohesion.
    const centroids = new Map<number, { x: number; y: number; count: number }>();
    for (const n of layoutNodes) {
      const c = centroids.get(n.clusterIndex);
      if (c) {
        c.x += n.x;
        c.y += n.y;
        c.count += 1;
      } else centroids.set(n.clusterIndex, { x: n.x, y: n.y, count: 1 });
    }
    for (const c of centroids.values()) {
      c.x /= c.count;
      c.y /= c.count;
    }

    for (const n of layoutNodes) {
      let fx = 0;
      let fy = 0;
      // Repulsion: only nearby cells (3×3 neighborhood).
      const gx = Math.floor(n.x / cellSize);
      const gy = Math.floor(n.y / cellSize);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          const bucket = grid.get(`${gx + dx}:${gy + dy}`);
          if (!bucket) continue;
          for (const other of bucket) {
            if (other.id === n.id) continue;
            const ddx = n.x - other.x;
            const ddy = n.y - other.y;
            const dist2 = ddx * ddx + ddy * ddy;
            if (dist2 > REPULSION_RADIUS * REPULSION_RADIUS || dist2 === 0) continue;
            const dist = Math.sqrt(dist2);
            const force = REPULSION / dist2;
            fx += (ddx / dist) * force;
            fy += (ddy / dist) * force;
          }
        }
      }
      // Center gravity (gentle).
      fx += (cx - n.x) * CENTER_GRAVITY;
      fy += (cy - n.y) * CENTER_GRAVITY;
      // Cluster cohesion (weak pull to live centroid).
      const centroid = centroids.get(n.clusterIndex);
      if (centroid) {
        fx += (centroid.x - n.x) * CLUSTER_COHESION;
        fy += (centroid.y - n.y) * CLUSTER_COHESION;
      }
      n.vx = (n.vx + fx) * DAMPING;
      n.vy = (n.vy + fy) * DAMPING;
      energy += n.vx * n.vx + n.vy * n.vy;
    }
    // Springs handled separately so velocity stays symmetric.
    for (const spring of springs) {
      const ddx = spring.b.x - spring.a.x;
      const ddy = spring.b.y - spring.a.y;
      const dist = Math.sqrt(ddx * ddx + ddy * ddy) || 1;
      const target = Math.max(60, Math.min(160, SPRING_LENGTH_BASE - 4 * Math.min(spring.a.degree, spring.b.degree)));
      const force = (dist - target) * SPRING_STRENGTH;
      const ux = (ddx / dist) * force;
      const uy = (ddy / dist) * force;
      spring.a.vx += ux;
      spring.a.vy += uy;
      spring.b.vx -= ux;
      spring.b.vy -= uy;
    }
    if (energy < ENERGY_EPSILON) break;
    // Integrate with displacement clamp + circular radial disk bounds (never a square box).
    for (const n of layoutNodes) {
      const dx = Math.max(-MAX_DISPLACEMENT, Math.min(MAX_DISPLACEMENT, n.vx));
      const dy = Math.max(-MAX_DISPLACEMENT, Math.min(MAX_DISPLACEMENT, n.vy));
      let nx = n.x + dx;
      let ny = n.y + dy;
      const rx = nx - cx;
      const ry = ny - cy;
      const dist = Math.hypot(rx, ry);
      if (dist > outerRadius) {
        const s = outerRadius / dist;
        nx = cx + rx * s;
        ny = cy + ry * s;
      }
      n.x = nx;
      n.y = ny;
    }
  }

  for (const n of layoutNodes) out.set(n.id, { x: n.x, y: n.y });
  return out;
}

// ---------------------------------------------------------------------------
// Filtering (blueprint §6)
// ---------------------------------------------------------------------------

export interface FilterOptions {
  /** Case-insensitive substring over name or path. */
  query?: string;
  /** Edge kinds to keep; undefined/empty = all. */
  kinds?: ReadonlyArray<ProjectGraphEdge["kind"]>;
  /** Keep only this cluster's nodes (plus unclustered when undefined). */
  clusterId?: string;
  /** Drop degree-0 nodes. */
  hideIsolated?: boolean;
}

export interface FilteredGraph {
  nodes: ProjectGraphNode[];
  edges: ProjectGraphEdge[];
  /** How many nodes were filtered away (for honest "N hidden" notices). */
  removedCount: number;
}

/** Filter a project graph by query / edge kinds / cluster / isolation. */
export function filterProjectGraph(graph: ProjectGraph, opts: FilterOptions = {}): FilteredGraph {
  const needle = (opts.query ?? "").trim().toLowerCase();
  const kinds = opts.kinds && opts.kinds.length > 0 ? new Set(opts.kinds) : null;
  const nodes = graph.nodes.filter((n) => {
    if (opts.clusterId !== undefined && n.clusterId !== opts.clusterId) return false;
    if (opts.hideIsolated && n.degree === 0) return false;
    if (needle && !n.name.toLowerCase().includes(needle) && !n.path.toLowerCase().includes(needle)) return false;
    return true;
  });
  const kept = new Set(nodes.map((n) => n.id));
  const edges = kinds ? graph.edges.filter((e) => kinds.has(e.kind)) : graph.edges;
  const visibleEdges = edges.filter((e) => kept.has(e.source) && kept.has(e.target));
  return { nodes, edges: visibleEdges, removedCount: graph.nodes.length - nodes.length };
}

// ---------------------------------------------------------------------------
// Neighborhood (blueprint §6)
// ---------------------------------------------------------------------------

export interface Neighborhood {
  /** The center id plus every node within `hops` (center excluded from set). */
  nodeIds: Set<string>;
  /** Indices into graph.edges of edges whose endpoints are both in view. */
  edgeIndices: number[];
}

/**
 * BFS neighborhood of one node (hover/selection highlight): nodes within
 * `hops` and the incident edges among them. Unknown node → empty sets.
 */
export function buildNeighborhood(graph: ProjectGraph, nodeId: string, hops: number): Neighborhood {
  const nodeIds = new Set<string>();
  if (!graph.nodes.some((n) => n.id === nodeId)) return { nodeIds, edgeIndices: [] };
  const adjacent = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (!adjacent.has(edge.source)) adjacent.set(edge.source, new Set());
    if (!adjacent.has(edge.target)) adjacent.set(edge.target, new Set());
    adjacent.get(edge.source)!.add(edge.target);
    adjacent.get(edge.target)!.add(edge.source);
  }
  const visited = new Set<string>([nodeId]);
  let frontier = new Set<string>([nodeId]);
  const depth = Math.max(1, Math.floor(hops) || 1);
  for (let hop = 0; hop < depth; hop += 1) {
    const next = new Set<string>();
    for (const id of frontier) {
      for (const to of adjacent.get(id) ?? []) {
        if (!visited.has(to)) {
          visited.add(to);
          next.add(to);
        }
      }
    }
    frontier = next;
  }
  for (const id of visited) if (id !== nodeId) nodeIds.add(id);
  const include = new Set([nodeId, ...nodeIds]);
  const edgeIndices = graph.edges
    .map((e, i) => (include.has(e.source) && include.has(e.target) ? i : -1))
    .filter((i) => i >= 0);
  return { nodeIds, edgeIndices };
}
