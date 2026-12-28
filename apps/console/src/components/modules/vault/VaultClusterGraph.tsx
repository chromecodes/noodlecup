/**
 * Vault Cluster Map (Graph RAG phase 1 — blueprint §7.4): an Obsidian-style
 * interactive canvas map of a project's real file graph. Nodes are real files
 * sized by degree and colored by detected community; edges are real imports,
 * markdown links, and wikilinks.
 *
 * Interaction: background-drag pan, cursor-anchored wheel zoom, node drag,
 * hover neighborhood highlight with dimming, click-to-select (the Sub Actions
 * Graph Inspector takes over), search highlight rings, edge-kind toggles,
 * hide-isolated, and fit-view. Cluster hulls + labels are drawn from the
 * server's communities.
 *
 * Colors are resolved LIVE from theme CSS custom properties
 * (`getComputedStyle(document.documentElement)`) at draw/theme-change time —
 * zero hardcoded color literals, so all four themes (incl. mono-dark /
 * mono-light) stay sharp.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  Crosshair,
  FileCode2,
  Link,
  RefreshCw,
  Search,
  TriangleAlert,
  Link2,
} from "lucide-react";
import type { ProjectGraph, ProjectGraphEdge, ProjectGraphNode } from "@noodlecup/domain";
import {
  buildNeighborhood,
  clusterColorVar,
  computeClusterLayout,
  filterProjectGraph,
  CLUSTER_COLOR_VARS,
  type ClusterLayoutPoint,
} from "../../../lib/vaultGraph.js";
import { cn } from "../../../lib/cn.js";
import { Button } from "../../ui/button.js";
import { Input } from "../../ui/input.js";

type EdgeKind = ProjectGraphEdge["kind"];

const EDGE_KINDS: Array<{ kind: EdgeKind; label: string }> = [
  { kind: "import", label: "Imports" },
  { kind: "markdown_link", label: "Markdown" },
  { kind: "wikilink", label: "Wikilinks" },
];

/** Extra tokens the canvas needs besides the cluster cycle. */
const EXTRA_THEME_VARS = [
  "--chart-muted",
  "--foreground",
  "--muted-foreground",
  "--subtle-foreground",
  "--ring",
  "--border-hairline",
  "--surface-selected",
] as const;

function readThemeColors(): Map<string, string> {
  const style = getComputedStyle(document.documentElement);
  const map = new Map<string, string>();
  for (const name of [...CLUSTER_COLOR_VARS, ...EXTRA_THEME_VARS]) {
    map.set(name, style.getPropertyValue(name).trim());
  }
  return map;
}

interface Transform {
  x: number;
  y: number;
  scale: number;
}

interface InteractionState {
  mode: "none" | "pan" | "node" | "pan-pending" | "node-pending";
  nodeId: string | null;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  moved: boolean;
}

