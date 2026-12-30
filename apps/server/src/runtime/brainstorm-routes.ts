import type { FastifyInstance } from "fastify";
import type { Repositories } from "@noodlecup/db";
import {
  BrainstormBoardCreateSchema,
  BrainstormBoardPatchSchema,
  BrainstormCompileFormatSchema,
  BrainstormDecisionInputSchema,
  BrainstormDecisionPatchSchema,
  BrainstormSceneGraphSchema,
  BrainstormSendToCalendarSchema,
  BrainstormTaskInputSchema,
  BrainstormTaskPatchSchema,
  buildBrainstormTemplate,
  compileExcalidrawToGraph,
  estimateTokens,
  renderGraphAsAscii,
  renderGraphAsMermaid,
  type BrainstormBoardRecord,
  type BrainstormCompileFormat,
  type BrainstormSceneGraph,
} from "@noodlecup/domain";
import { detectTimeZone, isValidTimeZone } from "./time-service.js";

const bad = (code: number, message: string) => ({ statusCode: code, error: message });

function zodMessage(error: { issues: Array<{ message: string }> }): string {
  return error.issues[0]?.message ?? "invalid payload";
}

function normalizeSceneJson(value: string | Record<string, unknown>): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function parseGraph(board: Pick<BrainstormBoardRecord, "sceneJson" | "semanticJson">): BrainstormSceneGraph {
  try {
    const parsed = BrainstormSceneGraphSchema.safeParse(JSON.parse(board.semanticJson));
    if (parsed.success) return parsed.data;
  } catch {
    /* fall back to compiling the scene */
  }
  return compileExcalidrawToGraph(board.sceneJson);
}

function compileBoard(board: BrainstormBoardRecord, format: BrainstormCompileFormat): string {
  const graph = parseGraph(board);
  if (format === "semantic") return JSON.stringify(graph);
  if (format === "mermaid") return renderGraphAsMermaid(graph);
  return board.asciiCache || renderGraphAsAscii(graph);
}

/**
 * Brainstorm dual-surface HTTP routes (docs/brainstorm-dual-surface-blueprint.md §5).
 *
 * Both the Standalone module and the Thread right-panel share one DB row via
 * these endpoints; every mutation broadcasts `brainstorm_updated` so both
 * surfaces refresh live. Zero SQL outside `packages/db/`.
 */
