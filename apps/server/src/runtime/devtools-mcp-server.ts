import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createRepositories,
  inspectDbConnectionSchema,
  inspectSqliteSchema,
  openDb,
  runDbConnectionReadonlyQuery,
  runSqliteReadonlyQuery,
  validateReadonlySql,
  type DbConnectionTarget,
  type Repositories,
} from "@noodlecup/db";
import { CreateSecretRequestSchema } from "@noodlecup/domain";
import { assertMemoryHasNoSecrets } from "./memory-guard.js";
import type { JsonRpcResponse } from "./orchestration/mcp-server.js";
import { createSecretStore } from "../secrets/store.js";
import type { SecretStore } from "../secrets/store.js";
import { auditLog } from "../security/audit.js";
import { dbConnectionSecretRef, type SecretRequestsService } from "./secret-requests.js";
import { Scheduler } from "./scheduler.js";
import { ServiceManager } from "./service-manager.js";

const SERVER_INFO = {
  name: "noodlecup-devtools-mcp",
  version: "0.1.0",
};

const MAX_OUTPUT_CHARS = 8_000;
const MAX_ERROR_LINES = 50;
const DEFAULT_CHECK_TIMEOUT_MS = 120_000;

const DEVTOOLS_TOOL_DEFINITIONS = [
  {
    name: "run_checks",
    description: "Run project build/typecheck/test/lint via spawn (no shell) and return summary counts + parsed file:line errors only.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        check: { type: "string", enum: ["build", "typecheck", "test", "lint"] },
        filter: { type: "string" },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 300_000 },
      },
      required: ["check"],
      additionalProperties: false,
    },
  },
  {
    name: "logs_tail",
    description: "Read the last N lines from a local log file with optional case-insensitive regex filter.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        lines: { type: "integer", minimum: 1, maximum: 500 },
        filter: { type: "string" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "service_status",
    description: "Probe local loopback dev ports to detect running services.",
    inputSchema: {
      type: "object",
      properties: {
        ports: { type: "array", items: { type: "integer", minimum: 1, maximum: 65535 } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "db_schema",
    description: "Inspect tables, columns, and indexes of a read-only DB connection (SQLite live; Postgres/MySQL honest driver_not_installed when unavailable).",
    inputSchema: {
      type: "object",
      properties: {
        dbPath: { type: "string" },
        connectionId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "db_query_readonly",
    description: "Execute a single read-only SQL query on SQLite or a registered DB connection (row cap <= 100; Postgres/MySQL read-only transactions).",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string" },
        dbPath: { type: "string" },
        connectionId: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      required: ["sql"],
      additionalProperties: false,
    },
  },
  {
    name: "http_request",
    description: "Send an HTTP request to a loopback/explicitly allowlisted URL and return status, latency ms, safe headers, and bounded body (secret header refs never echoed).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] },
        headers: { type: "object" },
        allowedOrigins: { type: "array", items: { type: "string" } },
        headerSecretRefs: { type: "object" },
        body: { type: "string" },
        timeoutMs: { type: "integer", minimum: 500, maximum: 30_000 },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "env_check",
    description: "Compare .env.example keys against .env/process.env — returns present/missing key NAMES ONLY, zero secret values.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        exampleFile: { type: "string" },
        envFile: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "git_pr",
    description: "Safe spawn wrapper for git/gh PR status, checks, CI logs/reruns, comments, PR create/merge (merge requires confirm:true), and issue linking (never --force or auto-merge).",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "status",
            "checks",
            "comments",
            "create_draft",
            "ci_logs",
            "ci_rerun",
            "pr_create",
            "pr_merge",
            "link_issue",
          ],
        },
        cwd: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        base: { type: "string" },
        head: { type: "string" },
        draft: { type: "boolean" },
        runId: { type: "string" },
        job: { type: "string" },
        failed: { type: "boolean" },
        number: { type: "string" },
        strategy: { type: "string", enum: ["merge", "squash", "rebase"] },
        deleteBranch: { type: "boolean" },
        confirm: { type: "boolean" },
        issue: { type: "string" },
        pr: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "deploy_smoke",
    description: "Fetch a preview/staging URL and verify HTTP 200, non-empty HTML/root render, latency, and optional checkBrowser hook (honest browserCheck: skipped when unavailable).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        timeoutMs: { type: "integer", minimum: 500, maximum: 30_000 },
        checkBrowser: { type: "boolean" },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_search",
    description: "Search persistent project memories and return short summaries only (progressive disclosure).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        projectId: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "memory_get",
    description: "Fetch the full body of one persistent memory by id.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_save",
    description: "Save a durable project lesson to persistent memory (secret-guarded).",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        summary: { type: "string" },
        body: { type: "string" },
        scope: { type: "string", enum: ["project", "global"] },
        projectId: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        sourceThreadId: { type: "string" },
      },
      required: ["title", "summary", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "request_secret",
    description: "Create a pending secret request for the user to fulfill in Settings (the secret value never enters chat or SQLite).",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string" },
        reason: { type: "string" },
        envName: { type: "string" },
        targetScope: {
          type: "string",
          enum: ["mcp_env", "mcp_header", "global", "database", "project"],
        },
        targetId: { type: "string" },
        threadId: { type: "string" },
        actorId: { type: "string" },
      },
      required: ["label", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "service_control",
    description: "Manage managed local services: list, start, stop, restart, or read bounded ring-buffer logs.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "start", "stop", "restart", "logs"] },
        id: { type: "string" },
        lines: { type: "integer", minimum: 1, maximum: 500 },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "docker_status",
    description: "List Docker containers via the docker CLI; returns honest available:false when docker is not installed.",
    inputSchema: {
      type: "object",
      properties: {
        all: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "docker_logs",
    description: "Read recent logs for a Docker container via docker logs; returns honest available:false when docker is not installed.",
    inputSchema: {
      type: "object",
      properties: {
        container: { type: "string" },
        tail: { type: "integer", minimum: 1, maximum: 1000 },
        timestamps: { type: "boolean" },
      },
      required: ["container"],
      additionalProperties: false,
    },
  },
  {
    name: "schedule_task",
    description: "List, create, or cancel scheduled tasks (cron or one-time prompts).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "create", "cancel"] },
        id: { type: "string" },
        name: { type: "string" },
        prompt: { type: "string" },
        cronExpression: { type: "string" },
        runAt: { type: "integer", minimum: 0 },
        threadId: { type: "string" },
        projectId: { type: "string" },
        enabled: { type: "boolean" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
] as const;

const REDACTED_HEADERS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "proxy-authorization",
  "x-api-key",
]);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Parses `.env`-style key names only — NEVER reads or returns values. */
export function parseEnvKeyNames(content: string): string[] {
  const keys: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const normalized = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = normalized.indexOf("=");
    if (eq <= 0) continue;
    const key = normalized.slice(0, eq).trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) keys.push(key);
  }
  return [...new Set(keys)];
}

/** Parses compact file:line error lines from TypeScript / Vitest / ESLint output. */
export function parseCheckErrors(output: string): string[] {
  const errors: string[] = [];
  const lines = output.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (
      /error TS\d+:/i.test(line) ||
      /^FAIL\s+/.test(line) ||
      /^AssertionError:/i.test(line) ||
      /\.(ts|tsx|js|jsx|mjs|cjs):\d+:\d+/.test(line) ||
      /\.(ts|tsx|js|jsx)\(\d+,\d+\):\s*error/i.test(line)
    ) {
      errors.push(line.slice(0, 240));
      if (errors.length >= MAX_ERROR_LINES) break;
    }
  }
  return errors;
}

/** Compares `.env.example` keys against `.env` and `process.env` (names & booleans only!). */
export function checkEnvKeys(opts: {
  cwd: string;
  exampleFile?: string;
  envFile?: string;
  processEnv?: Record<string, string | undefined>;
}): { present: string[]; missing: string[]; examplePath: string; envPath: string } {
  const examplePath = resolve(opts.cwd, opts.exampleFile ?? ".env.example");
  const envPath = resolve(opts.cwd, opts.envFile ?? ".env");
  if (!existsSync(examplePath)) {
    throw new Error(`Example env file not found: ${examplePath}`);
  }
  const requiredKeys = parseEnvKeyNames(readFileSync(examplePath, "utf8"));
  const fileKeys = new Set<string>(
    existsSync(envPath) ? parseEnvKeyNames(readFileSync(envPath, "utf8")) : [],
  );
  const proc = opts.processEnv ?? process.env;
  const present: string[] = [];
  const missing: string[] = [];
  for (const key of requiredKeys) {
    const inProc = typeof proc[key] === "string" && proc[key]!.length > 0;
    if (fileKeys.has(key) || inProc) present.push(key);
    else missing.push(key);
  }
  return { present, missing, examplePath, envPath };
}

function probePort(port: number, timeoutMs = 400): Promise<{ port: number; listening: boolean }> {
  return new Promise((resolveDone) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let done = false;
    const finish = (listening: boolean) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch { /* noop */ }
      resolveDone({ port, listening });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function runSpawn(
  cmd: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number },
): Promise<{ code: number | null; stdout: string; stderr: string; durationMs: number; timedOut: boolean }> {
  const start = Date.now();
  return new Promise((resolveDone) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const child = spawn(cmd, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* noop */ }
      setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* noop */ }
      }, 1000).unref?.();
    }, opts.timeoutMs);
    timer.unref?.();

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveDone({ code, stdout, stderr, durationMs: Date.now() - start, timedOut });
    };
    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < 200_000) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 200_000) stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      stderr += err.message;
      finish(-1);
    });
    child.on("close", (code) => finish(code));
  });
}

