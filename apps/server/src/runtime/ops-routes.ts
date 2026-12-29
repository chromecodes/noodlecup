import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { SecretStore } from "../secrets/store.js";
import { isAllowedHttpTarget } from "./http-request.js";
import type { FetchLike } from "./observability-tools.js";
import {
  fetchSentryIssues,
  summarizeOtelData,
} from "./observability-tools.js";
import {
  fetchDeployLogs,
  fetchDeployStatus,
  type DeployLogsOptions,
  type SpawnImpl,
} from "./deploy-connectors.js";
import {
  runDeploySmokeBrowser,
  type DeploySmokeBrowserRunner,
} from "./deploy-smoke-browser.js";
import {
  DeployLogsArgsSchema,
  DeploySmokeBrowserArgsSchema,
  DeployStatusArgsSchema,
  OtelSummaryArgsSchema,
  SentryIssuesArgsSchema,
} from "./ops-mcp-tools.js";

/**
 * Ops routes plugin (observability-and-deploy-tools-blueprint §3.5), in the
 * `registerCalendarRoutes` shape: a pure `registerOpsRoutes(app, ctx)` with no
 * SQL and no `app.ts` edits. Engine outcomes (unconfigured / failed) are 200
 * with honest `ok:false` payloads; invalid input and SSRF-rejected targets
 * are 400 client errors. Validation schemas are shared with the MCP handler
 * (`ops-mcp-tools.ts`), so HTTP and MCP can never drift apart.
 */

export interface OpsRoutesContext {
  secretStore?: SecretStore | null;
  fetchImpl?: FetchLike;
  spawnImpl?: SpawnImpl;
  browserRunner?: DeploySmokeBrowserRunner | null;
  /** Default remote policy for otel/smoke (explicit per-request arg wins). */
  allowRemote?: boolean;
}

const bad = (code: number, message: string) => ({ statusCode: code, error: message });

function reject400(reply: FastifyReply, message: string): FastifyReply {
  return reply.code(400).send(bad(400, message));
}

/** Query keys delivered by Fastify as strings but numeric in the schemas. */
const NUMERIC_QUERY_KEYS = new Set(["limit", "timeoutMs"]);

/** Query params as an object with empty strings dropped and numerics coerced. */
function queryObject(req: { query?: unknown }): Record<string, unknown> {
  const raw = (typeof req.query === "object" && req.query !== null ? req.query : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" && v.trim() === "") continue;
    if (NUMERIC_QUERY_KEYS.has(k) && typeof v === "string" && /^-?\d+$/.test(v.trim())) {
      out[k] = Number(v.trim());
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** Shared URL policy pre-check for route-level 400s (engine re-validates). */
function urlPolicyError(rawUrl: string, allowRemote: boolean): string | null {
  try {
    isAllowedHttpTarget(rawUrl, allowRemote);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Observability + deploy ops endpoints:
 * - `GET /api/ops/observability/sentry` — recent Sentry issues
 * - `POST /api/ops/observability/otel` — span summary (input JSON or endpoint)
 * - `GET /api/ops/deploys/status` — normalized provider deployment status
 * - `GET /api/ops/deploys/logs` — provider deploy logs
 * - `POST /api/ops/deploys/smoke` — browser-backed deploy smoke
 */
export function registerOpsRoutes(app: FastifyInstance, ctx: OpsRoutesContext): void {
  const allowRemoteDefault = ctx.allowRemote === true;

  app.get("/api/ops/observability/sentry", async (req, reply) => {
    const parsed = SentryIssuesArgsSchema.safeParse(queryObject(req));
    if (!parsed.success) return reject400(reply, `invalid sentry query: ${z.prettifyError(parsed.error)}`);
    const result = await fetchSentryIssues({
      ...parsed.data,
      secretStore: ctx.secretStore ?? null,
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });
    return result;
  });

  app.post("/api/ops/observability/otel", async (req, reply) => {
    const body = (typeof req.body === "object" && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const parsed = OtelSummaryArgsSchema.safeParse(body);
    if (!parsed.success) return reject400(reply, `invalid otel payload: ${z.prettifyError(parsed.error)}`);
    const endpoint = typeof parsed.data.endpoint === "string" ? parsed.data.endpoint.trim() : "";
    const allowRemote = parsed.data.allowRemote ?? allowRemoteDefault;
    if (endpoint) {
      const policyError = urlPolicyError(endpoint, allowRemote);
      if (policyError) return reject400(reply, policyError);
    }
    return summarizeOtelData({
      ...parsed.data,
      allowRemote,
      secretStore: ctx.secretStore ?? null,
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });
  });

  app.get("/api/ops/deploys/status", async (req, reply) => {
    const parsed = DeployStatusArgsSchema.safeParse(queryObject(req));
    if (!parsed.success) return reject400(reply, `invalid status query: ${z.prettifyError(parsed.error)}`);
    return fetchDeployStatus(parsed.data.provider, {
      ...parsed.data,
      secretStore: ctx.secretStore ?? null,
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      ...(ctx.spawnImpl ? { spawnImpl: ctx.spawnImpl } : {}),
    });
  });

  app.get("/api/ops/deploys/logs", async (req, reply) => {
    const parsed = DeployLogsArgsSchema.safeParse(queryObject(req));
    if (!parsed.success) return reject400(reply, `invalid logs query: ${z.prettifyError(parsed.error)}`);
    return fetchDeployLogs(parsed.data.provider, {
      ...parsed.data,
      secretStore: ctx.secretStore ?? null,
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      ...(ctx.spawnImpl ? { spawnImpl: ctx.spawnImpl } : {}),
    } satisfies DeployLogsOptions);
  });

  app.post("/api/ops/deploys/smoke", async (req, reply) => {
    const body = (typeof req.body === "object" && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const parsed = DeploySmokeBrowserArgsSchema.safeParse(body);
    if (!parsed.success) return reject400(reply, `invalid smoke payload: ${z.prettifyError(parsed.error)}`);
    const allowRemote = parsed.data.allowRemote ?? allowRemoteDefault;
    const policyError = urlPolicyError(parsed.data.url.trim(), allowRemote);
    if (policyError) return reject400(reply, policyError);
    return runDeploySmokeBrowser(parsed.data.url, {
      runner: ctx.browserRunner ?? null,
      allowRemote,
      timeoutMs: parsed.data.timeoutMs,
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });
  });
}
