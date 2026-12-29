import { z } from "zod";
import type { SecretStore } from "../secrets/store.js";
import {
  fetchSentryIssues,
  summarizeOtelData,
  type FetchLike,
} from "./observability-tools.js";
import {
  fetchDeployLogs,
  fetchDeployStatus,
  type DeployLogsOptions,
  type SpawnImpl,
} from "./deploy-connectors.js";
import { runDeploySmokeBrowser, type DeploySmokeBrowserRunner } from "./deploy-smoke-browser.js";

/**
 * Ops MCP tool definitions + handler (observability-and-deploy-tools-blueprint
 * §3.4). Zod schemas are the single source of truth: `z.toJSONSchema` derives
 * the MCP `inputSchema` blocks, and the same schemas validate `tools/call`
 * args, so schema and validation can never drift.
 */

const ProviderSchema = z.enum(["vercel", "cloudflare", "fly", "railway"]);

export const SentryIssuesArgsSchema = z.strictObject({
  org: z.string().min(1).max(200).describe("Sentry organization slug"),
  project: z.string().min(1).max(200).optional().describe("Sentry project slug (organizations endpoint when omitted)"),
  limit: z.number().int().min(1).max(50).optional().describe("Max issues (1..50, default 10)"),
  tokenRef: z.string().min(1).max(200).optional().describe("SecretStore ref override for the Sentry auth token"),
  baseUrl: z.string().min(1).max(2048).optional().describe("Self-hosted Sentry base URL (HTTPS enforced)"),
  timeoutMs: z.number().int().min(500).max(30_000).optional(),
  query: z.string().min(1).max(500).optional().describe("Sentry search filter"),
  environment: z.string().min(1).max(200).optional(),
});

export const OtelSummaryArgsSchema = z
  .strictObject({
    endpoint: z.string().min(1).max(2048).optional().describe("Loopback OTLP/Jaeger/Tempo JSON endpoint (allowRemote to widen)"),
    spans: z.unknown().optional().describe("Bounded spans payload (OTLP/Jaeger-style JSON object or flat array)"),
    spansJson: z.string().max(2_000_000).optional().describe("JSON-encoded spans payload"),
    tokenRef: z.string().min(1).max(200).optional().describe("SecretStore ref for the trace endpoint bearer token"),
    limit: z.number().int().min(1).max(20).optional().describe("Slowest-span list size (1..20, default 5)"),
    timeoutMs: z.number().int().min(500).max(30_000).optional(),
    allowRemote: z.boolean().optional(),
  })
  .refine(
    (v) => v.spans !== undefined || typeof v.spansJson === "string" || typeof v.endpoint === "string",
    { message: "Provide spans, spansJson, or endpoint" },
  );

export const DeployStatusArgsSchema = z.strictObject({
  provider: ProviderSchema,
  limit: z.number().int().min(1).max(20).optional(),
  tokenRef: z.string().min(1).max(200).optional(),
  teamId: z.string().min(1).max(200).optional().describe("Vercel team scope"),
  accountId: z.string().min(1).max(200).optional().describe("Cloudflare account id (API mode)"),
  timeoutMs: z.number().int().min(500).max(30_000).optional(),
});

export const DeployLogsArgsSchema = z.strictObject({
  provider: ProviderSchema,
  deployment: z.string().min(1).max(300).optional().describe("Vercel deployment target"),
  app: z.string().min(1).max(300).optional().describe("Fly app name"),
  tokenRef: z.string().min(1).max(200).optional(),
  timeoutMs: z.number().int().min(500).max(30_000).optional(),
});

export const DeploySmokeBrowserArgsSchema = z.strictObject({
  url: z.string().min(1).max(2048).describe("Target URL (http/https; loopback unless allowRemote)"),
  allowRemote: z.boolean().optional(),
  timeoutMs: z.number().int().min(500).max(30_000).optional(),
});

export type SentryIssuesArgs = z.infer<typeof SentryIssuesArgsSchema>;
export type OtelSummaryArgs = z.output<typeof OtelSummaryArgsSchema>;
export type DeployStatusArgs = z.infer<typeof DeployStatusArgsSchema>;
export type DeployLogsArgs = z.infer<typeof DeployLogsArgsSchema>;
export type DeploySmokeBrowserArgs = z.infer<typeof DeploySmokeBrowserArgsSchema>;

function toolDefinition(
  name: string,
  description: string,
  schema: z.ZodType,
): { name: string; description: string; inputSchema: Record<string, unknown> } {
  return {
    name,
    description,
    inputSchema: z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>,
  };
}