export function isAllowedHttpTarget(rawUrl: string, allowRemote = false): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  if (!allowRemote) {
    const h = parsed.hostname.toLowerCase();
    const isLoopback = h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
    if (!isLoopback) {
      throw new Error(`http_request defaults to loopback URLs (got ${parsed.hostname})`);
    }
  }
  return parsed;
}

/**
 * URL validator for explicit `allowedOrigins`: the target must be http(s)
 * and its exact origin must appear in the caller-provided allowlist.
 */
export function isAllowedHttpTargetWithOrigins(rawUrl: string, allowedOrigins: readonly string[]): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  const normalized: string[] = [];
  for (const rawOrigin of allowedOrigins) {
    const value = String(rawOrigin ?? "").trim();
    if (!value) continue;
    let origin: string;
    try {
      const parsedOrigin = new URL(value);
      if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") continue;
      origin = parsedOrigin.origin.toLowerCase();
    } catch {
      continue;
    }
    normalized.push(origin);
  }
  if (normalized.length === 0) throw new Error("allowedOrigins must contain at least one valid http(s) origin");
  if (!normalized.includes(parsed.origin.toLowerCase())) {
    throw new Error(`URL origin ${parsed.origin} is not in allowedOrigins`);
  }
  return parsed;
}

function spawnMissingCli(cmd: string, res: { code: number | null; stderr: string }): boolean {
  if (res.code !== -1) return false;
  return new RegExp(`spawn ${cmd} ENOENT|ENOENT|${cmd}: (command )?not found`, "i").test(res.stderr);
}

