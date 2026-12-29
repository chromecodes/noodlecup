import type { SecretStore } from "../secrets/store.js";
import { redactValues } from "./http-request.js";
import { runSpawnCapture, spawnMissingCli } from "./spawn-capture.js";
import type { FetchLike } from "./observability-tools.js";

/**
 * Deploy platform connectors (observability-and-deploy-tools-blueprint §3.2):
 * normalized status/logs for Vercel, Cloudflare Workers, Fly.io and Railway.
 * API mode when a SecretStore token ref resolves; safe CLI fallback (explicit
 * argv, bounded capture, timeouts) otherwise. Tokens never appear in errors,
 * logs, or results; missing CLIs return honest `{ available: false }`.
 */

export type DeployProvider = "vercel" | "cloudflare" | "fly" | "railway";

export const DEPLOY_PROVIDERS: readonly DeployProvider[] = ["vercel", "cloudflare", "fly", "railway"];
export const MAX_DEPLOY_LOG_CHARS = 8_000;
export const DEFAULT_DEPLOY_LIMIT = 10;
export const MAX_DEPLOY_LIMIT = 20;

export type DeployMethod = "api" | "cli" | "none";

export interface DeployInfo {
  id: string | null;
  name: string | null;
  url: string | null;
  state: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface DeployStatusResult {
  ok: boolean;
  /** True when the provider has a usable access path (token resolved or CLI present). */
  configured: boolean;
  /** True when real deployment data was retrieved. */
  available: boolean;
  method: DeployMethod;
  provider: DeployProvider;
  deployments: DeployInfo[];
  /** Bounded raw CLI output when the response was not JSON-parsed. */
  logs: string | null;
  error: string | null;
}

export interface DeployLogsResult {
  ok: boolean;
  configured: boolean;
  available: boolean;
  method: DeployMethod;
  provider: DeployProvider;
  logs: string | null;
  error: string | null;
}

export interface DeployConnectorOptions {
  secretStore?: SecretStore | null;
  /** Override the default per-provider secret ref. */
  tokenRef?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  limit?: number;
  /** Vercel scope (API mode). */
  teamId?: string;
  /** Cloudflare account id (API mode, required). */
  accountId?: string;
  /** Injectable spawn (tests never run real CLIs). */
  spawnImpl?: SpawnImpl;
  /** Injectable environment for CLI spawn (controlled PATH in tests). */
  env?: NodeJS.ProcessEnv;
}

export interface DeployLogsOptions extends DeployConnectorOptions {
  /** Vercel deployment target for `vercel logs`. */
  deployment?: string;
  /** Fly app name for `flyctl logs -a`. */
  app?: string;
}

export type SpawnImpl = (
  cmd: string,
  args: string[],
  opts: { timeoutMs: number; env?: NodeJS.ProcessEnv },
) => Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>;

export function deployTokenSecretRef(provider: DeployProvider): string {
  return `deploy:${provider}-token`;
}

export function isDeployProvider(value: unknown): value is DeployProvider {
  return typeof value === "string" && (DEPLOY_PROVIDERS as readonly string[]).includes(value);
}

function clampBounded(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

function asStringOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/** Coerce epoch-ms numbers / date strings into ISO timestamps; else null. */
function asIsoOrNull(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toISOString();
  }
  return null;
}

/** Map one provider deployment object to the honest normalized shape. */
export function mapDeployInfo(raw: unknown): DeployInfo {
  const obj = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    id: asStringOrNull(obj.id ?? obj.uid),
    name: asStringOrNull(obj.name ?? obj.projectName),
    url: asStringOrNull(obj.url),
    state: asStringOrNull(obj.state ?? obj.readyState ?? obj.status ?? obj.deployed),
    createdAt: asIsoOrNull(obj.createdAt ?? obj.created ?? obj.created_on),
    updatedAt: asIsoOrNull(obj.updatedAt ?? obj.modified_on),
  };
}

function redact(
  text: string,
  secrets: readonly string[],
): string {
  return redactValues(text, secrets.filter((s) => s.length > 0));
}

