import { z } from "zod";
import { estimateTokens } from "./usage.js";

/**
 * Brainstorm dual-surface contracts, pure Excalidraw compiler, and starter
 * templates (docs/brainstorm-dual-surface-blueprint.md §3).
 *
 * Pure, React-free, Node-free — bundled into console and server builds. Raw
 * Excalidraw stroke/coordinate JSON never leaves this module to an LLM; callers
 * send the compiled semantic IR / ASCII / Mermaid instead.
 */

export const BRAINSTORM_NODE_KINDS = [
  "box",
  "container",
  "decision",
  "process",
  "endpoint",
  "note",
] as const;
export const BrainstormNodeKindSchema = z.enum(BRAINSTORM_NODE_KINDS);
export type BrainstormNodeKind = z.infer<typeof BrainstormNodeKindSchema>;

export const BRAINSTORM_DECISION_STATUSES = ["open", "accepted", "rejected"] as const;
export const BrainstormDecisionStatusSchema = z.enum(BRAINSTORM_DECISION_STATUSES);
export type BrainstormDecisionStatus = z.infer<typeof BrainstormDecisionStatusSchema>;

export const BRAINSTORM_TASK_STATUSES = ["draft", "scheduled", "done"] as const;
export const BrainstormTaskStatusSchema = z.enum(BRAINSTORM_TASK_STATUSES);
export type BrainstormTaskStatus = z.infer<typeof BrainstormTaskStatusSchema>;

export const BRAINSTORM_COMPILE_FORMATS = ["ascii", "mermaid", "semantic"] as const;
export const BrainstormCompileFormatSchema = z.enum(BRAINSTORM_COMPILE_FORMATS);
export type BrainstormCompileFormat = z.infer<typeof BrainstormCompileFormatSchema>;

export const BRAINSTORM_TEMPLATE_IDS = ["blank", "ui_shell", "flowchart", "sequence"] as const;
export const BrainstormTemplateIdSchema = z.enum(BRAINSTORM_TEMPLATE_IDS);
export type BrainstormTemplateId = z.infer<typeof BrainstormTemplateIdSchema>;

export const BrainstormNodeSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: BrainstormNodeKindSchema,
  note: z.string().optional(),
  parentId: z.string().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  w: z.number().finite().optional(),
  h: z.number().finite().optional(),
});
export type BrainstormNode = z.infer<typeof BrainstormNodeSchema>;

export const BrainstormEdgeSchema = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  label: z.string().optional(),
});
export type BrainstormEdge = z.infer<typeof BrainstormEdgeSchema>;

export const BrainstormSceneGraphSchema = z.object({
  nodes: z.array(BrainstormNodeSchema),
  edges: z.array(BrainstormEdgeSchema),
});
export type BrainstormSceneGraph = z.infer<typeof BrainstormSceneGraphSchema>;

export const BrainstormBoardRecordSchema = z.object({
  id: z.string(),
  projectId: z.string().nullable(),
  threadId: z.string().nullable(),
  title: z.string(),
  sceneJson: z.string(),
  semanticJson: z.string(),
  asciiCache: z.string(),
  version: z.number().int().positive(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
});
export type BrainstormBoardRecord = z.infer<typeof BrainstormBoardRecordSchema>;

export const BrainstormBoardSummarySchema = z.object({
  id: z.string(),
  projectId: z.string().nullable(),
  threadId: z.string().nullable(),
  title: z.string(),
  nodeCount: z.number().int().nonnegative(),
  edgeCount: z.number().int().nonnegative(),
  decisionCount: z.number().int().nonnegative(),
  taskCount: z.number().int().nonnegative(),
  version: z.number().int().positive(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
});
export type BrainstormBoardSummary = z.infer<typeof BrainstormBoardSummarySchema>;

export const BrainstormDecisionRecordSchema = z.object({
  id: z.string(),
  boardId: z.string(),
  nodeId: z.string().nullable(),
  title: z.string(),
  status: BrainstormDecisionStatusSchema,
  rationale: z.string(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
});
export type BrainstormDecisionRecord = z.infer<typeof BrainstormDecisionRecordSchema>;

export const BrainstormTaskRecordSchema = z.object({
  id: z.string(),
  boardId: z.string(),
  title: z.string(),
  description: z.string(),
  dependsOn: z.array(z.string()),
  taskKind: z.string(),
  estTokensP50: z.number().nonnegative().nullable(),
  estTokensP90: z.number().nonnegative().nullable(),
  actualTokens: z.number().nonnegative().nullable(),
  calendarEventId: z.string().nullable(),
  status: BrainstormTaskStatusSchema,
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
});
export type BrainstormTaskRecord = z.infer<typeof BrainstormTaskRecordSchema>;

/** Flexible node patch accepted by `applyAgentGraphPatch` / MCP upserts. */
export const BrainstormNodePatchSchema = z.object({
  id: z.string().optional(),
  label: z.string().optional(),
  kind: BrainstormNodeKindSchema.optional(),
  note: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  w: z.number().finite().nonnegative().optional(),
  h: z.number().finite().nonnegative().optional(),
});
export type BrainstormNodePatch = z.infer<typeof BrainstormNodePatchSchema>;

export const BrainstormEdgePatchSchema = z.object({
  id: z.string().optional(),
  from: z.string(),
  to: z.string(),
  label: z.string().nullable().optional(),
});
export type BrainstormEdgePatch = z.infer<typeof BrainstormEdgePatchSchema>;

export const BrainstormGraphPatchSchema = z.object({
  nodes: z.array(BrainstormNodePatchSchema),
  edges: z.array(BrainstormEdgePatchSchema),
});
export type BrainstormGraphPatch = z.infer<typeof BrainstormGraphPatchSchema>;

// ---- HTTP / MCP request payload schemas (route + tool single source of truth) ----

/** Accepts serialized Excalidraw JSON or an already-parsed scene object. */
const BrainstormSceneJsonInputSchema = z.union([
  z.string().min(1),
  z.record(z.string(), z.unknown()),
]);

export const BrainstormBoardCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  projectId: z.string().min(1).nullable().optional(),
  threadId: z.string().min(1).nullable().optional(),
  templateId: BrainstormTemplateIdSchema.optional(),
  sceneJson: BrainstormSceneJsonInputSchema.optional(),
});
export type BrainstormBoardCreateInput = z.infer<typeof BrainstormBoardCreateSchema>;

export const BrainstormBoardPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  projectId: z.string().min(1).nullable().optional(),
  threadId: z.string().min(1).nullable().optional(),
  sceneJson: BrainstormSceneJsonInputSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
});
export type BrainstormBoardPatchInput = z.infer<typeof BrainstormBoardPatchSchema>;

export const BrainstormDecisionInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  status: BrainstormDecisionStatusSchema.optional(),
  rationale: z.string().max(5_000).optional(),
  nodeId: z.string().min(1).nullable().optional(),
});
export type BrainstormDecisionInput = z.infer<typeof BrainstormDecisionInputSchema>;

export const BrainstormDecisionPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  status: BrainstormDecisionStatusSchema.optional(),
  rationale: z.string().max(5_000).optional(),
  nodeId: z.string().min(1).nullable().optional(),
});
export type BrainstormDecisionPatchInput = z.infer<typeof BrainstormDecisionPatchSchema>;

const BrainstormTokenCountSchema = z.number().int().nonnegative().nullable();

export const BrainstormTaskInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5_000).optional(),
  dependsOn: z.array(z.string().min(1)).max(100).optional(),
  taskKind: z.string().trim().min(1).max(80).optional(),
  estTokensP50: BrainstormTokenCountSchema.optional(),
  estTokensP90: BrainstormTokenCountSchema.optional(),
  actualTokens: BrainstormTokenCountSchema.optional(),
  status: BrainstormTaskStatusSchema.optional(),
});
export type BrainstormTaskInput = z.infer<typeof BrainstormTaskInputSchema>;