function redactValues(text: string, values: readonly string[]): string {
  let out = text;
  for (const value of values) {
    if (value.length > 0) out = out.split(value).join("[redacted]");
  }
  return out;
}

function safeGhArg(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("-") || trimmed.length > 256 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error(`Invalid ${label}`);
  }
  return trimmed;
}

export interface DeploySmokeBrowserResult {
  ok: boolean;
  consoleErrors?: number | string[];
  networkErrors?: number | string[];
  error?: string | null;
}

export interface DevtoolsMcpContext {
  repos: Repositories;
  defaultDbPath: string;
  defaultCwd?: string;
  secretStore?: SecretStore;
  secretRequests?: SecretRequestsService;
  serviceManager?: ServiceManager;
  scheduler?: Scheduler;
  /** Optional browser console/network check hook for deploy_smoke checkBrowser. */
  browserCheck?: (url: string) => Promise<DeploySmokeBrowserResult | boolean | null | undefined>;
}

/**
 * JSON-RPC handler for the built-in `noodlecup-devtools` MCP server
 * (Phase T3 blueprint §2.1 & §2.2).
 */
export class DevtoolsMcpHandler {
  constructor(private readonly ctx: DevtoolsMcpContext) {}

  private resolveCwd(args: Record<string, unknown>): string {
    return typeof args.cwd === "string" && args.cwd.trim()
      ? resolve(args.cwd)
      : (this.ctx.defaultCwd ?? process.cwd());
  }