function boundLog(text: string): string {
  return text.length > MAX_DEPLOY_LOG_CHARS ? `${text.slice(0, MAX_DEPLOY_LOG_CHARS)}…` : text;
}

interface ApiRequest {
  url: string;
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string };
}

interface DeployProviderSpec {
  provider: DeployProvider;
  label: string;
  cli: string;
  /** Build the status API request; null = no status API (CLI only). */
  statusApi: ((opts: DeployConnectorOptions, limit: number) => ApiRequest) | null;
  parseStatus: (body: unknown) => DeployInfo[];
  /** Build the logs API request; null = logs via CLI only. */
  logsApi: ((opts: DeployLogsOptions) => ApiRequest) | null;
  parseLogs: (body: unknown) => string[] | null;
  cliStatusArgs: (opts: DeployConnectorOptions) => string[];
  /** CLI logs argv; null = required arguments missing, surfaced honestly. */
  cliLogsArgs: (opts: DeployLogsOptions) => string[] | null;
  /** Honest reason shown when `cliLogsArgs` returns null. */
  cliLogsHint: string;
  /** JSON extraction from GraphQL payloads. */
  graphql?: boolean;
}

function gqlBody(query: string): string {
  return JSON.stringify({ query });
}

const spec = {
  vercel: {
    provider: "vercel",
    label: "Vercel",
    cli: "vercel",
    statusApi: (opts, limit) => {
      const url = new URL("https://api.vercel.com/v6/deployments");
      url.searchParams.set("limit", String(limit));
      const teamId = String(opts.teamId ?? "").trim();
      if (teamId) url.searchParams.set("teamId", teamId);
      return { url: url.toString(), init: { method: "GET", headers: { accept: "application/json" } } };
    },
    parseStatus: (body) => {
      // REST v6 returns { deployments: [...] }; `vercel ls --json` returns a bare array.
      const deployments = Array.isArray(body)
        ? body
        : (body as { deployments?: unknown[] })?.deployments;
      return Array.isArray(deployments) ? deployments.map(mapDeployInfo) : [];
    },
    logsApi: (opts) => {
      const deployment = String(opts.deployment ?? "").trim();
      if (!deployment) throw new Error("Vercel API logs require a deployment target");
      const url = new URL(`https://api.vercel.com/v3/deployments/${encodeURIComponent(deployment)}/events`);
      url.searchParams.set("limit", "100");
      url.searchParams.set("build", "1");
      return { url: url.toString(), init: { method: "GET", headers: { accept: "application/json" } } };
    },
    parseLogs: (body) => {
      const events = (body as { events?: unknown[] })?.events;
      if (!Array.isArray(events)) return null;
      const lines: string[] = [];
      for (const event of events) {
        const payload = (event as { payload?: unknown }).payload;
        const text = (payload as { text?: unknown })?.text;
        if (typeof text === "string" && text.length > 0) lines.push(text);
      }
      return lines;
    },
    cliStatusArgs: () => ["ls", "--json"],
    cliLogsArgs: (opts) => {
      const deployment = String(opts.deployment ?? "").trim();
      return deployment ? ["logs", deployment] : null;
    },
    cliLogsHint: 'Vercel CLI logs require a deployment target (pass "deployment")',
  },
  cloudflare: {
    provider: "cloudflare",
    label: "Cloudflare Workers",
    cli: "wrangler",
    statusApi: (opts) => {
      const accountId = String(opts.accountId ?? "").trim();
      if (!accountId) throw new Error("Cloudflare API mode requires accountId");
      return {
        url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/scripts`,
        init: { method: "GET", headers: { accept: "application/json" } },
      };
    },
    parseStatus: (body) => {
      const result = (body as { result?: unknown[] })?.result;
      if (!Array.isArray(result)) return [];
      return result.map((raw) => {
        const info = mapDeployInfo(raw);
        return { ...info, name: info.name ?? info.id, state: info.state ?? "deployed" };
      });
    },
    logsApi: null,
    parseLogs: () => null,
    cliStatusArgs: () => ["deployments", "list"],
    cliLogsArgs: () => ["deployments", "list"],
    cliLogsHint: "Cloudflare logs have no REST API; use the wrangler CLI",
  },
  fly: {
    provider: "fly",
    label: "Fly.io",
    cli: "flyctl",
    graphql: true,
    statusApi: (_opts, limit) => ({
      url: "https://api.fly.io/graphql",
      init: {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: gqlBody(`query { apps(first: ${limit}) { nodes { name status deployed createdAt } } }`),
      },
    }),
    parseStatus: (body) => {
      const nodes = (body as { data?: { apps?: { nodes?: unknown[] } } })?.data?.apps?.nodes;
      if (!Array.isArray(nodes)) return [];
      return nodes.map((raw) => {
        const info = mapDeployInfo(raw);
        return {
          ...info,
          state: info.state ?? ((raw as { deployed?: unknown }).deployed === true ? "deployed" : null),
        };
      });
    },
    logsApi: null,
    parseLogs: () => null,
    cliStatusArgs: () => ["apps", "list"],
    cliLogsArgs: (opts) => {
      const app = String(opts.app ?? "").trim();
      return app ? ["logs", "-a", app] : null;
    },
    cliLogsHint: 'Fly CLI logs require an app name (pass "app")',
  },
  railway: {
    provider: "railway",
    label: "Railway",
    cli: "railway",
    graphql: true,
    statusApi: (_opts, limit) => ({
      url: "https://backboard.railway.com/graphql/v2",
      init: {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: gqlBody(`query { projects(first: ${limit}) { edges { node { id name createdAt updatedAt } } } }`),
      },
    }),
    parseStatus: (body) => {
      const edges = (body as { data?: { projects?: { edges?: { node?: unknown }[] } } })?.data?.projects?.edges;
      if (!Array.isArray(edges)) return [];
      return edges.map((edge) => mapDeployInfo((edge as { node?: unknown })?.node));
    },
    logsApi: null,
    parseLogs: () => null,
    cliStatusArgs: () => ["status"],
    cliLogsArgs: () => ["logs"],
    cliLogsHint: "Railway CLI logs require a linked project (run railway link first)",
  },
} satisfies Record<DeployProvider, DeployProviderSpec>;

const PROVIDER_SPECS: Record<DeployProvider, DeployProviderSpec> = spec;

interface ResolvedAccess {
  token: string | null;
  secrets: string[];
  error: string | null;
}

async function resolveToken(
  providerSpec: DeployProviderSpec,
  opts: DeployConnectorOptions,
): Promise<ResolvedAccess> {
  const tokenRef = String(opts.tokenRef ?? "").trim() || deployTokenSecretRef(providerSpec.provider);
  if (!opts.secretStore) {
    return { token: null, secrets: [], error: null };
  }
  let token: string | null = null;
  try {
    token = await opts.secretStore.get(tokenRef);
  } catch (err) {
    return { token: null, secrets: [], error: `SecretStore read failed for "${tokenRef}"` + (err instanceof Error ? `: ${err.message}` : "") };
  }
  if (typeof token !== "string" || token.trim().length === 0) {
    return { token: null, secrets: [], error: null };
  }
  return { token, secrets: [token], error: null };
}

interface CliResult {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  missingCli: boolean;
  spawnError: string | null;
}

async function runCli(
  providerSpec: DeployProviderSpec,
  args: string[],
  opts: DeployConnectorOptions,
  timeoutMs: number,
): Promise<CliResult> {
  const spawnImpl = opts.spawnImpl ?? ((cmd, spawnArgs, spawnOpts) => runSpawnCapture(cmd, spawnArgs, spawnOpts));
  let res: { code: number | null; stdout: string; stderr: string; timedOut: boolean };
  try {
    res = await spawnImpl(providerSpec.cli, args, {
      timeoutMs,
      ...(opts.env ? { env: opts.env } : {}),
    });
  } catch (err) {
    return { stdout: "", stderr: err instanceof Error ? err.message : String(err), code: -1, timedOut: false, missingCli: false, spawnError: err instanceof Error ? err.message : String(err) };
  }
  return {
    stdout: res.stdout,
    stderr: res.stderr,
    code: res.code,
    timedOut: res.timedOut,
    missingCli: spawnMissingCli(providerSpec.cli, { code: res.code, stderr: res.stderr, timedOut: res.timedOut }),
    spawnError: null,
  };
}

function statusResult(
  base: Partial<Omit<DeployStatusResult, "provider">> & { provider: DeployProvider },
): DeployStatusResult {
  return {
    ok: false,
    configured: false,
    available: false,
    method: "none",
    deployments: [],
    logs: null,
    error: null,
    ...base,
  };
}

function logsResult(
  base: Partial<Omit<DeployLogsResult, "provider">> & { provider: DeployProvider },
): DeployLogsResult {
  return {
    ok: false,
    configured: false,
    available: false,
    method: "none",
    logs: null,
    error: null,
    ...base,
  };
}

/**
 * Normalized deployment status for a provider. API mode uses the official
 * REST/GraphQL endpoint with a SecretStore token; CLI mode spawns the official
 * CLI with an explicit argv; missing both is an honest `{ configured:false }`.
 */
export async function fetchDeployStatus(
  provider: DeployProvider,
  opts: DeployConnectorOptions = {},
): Promise<DeployStatusResult> {
  const providerSpec = PROVIDER_SPECS[provider];
  const limit = clampBounded(opts.limit, 1, MAX_DEPLOY_LIMIT, DEFAULT_DEPLOY_LIMIT);
  const access = await resolveToken(providerSpec, opts);

  if (access.token && providerSpec.statusApi) {
    const timeoutMs = clampBounded(opts.timeoutMs, 500, 30_000, 10_000);
    try {
      const req = providerSpec.statusApi(opts, limit);
      const doFetch = opts.fetchImpl ?? fetch;
      const response = await doFetch(req.url, {
        ...req.init,
        headers: { ...req.init.headers, authorization: `Bearer ${access.token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        return statusResult({
          provider,
          ok: false,
          configured: true,
          available: false,
          method: "api",
          error: redact(`${providerSpec.label} API returned ${response.status}`, access.secrets),
        });
      }
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return statusResult({
          provider,
          ok: false,
          configured: true,
          available: false,
          method: "api",
          error: redact(`${providerSpec.label} API returned a non-JSON body`, access.secrets),
        });
      }
      if (providerSpec.graphql) {
        const errors = (body as { errors?: unknown })?.errors;
        if (errors !== undefined && errors !== null) {
          return statusResult({
            provider,
            ok: false,
            configured: true,
            available: false,
            method: "api",
            error: redact(`${providerSpec.label} GraphQL error: ${JSON.stringify(errors).slice(0, 500)}`, access.secrets),
          });
        }
      }
      const deployments = providerSpec.parseStatus(body);
      return statusResult({
        provider,
        ok: true,
        configured: true,
        available: true,
        method: "api",
        deployments,
        error: null,
      });
    } catch (err) {
      return statusResult({
        provider,
        ok: false,
        configured: true,
        available: false,
        method: "api",
        error: redact(`${providerSpec.label} request failed: ${err instanceof Error ? err.message : String(err)}`, access.secrets),
      });
    }
  }

  // CLI fallback (also when the token exists but the provider has no status API).
  const timeoutMs = clampBounded(opts.timeoutMs, 1_000, 60_000, 20_000);
  const cli = await runCli(providerSpec, providerSpec.cliStatusArgs(opts), opts, timeoutMs);
  if (cli.missingCli) {
    const tokenConfigured = access.token !== null && providerSpec.statusApi !== null;
    return statusResult({
      provider,
      ok: false,
      configured: tokenConfigured,
      available: false,
      method: "none",
      error: access.error ?? `${providerSpec.cli} CLI not installed`,
    });
  }
  if (cli.timedOut) {
    return statusResult({
      provider,
      ok: false,
      configured: true,
      available: false,
      method: "cli",
      error: `${providerSpec.cli} timed out after ${timeoutMs}ms`,
    });
  }
  if (cli.code !== 0) {
    return statusResult({
      provider,
      ok: false,
      configured: true,
      available: false,
      method: "cli",
      error: redact(
        `${providerSpec.cli} exited with code ${cli.code ?? -1}: ${(cli.stderr || cli.stdout).trim().slice(0, 500)}`,
        access.secrets,
      ),
    });
  }
  const stdout = cli.stdout.trim();
  if (stdout.startsWith("[") || stdout.startsWith("{")) {
    try {
      const parsed = JSON.parse(stdout);
      const deployments = providerSpec.parseStatus(parsed);
      return statusResult({
        provider,
        ok: true,
        configured: true,
        available: true,
        method: "cli",
        deployments,
        logs: null,
        error: null,
      });
    } catch {
      /* fall through to raw text output */
    }
  }
  return statusResult({
    provider,
    ok: true,
    configured: true,
    available: true,
    method: "cli",
    deployments: [],
    logs: boundLog(stdout || cli.stderr),
    error: null,
  });
}

