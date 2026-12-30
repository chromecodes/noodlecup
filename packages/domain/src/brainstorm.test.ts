import { describe, expect, it } from "vitest";
import {
  BRAINSTORM_TEMPLATE_IDS,
  BrainstormBoardCreateSchema,
  BrainstormDecisionInputSchema,
  BrainstormGraphPatchSchema,
  BrainstormSceneGraphSchema,
  BrainstormSendToCalendarSchema,
  BrainstormTaskInputSchema,
  applyAgentGraphPatch,
  buildBrainstormTemplate,
  compileExcalidrawToGraph,
  renderGraphAsAscii,
  renderGraphAsMermaid,
  type BrainstormSceneGraph,
} from "./brainstorm.js";

const rect = (id: string, x: number, y: number, width: number, height: number, extra: Record<string, unknown> = {}) => ({
  id,
  type: "rectangle",
  x,
  y,
  width,
  height,
  ...extra,
});

const text = (id: string, value: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({
  id,
  type: "text",
  text: value,
  x,
  y,
  width: 60,
  height: 20,
  ...extra,
});

describe("brainstorm compiler — Excalidraw scene → graph", () => {
  it("maps shapes, binds labels, filters deleted elements, and resolves containment", () => {
    const scene = {
      type: "excalidraw",
      elements: [
        { id: "frame-1", type: "frame", x: 0, y: 0, width: 800, height: 600, name: "Shell" },
        text("frame-label", "App Shell", 20, 10, { containerId: "frame-1" }),
        rect("box-1", 40, 60, 240, 120),
        text("box-label", "Header", 60, 100, { containerId: "box-1" }),
        {
          id: "dec-1",
          type: "diamond",
          x: 40,
          y: 240,
          width: 220,
          height: 120,
          customData: { kind: "decision" },
        },
        // Unbound label resolves geometrically to the diamond center.
        text("dec-label", "Valid?", 120, 290),
        { id: "end-1", type: "ellipse", x: 360, y: 60, width: 160, height: 80 },
        {
          id: "process-1",
          type: "rectangle",
          x: 360,
          y: 240,
          width: 200,
          height: 80,
          customData: { kind: "process", note: "bounded worker" },
        },
        rect("deleted-1", 360, 400, 100, 50, { isDeleted: true }),
        {
          id: "sketch-ignored",
          type: "freedraw",
          x: 600,
          y: 400,
          width: 40,
          height: 40,
          points: [
            [0, 0],
            [10, 10],
          ],
        },
        {
          id: "sketch-note",
          type: "freedraw",
          x: 600,
          y: 460,
          width: 40,
          height: 40,
          points: [
            [0, 0],
            [10, 10],
          ],
          customData: { label: "Loose sketch" },
        },
        text("floating-1", "Standalone memo", 900, 120),
      ],
    };

    const graph = compileExcalidrawToGraph(scene);
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));

    expect(byId.has("deleted-1")).toBe(false);
    expect(byId.has("sketch-ignored")).toBe(false);
    expect(byId.get("frame-1")).toMatchObject({ kind: "container", label: "App Shell" });
    expect(byId.get("box-1")).toMatchObject({ kind: "box", label: "Header", parentId: "frame-1" });
    expect(byId.get("dec-1")).toMatchObject({ kind: "decision", label: "Valid?", parentId: "frame-1" });
    expect(byId.get("end-1")).toMatchObject({ kind: "endpoint", parentId: "frame-1" });
    expect(byId.get("process-1")).toMatchObject({
      kind: "process",
      note: "bounded worker",
      parentId: "frame-1",
    });
    expect(byId.get("sketch-note")).toMatchObject({ kind: "note", note: "[sketch]", label: "Loose sketch" });
    expect(byId.get("floating-1")).toMatchObject({ kind: "note", label: "Standalone memo" });
    // Frame has no parent; smaller boxes live inside the frame.
    expect(byId.get("frame-1")?.parentId).toBeUndefined();
  });

  it("compiles bound and fallback arrows with labels, skipping edges without valid endpoints", () => {
    const boundScene = {
      elements: [
        rect("a", 0, 0, 120, 60),
        text("a-label", "Alpha", 20, 20, { containerId: "a" }),
        rect("b", 0, 200, 120, 60),
        text("b-label", "Beta", 20, 220, { containerId: "b" }),
        {
          id: "arrow-1",
          type: "arrow",
          x: 60,
          y: 60,
          width: 0,
          height: 140,
          points: [
            [0, 0],
            [0, 140],
          ],
          startBinding: { elementId: "a" },
          endBinding: { elementId: "b" },
        },
        text("arrow-label", "next", 64, 120, { containerId: "arrow-1" }),
      ],
    };
    // Geometry fallback: arrow endpoints nearest distinct shapes.
    const fallbackScene = {
      elements: [
        rect("left", 0, 0, 100, 50),
        rect("right", 300, 0, 100, 50),
        {
          id: "fallback-arrow",
          type: "arrow",
          x: 100,
          y: 25,
          width: 200,
          height: 0,
          points: [
            [0, 0],
            [200, 0],
          ],
          customData: { label: "fallback" },
        },
      ],
    };

    const boundGraph = compileExcalidrawToGraph(boundScene);
    expect(boundGraph.edges).toEqual([
      { id: "arrow-1", from: "a", to: "b", label: "next" },
    ]);

    const fallbackGraph = compileExcalidrawToGraph(fallbackScene);
    expect(fallbackGraph.edges).toEqual([
      { id: "fallback-arrow", from: "left", to: "right", label: "fallback" },
    ]);

    const loneNodeGraph = compileExcalidrawToGraph({
      elements: [
        rect("only", 0, 0, 100, 50),
        {
          id: "dangling",
          type: "arrow",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          points: [
            [0, 0],
            [10, 10],
          ],
        },
      ],
    });
    expect(loneNodeGraph.edges).toEqual([]);
  });

  it("handles malformed scene inputs without throwing", () => {
    expect(compileExcalidrawToGraph("not json")).toEqual({ nodes: [], edges: [] });
    expect(compileExcalidrawToGraph(null)).toEqual({ nodes: [], edges: [] });
    expect(compileExcalidrawToGraph({ elements: "nope" })).toEqual({ nodes: [], edges: [] });
  });
});

