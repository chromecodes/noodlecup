/**
 * Modular route registration for the project file-graph API (blueprint §4.5).
 * Kept separate from `app.ts` so the shared registration file only gains one
 * import + one call. Two endpoints:
 *   GET /api/projects/:id/graph?maxFiles=&refresh=  — full node-link graph
 *   GET /api/projects/:id/graph/context?path=&hops= — N-hop ego graph
 */
import type { FastifyInstance } from "fastify";
import type { Repositories } from "@noodlecup/db";
import {
  buildProjectGraph,
  buildProjectGraphContext,
  clampMaxFiles,
  invalidateGraphCache,
  readCachedGraph,
  storeGraph,
} from "./project-graph.js";

const bad = (code: number, message: string) => ({ statusCode: code, error: message });

function parseMaxFiles(rawQuery: Record<string, unknown>): number | "invalid" {
  if (rawQuery.maxFiles === undefined || rawQuery.maxFiles === "") return clampMaxFiles(undefined);
  const n = Number(rawQuery.maxFiles);
  return Number.isFinite(n) ? clampMaxFiles(n) : "invalid";
}

function isRefresh(rawQuery: Record<string, unknown>): boolean {
  return rawQuery.refresh === "1" || rawQuery.refresh === "true";
}

/** Build (or serve from cache) the graph for one project. */
export function getOrBuildGraph(
  projectId: string,
  rootPath: string,
  maxFiles: number,
  refresh: boolean,
): { graph: ReturnType<typeof buildProjectGraph>; fromCache: boolean } {
  if (!refresh) {
    const cached = readCachedGraph(projectId, maxFiles);
    if (cached) return { graph: cached, fromCache: true };
  }
  const graph = buildProjectGraph({ projectId, rootPath, maxFiles });
  storeGraph(graph, maxFiles);
  return { graph, fromCache: false };
}

export function registerProjectGraphRoutes(app: FastifyInstance, repos: Repositories): void {
  app.get("/api/projects/:id/graph", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const query = req.query as Record<string, unknown>;
    const maxFiles = parseMaxFiles(query);
    if (maxFiles === "invalid") return reply.code(400).send(bad(400, "invalid maxFiles"));
    const { graph } = getOrBuildGraph(id, project.rootPath, maxFiles, isRefresh(query));
    return graph;
  });

  app.get("/api/projects/:id/graph/context", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const query = req.query as Record<string, unknown>;
    const path = typeof query.path === "string" ? query.path : "";
    if (!path) return reply.code(400).send(bad(400, "path is required"));
    const hopsRaw = query.hops !== undefined ? Number(query.hops) : 1;
    const hops = Number.isFinite(hopsRaw) ? hopsRaw : 1;
    const maxFiles = parseMaxFiles(query);
    if (maxFiles === "invalid") return reply.code(400).send(bad(400, "invalid maxFiles"));
    // Serve the cached scan for consistency with the map the user is looking
    // at; an absent cache (server restart) rebuilds once rather than 404ing.
    const graph = readCachedGraph(id, maxFiles) ?? getOrBuildGraph(id, project.rootPath, maxFiles, false).graph;
    const context = buildProjectGraphContext(graph, path, hops);
    if (!context) return reply.code(404).send(bad(404, "path not in graph"));
    return context;
  });
}

/** Test seam: drop every cached graph (and one project's on demand). */
export function clearProjectGraphCache(projectId?: string): void {
  invalidateGraphCache(projectId);
}