/**
 * Normalized deploy logs for a provider. Vercel has a REST events endpoint
 * (API mode with token); all providers fall back to their official CLI with
 * bounded capture when no token is configured.
 */
export async function fetchDeployLogs(
  provider: DeployProvider,
  opts: DeployLogsOptions = {},
): Promise<DeployLogsResult> {
  const providerSpec = PROVIDER_SPECS[provider];
  const access = await resolveToken(providerSpec, opts);

  if (access.token && providerSpec.logsApi) {
    const timeoutMs = clampBounded(opts.timeoutMs, 500, 30_000, 10_000);
    try {
      const req = providerSpec.logsApi(opts);
      const doFetch = opts.fetchImpl ?? fetch;
      const response = await doFetch(req.url, {
        ...req.init,
        headers: { ...req.init.headers, authorization: `Bearer ${access.token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        return logsResult({
          provider,
          ok: false,
          configured: true,
          available: false,
          method: "api",
          error: redact(`${providerSpec.label} logs API returned ${response.status}`, access.secrets),
        });
      }
      const body: unknown = await response.json();
      const lines = providerSpec.parseLogs(body);
      if (lines === null) {
        return logsResult({
          provider,
          ok: false,
          configured: true,
          available: false,
          method: "api",
          error: `${providerSpec.label} logs API returned an unexpected payload`,
        });
      }
      return logsResult({
        provider,
        ok: true,
        configured: true,
        available: true,
        method: "api",
        logs: boundLog(lines.join("\n")),
        error: null,
      });
    } catch (err) {
      return logsResult({
        provider,
        ok: false,
        configured: true,
        available: false,
        method: "api",
        error: redact(`${providerSpec.label} logs request failed: ${err instanceof Error ? err.message : String(err)}`, access.secrets),
      });
    }
  }

  const args = providerSpec.cliLogsArgs(opts);
  if (args === null) {
    return logsResult({
      provider,
      ok: false,
      configured: access.token !== null,
      available: false,
      method: "none",
      error: `${providerSpec.label}: ${providerSpec.cliLogsHint}`,
    });
  }
  const timeoutMs = clampBounded(opts.timeoutMs, 1_000, 60_000, 20_000);
  const cli = await runCli(providerSpec, args, opts, timeoutMs);
  if (cli.missingCli) {
    return logsResult({
      provider,
      ok: false,
      configured: false,
      available: false,
      method: "none",
      error: access.error ?? `${providerSpec.cli} CLI not installed`,
    });
  }
  if (cli.timedOut) {
    return logsResult({
      provider,
      ok: false,
      configured: true,
      available: false,
      method: "cli",
      error: `${providerSpec.cli} timed out after ${timeoutMs}ms`,
    });
  }
  if (cli.code !== 0) {
    return logsResult({
      provider,
      ok: false,
      configured: true,
      available: false,
      method: "cli",
      error: redact(
        `${providerSpec.cli} exited with code ${cli.code ?? -1}: ${(cli.stderr || cli.stdout).trim().slice(0, 500)}`,
        access.secrets,
      ),
    });
  }
  return logsResult({
    provider,
    ok: true,
    configured: true,
    available: true,
    method: "cli",
    logs: boundLog((cli.stdout || cli.stderr).trim()),
    error: null,
  });
}