describe("brainstorm compiler — ASCII renderer", () => {
  it("draws crisp box corners, diamonds, ellipses, arrows, and an edges footer", () => {
    const graph: BrainstormSceneGraph = {
      nodes: [
        { id: "a", label: "Alpha", kind: "box", x: 0, y: 0, w: 120, h: 60 },
        { id: "d", label: "Check", kind: "decision", x: 0, y: 140, w: 160, h: 90 },
        { id: "e", label: "Done", kind: "endpoint", x: 0, y: 300, w: 120, h: 60 },
      ],
      edges: [
        { id: "e1", from: "a", to: "d", label: "review" },
        { id: "e2", from: "d", to: "e" },
      ],
    };
    const ascii = renderGraphAsAscii(graph);
    expect(ascii).toContain("┌");
    expect(ascii).toContain("┐");
    expect(ascii).toContain("└");
    expect(ascii).toContain("┘");
    expect(ascii).toContain("Alpha");
    expect(ascii).toContain("< Check >");
    expect(ascii).toContain("( Done )");
    expect(ascii).toMatch(/[▼▲►◄]/);
    expect(ascii).toContain("Edges: Alpha -> Check (review) · Check -> Done");
  });

  it("respects min box width/height and the maxCols cap", () => {
    const tiny = renderGraphAsAscii({
      nodes: [{ id: "a", label: "A", kind: "box", x: 0, y: 0, w: 20, h: 10 }],
      edges: [],
    });
    const lines = tiny.split("\n");
    expect(lines).toHaveLength(3);
    expect(Math.max(...lines.map((line) => line.length))).toBeGreaterThanOrEqual(5);
    expect(lines[0]!.startsWith("┌")).toBe(true);
    expect(lines[2]!.startsWith("└")).toBe(true);
    expect(tiny).toContain("A");

    const graph: BrainstormSceneGraph = {
      nodes: [
        { id: "wide-1", label: "A very long first label", kind: "box", x: 0, y: 0, w: 400, h: 80 },
        { id: "wide-2", label: "Another quite long label", kind: "box", x: 500, y: 0, w: 400, h: 80 },
      ],
      edges: [],
    };
    const capped = renderGraphAsAscii(graph, { maxCols: 24 });
    for (const line of capped.split("\n")) {
      expect(line.length).toBeLessThanOrEqual(24);
    }
  });

  it("returns an empty string for an empty graph and renders arrows horizontally", () => {
    expect(renderGraphAsAscii({ nodes: [], edges: [] })).toBe("");
    const horizontal = renderGraphAsAscii({
      nodes: [
        { id: "l", label: "Left", kind: "box", x: 0, y: 0, w: 100, h: 40 },
        { id: "r", label: "Right", kind: "box", x: 240, y: 0, w: 100, h: 40 },
      ],
      edges: [{ id: "e", from: "l", to: "r" }],
    });
    expect(horizontal).toMatch(/[►◄]/);
    expect(horizontal).toContain("Edges: Left -> Right");
  });
});