export const BrainstormTaskPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5_000).optional(),
  dependsOn: z.array(z.string().min(1)).max(100).optional(),
  taskKind: z.string().trim().min(1).max(80).optional(),
  estTokensP50: BrainstormTokenCountSchema.optional(),
  estTokensP90: BrainstormTokenCountSchema.optional(),
  actualTokens: BrainstormTokenCountSchema.optional(),
  calendarEventId: z.string().min(1).nullable().optional(),
  status: BrainstormTaskStatusSchema.optional(),
});
export type BrainstormTaskPatchInput = z.infer<typeof BrainstormTaskPatchSchema>;

/** Proposed tasks persisted by `brainstorm_propose_tasks` (always draft). */
export const BrainstormTaskProposalSchema = BrainstormTaskInputSchema.omit({ status: true });
export type BrainstormTaskProposal = z.infer<typeof BrainstormTaskProposalSchema>;

export const BrainstormSendToCalendarSchema = z
  .object({
    startAt: z.number().int(),
    endAt: z.number().int(),
    timezone: z.string().trim().min(1).max(120).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.endAt < value.startAt) {
      ctx.addIssue({
        code: "custom",
        message: "endAt must be greater than or equal to startAt",
      });
    }
  });
export type BrainstormSendToCalendarInput = z.infer<typeof BrainstormSendToCalendarSchema>;

// ---------------------------------------------------------------------------
// Internal JSON helpers
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

interface SceneShape {
  el: Record<string, unknown>;
  id: string;
  type: string;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
}

function readScene(sceneJson: unknown): {
  scene: Record<string, unknown>;
  elements: Record<string, unknown>[];
} {
  let raw: unknown = sceneJson;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = null;
    }
  }
  const obj = asRecord(raw);
  if (obj && Array.isArray(obj.elements)) {
    return {
      scene: obj,
      elements: obj.elements.filter((el): el is Record<string, unknown> => Boolean(asRecord(el))),
    };
  }
  if (Array.isArray(raw)) {
    return {
      scene: {},
      elements: raw.filter((el): el is Record<string, unknown> => Boolean(asRecord(el))),
    };
  }
  return { scene: {}, elements: [] };
}

function elementBounds(el: Record<string, unknown>): {
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
} {
  return {
    x: num(el.x),
    y: num(el.y),
    w: num(el.width),
    h: num(el.height),
  };
}