/** The 5 ops MCP tool definitions (schema-derived, `additionalProperties:false`). */
export const OPS_MCP_TOOLS = [
  toolDefinition(
    "observability_sentry_issues",
    "List recent Sentry issues (real REST API fields only) using a SecretStore-resolved token; honest configured:false when no token/org is set.",
    SentryIssuesArgsSchema,
  ),
  toolDefinition(
    "observability_otel_summary",
    "Summarize OTLP/Jaeger/Tempo-style spans (span count, errors, nearest-rank p50/p95 ms, slowest spans) from bounded JSON input or a loopback allowlisted endpoint; nulls stay null.",
    OtelSummaryArgsSchema,
  ),
  toolDefinition(
    "deploy_status",
    "Normalized deployment status for vercel/cloudflare/fly/railway via official API (SecretStore token) or official CLI fallback; honest configured/available flags.",
    DeployStatusArgsSchema,
  ),
  toolDefinition(
    "deploy_logs",
    "Recent deploy logs for vercel/cloudflare/fly/railway via API (Vercel) or official CLI fallback with bounded capture; tokens never echoed.",
    DeployLogsArgsSchema,
  ),
  toolDefinition(
    "deploy_smoke_browser",
    "Real headless-browser deploy smoke: open the URL, collect console errors, network errors, and Core-Web-Vitals-style vitals (never fabricated); always closes the tab.",
    DeploySmokeBrowserArgsSchema,
  ),
] as const;

export interface OpsMcpDeps {
  secretStore?: SecretStore | null;
  fetchImpl?: FetchLike;
  spawnImpl?: SpawnImpl;
  browserRunner?: DeploySmokeBrowserRunner | null;
  /** Default remote policy for endpoint/smoke tools (per-call arg wins). */
  allowRemote?: boolean;
}

export interface OpsMcpHandler {
  tools: typeof OPS_MCP_TOOLS;
  call(name: string, args: unknown): Promise<unknown>;
}

function formatValidationError(error: z.ZodError): string {
  return z.prettifyError(error);
}

/**
 * JSON-RPC-agnostic ops tool handler in the `DevtoolsMcpHandler` style:
 * `call` throws on unknown tools / invalid args; the MCP server wrapper turns
 * results and errors into JSON-RPC responses.
 */
export function createOpsMcpHandler(deps: OpsMcpDeps): OpsMcpHandler {
  const allowRemoteDefault = deps.allowRemote === true;
  return {
    tools: OPS_MCP_TOOLS,
    async call(name: string, args: unknown): Promise<unknown> {
      const raw = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
      switch (name) {
        case "observability_sentry_issues": {
          const parsed = SentryIssuesArgsSchema.safeParse(raw);
          if (!parsed.success) throw new Error(formatValidationError(parsed.error));
          return fetchSentryIssues({
            ...parsed.data,
            secretStore: deps.secretStore ?? null,
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          });
        }
        case "observability_otel_summary": {
          const parsed = OtelSummaryArgsSchema.safeParse(raw);
          if (!parsed.success) throw new Error(formatValidationError(parsed.error));
          return summarizeOtelData({
            ...parsed.data,
            allowRemote: parsed.data.allowRemote ?? allowRemoteDefault,
            secretStore: deps.secretStore ?? null,
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          });
        }
        case "deploy_status": {
          const parsed = DeployStatusArgsSchema.safeParse(raw);
          if (!parsed.success) throw new Error(formatValidationError(parsed.error));
          return fetchDeployStatus(parsed.data.provider, {
            ...parsed.data,
            secretStore: deps.secretStore ?? null,
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
            ...(deps.spawnImpl ? { spawnImpl: deps.spawnImpl } : {}),
          });
        }
        case "deploy_logs": {
          const parsed = DeployLogsArgsSchema.safeParse(raw);
          if (!parsed.success) throw new Error(formatValidationError(parsed.error));
          return fetchDeployLogs(parsed.data.provider, {
            ...parsed.data,
            secretStore: deps.secretStore ?? null,
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
            ...(deps.spawnImpl ? { spawnImpl: deps.spawnImpl } : {}),
          } satisfies DeployLogsOptions);
        }
        case "deploy_smoke_browser": {
          const parsed = DeploySmokeBrowserArgsSchema.safeParse(raw);
          if (!parsed.success) throw new Error(formatValidationError(parsed.error));
          return runDeploySmokeBrowser(parsed.data.url, {
            runner: deps.browserRunner ?? null,
            allowRemote: parsed.data.allowRemote ?? allowRemoteDefault,
            timeoutMs: parsed.data.timeoutMs,
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          });
        }
        default:
          throw new Error(`Unknown ops tool: ${name}`);
      }
    },
  };
}