describe("brainstorm compiler — Mermaid renderer", () => {
  it("emits valid flowchart TD with escaped labels and edge labels", () => {
    const graph: BrainstormSceneGraph = {
      nodes: [
        { id: "start node", label: 'Say "hi" <now>', kind: "decision" },
        { id: "1-end", label: "Done | end", kind: "endpoint" },
        { id: "frame", label: "Scope", kind: "container" },
        { id: "proc", label: "Work", kind: "process" },
      ],
      edges: [
        { id: "e1", from: "start node", to: "1-end", label: "yes|no" },
        { id: "e2", from: "proc", to: "missing" },
      ],
    };
    const mermaid = renderGraphAsMermaid(graph);
    const lines = mermaid.split("\n");
    expect(lines[0]).toBe("flowchart TD");
    expect(mermaid).toContain('start_node{"Say #quot;hi#quot; #lt;now#gt;"}');
    expect(mermaid).toContain('n_1_end(["Done #124; end"])');
    expect(mermaid).toContain('frame[["Scope"]]');
    expect(mermaid).toContain('proc["Work"]');
    expect(mermaid).toContain('start_node -->|"yes#124;no"| n_1_end');
    expect(mermaid).not.toContain("missing");
  });
});

describe("brainstorm compiler — deterministic agent patch", () => {
  it("preserves existing human positions, updates labels, and places new nodes on a free grid", () => {
    const template = buildBrainstormTemplate("flowchart");
    const before = compileExcalidrawToGraph(template.sceneJson);
    const beforeById = new Map(before.nodes.map((node) => [node.id, node]));

    const patch = {
      nodes: [
        { id: "fc-start", label: "Begin" },
        { id: "agent-box", label: "Agent Box", kind: "box" as const, note: "hello" },
        { label: "Auto Note", kind: "note" as const },
      ],
      edges: [
        { from: "fc-done", to: "agent-box", label: "handoff" },
        { from: "fc-done", to: "missing-node" },
      ],
    };
    const parsedPatch = BrainstormGraphPatchSchema.parse(patch);
    const result = applyAgentGraphPatch(template.sceneJson, parsedPatch);
    const graph = result.graph;
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));

    // Existing node keeps exact coordinates while its label changes.
    expect(byId.get("fc-start")).toMatchObject({ label: "Begin" });
    expect(byId.get("fc-start")?.x).toBe(beforeById.get("fc-start")?.x);
    expect(byId.get("fc-start")?.y).toBe(beforeById.get("fc-start")?.y);

    // New labeled node gets a non-zero, non-overlapping position and note metadata.
    const added = byId.get("agent-box");
    expect(added).toMatchObject({ kind: "box", label: "Agent Box", note: "hello" });
    expect(added?.x).toBeGreaterThan(0);
    expect(added?.y).toBeGreaterThan(0);
    for (const existing of before.nodes) {
      const overlapX =
        added!.x! < existing.x! + existing.w! && added!.x! + added!.w! > existing.x!;
      const overlapY =
        added!.y! < existing.y! + existing.h! && added!.y! + added!.h! > existing.y!;
      expect(overlapX && overlapY).toBe(false);
    }

    // Auto-id node also lands on the grid and is not piled at (0, 0).
    const auto = graph.nodes.find((node) => node.label === "Auto Note");
    expect(auto).toBeTruthy();
    expect(auto?.x).toBeGreaterThan(0);
    expect(auto?.y).toBeGreaterThan(0);

    // Valid edge created, unknown endpoint edge skipped.
    expect(graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: "fc-done", to: "agent-box", label: "handoff" }),
      ]),
    );
    expect(graph.edges).toHaveLength(5);

    // Resulting scene JSON is parseable and the graph survives round-trip compile.
    expect(() => JSON.parse(result.sceneJson)).not.toThrow();
    expect(BrainstormSceneGraphSchema.parse(compileExcalidrawToGraph(result.sceneJson))).toEqual(graph);
  });
});