export function registerBrainstormRoutes(
  app: FastifyInstance,
  opts: {
    repos: Repositories;
    broadcast?: (payload: unknown) => void;
  },
): void {
  const { repos } = opts;
  const broadcast = opts.broadcast ?? (() => {});

  const broadcastBoard = (board: BrainstormBoardRecord): void => {
    broadcast({
      type: "brainstorm_updated",
      boardId: board.id,
      threadId: board.threadId,
      projectId: board.projectId,
      version: board.version,
      updatedAt: board.updatedAt,
    });
  };

  /** Reflection of the board after a decision/task mutation (touch bumps updatedAt only). */
  const broadcastLatest = (boardId: string, fallback: BrainstormBoardRecord): void => {
    broadcastBoard(repos.brainstorm.get(boardId) ?? fallback);
  };

  // ---- Boards ----
  app.get("/api/brainstorms", async (req) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const projectId = typeof q.projectId === "string" && q.projectId.trim() ? q.projectId.trim() : undefined;
    const threadId = typeof q.threadId === "string" && q.threadId.trim() ? q.threadId.trim() : undefined;
    const search = typeof q.q === "string" && q.q.trim() ? q.q.trim() : undefined;
    const boards = repos.brainstorm.listSummaries({
      ...(projectId !== undefined ? { projectId } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
      ...(search !== undefined ? { q: search } : {}),
    });
    return { boards };
  });

  app.post("/api/brainstorms", async (req, reply) => {
    const parsed = BrainstormBoardCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(bad(400, zodMessage(parsed.error)));
    }
    const input = parsed.data;
    let sceneJson: string;
    if (input.sceneJson !== undefined) {
      sceneJson = normalizeSceneJson(input.sceneJson);
    } else {
      sceneJson = buildBrainstormTemplate(input.templateId ?? "blank").sceneJson;
    }
    const board = repos.brainstorm.create({
      title: input.title,
      projectId: input.projectId ?? null,
      threadId: input.threadId ?? null,
      sceneJson,
    });
    broadcastBoard(board);
    return reply.code(201).send({ board });
  });

  app.get("/api/brainstorms/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const board = repos.brainstorm.get(id);
    if (!board) return reply.code(404).send(bad(404, "board not found"));
    return {
      board,
      decisions: repos.brainstorm.listDecisions(id),
      tasks: repos.brainstorm.listTasks(id),
    };
  });

  app.patch("/api/brainstorms/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = BrainstormBoardPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(bad(400, zodMessage(parsed.error)));
    }
    const input = parsed.data;
    const result = repos.brainstorm.update(id, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
      ...(input.sceneJson !== undefined ? { sceneJson: normalizeSceneJson(input.sceneJson) } : {}),
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    });
    if (!result.ok) {
      if (result.reason === "not_found") {
        return reply.code(404).send(bad(404, "board not found"));
      }
      return reply.code(409).send({
        ...bad(409, "board version conflict"),
        currentVersion: result.currentVersion,
        board: result.board,
      });
    }
    broadcastBoard(result.board);
    return { board: result.board };
  });

  app.delete("/api/brainstorms/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = repos.brainstorm.get(id);
    if (!existing) return reply.code(404).send(bad(404, "board not found"));
    repos.brainstorm.delete(id);
    broadcastBoard({ ...existing, updatedAt: Date.now() });
    return reply.code(204).send();
  });

  // ---- Compiled views (never raw Excalidraw scene JSON) ----
  app.get("/api/brainstorms/:id/compiled", async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = (req.query ?? {}) as { format?: string };
    const rawFormat = typeof q.format === "string" && q.format.trim() ? q.format.trim() : "ascii";
    const parsedFormat = BrainstormCompileFormatSchema.safeParse(rawFormat);
    if (!parsedFormat.success) {
      return reply.code(400).send(bad(400, "format must be one of ascii, mermaid, semantic"));
    }
    const board = repos.brainstorm.get(id);
    if (!board) return reply.code(404).send(bad(404, "board not found"));
    const format = parsedFormat.data;
    const content = compileBoard(board, format);
    return {
      boardId: board.id,
      version: board.version,
      format,
      content,
      approxTokens: estimateTokens(content),
      estimated: true as const,
    };
  });

  // ---- Decisions ----
  app.post("/api/brainstorms/:id/decisions", async (req, reply) => {
    const { id } = req.params as { id: string };
    const board = repos.brainstorm.get(id);
    if (!board) return reply.code(404).send(bad(404, "board not found"));
    const parsed = BrainstormDecisionInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(bad(400, zodMessage(parsed.error)));
    }
    const input = parsed.data;
    const decision = repos.brainstorm.createDecision(id, {
      title: input.title,
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
      ...(input.nodeId !== undefined ? { nodeId: input.nodeId } : {}),
    });
    broadcastLatest(id, board);
    return reply.code(201).send({ decision });
  });

  app.patch("/api/brainstorms/:id/decisions/:decisionId", async (req, reply) => {
    const { id, decisionId } = req.params as { id: string; decisionId: string };
    const board = repos.brainstorm.get(id);
    if (!board) return reply.code(404).send(bad(404, "board not found"));
    const existing = repos.brainstorm.getDecision(decisionId);
    if (!existing || existing.boardId !== id) {
      return reply.code(404).send(bad(404, "decision not found"));
    }
    const parsed = BrainstormDecisionPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(bad(400, zodMessage(parsed.error)));
    }
    const input = parsed.data;
    const decision = repos.brainstorm.updateDecision(decisionId, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
      ...(input.nodeId !== undefined ? { nodeId: input.nodeId } : {}),
    });
    if (!decision) return reply.code(404).send(bad(404, "decision not found"));
    broadcastLatest(id, board);
    return { decision };
  });

  app.delete("/api/brainstorms/:id/decisions/:decisionId", async (req, reply) => {
    const { id, decisionId } = req.params as { id: string; decisionId: string };
    const board = repos.brainstorm.get(id);
    if (!board) return reply.code(404).send(bad(404, "board not found"));
    const existing = repos.brainstorm.getDecision(decisionId);
    if (!existing || existing.boardId !== id) {
      return reply.code(404).send(bad(404, "decision not found"));
    }
    repos.brainstorm.deleteDecision(decisionId);
    broadcastLatest(id, board);
    return reply.code(204).send();
  });

  // ---- Tasks (DAG) ----
  app.post("/api/brainstorms/:id/tasks", async (req, reply) => {
    const { id } = req.params as { id: string };
    const board = repos.brainstorm.get(id);
    if (!board) return reply.code(404).send(bad(404, "board not found"));
    const parsed = BrainstormTaskInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(bad(400, zodMessage(parsed.error)));
    }
    const input = parsed.data;
    const task = repos.brainstorm.createTask(id, {
      title: input.title,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
      ...(input.taskKind !== undefined ? { taskKind: input.taskKind } : {}),
      ...(input.estTokensP50 !== undefined ? { estTokensP50: input.estTokensP50 } : {}),
      ...(input.estTokensP90 !== undefined ? { estTokensP90: input.estTokensP90 } : {}),
      ...(input.actualTokens !== undefined ? { actualTokens: input.actualTokens } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    });
    broadcastLatest(id, board);
    return reply.code(201).send({ task });
  });

  app.patch("/api/brainstorms/:id/tasks/:taskId", async (req, reply) => {
    const { id, taskId } = req.params as { id: string; taskId: string };
    const board = repos.brainstorm.get(id);
    if (!board) return reply.code(404).send(bad(404, "board not found"));
    const existing = repos.brainstorm.getTask(taskId);
    if (!existing || existing.boardId !== id) {
      return reply.code(404).send(bad(404, "task not found"));
    }
    const parsed = BrainstormTaskPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(bad(400, zodMessage(parsed.error)));
    }
    const input = parsed.data;
    const task = repos.brainstorm.updateTask(taskId, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
      ...(input.taskKind !== undefined ? { taskKind: input.taskKind } : {}),
      ...(input.estTokensP50 !== undefined ? { estTokensP50: input.estTokensP50 } : {}),
      ...(input.estTokensP90 !== undefined ? { estTokensP90: input.estTokensP90 } : {}),
      ...(input.actualTokens !== undefined ? { actualTokens: input.actualTokens } : {}),
      ...(input.calendarEventId !== undefined ? { calendarEventId: input.calendarEventId } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    });
    if (!task) return reply.code(404).send(bad(404, "task not found"));
    broadcastLatest(id, board);
    return { task };
  });

  app.delete("/api/brainstorms/:id/tasks/:taskId", async (req, reply) => {
    const { id, taskId } = req.params as { id: string; taskId: string };
    const board = repos.brainstorm.get(id);
    if (!board) return reply.code(404).send(bad(404, "board not found"));
    const existing = repos.brainstorm.getTask(taskId);
    if (!existing || existing.boardId !== id) {
      return reply.code(404).send(bad(404, "task not found"));
    }
    repos.brainstorm.deleteTask(taskId);
    broadcastLatest(id, board);
    return reply.code(204).send();
  });

  app.post("/api/brainstorms/:id/tasks/:taskId/send-to-calendar", async (req, reply) => {
    const { id, taskId } = req.params as { id: string; taskId: string };
    const board = repos.brainstorm.get(id);
    if (!board) return reply.code(404).send(bad(404, "board not found"));
    const task = repos.brainstorm.getTask(taskId);
    if (!task || task.boardId !== id) {
      return reply.code(404).send(bad(404, "task not found"));
    }
    const parsed = BrainstormSendToCalendarSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send(bad(400, zodMessage(parsed.error)));
    }
    const input = parsed.data;
    if (input.timezone !== undefined && !isValidTimeZone(input.timezone)) {
      return reply.code(400).send(bad(400, `invalid IANA timezone: ${input.timezone}`));
    }
    const calendarEvent = repos.calendarEvents.create({
      actorId: "brainstorm",
      projectId: board.projectId,
      threadId: board.threadId,
      title: task.title,
      description: task.description,
      startAt: input.startAt,
      endAt: input.endAt,
      allDay: false,
      timezone: input.timezone ?? detectTimeZone(),
      colorToken: "primary",
      reminderMinutes: null,
    });
    const updated = repos.brainstorm.updateTask(taskId, {
      calendarEventId: calendarEvent.id,
      status: "scheduled",
    });
    if (!updated) return reply.code(404).send(bad(404, "task not found"));
    broadcastLatest(id, board);
    return { task: updated, calendarEvent };
  });
}