function elementCenter(el: Record<string, unknown>): { x: number; y: number } | null {
  const b = elementBounds(el);
  if (b.x === null || b.y === null || b.w === null || b.h === null) return null;
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

function boundsContainPoint(
  b: { x: number; y: number; w: number; h: number },
  p: { x: number; y: number },
): boolean {
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
}

function kindForShapeType(type: string): BrainstormNodeKind | null {
  switch (type) {
    case "rectangle":
      return "box";
    case "frame":
      return "container";
    case "ellipse":
      return "endpoint";
    case "diamond":
      return "decision";
    default:
      return null;
  }
}

function kindForShapeElement(el: Record<string, unknown>, type: string): BrainstormNodeKind | null {
  const custom = asRecord(el.customData);
  const customKind = custom ? str(custom.kind) : null;
  if (customKind) {
    const parsed = BrainstormNodeKindSchema.safeParse(customKind);
    if (parsed.success) return parsed.data;
  }
  return kindForShapeType(type);
}

function readPoint(raw: unknown): { x: number; y: number } | null {
  if (Array.isArray(raw)) {
    const x = num(raw[0]);
    const y = num(raw[1]);
    if (x === null || y === null) return null;
    return { x, y };
  }
  const rec = asRecord(raw);
  if (!rec) return null;
  const x = num(rec[0]) ?? num(rec.x);
  const y = num(rec[1]) ?? num(rec.y);
  if (x === null || y === null) return null;
  return { x, y };
}

function arrowEndpointPoints(el: Record<string, unknown>): {
  start: { x: number; y: number };
  end: { x: number; y: number };
} | null {
  const x = num(el.x);
  const y = num(el.y);
  if (x === null || y === null) return null;
  const pts = Array.isArray(el.points) ? el.points : [];
  const first = pts.length > 0 ? readPoint(pts[0]) : null;
  const last = pts.length > 0 ? readPoint(pts[pts.length - 1]) : null;
  const firstX = first?.x ?? 0;
  const firstY = first?.y ?? 0;
  const lastX = last?.x ?? num(el.width) ?? firstX;
  const lastY = last?.y ?? num(el.height) ?? firstY;
  return {
    start: { x: x + firstX, y: y + firstY },
    end: { x: x + lastX, y: y + lastY },
  };
}

function nearestNodeId(
  point: { x: number; y: number },
  nodes: Array<{ id: string; rect: { x: number; y: number; w: number; h: number } }>,
  excludeId?: string,
): string | null {
  let best: { id: string; dist: number } | null = null;
  for (const node of nodes) {
    if (excludeId !== undefined && node.id === excludeId) continue;
    const { x, y, w, h } = node.rect;
    const cx = Math.max(x, Math.min(point.x, x + w));
    const cy = Math.max(y, Math.min(point.y, y + h));
    const dist = Math.hypot(point.x - cx, point.y - cy);
    if (
      best === null ||
      dist < best.dist - 1e-9 ||
      (Math.abs(dist - best.dist) <= 1e-9 && node.id < best.id)
    ) {
      best = { id: node.id, dist };
    }
  }
  return best ? best.id : null;
}

// ---------------------------------------------------------------------------
// 1. Excalidraw scene → semantic node/edge graph
// ---------------------------------------------------------------------------

export function compileExcalidrawToGraph(sceneJson: unknown): BrainstormSceneGraph {
  const { elements } = readScene(sceneJson);
  const live = elements.filter((el) => el.isDeleted !== true);
  const shapes: SceneShape[] = [];
  const shapeById = new Map<string, SceneShape>();
  const nodeById = new Map<string, BrainstormNode>();

  for (const el of live) {
    const type = str(el.type) ?? "";
    const id = str(el.id);
    if (!id) continue;
    if (type === "rectangle" || type === "frame" || type === "ellipse" || type === "diamond") {
      const bounds = elementBounds(el);
      const shape: SceneShape = { el, id, type, ...bounds };
      shapes.push(shape);
      shapeById.set(id, shape);
      const kind = kindForShapeElement(el, type) ?? "box";
      const custom = asRecord(el.customData);
      const customNote = custom ? str(custom.note) : null;
      const node: BrainstormNode = { id, label: "", kind };
      if (bounds.x !== null) node.x = bounds.x;
      if (bounds.y !== null) node.y = bounds.y;
      if (bounds.w !== null) node.w = bounds.w;
      if (bounds.h !== null) node.h = bounds.h;
      if (customNote !== null && customNote.length > 0) node.note = customNote;
      nodeById.set(id, node);
    }
  }

  // Freedraw sketches are skipped as geometry; an explicitly labeled sketch
  // survives as an honest `[sketch]` note node.
  for (const el of live) {
    const type = str(el.type) ?? "";
    if (type !== "freedraw") continue;
    const id = str(el.id);
    if (!id) continue;
    const custom = asRecord(el.customData);
    const rawLabel =
      (custom ? (str(custom.label) ?? str(custom.text)) : null) ??
      str(el.label) ??
      str(el.text);
    if (!rawLabel || rawLabel.trim() === "") continue;
    const bounds = elementBounds(el);
    const node: BrainstormNode = {
      id,
      label: oneLine(rawLabel),
      kind: "note",
      note: "[sketch]",
    };
    if (bounds.x !== null) node.x = bounds.x;
    if (bounds.y !== null) node.y = bounds.y;
    if (bounds.w !== null) node.w = bounds.w;
    if (bounds.h !== null) node.h = bounds.h;
    nodeById.set(id, node);
  }

  const arrows = live.filter((el) => {
    const t = str(el.type) ?? "";
    return t === "arrow" || t === "line";
  });
  const arrowIds = new Set(
    arrows.map((el) => str(el.id)).filter((id): id is string => Boolean(id)),
  );

  // Collect text labels. Excalidraw binds labels via `containerId`; unbound
  // labels fall back to the smallest shape under their geometric center.
  const boundTexts = new Map<string, string[]>();
  const arrowTexts = new Map<string, string[]>();
  const unboundTexts: Record<string, unknown>[] = [];
  for (const el of live) {
    if (str(el.type) !== "text") continue;
    const raw = str(el.text) ?? str(el.originalText) ?? "";
    const label = oneLine(raw);
    if (!label) continue;
    const containerId = str(el.containerId);
    if (containerId) {
      if (shapeById.has(containerId)) {
        const list = boundTexts.get(containerId) ?? [];
        list.push(label);
        boundTexts.set(containerId, list);
        continue;
      }
      if (arrowIds.has(containerId)) {
        const list = arrowTexts.get(containerId) ?? [];
        list.push(label);
        arrowTexts.set(containerId, list);
        continue;
      }
    }
    unboundTexts.push(el);
  }

  for (const shape of shapes) {
    const node = nodeById.get(shape.id);
    if (!node) continue;
    const texts = boundTexts.get(shape.id);
    if (texts && texts.length > 0) node.label = texts.join(" ");
  }

  for (const textEl of unboundTexts) {
    const label = oneLine(str(textEl.text) ?? str(textEl.originalText) ?? "");
    if (!label) continue;
    const center = elementCenter(textEl);
    let target: SceneShape | null = null;
    if (center) {
      let bestArea = Number.POSITIVE_INFINITY;
      for (const shape of shapes) {
        if (shape.x === null || shape.y === null || shape.w === null || shape.h === null) continue;
        const rect = { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
        if (!boundsContainPoint(rect, center)) continue;
        const area = Math.max(0, shape.w) * Math.max(0, shape.h);
        if (
          area < bestArea - 1e-9 ||
          (Math.abs(area - bestArea) <= 1e-9 && target !== null && shape.id < target.id)
        ) {
          bestArea = area;
          target = shape;
        }
      }
    }
    if (target) {
      const node = nodeById.get(target.id);
      if (node) node.label = node.label ? `${node.label} ${label}` : label;
      continue;
    }
    const id = str(textEl.id);
    if (!id || nodeById.has(id)) continue;
    const bounds = elementBounds(textEl);
    const node: BrainstormNode = { id, label, kind: "note" };
    if (bounds.x !== null) node.x = bounds.x;
    if (bounds.y !== null) node.y = bounds.y;
    if (bounds.w !== null) node.w = bounds.w;
    if (bounds.h !== null) node.h = bounds.h;
    nodeById.set(id, node);
  }

  // Containment tree: closest-area enclosing shape wins (candidates considered
  // largest-area first so outer frames resolve before nested children).
  const nodes = [...nodeById.values()];
  const sized = nodes
    .filter(
      (node) =>
        node.x !== undefined &&
        node.y !== undefined &&
        node.w !== undefined &&
        node.h !== undefined,
    )
    .map((node) => ({
      node,
      rect: { x: node.x!, y: node.y!, w: node.w!, h: node.h! },
      area: Math.max(0, node.w!) * Math.max(0, node.h!),
    }))
    .sort((a, b) => b.area - a.area || a.node.id.localeCompare(b.node.id));

  for (const child of sized) {
    const center = {
      x: child.rect.x + child.rect.w / 2,
      y: child.rect.y + child.rect.h / 2,
    };
    let parent: (typeof sized)[number] | null = null;
    // `sized` is largest-first, so keep overwriting with the smallest match.
    for (const candidate of sized) {
      if (candidate.node.id === child.node.id) continue;
      if (candidate.area <= child.area + 1e-9) continue;
      if (!boundsContainPoint(candidate.rect, center)) continue;
      if (parent === null || candidate.area <= parent.area + 1e-9) {
        parent = candidate;
      }
    }
    if (parent) child.node.parentId = parent.node.id;
  }

  // Edges: resolve Excalidraw bindings first, then nearest-node fallback.
  const edgeNodes = [...nodeById.values()].filter(
    (node): node is BrainstormNode & { x: number; y: number; w: number; h: number } =>
      node.x !== undefined &&
      node.y !== undefined &&
      node.w !== undefined &&
      node.h !== undefined,
  ).map((node) => ({
    id: node.id,
    rect: { x: node.x, y: node.y, w: node.w, h: node.h },
  }));

  const edges: BrainstormEdge[] = [];
  const usedEdgeIds = new Set<string>();
  for (let i = 0; i < arrows.length; i++) {
    const el = arrows[i]!;
    const pointPair = arrowEndpointPoints(el);
    if (!pointPair) continue;
    const startBinding = asRecord(el.startBinding);
    const endBinding = asRecord(el.endBinding);
    let from = startBinding ? str(startBinding.elementId) : null;
    if (!from || !nodeById.has(from)) {
      from = nearestNodeId(pointPair.start, edgeNodes);
    }
    let to: string | null = endBinding ? str(endBinding.elementId) : null;
    if (!to || !nodeById.has(to)) {
      to = nearestNodeId(pointPair.end, edgeNodes, from ?? undefined);
    }
    if (!from || !to || from === to || !nodeById.has(from) || !nodeById.has(to)) continue;

    let edgeId = str(el.id) ?? `edge_${i + 1}`;
    if (usedEdgeIds.has(edgeId)) {
      let suffix = 2;
      const base = edgeId;
      while (usedEdgeIds.has(`${base}_${suffix}`)) suffix += 1;
      edgeId = `${base}_${suffix}`;
    }
    usedEdgeIds.add(edgeId);

    const boundLabel = arrowTexts.get(str(el.id) ?? "");
    const custom = asRecord(el.customData);
    const customLabel = custom ? str(custom.label) : null;
    const label = boundLabel && boundLabel.length > 0
      ? boundLabel.join(" ")
      : customLabel
        ? oneLine(customLabel)
        : "";
    const edge: BrainstormEdge = { id: edgeId, from, to };
    if (label) edge.label = label;
    edges.push(edge);
  }

  return { nodes: [...nodeById.values()], edges };
}

// ---------------------------------------------------------------------------
// 2. ASCII wireframe renderer (compressed coordinate grid + junction bitmask)
// ---------------------------------------------------------------------------

const ASCII_JUNCTION: Record<number, string> = {
  0: " ",
  1: "│",
  2: "─",
  3: "└",
  4: "│",
  5: "│",
  6: "┌",
  7: "├",
  8: "─",
  9: "┘",
  10: "─",
  11: "┴",
  12: "┐",
  13: "┤",
  14: "┬",
  15: "┼",
};

function truncateAscii(text: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  if (text.length <= maxLen) return text;
  if (maxLen === 1) return "…";
  return `${text.slice(0, maxLen - 1)}…`;
}

function nodeLabel(node: BrainstormNode): string {
  const label = oneLine(node.label).replace(/[\u0000-\u001f\u007f]/g, " ");
  return label.length > 0 ? label : node.id;
}

interface AsciiBox {
  node: BrainstormNode;
  px: number;
  py: number;
  pw: number;
  ph: number;
  label: string;
  cl: number;
  cr: number;
  rt: number;
  rb: number;
}

function compressAxis(
  intervals: Array<{ start: number; end: number; required: number }>,
  maxTotal: number | null,
): { positions: Map<number, number>; weights: number[]; boundaries: number[] } | null {
  const boundaryValues = new Set<number>();
  for (const item of intervals) {
    boundaryValues.add(item.start);
    boundaryValues.add(item.end);
  }
  const boundaries = [...boundaryValues].sort((a, b) => a - b);
  if (boundaries.length < 2) return null;
  const index = new Map<number, number>();
  boundaries.forEach((v, i) => index.set(v, i));
  const weights: number[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    weights.push(2); // collapsed empty gap / single interior cell
  }
  // Reset covered intervals to 1 (they are box interiors or shared spans).
  for (const item of intervals) {
    const li = index.get(item.start)!;
    const ri = index.get(item.end)!;
    for (let k = li; k < ri; k++) weights[k] = 1;
  }

  // Enforce required minimum spans (box label widths / 3-row heights).
  for (const item of intervals) {
    const li = index.get(item.start)!;
    const ri = index.get(item.end)!;
    if (ri <= li) continue;
    let span = 0;
    for (let k = li; k < ri; k++) span += weights[k]!;
    const need = Math.max(1, item.required - 1);
    let deficit = need - span;
    if (deficit <= 0) continue;
    // Grow the widest interval inside the span (keeps gaps proportional).
    let bestK = li;
    let bestWeight = -1;
    for (let k = li; k < ri; k++) {
      if (weights[k]! > bestWeight) {
        bestWeight = weights[k]!;
        bestK = k;
      }
    }
    weights[bestK] = (weights[bestK] ?? 1) + deficit;
  }

  if (maxTotal !== null) {
    const budget = Math.max(intervals.length > 0 ? 1 : 0, maxTotal - 1);
    let total = weights.reduce((sum, w) => sum + w, 0);
    let guard = 0;
    while (total > budget && guard < 10_000) {
      guard += 1;
      let excess = total - budget;
      let reduced = false;
      const order = weights
        .map((w, idx) => ({ w, idx }))
        .filter((entry) => entry.w > 1)
        .sort((a, b) => b.w - a.w || a.idx - b.idx);
      for (const entry of order) {
        if (excess <= 0) break;
        const dec = Math.min(entry.w - 1, excess);
        weights[entry.idx] = entry.w - dec;
        excess -= dec;
        reduced = true;
      }
      total = weights.reduce((sum, w) => sum + w, 0);
      if (!reduced) break;
    }
  }

  const positions = new Map<number, number>();
  let cursor = 0;
  positions.set(boundaries[0]!, 0);
  for (let i = 0; i < weights.length; i++) {
    cursor += weights[i]!;
    positions.set(boundaries[i + 1]!, cursor);
  }
  return { positions, weights, boundaries };
}

export function renderGraphAsAscii(
  graph: BrainstormSceneGraph,
  opts: { maxCols?: number } = {},
): string {
  if (graph.nodes.length === 0) return "";
  const rawMax = opts.maxCols ?? 80;
  const maxCols = Math.max(12, Math.min(400, Math.floor(Number.isFinite(rawMax) ? rawMax : 80)));

  // Normalize coordinates; nodes without coords get a deterministic vertical
  // fallback column below existing content.
  let maxExistingBottom = 0;
  for (const node of graph.nodes) {
    if (node.x !== undefined && node.y !== undefined && node.h !== undefined) {
      maxExistingBottom = Math.max(maxExistingBottom, node.y + node.h);
    }
  }
  let fallbackIdx = 0;
  const raw = graph.nodes.map((node) => {
    const label = nodeLabel(node);
    const shapeLength = label.length + 4;
    const defaultW = Math.max(shapeLength, 10);
    const hasX = node.x !== undefined && Number.isFinite(node.x);
    const hasY = node.y !== undefined && Number.isFinite(node.y);
    let px: number;
    let py: number;
    if (hasX && hasY) {
      px = node.x!;
      py = node.y!;
    } else {
      px = 40;
      py = maxExistingBottom + 80 + fallbackIdx * 120;
      fallbackIdx += 1;
    }
    const pw = node.w !== undefined && Number.isFinite(node.w) && node.w > 0 ? node.w : defaultW * 2;
    const ph = node.h !== undefined && Number.isFinite(node.h) && node.h > 0 ? node.h : 50;
    return { node, label, px, py, pw, ph };
  });

  const xIntervals = raw.map((item) => ({
    start: item.px,
    end: item.px + Math.max(1, item.pw),
    required: Math.max(4, item.label.length + 4),
  }));
  const yIntervals = raw.map((item) => ({
    start: item.py,
    end: item.py + Math.max(1, item.ph),
    required: 3,
  }));
  const xAxis = compressAxis(xIntervals, maxCols);
  const yAxis = compressAxis(yIntervals, null);
  if (!xAxis || !yAxis) return "";

  const boxes: AsciiBox[] = raw.map((item, i) => {
    const startX = item.px;
    const endX = item.px + Math.max(1, item.pw);
    const startY = item.py;
    const endY = item.py + Math.max(1, item.ph);
    return {
      ...item,
      cl: xAxis.positions.get(startX) ?? 0,
      cr: xAxis.positions.get(endX) ?? 1,
      rt: yAxis.positions.get(startY) ?? 0,
      rb: yAxis.positions.get(endY) ?? Math.max(2, (yAxis.positions.get(startY) ?? 0) + 2),
    };
  });

  let cols = 1;
  let rows = 1;
  for (const box of boxes) {
    cols = Math.max(cols, box.cr + 1);
    rows = Math.max(rows, box.rb + 1);
  }
  // Never exceed the requested column cap when compressible.
  const gridCols = Math.min(cols, maxCols);
  const mask = new Uint8Array(rows * gridCols);
  const chars: string[][] = Array.from({ length: rows }, () =>
    Array.from({ length: gridCols }, () => " "),
  );

  const addBits = (r: number, c: number, bits: number): void => {
    if (r < 0 || r >= rows || c < 0 || c >= gridCols) return;
    mask[r * gridCols + c] = (mask[r * gridCols + c] ?? 0) | bits;
  };

  const drawRect = (box: AsciiBox): void => {
    const left = Math.max(0, Math.min(gridCols - 2, box.cl));
    const right = Math.max(left + 1, Math.min(gridCols - 1, box.cr));
    const top = box.rt;
    const bottom = Math.max(top + 1, box.rb);
    for (let c = left; c <= right; c++) {
      const horiz = (c > left ? 8 : 0) | (c < right ? 2 : 0);
      addBits(top, c, horiz | (c === left || c === right ? 4 : 0));
      addBits(bottom, c, horiz | (c === left || c === right ? 1 : 0));
    }
    for (let r = top + 1; r < bottom; r++) {
      addBits(r, left, 1 | 4);
      addBits(r, right, 1 | 4);
    }
  };

  const drawHorizontal = (r: number, c1: number, c2: number): void => {
    const start = Math.min(c1, c2);
    const end = Math.max(c1, c2);
    if (start === end || r < 0 || r >= rows) return;
    for (let c = start; c <= end; c++) {
      if (c < 0 || c >= gridCols) continue;
      const bits = (c > start ? 8 : 0) | (c < end ? 2 : 0);
      if (bits !== 0) addBits(r, c, bits);
    }
  };

  const drawVertical = (c: number, r1: number, r2: number): void => {
    const start = Math.min(r1, r2);
    const end = Math.max(r1, r2);
    if (start === end || c < 0 || c >= gridCols) return;
    for (let r = start; r <= end; r++) {
      if (r < 0 || r >= rows) continue;
      const bits = (r > start ? 1 : 0) | (r < end ? 4 : 0);
      if (bits !== 0) addBits(r, c, bits);
    }
  };

  const boxByNode = new Map<string, AsciiBox>();
  for (const box of boxes) boxByNode.set(box.node.id, box);

  // Draw larger containers first, then inner boxes on top.
  const boxesForDraw = [...boxes].sort((a, b) => {
    const areaA = Math.max(1, a.pw) * Math.max(1, a.ph);
    const areaB = Math.max(1, b.pw) * Math.max(1, b.ph);
    return areaB - areaA || a.node.id.localeCompare(b.node.id);
  });
  for (const box of boxesForDraw) {
    if (box.node.kind === "decision" || box.node.kind === "endpoint") continue;
    drawRect(box);
  }

  const arrowheads: Array<{ r: number; c: number; ch: string }> = [];
  const centerOf = (box: AsciiBox): { r: number; c: number } => ({
    r: Math.floor((box.rt + box.rb) / 2),
    c: Math.floor((box.cl + box.cr) / 2),
  });

  for (const edge of graph.edges) {
    const src = boxByNode.get(edge.from);
    const dst = boxByNode.get(edge.to);
    if (!src || !dst || src.node.id === dst.node.id) continue;
    const sc = centerOf(src);
    const dc = centerOf(dst);
    const dx = dc.c - sc.c;
    const dy = dc.r - sc.r;
    const dstBelow = dst.rt > src.rb;
    const dstAbove = dst.rb < src.rt;
    const dstRight = dst.cl > src.cr;
    const dstLeft = dst.cr < src.cl;
    let vertical: boolean;
    if ((dstBelow || dstAbove) && !(dstRight || dstLeft)) vertical = true;
    else if ((dstRight || dstLeft) && !(dstBelow || dstAbove)) vertical = false;
    else if ((dstBelow || dstAbove) && Math.abs(dy) >= Math.abs(dx)) vertical = true;
    else if ((dstRight || dstLeft) && Math.abs(dx) > Math.abs(dy)) vertical = false;
    else if (dstBelow || dstAbove) vertical = true;
    else vertical = false;

    const targetBorderless = dst.node.kind === "decision" || dst.node.kind === "endpoint";
    if (vertical) {
      const down = dstBelow || (!dstAbove && dy >= 0);
      const srcCol = Math.max(src.cl + 1, Math.min(src.cr - 1, sc.c));
      const dstCol = Math.max(dst.cl + 1, Math.min(dst.cr - 1, dc.c));
      if (down) {
        const exitRow = src.rb;
        const entryRow = dst.rt;
        const midRow = Math.floor((exitRow + entryRow) / 2);
        if (entryRow - exitRow >= 2) {
          drawVertical(srcCol, exitRow, midRow);
          drawHorizontal(midRow, srcCol, dstCol);
          if (targetBorderless) {
            drawVertical(dstCol, midRow, Math.max(midRow, entryRow - 1));
            arrowheads.push({ r: Math.max(midRow + 1, entryRow), c: dstCol, ch: "▼" });
          } else {
            drawVertical(dstCol, midRow, entryRow);
            arrowheads.push({ r: Math.max(exitRow + 1, entryRow - 1), c: dstCol, ch: "▼" });
          }
        } else {
          drawVertical(srcCol, exitRow, Math.min(entryRow, exitRow + 1));
          arrowheads.push({ r: Math.min(entryRow, exitRow + 1), c: dstCol, ch: "▼" });
        }
      } else {
        const exitRow = src.rt;
        const entryRow = dst.rb;
        const midRow = Math.floor((exitRow + entryRow) / 2);
        if (exitRow - entryRow >= 2) {
          drawVertical(srcCol, exitRow, midRow);
          drawHorizontal(midRow, srcCol, dstCol);
          if (targetBorderless) {
            drawVertical(dstCol, Math.min(midRow, entryRow + 1), midRow);
            arrowheads.push({ r: Math.max(entryRow, midRow - 1), c: dstCol, ch: "▲" });
          } else {
            drawVertical(dstCol, midRow, entryRow);
            arrowheads.push({ r: Math.min(exitRow - 1, entryRow + 1), c: dstCol, ch: "▲" });
          }
        } else {
          drawVertical(srcCol, Math.max(entryRow, exitRow - 1), exitRow);
          arrowheads.push({ r: Math.max(entryRow, exitRow - 1), c: dstCol, ch: "▲" });
        }
      }
    } else {
      const right = dstRight || (!dstLeft && dx >= 0);
      const srcRow = Math.max(src.rt + 1, Math.min(src.rb - 1, sc.r));
      const dstRow = Math.max(dst.rt + 1, Math.min(dst.rb - 1, dc.r));
      if (right) {
        const exitCol = src.cr;
        const entryCol = dst.cl;
        const midCol = Math.floor((exitCol + entryCol) / 2);
        if (entryCol - exitCol >= 2) {
          drawHorizontal(srcRow, exitCol, midCol);
          drawVertical(midCol, srcRow, dstRow);
          if (targetBorderless) {
            drawHorizontal(dstRow, midCol, Math.max(midCol, entryCol - 1));
            arrowheads.push({ r: dstRow, c: Math.max(midCol, entryCol - 1), ch: "►" });
          } else {
            drawHorizontal(dstRow, midCol, entryCol);
            arrowheads.push({ r: dstRow, c: Math.max(exitCol + 1, entryCol - 1), ch: "►" });
          }
        } else {
          drawHorizontal(srcRow, exitCol, Math.min(entryCol, exitCol + 1));
          arrowheads.push({ r: dstRow, c: Math.min(entryCol, exitCol + 1), ch: "►" });
        }
      } else {
        const exitCol = src.cl;
        const entryCol = dst.cr;
        const midCol = Math.floor((exitCol + entryCol) / 2);
        if (exitCol - entryCol >= 2) {
          drawHorizontal(srcRow, exitCol, midCol);
          drawVertical(midCol, srcRow, dstRow);
          if (targetBorderless) {
            drawHorizontal(dstRow, Math.min(midCol, entryCol + 1), midCol);
            arrowheads.push({ r: dstRow, c: Math.min(midCol, entryCol + 1), ch: "◄" });
          } else {
            drawHorizontal(dstRow, midCol, entryCol);
            arrowheads.push({ r: dstRow, c: Math.min(exitCol - 1, entryCol + 1), ch: "◄" });
          }
        } else {
          drawHorizontal(srcRow, Math.max(entryCol, exitCol - 1), exitCol);
          arrowheads.push({ r: dstRow, c: Math.max(entryCol, exitCol - 1), ch: "◄" });
        }
      }
    }
  }

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < gridCols; c++) {
      const bits = mask[r * gridCols + c] ?? 0;
      chars[r]![c] = ASCII_JUNCTION[bits] ?? " ";
    }
  }

  const putText = (r: number, c: number, text: string, maxLen: number): void => {
    if (r < 0 || r >= rows) return;
    const clipped = truncateAscii(text, Math.max(0, Math.min(maxLen, gridCols - c)));
    for (let i = 0; i < clipped.length; i++) {
      const col = c + i;
      if (col >= 0 && col < gridCols) chars[r]![col] = clipped[i]!;
    }
  };

  // Labels: containers on their top border, other boxes centered; diamond and
  // ellipse shapes render inline without a border.
  const labelsForDraw = [...boxes].sort((a, b) => {
    const areaA = Math.max(1, a.pw) * Math.max(1, a.ph);
    const areaB = Math.max(1, b.pw) * Math.max(1, b.ph);
    return areaA - areaB || a.node.id.localeCompare(b.node.id);
  });
  for (const box of labelsForDraw) {
    const width = box.cr - box.cl + 1;
    if (box.node.kind === "decision" || box.node.kind === "endpoint") {
      const open = box.node.kind === "decision" ? "< " : "( ";
      const close = box.node.kind === "decision" ? " >" : " )";
      const maxLabel = Math.max(0, width - 4);
      const label = truncateAscii(box.label, maxLabel);
      const shape = `${open}${label}${close}`;
      const startCol = box.cl + Math.max(0, Math.floor((width - shape.length) / 2));
      putText(box.rt + Math.floor((box.rb - box.rt) / 2), startCol, shape, width);
      continue;
    }
    if (box.node.kind === "container") {
      const maxLabel = Math.max(1, width - 2);
      const label = truncateAscii(box.label, Math.max(1, maxLabel - 2));
      putText(box.rt, box.cl + 1, ` ${label} `, width - 2);
      continue;
    }
    const inner = Math.max(0, width - 2);
    if (inner <= 0) continue;
    const label = truncateAscii(box.label, inner);
    const startCol = box.cl + 1 + Math.max(0, Math.floor((inner - label.length) / 2));
    putText(box.rt + Math.floor((box.rb - box.rt) / 2), startCol, label, inner);
  }

  for (const arrow of arrowheads) putText(arrow.r, arrow.c, arrow.ch, 1);

  const lines = chars.map((row) => row.join("").replace(/ +$/g, ""));

  if (graph.edges.length > 0) {
    const parts = graph.edges.map((edge) => {
      const fromNode = graph.nodes.find((n) => n.id === edge.from);
      const toNode = graph.nodes.find((n) => n.id === edge.to);
      const from = fromNode ? nodeLabel(fromNode) : edge.from;
      const to = toNode ? nodeLabel(toNode) : edge.to;
      const label = edge.label ? ` (${oneLine(edge.label)})` : "";
      return `${from} -> ${to}${label}`;
    });
    lines.push(`Edges: ${parts.join(" · ")}`);
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// 3. Mermaid renderer
// ---------------------------------------------------------------------------

function mermaidId(raw: string, used: Set<string>): string {
  let base = raw.replace(/[^A-Za-z0-9_]/g, "_");
  if (!base || /^[0-9]/.test(base)) base = `n_${base}`;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function mermaidLabel(raw: string): string {
  return oneLine(raw)
    .replace(/"/g, "#quot;")
    .replace(/</g, "#lt;")
    .replace(/>/g, "#gt;")
    .replace(/\|/g, "#124;");
}

export function renderGraphAsMermaid(graph: BrainstormSceneGraph): string {
  const lines: string[] = ["flowchart TD"];
  const usedIds = new Set<string>();
  const safeIds = new Map<string, string>();
  for (const node of graph.nodes) {
    const safe = mermaidId(node.id, usedIds);
    safeIds.set(node.id, safe);
    const label = mermaidLabel(nodeLabel(node));
    let shape: string;
    switch (node.kind) {
      case "decision":
        shape = `${safe}{"${label}"}`;
        break;
      case "endpoint":
        shape = `${safe}(["${label}"])`;
        break;
      case "container":
        shape = `${safe}[["${label}"]]`;
        break;
      case "process":
      case "box":
      case "note":
      default:
        shape = `${safe}["${label}"]`;
        break;
    }
    lines.push(`  ${shape}`);
  }
  for (const edge of graph.edges) {
    const from = safeIds.get(edge.from);
    const to = safeIds.get(edge.to);
    if (!from || !to) continue;
    if (edge.label && oneLine(edge.label).length > 0) {
      lines.push(`  ${from} -->|"${mermaidLabel(edge.label)}"| ${to}`);
    } else {
      lines.push(`  ${from} --> ${to}`);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Excalidraw scene builders (patch + templates)
// ---------------------------------------------------------------------------

function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0 || 1;
}

function shapeTypeForKind(kind: BrainstormNodeKind): string {
  switch (kind) {
    case "container":
      return "frame";
    case "decision":
      return "diamond";
    case "endpoint":
      return "ellipse";
    case "box":
    case "process":
    case "note":
    default:
      return "rectangle";
  }
}

const BASE_ELEMENT = {
  angle: 0,
  strokeColor: "black",
  backgroundColor: "transparent",
  fillStyle: "solid",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 1,
  opacity: 100,
  groupIds: [] as string[],
  frameId: null as string | null,
  roundness: null as null | { type: number },
  seed: 1,
  version: 1,
  versionNonce: 1,
  isDeleted: false,
  boundElements: null as Array<{ type: string; id: string }> | null,
  updated: 1,
  link: null as string | null,
  locked: false,
};

function makeTextElement(opts: {
  id: string;
  containerId: string | null;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  containerHeight: number;
}): Record<string, unknown> {
  const label = oneLine(opts.text);
  const fontSize = 16;
  return {
    ...BASE_ELEMENT,
    id: opts.id,
    type: "text",
    x: opts.x,
    y: opts.y,
    width: Math.max(8, opts.width),
    height: Math.max(fontSize, opts.height),
    strokeColor: "black",
    backgroundColor: "transparent",
    text: label,
    originalText: label,
    fontSize,
    fontFamily: 1,
    textAlign: "center",
    verticalAlign: "middle",
    containerId: opts.containerId,
    lineHeight: 1.25,
    autoResize: true,
    boundElements: null,
    seed: hashSeed(`text:${opts.id}:${label}`),
    versionNonce: hashSeed(`nonce:${opts.id}:${label}`),
    customData: undefined,
  };
}

function makeShapeElement(opts: {
  id: string;
  label: string;
  kind: BrainstormNodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  note?: string;
  textId: string;
}): { shape: Record<string, unknown>; text: Record<string, unknown> } {
  const type = shapeTypeForKind(opts.kind);
  const label = oneLine(opts.label);
  const customData: Record<string, unknown> = { kind: opts.kind };
  if (opts.note !== undefined) customData.note = opts.note;
  const shape: Record<string, unknown> = {
    ...BASE_ELEMENT,
    id: opts.id,
    type,
    x: opts.x,
    y: opts.y,
    width: Math.max(8, opts.w),
    height: Math.max(3, opts.h),
    strokeColor: "black",
    backgroundColor: "transparent",
    roundness: type === "rectangle" ? { type: 3 } : null,
    boundElements: label ? [{ type: "text", id: opts.textId }] : null,
    seed: hashSeed(`shape:${opts.id}`),
    versionNonce: hashSeed(`nonce:shape:${opts.id}`),
    customData,
    ...(type === "frame" ? { name: label || opts.id } : {}),
  };
  const text = makeTextElement({
    id: opts.textId,
    containerId: opts.id,
    text: label,
    x: opts.x + 8,
    y: opts.y + Math.max(4, Math.floor((opts.h - 20) / 2)),
    width: Math.max(8, opts.w - 16),
    height: Math.max(16, Math.min(24, opts.h - 8)),
    containerHeight: opts.h,
  });
  return { shape, text };
}

function makeArrowElement(opts: {
  id: string;
  fromId: string;
  toId: string;
  start: { x: number; y: number };
  end: { x: number; y: number };
  label?: string;
  textId: string;
}): { arrow: Record<string, unknown>; text: Record<string, unknown> | null } {
  const dx = opts.end.x - opts.start.x;
  const dy = opts.end.y - opts.start.y;
  const label = opts.label ? oneLine(opts.label) : "";
  const arrow: Record<string, unknown> = {
    ...BASE_ELEMENT,
    id: opts.id,
    type: "arrow",
    x: opts.start.x,
    y: opts.start.y,
    width: Math.abs(dx),
    height: Math.abs(dy),
    strokeColor: "black",
    backgroundColor: "transparent",
    roundness: { type: 2 },
    points: [
      [0, 0],
      [dx, dy],
    ],
    lastCommitedPoint: [dx, dy],
    startBinding: { elementId: opts.fromId, focus: 0, gap: 4 },
    endBinding: { elementId: opts.toId, focus: 0, gap: 4 },
    startArrowhead: null,
    endArrowhead: "arrow",
    elbowed: false,
    boundElements: label ? [{ type: "text", id: opts.textId }] : null,
    seed: hashSeed(`arrow:${opts.id}`),
    versionNonce: hashSeed(`nonce:arrow:${opts.id}`),
    customData: undefined,
  };
  const text = label
    ? makeTextElement({
        id: opts.textId,
        containerId: opts.id,
        text: label,
        x: (opts.start.x + opts.end.x) / 2,
        y: (opts.start.y + opts.end.y) / 2 - 10,
        width: Math.max(24, label.length * 8),
        height: 20,
        containerHeight: 20,
      })
    : null;
  if (text) delete text.verticalAlign;
  return { arrow, text };
}

interface NodeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function nodeRect(node: BrainstormNode): NodeRect | null {
  if (
    node.x === undefined ||
    node.y === undefined ||
    node.w === undefined ||
    node.h === undefined ||
    !Number.isFinite(node.x) ||
    !Number.isFinite(node.y) ||
    !Number.isFinite(node.w) ||
    !Number.isFinite(node.h)
  ) {
    return null;
  }
  return { x: node.x, y: node.y, w: Math.max(1, node.w), h: Math.max(1, node.h) };
}

function rectsOverlap(a: NodeRect, b: NodeRect, margin = 20): boolean {
  return !(
    a.x + a.w + margin <= b.x ||
    b.x + b.w + margin <= a.x ||
    a.y + a.h + margin <= b.y ||
    b.y + b.h + margin <= a.y
  );
}

function arrowEndpointsForRects(from: NodeRect, to: NodeRect): {
  start: { x: number; y: number };
  end: { x: number; y: number };
} {
  const fcx = from.x + from.w / 2;
  const fcy = from.y + from.h / 2;
  const tcx = to.x + to.w / 2;
  const tcy = to.y + to.h / 2;
  const dx = tcx - fcx;
  const dy = tcy - fcy;
  if (Math.abs(dy) >= Math.abs(dx)) {
    if (dy >= 0) {
      return {
        start: { x: fcx, y: from.y + from.h },
        end: { x: tcx, y: to.y },
      };
    }
    return {
      start: { x: fcx, y: from.y },
      end: { x: tcx, y: to.y + to.h },
    };
  }
  if (dx >= 0) {
    return {
      start: { x: from.x + from.w, y: fcy },
      end: { x: to.x, y: tcy },
    };
  }
  return {
    start: { x: from.x, y: fcy },
    end: { x: to.x + to.w, y: tcy },
  };
}

function upsertBoundText(
  elements: Record<string, unknown>[],
  container: Record<string, unknown>,
  label: string,
  textId: string,
): void {
  const containerId = str(container.id) ?? "";
  const bound = Array.isArray(container.boundElements)
    ? (container.boundElements as unknown[])
    : [];
  let textIdExisting: string | null = null;
  for (const entry of bound) {
    const rec = asRecord(entry);
    if (rec && rec.type === "text" && typeof rec.id === "string") {
      textIdExisting = rec.id;
      break;
    }
  }
  let textEl = textIdExisting
    ? elements.find((el) => str(el.id) === textIdExisting && str(el.type) === "text")
    : elements.find(
        (el) => str(el.type) === "text" && str(el.containerId) === containerId,
      );
  const labelOne = oneLine(label);
  if (textEl) {
    textEl.text = labelOne;
    textEl.originalText = labelOne;
    textEl.containerId = containerId;
    if (!labelOne) {
      textEl.isDeleted = true;
    } else {
      textEl.isDeleted = false;
    }
    const width = num(container.width) ?? 100;
    const height = num(container.height) ?? 40;
    const x = num(container.x) ?? 0;
    const y = num(container.y) ?? 0;
    if (str(container.type) !== "arrow" && str(container.type) !== "line") {
      textEl.x = x + 8;
      textEl.y = y + Math.max(4, Math.floor((height - 20) / 2));
      textEl.width = Math.max(8, width - 16);
    }
    return;
  }
  if (!labelOne) return;
  textEl = makeTextElement({
    id: textId,
    containerId,
    text: labelOne,
    x: (num(container.x) ?? 0) + 8,
    y: (num(container.y) ?? 0) + 8,
    width: Math.max(8, (num(container.width) ?? 100) - 16),
    height: 20,
    containerHeight: num(container.height) ?? 40,
  });
  elements.push(textEl);
  const nextBound = bound.map((entry) => {
    const rec = asRecord(entry);
    return rec ? { ...rec } : entry;
  });
  nextBound.push({ type: "text", id: textId });
  container.boundElements = nextBound;
}

function cleanScene(elements: Record<string, unknown>[]): Record<string, unknown> {
  return {
    type: "excalidraw",
    version: 2,
    source: "noodlecup",
    elements,
    appState: {},
    files: {},
  };
}

// ---------------------------------------------------------------------------
// 4. Deterministic agent graph patch
// ---------------------------------------------------------------------------

export function applyAgentGraphPatch(
  existingScene: unknown,
  patch: { nodes: BrainstormNodePatch[]; edges: BrainstormEdgePatch[] },
): { sceneJson: string; graph: BrainstormSceneGraph } {
  const { scene, elements: sourceElements } = readScene(existingScene);
  const elements: Record<string, unknown>[] = sourceElements.map((el) => ({ ...el }));
  const existingGraph = compileExcalidrawToGraph(cleanScene(sourceElements));
  const existingNodeById = new Map(existingGraph.nodes.map((node) => [node.id, node]));
  const existingEdgeById = new Map(existingGraph.edges.map((edge) => [edge.id, edge]));

  const usedElementIds = new Set<string>();
  for (const el of elements) {
    const id = str(el.id);
    if (id) usedElementIds.add(id);
  }
  const allocateId = (prefix: string, counter: { value: number }): string => {
    while (usedElementIds.has(`${prefix}${counter.value}`)) counter.value += 1;
    const id = `${prefix}${counter.value}`;
    counter.value += 1;
    usedElementIds.add(id);
    return id;
  };
  const nodeCounter = { value: 1 };
  const edgeCounter = { value: 1 };

  const occupied: Array<{ id?: string; rect: NodeRect }> = [];
  const nodeRects = new Map<string, NodeRect>();
  for (const node of existingGraph.nodes) {
    const rect = nodeRect(node);
    if (rect) {
      occupied.push({ id: node.id, rect });
      nodeRects.set(node.id, rect);
    }
  }

  const findFreePosition = (
    w: number,
    h: number,
    parentId: string | null,
  ): { x: number; y: number } => {
    const parentRect = parentId ? nodeRects.get(parentId) : undefined;
    if (parentRect) {
      const innerX = parentRect.x + 24;
      const innerY = parentRect.y + 48;
      const maxX = parentRect.x + parentRect.w - w - 16;
      const maxY = parentRect.y + parentRect.h - h - 16;
      const colStep = Math.max(w + 24, 40);
      const rowStep = Math.max(h + 32, 40);
      for (let attempt = 0; attempt < 200; attempt++) {
        const x = innerX + (attempt % 2) * colStep;
        const y = innerY + Math.floor(attempt / 2) * rowStep;
        if (x > maxX || y > maxY) break;
        const candidate = { x, y, w, h };
        const collides = occupied.some(
          (entry) => entry.id !== parentId && rectsOverlap(candidate, entry.rect, 12),
        );
        if (!collides) return { x, y };
      }
    }
    for (let attempt = 0; attempt < 4000; attempt++) {
      const x = 40 + (attempt % 3) * 360;
      const y = 40 + Math.floor(attempt / 3) * 190;
      const candidate = { x, y, w, h };
      const collides = occupied.some((entry) => rectsOverlap(candidate, entry.rect, 20));
      if (!collides) return { x, y };
    }
    return { x: 40 + occupied.length * 40, y: 40 + occupied.length * 40 };
  };

  for (const patchNode of patch.nodes) {
    const existingNode = patchNode.id ? existingNodeById.get(patchNode.id) : undefined;
    let id = patchNode.id?.trim() || "";
    if (!id) id = allocateId("n", nodeCounter);
    else usedElementIds.add(id);

    if (existingNode) {
      const kind = patchNode.kind ?? existingNode.kind;
      const label = patchNode.label !== undefined ? oneLine(patchNode.label) : existingNode.label;
      const shapeEl = elements.find((el) => str(el.id) === id);
      if (shapeEl) {
        if (patchNode.kind !== undefined) {
          shapeEl.type = shapeTypeForKind(kind);
          if (shapeTypeForKind(kind) === "frame" && !str(shapeEl.name)) {
            shapeEl.name = label || id;
          }
        }
        if (patchNode.note !== undefined) {
          const custom: Record<string, unknown> = { ...(asRecord(shapeEl.customData) ?? {}), kind };
          if (patchNode.note !== null && patchNode.note !== "") custom.note = patchNode.note;
          else delete custom.note;
          shapeEl.customData = custom;
        } else if (patchNode.kind !== undefined) {
          const custom: Record<string, unknown> = { ...(asRecord(shapeEl.customData) ?? {}), kind };
          shapeEl.customData = custom;
        }
        if (patchNode.label !== undefined) {
          upsertBoundText(elements, shapeEl, label, `${id}-text`);
        }
      }
      const rect = nodeRect(existingNode);
      if (rect) nodeRects.set(id, rect);
      continue;
    }

    const kind = patchNode.kind ?? "box";
    const label = patchNode.label !== undefined ? oneLine(patchNode.label) : "Untitled";
    const note = patchNode.note ?? undefined;
    const defaultW = kind === "container" ? 420 : Math.max(200, label.length * 8 + 60);
    const defaultH = kind === "container" ? 240 : kind === "decision" ? 90 : 72;
    const w = patchNode.w !== undefined && patchNode.w > 0 ? patchNode.w : defaultW;
    const h = patchNode.h !== undefined && patchNode.h > 0 ? patchNode.h : defaultH;
    const parentId = patchNode.parentId ?? null;
    let x: number;
    let y: number;
    const explicit =
      patchNode.x !== undefined &&
      patchNode.y !== undefined &&
      Number.isFinite(patchNode.x) &&
      Number.isFinite(patchNode.y)
        ? { x: patchNode.x, y: patchNode.y, w, h }
        : null;
    if (
      explicit &&
      !occupied.some((entry) => rectsOverlap(explicit, entry.rect, 20))
    ) {
      x = explicit.x;
      y = explicit.y;
    } else {
      const pos = findFreePosition(w, h, parentId);
      x = pos.x;
      y = pos.y;
    }
    const textId = `${id}-text`;
    const built = makeShapeElement({
      id,
      label,
      kind,
      x,
      y,
      w,
      h,
      ...(note !== undefined ? { note } : {}),
      textId,
    });
    elements.push(built.shape);
    elements.push(built.text);
    const rect = { x, y, w, h };
    occupied.push({ id, rect });
    nodeRects.set(id, rect);
  }

  const ensureShapeBoundArrow = (shapeId: string, arrowId: string): void => {
    const shapeEl = elements.find((el) => str(el.id) === shapeId);
    if (!shapeEl) return;
    const bound = Array.isArray(shapeEl.boundElements)
      ? (shapeEl.boundElements as unknown[]).map((entry) => {
          const rec = asRecord(entry);
          return rec ? { ...rec } : entry;
        })
      : [];
    if (!bound.some((entry) => asRecord(entry)?.id === arrowId)) {
      bound.push({ type: "arrow", id: arrowId });
      shapeEl.boundElements = bound;
    }
  };

  for (const patchEdge of patch.edges) {
    const from = patchEdge.from.trim();
    const to = patchEdge.to.trim();
    if (!from || !to || from === to) continue;
    const fromRect = nodeRects.get(from);
    const toRect = nodeRects.get(to);
    if (!fromRect || !toRect) continue;
    const existingEdge = patchEdge.id ? existingEdgeById.get(patchEdge.id) : undefined;
    let edgeId = patchEdge.id?.trim() || "";
    if (existingEdge) {
      const arrowEl = elements.find((el) => str(el.id) === edgeId);
      if (arrowEl) {
        if (patchEdge.from !== existingEdge.from || patchEdge.to !== existingEdge.to) {
          const endpoints = arrowEndpointsForRects(fromRect, toRect);
          const dx = endpoints.end.x - endpoints.start.x;
          const dy = endpoints.end.y - endpoints.start.y;
          arrowEl.x = endpoints.start.x;
          arrowEl.y = endpoints.start.y;
          arrowEl.width = Math.abs(dx);
          arrowEl.height = Math.abs(dy);
          arrowEl.points = [
            [0, 0],
            [dx, dy],
          ];
          arrowEl.lastCommitedPoint = [dx, dy];
          arrowEl.startBinding = { elementId: from, focus: 0, gap: 4 };
          arrowEl.endBinding = { elementId: to, focus: 0, gap: 4 };
        }
        if (patchEdge.label !== undefined) {
          upsertBoundText(elements, arrowEl, patchEdge.label ?? "", `${edgeId}-text`);
        }
      }
      continue;
    }
    if (!edgeId) edgeId = allocateId("e", edgeCounter);
    else usedElementIds.add(edgeId);
    const endpoints = arrowEndpointsForRects(fromRect, toRect);
    const built = makeArrowElement({
      id: edgeId,
      fromId: from,
      toId: to,
      start: endpoints.start,
      end: endpoints.end,
      ...(patchEdge.label ? { label: patchEdge.label } : {}),
      textId: `${edgeId}-text`,
    });
    elements.push(built.arrow);
    if (built.text) elements.push(built.text);
    ensureShapeBoundArrow(from, edgeId);
    ensureShapeBoundArrow(to, edgeId);
  }

  const nextScene: Record<string, unknown> = {
    ...scene,
    type: "excalidraw",
    version: 2,
    source: str(scene.source) ?? "noodlecup",
    elements,
    appState: asRecord(scene.appState) ?? {},
    files: asRecord(scene.files) ?? {},
  };
  const sceneJson = JSON.stringify(nextScene);
  return { sceneJson, graph: compileExcalidrawToGraph(sceneJson) };
}

// ---------------------------------------------------------------------------
// 5. Starter templates
// ---------------------------------------------------------------------------

interface TemplateNodeSeed {
  id: string;
  label: string;
  kind: BrainstormNodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  parentId?: string;
}

interface TemplateEdgeSeed {
  id: string;
  from: string;
  to: string;
  label?: string;
}

function buildTemplateScene(
  seeds: { nodes: TemplateNodeSeed[]; edges: TemplateEdgeSeed[] },
): string {
  const elements: Record<string, unknown>[] = [];
  const rects = new Map<string, NodeRect>();
  const parentFrame = new Map<string, string>();
  for (const seed of seeds.nodes) {
    const built = makeShapeElement({
      id: seed.id,
      label: seed.label,
      kind: seed.kind,
      x: seed.x,
      y: seed.y,
      w: seed.w,
      h: seed.h,
      textId: `${seed.id}-text`,
    });
    if (seed.parentId) parentFrame.set(seed.id, seed.parentId);
    elements.push(built.shape);
    elements.push(built.text);
    rects.set(seed.id, { x: seed.x, y: seed.y, w: seed.w, h: seed.h });
  }
  for (const el of elements) {
    const id = str(el.id);
    if (!id) continue;
    const frameId = parentFrame.get(id);
    if (frameId) el.frameId = frameId;
  }
  for (const edge of seeds.edges) {
    const fromRect = rects.get(edge.from);
    const toRect = rects.get(edge.to);
    if (!fromRect || !toRect) continue;
    const endpoints = arrowEndpointsForRects(fromRect, toRect);
    const built = makeArrowElement({
      id: edge.id,
      fromId: edge.from,
      toId: edge.to,
      start: endpoints.start,
      end: endpoints.end,
      ...(edge.label ? { label: edge.label } : {}),
      textId: `${edge.id}-text`,
    });
    elements.push(built.arrow);
    if (built.text) elements.push(built.text);
  }
  return JSON.stringify(cleanScene(elements));
}

export function buildBrainstormTemplate(templateId: BrainstormTemplateId): {
  sceneJson: string;
  title: string;
} {
  switch (templateId) {
    case "ui_shell":
      return {
        title: "UI Shell",
        sceneJson: buildTemplateScene({
          nodes: [
            { id: "frame-shell", label: "App Shell", kind: "container", x: 0, y: 0, w: 720, h: 520 },
            { id: "ui-header", label: "Header", kind: "process", x: 24, y: 24, w: 672, h: 64, parentId: "frame-shell" },
            { id: "ui-sidebar", label: "Sidebar", kind: "box", x: 24, y: 112, w: 180, h: 384, parentId: "frame-shell" },
            { id: "ui-content", label: "Main Content", kind: "box", x: 228, y: 112, w: 468, h: 300, parentId: "frame-shell" },
            { id: "ui-footer", label: "Footer", kind: "box", x: 228, y: 436, w: 468, h: 60, parentId: "frame-shell" },
          ],
          edges: [],
        }),
      };
    case "flowchart":
      return {
        title: "Flowchart",
        sceneJson: buildTemplateScene({
          nodes: [
            { id: "fc-start", label: "Start", kind: "endpoint", x: 300, y: 20, w: 140, h: 60 },
            { id: "fc-check", label: "Input valid?", kind: "decision", x: 280, y: 140, w: 180, h: 100 },
            { id: "fc-process", label: "Process request", kind: "process", x: 280, y: 320, w: 180, h: 72 },
            { id: "fc-done", label: "Done", kind: "endpoint", x: 300, y: 460, w: 140, h: 60 },
          ],
          edges: [
            { id: "fc-e1", from: "fc-start", to: "fc-check" },
            { id: "fc-e2", from: "fc-check", to: "fc-process", label: "yes" },
            { id: "fc-e3", from: "fc-check", to: "fc-done", label: "no" },
            { id: "fc-e4", from: "fc-process", to: "fc-done" },
          ],
        }),
      };
    case "sequence":
      return {
        title: "Sequence",
        sceneJson: buildTemplateScene({
          nodes: [
            { id: "seq-client", label: "Client", kind: "endpoint", x: 40, y: 40, w: 140, h: 64 },
            { id: "seq-server", label: "Server", kind: "box", x: 300, y: 40, w: 140, h: 64 },
            { id: "seq-db", label: "Database", kind: "box", x: 560, y: 40, w: 160, h: 64 },
          ],
          edges: [
            { id: "seq-e1", from: "seq-client", to: "seq-server", label: "request" },
            { id: "seq-e2", from: "seq-server", to: "seq-db", label: "query" },
            { id: "seq-e3", from: "seq-db", to: "seq-server", label: "rows" },
            { id: "seq-e4", from: "seq-server", to: "seq-client", label: "response" },
          ],
        }),
      };
    case "blank":
    default:
      return {
        title: "Blank",
        sceneJson: JSON.stringify(cleanScene([])),
      };
  }
}