describe("brainstorm templates", () => {
  it("returns clean starter scenes for all four template ids", () => {
    const expectedCounts: Record<string, number> = {
      blank: 0,
      ui_shell: 5,
      flowchart: 4,
      sequence: 3,
    };
    for (const id of BRAINSTORM_TEMPLATE_IDS) {
      const template = buildBrainstormTemplate(id);
      expect(template.title.length).toBeGreaterThan(0);
      const parsed = JSON.parse(template.sceneJson) as { type: string; elements: unknown[] };
      expect(parsed.type).toBe("excalidraw");
      expect(Array.isArray(parsed.elements)).toBe(true);
      // Named colors only — no hardcoded hex colors in starter scenes.
      expect(template.sceneJson).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      const graph = compileExcalidrawToGraph(template.sceneJson);
      expect(graph.nodes).toHaveLength(expectedCounts[id]!);
    }
    expect(compileExcalidrawToGraph(buildBrainstormTemplate("ui_shell").sceneJson).nodes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "ui-header", parentId: "frame-shell" })]),
    );
    expect(compileExcalidrawToGraph(buildBrainstormTemplate("flowchart").sceneJson).edges).toHaveLength(4);
    expect(compileExcalidrawToGraph(buildBrainstormTemplate("sequence").sceneJson).edges).toHaveLength(4);
  });
});

describe("brainstorm payload schemas", () => {
  it("validates route and MCP payloads at the domain boundary", () => {
    expect(
      BrainstormBoardCreateSchema.safeParse({ title: "Sketch", templateId: "ui_shell" }).success,
    ).toBe(true);
    expect(BrainstormBoardCreateSchema.safeParse({ title: "   " }).success).toBe(false);
    expect(BrainstormBoardCreateSchema.safeParse({ title: "Sketch", templateId: "nope" }).success).toBe(false);

    expect(BrainstormDecisionInputSchema.parse({ title: "Pick DB" })).toEqual({ title: "Pick DB" });
    expect(
      BrainstormDecisionInputSchema.safeParse({ title: "Pick DB", status: "maybe" }).success,
    ).toBe(false);

    expect(BrainstormTaskInputSchema.parse({ title: "Wire API" }).title).toBe("Wire API");
    expect(
      BrainstormTaskInputSchema.safeParse({ title: "Wire API", estTokensP50: -1 }).success,
    ).toBe(false);
    expect(
      BrainstormTaskInputSchema.safeParse({ title: "Wire API", status: "bogus" }).success,
    ).toBe(false);

    expect(
      BrainstormSendToCalendarSchema.safeParse({
        startAt: 1000,
        endAt: 2000,
        timezone: "UTC",
      }).success,
    ).toBe(true);
    expect(BrainstormSendToCalendarSchema.safeParse({ startAt: 2000, endAt: 1000 }).success).toBe(
      false,
    );
  });
});