  private async resolveDbTarget(connectionId: string): Promise<{
    target: DbConnectionTarget;
    secretValue: string | null;
  }> {
    const conn = this.ctx.repos.dbConnections.get(connectionId);
    if (!conn) throw new Error(`Database connection not found: ${connectionId}`);
    let secretValue: string | null = null;
    if (this.ctx.secretStore) {
      secretValue = await this.ctx.secretStore.get(dbConnectionSecretRef(connectionId));
    }
    return {
      target: {
        engine: conn.engine,
        host: conn.host,
        port: conn.port,
        databaseName: conn.databaseName,
        filePath: conn.filePath,
        sslMode: conn.sslMode,
      },
      secretValue,
    };
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case "run_checks": {
        const check = String(args.check ?? "");
        if (!["build", "typecheck", "test", "lint"].includes(check)) {
          throw new Error('check must be one of "build", "typecheck", "test", "lint"');
        }
        const cwd = typeof args.cwd === "string" && args.cwd.trim() ? resolve(args.cwd) : (this.ctx.defaultCwd ?? process.cwd());
        const timeoutMs = typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
          ? Math.min(300_000, Math.max(1000, Math.floor(args.timeoutMs)))
          : DEFAULT_CHECK_TIMEOUT_MS;
        const filter = typeof args.filter === "string" && args.filter.trim() ? args.filter.trim() : undefined;
        const pnpmArgs = filter ? ["--filter", filter, "run", check] : ["run", check];
        const res = await runSpawn("pnpm", pnpmArgs, { cwd, timeoutMs });
        const combined = `${res.stdout}\n${res.stderr}`;
        const errors = parseCheckErrors(combined);
        const passed = !res.timedOut && res.code === 0;
        const tail = combined.trim().slice(-Math.min(1200, MAX_OUTPUT_CHARS));
        return {
          ok: passed,
          check,
          exitCode: res.code,
          timedOut: res.timedOut,
          durationMs: res.durationMs,
          errorCount: errors.length,
          errors,
          summaryTail: passed ? tail.split(/\r?\n/).slice(-8).join("\n") : tail,
        };
      }
      case "logs_tail": {
        const filePath = typeof args.path === "string" ? args.path.trim() : "";
        if (!filePath) throw new Error('argument "path" is required');
        if (!existsSync(filePath)) throw new Error(`Log file not found: ${filePath}`);
        const maxLines = typeof args.lines === "number" && Number.isFinite(args.lines)
          ? Math.min(500, Math.max(1, Math.floor(args.lines)))
          : 100;
        let lines = readFileSync(filePath, "utf8").split(/\r?\n/);
        const filter = typeof args.filter === "string" && args.filter.trim() ? args.filter.trim() : "";
        if (filter) {
          const re = new RegExp(filter, "i");
          lines = lines.filter((l) => re.test(l));
        }
        const tail = lines.slice(-maxLines);
        return { path: filePath, lineCount: tail.length, lines: tail };
      }
      case "service_status": {
        const ports = Array.isArray(args.ports) && args.ports.length > 0
          ? args.ports.map((p) => Number(p)).filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535).slice(0, 32)
          : [4317, 5173, 3000, 8080];
        const results = await Promise.all(ports.map((p) => probePort(p)));
        return { services: results };
      }
      case "db_schema": {
        const connectionId = typeof args.connectionId === "string" && args.connectionId.trim()
          ? args.connectionId.trim()
          : null;
        if (connectionId) {
          const { target, secretValue } = await this.resolveDbTarget(connectionId);
          return inspectDbConnectionSchema(target, { secretValue });
        }
        const dbPath = typeof args.dbPath === "string" && args.dbPath.trim() ? args.dbPath.trim() : this.ctx.defaultDbPath;
        if (!existsSync(dbPath)) throw new Error(`Database not found: ${dbPath}`);
        return inspectSqliteSchema(dbPath);
      }
      case "db_query_readonly": {
        const sql = typeof args.sql === "string" ? args.sql : "";
        // Validate first so mutating/malformed SQL always surfaces as a tool error.
        validateReadonlySql(sql);
        const connectionId = typeof args.connectionId === "string" && args.connectionId.trim()
          ? args.connectionId.trim()
          : null;
        if (connectionId) {
          const { target, secretValue } = await this.resolveDbTarget(connectionId);
          const limit = typeof args.limit === "number" && Number.isFinite(args.limit)
            ? Math.floor(args.limit)
            : undefined;
          return runDbConnectionReadonlyQuery(target, sql, { secretValue, limit });
        }
        const dbPath = typeof args.dbPath === "string" && args.dbPath.trim() ? args.dbPath.trim() : this.ctx.defaultDbPath;
        if (!existsSync(dbPath)) throw new Error(`Database not found: ${dbPath}`);
        const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.floor(args.limit) : 100;
        return runSqliteReadonlyQuery(dbPath, sql, limit);
      }
      case "http_request": {
        const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
        const allowedOrigins = Array.isArray(args.allowedOrigins)
          ? args.allowedOrigins.filter((o): o is string => typeof o === "string")
          : null;
        const target = allowedOrigins !== null
          ? isAllowedHttpTargetWithOrigins(rawUrl, allowedOrigins)
          : isAllowedHttpTarget(rawUrl, false);
        const method = typeof args.method === "string" ? args.method.toUpperCase() : "GET";
        const timeoutMs = typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
          ? Math.min(30_000, Math.max(500, Math.floor(args.timeoutMs)))
          : 10_000;
        const headers: Record<string, string> = {};
        if (isObject(args.headers)) {
          for (const [k, v] of Object.entries(args.headers)) {
            if (typeof v === "string") headers[k] = v;
          }
        }
        const secretValues: string[] = [];
        if (isObject(args.headerSecretRefs)) {
          for (const [rawName, rawRef] of Object.entries(args.headerSecretRefs)) {
            const headerName = rawName.trim();
            const ref = typeof rawRef === "string" ? rawRef.trim() : "";
            if (!headerName || !ref) continue;
            if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(headerName)) {
              throw new Error(`Invalid header name in headerSecretRefs: ${headerName}`);
            }
            if (!this.ctx.secretStore) {
              throw new Error("SecretStore is not available for headerSecretRefs");
            }
            const value = await this.ctx.secretStore.get(ref);
            if (typeof value !== "string" || value.length === 0) {
              throw new Error(`Secret not found for header ${headerName}`);
            }
            headers[headerName] = value;
            secretValues.push(value);
          }
        }
        const body = typeof args.body === "string" && method !== "GET" && method !== "HEAD" ? args.body : undefined;
        const start = Date.now();
        const res = await fetch(target.toString(), {
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const safeHeaders: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          safeHeaders[k] = REDACTED_HEADERS.has(k.toLowerCase()) ? "[redacted]" : redactValues(v, secretValues);
        });
        const rawText = await res.text();
        const redactedText = redactValues(rawText, secretValues);
        const truncated = redactedText.length > MAX_OUTPUT_CHARS;
        return {
          status: res.status,
          ok: res.ok,
          latencyMs: Date.now() - start,
          headers: safeHeaders,
          body: truncated ? redactedText.slice(0, MAX_OUTPUT_CHARS) : redactedText,
          truncated,
        };
      }
      case "env_check": {
        const cwd = typeof args.cwd === "string" && args.cwd.trim() ? resolve(args.cwd) : (this.ctx.defaultCwd ?? process.cwd());
        return checkEnvKeys({
          cwd,
          ...(typeof args.exampleFile === "string" ? { exampleFile: args.exampleFile } : {}),
          ...(typeof args.envFile === "string" ? { envFile: args.envFile } : {}),
        });
      }
      case "git_pr": {
        const action = String(args.action ?? "");
        const cwd = this.resolveCwd(args);
        const runId = typeof args.runId === "string" && args.runId.trim()
          ? safeGhArg(args.runId, "runId")
          : null;
        const job = typeof args.job === "string" && args.job.trim()
          ? safeGhArg(args.job, "job")
          : null;
        if (action === "status") {
          const r = await runSpawn("gh", ["pr", "view", "--json", "number,title,state,url,headRefName,baseRefName,mergeable"], { cwd, timeoutMs: 20_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "checks") {
          const r = await runSpawn("gh", ["pr", "checks"], { cwd, timeoutMs: 20_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "comments") {
          const r = await runSpawn("gh", ["pr", "view", "--comments"], { cwd, timeoutMs: 20_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "create_draft") {
          const title = typeof args.title === "string" ? args.title.trim() : "";
          if (!title) throw new Error('create_draft requires "title"');
          const ghArgs = ["pr", "create", "--draft", "--title", title];
          if (typeof args.body === "string") ghArgs.push("--body", args.body);
          if (typeof args.base === "string" && args.base.trim()) ghArgs.push("--base", args.base.trim());
          const r = await runSpawn("gh", ghArgs, { cwd, timeoutMs: 30_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "ci_logs") {
          const ghArgs = ["run", "view"];
          if (runId) ghArgs.push(runId);
          if (job) ghArgs.push("--job", job);
          ghArgs.push("--log-failed");
          const r = await runSpawn("gh", ghArgs, { cwd, timeoutMs: 30_000 });
          return {
            ok: r.code === 0 && !r.timedOut,
            timedOut: r.timedOut,
            exitCode: r.code,
            stdout: r.stdout.slice(-MAX_OUTPUT_CHARS),
            stderr: r.stderr.slice(-1000),
          };
        }
        if (action === "ci_rerun") {
          const ghArgs = ["run", "rerun"];
          if (runId) ghArgs.push(runId);
          if (job) ghArgs.push("--job", job);
          if (args.failed === true) ghArgs.push("--failed");
          const r = await runSpawn("gh", ghArgs, { cwd, timeoutMs: 30_000 });
          return {
            ok: r.code === 0 && !r.timedOut,
            timedOut: r.timedOut,
            exitCode: r.code,
            stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS),
            stderr: r.stderr.slice(0, 1000),
          };
        }
        if (action === "pr_create") {
          const title = typeof args.title === "string" ? args.title.trim() : "";
          if (!title) throw new Error('pr_create requires "title"');
          const ghArgs = ["pr", "create", "--title", title];
          if (typeof args.body === "string") ghArgs.push("--body", args.body);
          if (typeof args.base === "string" && args.base.trim()) ghArgs.push("--base", args.base.trim());
          if (typeof args.head === "string" && args.head.trim()) ghArgs.push("--head", safeGhArg(args.head, "head"));
          if (args.draft === true) ghArgs.push("--draft");
          const r = await runSpawn("gh", ghArgs, { cwd, timeoutMs: 30_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "pr_merge") {
          if (args.confirm !== true) {
            throw new Error("pr_merge requires explicit confirm: true");
          }
          const strategy = typeof args.strategy === "string" && args.strategy.trim()
            ? args.strategy.trim()
            : "merge";
          if (!["merge", "squash", "rebase"].includes(strategy)) {
            throw new Error('strategy must be "merge", "squash", or "rebase"');
          }
          const ghArgs = ["pr", "merge"];
          let prNumber: string | null = null;
          if (args.number !== undefined && args.number !== null && String(args.number).trim()) {
            const num = String(args.number).trim().replace(/^#/, "");
            if (!/^\d+$/.test(num)) throw new Error("Invalid PR number");
            prNumber = num;
            ghArgs.push(num);
          }
          ghArgs.push(`--${strategy}`);
          if (args.deleteBranch === true) ghArgs.push("--delete-branch");
          const r = await runSpawn("gh", ghArgs, { cwd, timeoutMs: 30_000 });
          auditLog(
            this.ctx.repos,
            "devtools-mcp",
            "pr.merge",
            { type: "pull_request", id: prNumber },
            r.code === 0 && !r.timedOut ? "ok" : "error",
            { strategy, exitCode: r.code, timedOut: r.timedOut },
          );
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "link_issue") {
          const issueRaw = typeof args.issue === "string" || typeof args.issue === "number"
            ? String(args.issue).trim()
            : "";
          if (!issueRaw) throw new Error('link_issue requires "issue"');
          const issue = safeGhArg(issueRaw.replace(/^#/, ""), "issue");
          const pr = typeof args.pr === "string" || typeof args.pr === "number"
            ? String(args.pr).trim().replace(/^#/, "")
            : "";
          const body = typeof args.body === "string" && args.body.trim()
            ? args.body
            : pr
              ? `Linked to PR #${pr}`
              : "Linked from Noodlecup";
          const r = await runSpawn("gh", ["issue", "comment", issue, "--body", body], { cwd, timeoutMs: 20_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        throw new Error(`Unsupported git_pr action: ${action}`);
      }
      case "deploy_smoke": {
        const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
        const target = new URL(rawUrl);
        if (target.protocol !== "http:" && target.protocol !== "https:") {
          throw new Error(`Unsupported protocol: ${target.protocol}`);
        }
        const timeoutMs = typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
          ? Math.min(30_000, Math.max(500, Math.floor(args.timeoutMs)))
          : 10_000;
        const start = Date.now();
        const res = await fetch(target.toString(), { signal: AbortSignal.timeout(timeoutMs) });
        const html = await res.text();
        const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
        const nonEmptyBody = html.trim().length > 0;
        const result: Record<string, unknown> = {
          ok: res.status === 200 && nonEmptyBody,
          url: target.toString(),
          status: res.status,
          latencyMs: Date.now() - start,
          nonEmptyBody,
          contentLength: html.length,
          title: titleMatch ? titleMatch[1]!.trim() : null,
        };
        if (args.checkBrowser === true) {
          let browserCheck: "passed" | "failed" | "skipped" = "skipped";
          let browserErrors: string[] = [];
          if (this.ctx.browserCheck) {
            try {
              const check = await this.ctx.browserCheck(target.toString());
              if (check !== null && check !== undefined) {
                const checkOk = typeof check === "boolean" ? check : check.ok !== false;
                browserCheck = checkOk ? "passed" : "failed";
                if (typeof check === "object") {
                  const collect = (v: unknown): string[] => {
                    if (Array.isArray(v)) return v.map((item) => String(item)).slice(0, 50);
                    if (typeof v === "number" && Number.isFinite(v)) {
                      return Array.from({ length: Math.min(50, Math.max(0, Math.floor(v))) }, () => "error");
                    }
                    return [];
                  };
                  browserErrors = [...collect(check.consoleErrors), ...collect(check.networkErrors)];
                  if (typeof check.error === "string" && check.error) browserErrors.push(check.error);
                }
              }
            } catch (err) {
              browserCheck = "failed";
              browserErrors = [err instanceof Error ? err.message : String(err)];
            }
          }
          result.browserCheck = browserCheck;
          if (browserCheck !== "skipped") result.browserErrors = browserErrors;
          if (browserCheck === "failed") result.ok = false;
        }
        return result;
      }
      case "memory_search": {
        const query = typeof args.query === "string" ? args.query : undefined;
        const projectId = typeof args.projectId === "string" ? args.projectId : undefined;
        const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(50, Math.max(1, Math.floor(args.limit))) : 10;
        const rows = this.ctx.repos.projectMemories.list({ projectId: projectId ?? null, q: query, limit });
        // Progressive disclosure: return short summaries only!
        return {
          memories: rows.map((m) => ({
            id: m.id,
            scope: m.scope,
            projectId: m.projectId,
            title: m.title,
            summary: m.summary,
            tags: m.tags,
            updatedAt: m.updatedAt,
          })),
        };
      }
      case "memory_get": {
        const id = typeof args.id === "string" ? args.id.trim() : "";
        if (!id) throw new Error('argument "id" is required');
        const mem = this.ctx.repos.projectMemories.get(id);
        if (!mem) throw new Error("memory not found");
        return { memory: mem };
      }
      case "memory_save": {
        const title = typeof args.title === "string" ? args.title.trim() : "";
        const summary = typeof args.summary === "string" ? args.summary.trim() : "";
        const body = typeof args.body === "string" ? args.body : "";
        if (!title || !summary || !body) throw new Error("title, summary, and body are required");
        const tags = Array.isArray(args.tags) ? args.tags.map((t) => String(t)) : [];
        assertMemoryHasNoSecrets({ title, summary, body, tags });
        const scope = args.scope === "global" ? "global" : "project";
        const projectId = scope === "project" && typeof args.projectId === "string" ? args.projectId : null;
        const created = this.ctx.repos.projectMemories.create({
          scope,
          projectId,
          title,
          summary,
          body,
          tags,
          sourceThreadId: typeof args.sourceThreadId === "string" ? args.sourceThreadId : null,
        });
        return { ok: true, memory: created };
      }
      case "request_secret": {
        if (!this.ctx.secretRequests) {
          throw new Error("Secret requests service is not available");
        }
        const candidate: Record<string, unknown> = {
          label: args.label,
          reason: args.reason,
          targetScope: typeof args.targetScope === "string" && args.targetScope.trim()
            ? args.targetScope.trim()
            : "global",
        };
        if (args.threadId !== undefined) candidate.threadId = args.threadId;
        if (args.envName !== undefined) candidate.envName = args.envName;
        if (args.targetId !== undefined) candidate.targetId = args.targetId;
        if (args.actorId !== undefined) candidate.actorId = args.actorId;
        const parsed = CreateSecretRequestSchema.safeParse(candidate);
        if (!parsed.success) {
          throw new Error(
            parsed.error.issues
              .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
              .join("; "),
          );
        }
        return this.ctx.secretRequests.create(parsed.data);
      }
      case "service_control": {
        if (!this.ctx.serviceManager) {
          throw new Error("Service manager is not available");
        }
        const action = String(args.action ?? "");
        if (action === "list") {
          return { ok: true, services: this.ctx.serviceManager.list() };
        }
        const id = typeof args.id === "string" ? args.id.trim() : "";
        if (!id) throw new Error(`service_control ${action || "(missing action)"} requires "id"`);
        if (action === "start") {
          const service = this.ctx.serviceManager.start(id);
          if (!service) throw new Error("Service not found");
          return { ok: true, service };
        }
        if (action === "stop") {
          const service = await this.ctx.serviceManager.stop(id);
          if (!service) throw new Error("Service not found");
          return { ok: true, service };
        }
        if (action === "restart") {
          const service = await this.ctx.serviceManager.restart(id);
          if (!service) throw new Error("Service not found");
          return { ok: true, service };
        }
        if (action === "logs") {
          const lines = typeof args.lines === "number" && Number.isFinite(args.lines)
            ? Math.min(500, Math.max(1, Math.floor(args.lines)))
            : 100;
          const logs = this.ctx.serviceManager.logs(id, lines);
          if (!logs) throw new Error("Service not found");
          return { ok: true, ...logs };
        }
        throw new Error(`Unsupported service_control action: ${action}`);
      }
      case "docker_status": {
        const cwd = this.resolveCwd(args);
        const dockerArgs = ["ps"];
        if (args.all !== false) dockerArgs.push("-a");
        dockerArgs.push("--format", "{{json .}}");
        const r = await runSpawn("docker", dockerArgs, { cwd, timeoutMs: 20_000 });
        if (spawnMissingCli("docker", r)) {
          return { available: false, containers: [], count: 0, error: "docker CLI not installed" };
        }
        if (r.timedOut) {
          return { available: false, containers: [], count: 0, error: "docker command timed out" };
        }
        const containers: Array<Record<string, unknown>> = [];
        for (const line of r.stdout.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const obj = JSON.parse(trimmed) as Record<string, unknown>;
            if (!obj || typeof obj !== "object") continue;
            const status = String(obj.Status ?? "");
            const state = String(obj.State ?? "");
            containers.push({
              id: String(obj.ID ?? obj.Id ?? ""),
              name: String(obj.Names ?? obj.Name ?? ""),
              image: String(obj.Image ?? ""),
              command: String(obj.Command ?? ""),
              status,
              state,
              ports: String(obj.Ports ?? ""),
              running: /^Up\b/i.test(status) || state.toLowerCase() === "running",
            });
          } catch {
            /* ignore non-JSON line */
          }
          if (containers.length >= 500) break;
        }
        return {
          available: true,
          containers,
          count: containers.length,
          error: r.code === 0
            ? null
            : r.stderr.trim().slice(0, 500) || `docker ps exited with code ${r.code ?? -1}`,
        };
      }
      case "docker_logs": {
        const cwd = this.resolveCwd(args);
        const container = typeof args.container === "string" ? args.container.trim() : "";
        if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(container)) {
          throw new Error('docker_logs requires a valid container name or id in "container"');
        }
        const tail = typeof args.tail === "number" && Number.isFinite(args.tail)
          ? Math.min(1000, Math.max(1, Math.floor(args.tail)))
          : 200;
        const dockerArgs = ["logs", "--tail", String(tail)];
        if (args.timestamps === true) dockerArgs.push("--timestamps");
        dockerArgs.push(container);
        const r = await runSpawn("docker", dockerArgs, { cwd, timeoutMs: 20_000 });
        if (spawnMissingCli("docker", r)) {
          return {
            available: false,
            ok: false,
            container,
            lines: [],
            lineCount: 0,
            truncated: false,
            error: "docker CLI not installed",
          };
        }
        const combined = [r.stdout, r.stderr].filter((part) => part.length > 0).join("\n");
        const allLines = combined.split(/\r?\n/);
        while (allLines.length > 0 && allLines[allLines.length - 1] === "") allLines.pop();
        let text = allLines.join("\n");
        const truncated = text.length > MAX_OUTPUT_CHARS;
        if (truncated) text = text.slice(-MAX_OUTPUT_CHARS);
        const lines = text ? text.split(/\r?\n/) : [];
        return {
          available: true,
          ok: !r.timedOut && r.code === 0,
          timedOut: r.timedOut,
          exitCode: r.code,
          container,
          lines,
          lineCount: lines.length,
          truncated,
          error: r.timedOut
            ? "docker logs timed out"
            : r.code === 0
              ? null
              : r.stderr.trim().slice(0, 500) || `docker logs exited with code ${r.code ?? -1}`,
        };
      }
      case "schedule_task": {
        if (!this.ctx.scheduler) {
          throw new Error("Scheduler is not available");
        }
        const action = String(args.action ?? "");
        if (action === "list") {
          return { ok: true, schedules: this.ctx.scheduler.list() };
        }
        if (action === "create") {
          const input: Record<string, unknown> = {
            name: args.name,
            prompt: args.prompt,
          };
          if (args.cronExpression !== undefined) input.cronExpression = args.cronExpression;
          if (args.runAt !== undefined) {
            input.runAt = typeof args.runAt === "number" && Number.isFinite(args.runAt)
              ? Math.floor(args.runAt)
              : args.runAt;
          }
          if (args.threadId !== undefined) input.threadId = args.threadId;
          if (args.projectId !== undefined) input.projectId = args.projectId;
          if (args.enabled !== undefined) input.enabled = args.enabled;
          const schedule = this.ctx.scheduler.create(input as never);
          return { ok: true, schedule };
        }
        if (action === "cancel") {
          const id = typeof args.id === "string" ? args.id.trim() : "";
          if (!id) throw new Error('schedule_task cancel requires "id"');
          if (!this.ctx.scheduler.remove(id)) throw new Error("Scheduled task not found");
          return { ok: true, cancelled: id };
        }
        throw new Error(`Unsupported schedule_task action: ${action}`);
      }
      default:
        throw new Error(`unknown tool: ${name}`);
    }
  }

  async handleMessage(msg: unknown): Promise<JsonRpcResponse | null> {
    const id =
      isObject(msg) && (typeof msg.id === "string" || typeof msg.id === "number" || msg.id === null)
        ? (msg.id as string | number | null)
        : null;
    if (!isObject(msg) || typeof msg.method !== "string") {
      return { jsonrpc: "2.0", id, error: { code: -32600, message: "invalid request" } };
    }
    const method = msg.method;
    const params = isObject(msg.params) ? msg.params : {};
    const isNotification = msg.id === undefined;

    if (method.startsWith("notifications/")) return null;
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (method === "ping") {
      return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
    }
    if (method === "tools/list") {
      return isNotification ? null : { jsonrpc: "2.0", id, result: { tools: DEVTOOLS_TOOL_DEFINITIONS } };
    }
    if (method === "tools/call") {
      const name = typeof params.name === "string" ? params.name : "";
      if (!name || !DEVTOOLS_TOOL_DEFINITIONS.some((t) => t.name === name)) {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${name || "(missing)"}` } };
      }
      const args = isObject(params.arguments) ? params.arguments : {};
      try {
        const result = await this.callTool(name, args);
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: false },
        };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true },
        };
      }
    }
    if (isNotification) return null;
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } };
  }
}

export function serveDevtoolsMcpStdio(opts: {
  repos: Repositories;
  defaultDbPath: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  /** Optional runtime services wired into the handler (standalone CLI main). */
  context?: Partial<Omit<DevtoolsMcpContext, "repos" | "defaultDbPath">>;
}): Promise<void> {
  const input = opts.input ?? process.stdin;
  const output = opts.output ?? process.stdout;
  const handler = new DevtoolsMcpHandler({
    ...(opts.context ?? {}),
    repos: opts.repos,
    defaultDbPath: opts.defaultDbPath,
  });
  let buffer = "";
  let chain: Promise<void> = Promise.resolve();
  const write = (value: unknown) => {
    try { output.write(`${JSON.stringify(value)}\n`); } catch { /* noop */ }
  };
  return new Promise<void>((resolveDone) => {
    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      chain = chain.then(async () => {
        let parsed: unknown;
        try { parsed = JSON.parse(trimmed); } catch {
          write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
          return;
        }
        const res = await handler.handleMessage(parsed);
        if (res) write(res);
      });
    };
    input.on("data", (chunk: Buffer | string) => {
      buffer += chunk.toString();
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
      }
    });
    input.on("error", () => { void chain.finally(resolveDone); });
    input.on("end", () => {
      if (buffer.trim()) handleLine(buffer);
      buffer = "";
      void chain.finally(resolveDone);
    });
  });
}

async function main(): Promise<void> {
  const home = process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
  const dbPath = process.env.NOODLECUP_DB ?? join(home, "noodlecup.db");
  const db = openDb(dbPath);
  const repos = createRepositories(db);
  const secretStore = await createSecretStore({ homeDir: home });
  const serviceManager = new ServiceManager({ repos });
  const scheduler = new Scheduler({ repos });
  try {
    await serveDevtoolsMcpStdio({
      repos,
      defaultDbPath: dbPath,
      context: { secretStore, serviceManager, scheduler },
    });
  } finally {
    scheduler.close();
    try { await serviceManager.closeAll(); } catch { /* noop */ }
    try { db.close(); } catch { /* noop */ }
  }
}

const entry = process.argv[1] ? resolve(process.argv[1]) : "";
if (entry && entry === fileURLToPath(import.meta.url)) {
  void main().catch((e) => {
    try { process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`); } catch { /* noop */ }
    process.exitCode = 1;
  });
}