/** Andrew's monotone chain convex hull (positions are few; deterministic). */
function convexHull(points: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  if (points.length < 3) return points;
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Array<{ x: number; y: number }> = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Array<{ x: number; y: number }> = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

export function VaultClusterGraph({
  graph,
  selectedNodeId,
  onSelectNode,
  onRefresh,
  refreshing = false,
  theme,
}: {
  graph: ProjectGraph;
  selectedNodeId: string | null;
  onSelectNode: (node: ProjectGraphNode | null) => void;
  onRefresh: () => void;
  refreshing?: boolean;
  /** ModuleContext theme — a change forces a color re-resolve + redraw. */
  theme?: string;
}): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const transformRef = useRef<Transform>({ x: 0, y: 0, scale: 1 });
  const dragPositionsRef = useRef<Map<string, ClusterLayoutPoint>>(new Map());
  const interactionRef = useRef<InteractionState>({
    mode: "none",
    nodeId: null,
    startClientX: 0,
    startClientY: 0,
    originX: 0,
    originY: 0,
    moved: false,
  });
  const [kinds, setKinds] = useState<Set<EdgeKind>>(() => new Set(EDGE_KINDS.map((k) => k.kind)));
  const [hideIsolated, setHideIsolated] = useState(false);
  const [query, setQuery] = useState("");
  const [drawTick, setDrawTick] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const themeRef = useRef(theme);
  themeRef.current = theme;

  const filtered = useMemo(
    () => filterProjectGraph(graph, { kinds: [...kinds], hideIsolated }),
    [graph, kinds, hideIsolated],
  );
  const queryNeedle = query.trim().toLowerCase();

  // Base layout (graph identity + canvas size). Drag overrides live in a ref
  // so dragging never recomputes the simulation.
  const layout = useMemo(
    () =>
      computeClusterLayout(filtered.nodes, filtered.edges, {
        width: Math.max(320, size.width),
        height: Math.max(240, size.height),
        padding: 56,
      }),
    // Recompute only when the filtered node set identity changes — not on pans.
    [filtered, size.width, size.height],
  );

  const clusterIndexById = useMemo(() => {
    const map = new Map<string, number>();
    graph.clusters.forEach((c, i) => map.set(c.id, i));
    return map;
  }, [graph.clusters]);

  const clusterMembers = useMemo(() => {
    const map = new Map<number, Array<{ x: number; y: number; id: string }>>();
    for (const node of filtered.nodes) {
      if (node.clusterId === "") continue;
      const index = clusterIndexById.get(node.clusterId);
      if (index === undefined) continue;
      const p = dragPositionsRef.current.get(node.id) ?? layout.get(node.id);
      if (!p) continue;
      const members = map.get(index);
      if (members) members.push({ ...p, id: node.id });
      else map.set(index, [{ ...p, id: node.id }]);
    }
    return map;
  }, [filtered.nodes, layout, clusterIndexById]);

  const positions = useCallback(
    (nodeId: string): ClusterLayoutPoint | undefined =>
      dragPositionsRef.current.get(nodeId) ?? layout.get(nodeId),
    [layout],
  );

  const nodeRadius = useCallback(
    (node: ProjectGraphNode): number => Math.min(14, 3 + 2.5 * Math.sqrt(node.degree)),
    [],
  );

  // Redraw pipeline: every relevant state change bumps a tick; the draw
  // effect reads refs so hover/drag stay smooth without layout churn.
  const requestDraw = useCallback(() => setDrawTick((t) => t + 1), []);

  // Canvas sizing (DPR-aware) via ResizeObserver.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => {
      const rect = container.getBoundingClientRect();
      setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      requestDraw();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [requestDraw]);

  // Theme changes (ModuleContext theme + html.class mutations) re-resolve
  // colors and redraw — keeps mono-dark/mono-light sharp.
  useEffect(() => {
    requestDraw();
    const observer = new MutationObserver(() => requestDraw());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, [theme, requestDraw]);

  // Re-layout (fresh positions) when the underlying graph changes; keep the
  // current transform (user context) but drop drag overrides.
  const graphKey = `${graph.projectId}:${graph.stats.scannedAt}`;
  useEffect(() => {
    dragPositionsRef.current = new Map();
    requestDraw();
  }, [graphKey, requestDraw]);

  // Hover neighborhood (dimming/highlight).
  const [hoverId, setHoverId] = useState<string | null>(null);
  const hoverNeighborhood = useMemo(
    () => (hoverId ? buildNeighborhood(graph, hoverId, 1) : null),
    [graph, hoverId],
  );
  const selectedNeighborhood = useMemo(
    () => (selectedNodeId ? buildNeighborhood(graph, selectedNodeId, 1) : null),
    [graph, selectedNodeId],
  );

  // ---- Drawing ------------------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.width === 0 || size.height === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.width * dpr);
    canvas.height = Math.round(size.height * dpr);
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size.width, size.height);

    const colors = readThemeColors();
    const color = (name: string): string => {
      const v = colors.get(name);
      return v && v.length > 0 ? v : "transparent";
    };
    const muted = color("--chart-muted");
    const border = color("--border-hairline");
    const foreground = color("--foreground");
    const ring = color("--ring");

    const t = transformRef.current;
    const toScreen = (p: ClusterLayoutPoint): ClusterLayoutPoint => ({
      x: p.x * t.scale + t.x,
      y: p.y * t.scale + t.y,
    });

    // Cluster hulls + labels (behind everything).
    for (const [clusterIndex, members] of clusterMembers) {
      const varName = clusterColorVar(clusterIndex);
      const clusterColor = color(varName);
      if (clusterColor === "transparent") continue;
      const screen = members.map((m) => toScreen(m));
      const hull = convexHull(screen);
      g.beginPath();
      if (hull.length >= 3) {
        g.moveTo(hull[0]!.x, hull[0]!.y);
        for (const p of hull.slice(1)) g.lineTo(p.x, p.y);
        g.closePath();
      } else {
        const c = screen[0]!;
        g.arc(c.x, c.y, 26 * t.scale, 0, Math.PI * 2);
      }
      g.fillStyle = clusterColor;
      g.globalAlpha = 0.05;
      g.fill();
      g.globalAlpha = 0.22;
      g.strokeStyle = clusterColor;
      g.lineWidth = 1.25;
      g.stroke();
      g.globalAlpha = 1;
      // Label at the member centroid.
      const centroid = screen.reduce((acc, p) => ({ x: acc.x + p.x / screen.length, y: acc.y + p.y / screen.length }), { x: 0, y: 0 });
      const label = graph.clusters[clusterIndex]?.label ?? "";
      if (label) {
        g.font = "11px system-ui, sans-serif";
        g.fillStyle = color("--muted-foreground");
        g.globalAlpha = 0.9;
        g.textAlign = "center";
        g.fillText(label, centroid.x, centroid.y - 18 * t.scale);
        g.globalAlpha = 1;
      }
    }

    const includeIds: Set<string> | null =
      hoverNeighborhood
        ? new Set([hoverId!, ...hoverNeighborhood.nodeIds])
        : selectedNeighborhood
          ? new Set([selectedNodeId!, ...selectedNeighborhood.nodeIds])
          : null;

    // Edges (thin directional links with arrowheads).
    for (const edge of filtered.edges) {
      const a = positions(edge.source);
      const b = positions(edge.target);
      if (!a || !b) continue;
      const sa = toScreen(a);
      const sb = toScreen(b);
      const inFocus = !includeIds || (includeIds.has(edge.source) && includeIds.has(edge.target));
      g.globalAlpha = inFocus ? (includeIds ? 0.9 : 0.5) : 0.08;
      g.strokeStyle = border === "transparent" ? muted : border;
      g.lineWidth = Math.min(2, 0.75 + 0.25 * edge.weight) * Math.max(0.6, t.scale);
      g.beginPath();
      g.moveTo(sa.x, sa.y);
      g.lineTo(sb.x, sb.y);
      g.stroke();
      // Arrowhead at the target end.
      const dx = sb.x - sa.x;
      const dy = sb.y - sa.y;
      const len = Math.hypot(dx, dy);
      if (len > 12) {
        const ux = dx / len;
        const uy = dy / len;
        const ax = sb.x - ux * 7;
        const ay = sb.y - uy * 7;
        g.beginPath();
        g.moveTo(sb.x, sb.y);
        g.lineTo(ax - uy * 3.2, ay + ux * 3.2);
        g.lineTo(ax + uy * 3.2, ay - ux * 3.2);
        g.closePath();
        g.fillStyle = g.strokeStyle;
        g.fill();
      }
      g.globalAlpha = 1;
    }

    // Nodes.
    for (const node of filtered.nodes) {
      const p = positions(node.id);
      if (!p) continue;
      const s = toScreen(p);
      const r = nodeRadius(node) * Math.max(0.6, t.scale);
      const inFocus = !includeIds || includeIds.has(node.id);
      const clusterIndex = node.clusterId === "" ? undefined : clusterIndexById.get(node.clusterId);
      const fill = color(clusterColorVar(clusterIndex));
      const matchesQuery = queryNeedle.length > 0 && (node.name.toLowerCase().includes(queryNeedle) || node.path.toLowerCase().includes(queryNeedle));
      g.globalAlpha = inFocus ? 1 : 0.16;
      g.beginPath();
      g.arc(s.x, s.y, r, 0, Math.PI * 2);
      g.fillStyle = fill === "transparent" ? muted : fill;
      g.fill();
      // Crisp outline keeps isolated/muted nodes visible on any theme.
      g.strokeStyle = foreground;
      g.globalAlpha = inFocus ? 0.35 : 0.06;
      g.lineWidth = 1;
      g.stroke();
      // Search highlight ring.
      if (matchesQuery) {
        g.globalAlpha = 1;
        g.strokeStyle = ring === "transparent" ? foreground : ring;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(s.x, s.y, r + 3.5, 0, Math.PI * 2);
        g.stroke();
      }
      // Selected marker.
      if (node.id === selectedNodeId) {
        g.globalAlpha = 1;
        g.strokeStyle = foreground;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(s.x, s.y, r + 2.5, 0, Math.PI * 2);
        g.stroke();
      }
      // Label hubs and hovered/selected nodes.
      if ((node.degree >= 4 && t.scale > 0.75) || node.id === hoverId || node.id === selectedNodeId) {
        g.globalAlpha = inFocus ? 0.95 : 0.2;
        g.fillStyle = color("--subtle-foreground");
        g.font = "10px system-ui, sans-serif";
        g.textAlign = "center";
        g.fillText(node.name, s.x, s.y - r - 4);
      }
      g.globalAlpha = 1;
    }
  }, [
    filtered, layout, positions, nodeRadius, clusterMembers, clusterIndexById, graph.clusters,
    hoverId, hoverNeighborhood, selectedNodeId, selectedNeighborhood, queryNeedle, size, requestDraw,
    drawTick,
  ]);

  // ---- Hit testing --------------------------------------------------------
  const hitTest = useCallback(
    (clientX: number, clientY: number): ProjectGraphNode | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const t = transformRef.current;
      let best: ProjectGraphNode | null = null;
      let bestDist = Infinity;
      for (const node of filtered.nodes) {
        const p = positions(node.id);
        if (!p) continue;
        const dx = x - (p.x * t.scale + t.x);
        const dy = y - (p.y * t.scale + t.y);
        const dist = Math.hypot(dx, dy);
        const hit = nodeRadius(node) * Math.max(0.6, t.scale) + 4;
        if (dist <= hit && dist < bestDist) {
          best = node;
          bestDist = dist;
        }
      }
      return best;
    },
    [filtered.nodes, positions, nodeRadius],
  );

  const toWorldDelta = (clientDX: number, clientDY: number): { dx: number; dy: number } => ({
    dx: clientDX / transformRef.current.scale,
    dy: clientDY / transformRef.current.scale,
  });

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const node = hitTest(e.clientX, e.clientY);
    interactionRef.current = {
      mode: node ? "node-pending" : "pan-pending",
      nodeId: node?.id ?? null,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: transformRef.current.x,
      originY: transformRef.current.y,
      moved: false,
    };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const st = interactionRef.current;
    if (st.mode === "none") {
      const node = hitTest(e.clientX, e.clientY);
      setHoverId(node?.id ?? null);
      return;
    }
    const dx = e.clientX - st.startClientX;
    const dy = e.clientY - st.startClientY;
    if (!st.moved && Math.hypot(dx, dy) > 4) {
      st.moved = true;
      st.mode = st.mode === "node-pending" ? "node" : "pan";
    }
    if (st.mode === "pan") {
      transformRef.current = { ...transformRef.current, x: st.originX + dx, y: st.originY + dy };
      requestDraw();
    } else if (st.mode === "node" && st.nodeId) {
      const base = layout.get(st.nodeId);
      if (base) {
        const w = toWorldDelta(dx, dy);
        dragPositionsRef.current.set(st.nodeId, { x: base.x + w.dx, y: base.y + w.dy });
        requestDraw();
      }
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const st = interactionRef.current;
    interactionRef.current = { ...st, mode: "none", nodeId: null };
    if (!st.moved) {
      const node = hitTest(e.clientX, e.clientY);
      onSelectNode(node);
    }
  };

  const onWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const t = transformRef.current;
    const factor = Math.exp(-e.deltaY * 0.0012);
    const scale = Math.max(0.4, Math.min(3, t.scale * factor));
    const applied = scale / t.scale;
    transformRef.current = {
      scale,
      x: px - (px - t.x) * applied,
      y: py - (py - t.y) * applied,
    };
    requestDraw();
  };

  const fitView = useCallback(() => {
    if (filtered.nodes.length === 0 || size.width === 0 || size.height === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of filtered.nodes) {
      const p = positions(node.id);
      if (!p) continue;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    const bw = Math.max(60, maxX - minX);
    const bh = Math.max(60, maxY - minY);
    const scale = Math.max(0.4, Math.min(3, Math.min((size.width - 80) / bw, (size.height - 80) / bh)));
    transformRef.current = {
      scale,
      x: size.width / 2 - ((minX + maxX) / 2) * scale,
      y: size.height / 2 - ((minY + maxY) / 2) * scale,
    };
    requestDraw();
  }, [filtered.nodes, positions, size, requestDraw]);

  // Fit once after the first layout for a fresh graph.
  const fittedForRef = useRef("");
  useEffect(() => {
    if (size.width === 0) return;
    if (fittedForRef.current === graphKey) return;
    fittedForRef.current = graphKey;
    fitView();
  }, [graphKey, size.width, fitView]);

  const toggleKind = (kind: EdgeKind) => {
    setKinds((cur) => {
      const next = new Set(cur);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  if (graph.nodes.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <FileCode2 className="h-6 w-6 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm text-[var(--muted-foreground)]">No files to map in this project yet.</p>
        <p className="max-w-sm text-xs text-[var(--subtle-foreground)]">
          Add files to the project folder, then press Refresh to rescan the graph.
        </p>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative min-h-0 flex-1 overflow-hidden">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full cursor-grab touch-none select-none active:cursor-grabbing"
        data-testid="vault-cluster-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          setHoverId(null);
          interactionRef.current = { ...interactionRef.current, mode: "none" };
        }}
        onWheel={onWheel}
        aria-label={`Cluster map of ${graph.projectId}: ${graph.stats.totalFiles} files, ${graph.stats.totalEdges} links`}
        role="img"
      />

      {/* Floating controls (top-right). */}
      <div className="absolute top-2 right-2 flex max-w-[calc(100%-16px)] flex-col items-end gap-1.5">
        <div className="flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-1 shadow-sm">
          <Search className="ml-1 h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Highlight files…"
            aria-label="Search files in the cluster map"
            className="h-6 w-40 border-transparent bg-transparent px-1 text-xs shadow-none"
          />
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-1 shadow-sm" role="group" aria-label="Edge kind filters">
          {EDGE_KINDS.map(({ kind, label }) => (
            <button
              key={kind}
              type="button"
              aria-pressed={kinds.has(kind)}
              title={`Toggle ${label.toLowerCase()} edges`}
              onClick={() => toggleKind(kind)}
              className={cn(
                "flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition",
                kinds.has(kind)
                  ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
              )}
            >
              {kind === "import" ? <Link className="h-3 w-3" aria-hidden /> : kind === "wikilink" ? <Link2 className="h-3 w-3" aria-hidden /> : <FileCode2 className="h-3 w-3" aria-hidden />}
              {label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={hideIsolated}
            title="Hide files with no links"
            onClick={() => setHideIsolated((v) => !v)}
            className={cn(
              "cursor-pointer rounded px-1.5 py-0.5 text-[11px] transition",
              hideIsolated
                ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)]",
            )}
          >
            Hide isolated
          </button>
          <Button variant="ghost" size="xs" title="Fit the graph to the view" onClick={fitView} className="px-1.5">
            <Crosshair className="h-3 w-3" aria-hidden />
            Fit
          </Button>
          <Button
            variant="ghost"
            size="xs"
            title="Rescan the project graph"
            disabled={refreshing}
            onClick={onRefresh}
            className="px-1.5"
          >
            <RefreshCw className={cn("h-3 w-3", refreshing ? "animate-spin" : "")} aria-hidden />
          </Button>
        </div>
      </div>

      {/* Honest legend + truncated notice (bottom-left). */}
      <div className="pointer-events-none absolute bottom-2 left-2 flex flex-col gap-1.5">
        {graph.truncated ? (
          <div className="pointer-events-auto flex max-w-xs items-start gap-1.5 rounded-md border border-[var(--surface-warning-border)] bg-[var(--surface-warning)] px-2 py-1.5 text-[11px] text-[var(--warning-text)]">
            <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
            <span>
              Scan truncated at the file cap — raise maxFiles or refresh to widen coverage.
            </span>
          </div>
        ) : null}
        {filtered.removedCount > 0 ? (
          <div className="pointer-events-auto rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 text-[11px] text-[var(--muted-foreground)]">
            {filtered.removedCount} file{filtered.removedCount === 1 ? "" : "s"} hidden by filters · {filtered.nodes.length}/{graph.stats.totalFiles} shown
          </div>
        ) : null}
      </div>
    </div>
  );
}
