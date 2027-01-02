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
  type TestRunCreateInput,
} from "@noodlecup/db";
import {
  BRAINSTORM_COMPILE_FORMATS,
  BRAINSTORM_DECISION_STATUSES,
  BRAINSTORM_NODE_KINDS,
  BRAINSTORM_TEMPLATE_IDS,
  BrainstormCompileFormatSchema,
  BrainstormDecisionInputSchema,
  BrainstormGraphPatchSchema,
  BrainstormSceneGraphSchema,
  BrainstormTaskProposalSchema,
  BrainstormTemplateIdSchema,
  CreateCalendarEventSchema,
  CreatePrWatchInputSchema,
  CreateSecretRequestSchema,
  PatchCalendarEventSchema,
  applyAgentGraphPatch,
  buildBrainstormTemplate,
  compileExcalidrawToGraph,
  estimateTokens,
  hasInternalMcpBridgeEnv,
  renderGraphAsAscii,
  renderGraphAsMermaid,
  serveStdioViaBridge,
  type BrainstormBoardRecord,
  type BrainstormSceneGraph,
  type TestRunKind,
  type TestRunStatus,
} from "@noodlecup/domain";
import { assertMemoryHasNoSecrets } from "./memory-guard.js";
import {
  buildProjectGraph,
  buildProjectGraphContext,
  clampMaxFiles,
  readCachedGraph,
  storeGraph,
} from "./project-graph.js";
import { CodeIndexService } from "./code-index/service.js";
import {
  RepoMapInputSchema,
  SymbolReadInputSchema,
  SymbolRefsInputSchema,
  SymbolSearchInputSchema,
} from "@noodlecup/domain";
import type { JsonRpcResponse } from "./orchestration/mcp-server.js";
import { createSecretStore } from "../secrets/store.js";
import type { SecretStore } from "../secrets/store.js";
import { auditLog } from "../security/audit.js";
import { dbConnectionSecretRef, type SecretRequestsService } from "./secret-requests.js";
import { Scheduler } from "./scheduler.js";
import { ServiceManager } from "./service-manager.js";
import { parseCheckErrors } from "./check-output.js";
import {
  MAX_HTTP_OUTPUT_CHARS,
  executeSafeHttpRequest,
  isAllowedHttpTarget,
  isAllowedHttpTargetWithOrigins,
  redactValues,
} from "./http-request.js";
import { runSpawnCapture, spawnMissingCli } from "./spawn-capture.js";
import { ArtifactStore, readHtmlFileBounded } from "./artifacts.js";
import { PrWatcher } from "./pr-watcher.js";
import {
  buildCalendarFeed,
  buildTimeNowSnapshot,
  detectTimeZone,
  getEffectiveTimeSettings,
  isValidTimeZone,
} from "./time-service.js";
import { PluginLoader, scaffoldPluginDirectory } from "./plugins/plugin-loader.js";
import { InfraTools } from "./infra-tools.js";
import { TestRunService } from "./test-runs.js";
import { ProcessMonitor } from "./process-monitor.js";
import { TerminalManager } from "./terminal-manager.js";
import { runPerfSmoke, measureBundleSizes } from "./perf-smoke.js";
import { HealthMonitorService } from "./health-monitor.js";
import { OPS_MCP_TOOLS, type OpsMcpHandler } from "./ops-mcp-tools.js";
import { launchAppDetached, listSystemApps } from "./system-apps.js";

export { parseCheckErrors, isAllowedHttpTarget, isAllowedHttpTargetWithOrigins, redactValues };

const SERVER_INFO = {
  name: "noodlecup-devtools-mcp",
  version: "0.1.0",
};

const MAX_OUTPUT_CHARS = MAX_HTTP_OUTPUT_CHARS;
const DEFAULT_CHECK_TIMEOUT_MS = 120_000;

/** The 5 ops tool names, derived from `OPS_MCP_TOOLS` (never hardcoded). */
const OPS_TOOL_NAMES = OPS_MCP_TOOLS.map((t) => t.name);

/**
 * The 60 devtools tool definitions (51 core + 5 ops tools from
 * `ops-mcp-tools.ts`, 0-1-integration-wiring-blueprint §2.A; +6 brainstorm
 * tools, brainstorm-dual-surface-blueprint §5 & mcp-brainstorm-thread-bridge-blueprint §4;
 * +2 host app tools, harness-token-efficiency-blueprint §2.3).
 * Exported so the live `/api/mcp/tool-profiles` summary is computed from the
 * real definitions (zero hardcoded counts).
 */
export const DEVTOOLS_TOOL_DEFINITIONS = [
  {
    name: "run_checks",
    description: "Run project build/typecheck/test/lint via spawn (no shell) and return summary counts + parsed file:line errors only.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        check: { type: "string", enum: ["build", "typecheck", "test", "lint"] },
        filter: { type: "string" },
        projectId: { type: "string" },
        threadId: { type: "string" },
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
        pick: {
          type: "array",
          items: { type: "string" },
          maxItems: 20,
          description: "Optional JSON field paths to project (dot paths and [] array mapping, e.g. tag_name, assets[].name).",
        },
        maxBodyChars: {
          type: "integer",
          minimum: 200,
          maximum: 8_000,
          description: "Optional max response body characters (200..8000, default 8000).",
        },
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
        projectId: { type: "string" },
        threadId: { type: "string" },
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
  {
    name: "html_preview",
    description: "Store a bounded (<=512 KB) HTML artifact under ~/.noodlecup/artifacts as a sandboxed preview and emit an html_artifact thread event.",
    inputSchema: {
      type: "object",
      properties: {
        html: { type: "string" },
        filePath: { type: "string" },
        title: { type: "string" },
        heightPx: { type: "integer", minimum: 60, maximum: 20000 },
        threadId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "html_render",
    description: "Render an HTML artifact or inline HTML to a PNG screenshot via the browser engine (honest render_unavailable when Chromium is missing).",
    inputSchema: {
      type: "object",
      properties: {
        artifactId: { type: "string" },
        html: { type: "string" },
        filePath: { type: "string" },
        width: { type: "integer", minimum: 320, maximum: 2560 },
        height: { type: "integer", minimum: 240, maximum: 4096 },
        fullPage: { type: "boolean" },
        allowExternal: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "watch_pull_request",
    description: "Watch a GitHub PR and wake the bound thread on checks failure/pass, new comments/reviews, merge conflicts, or merge/close.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        projectId: { type: "string" },
        repository: { type: "string" },
        prNumber: { type: "integer", minimum: 1, maximum: 10000000 },
        untilState: { type: "string", enum: ["checks", "merged"] },
        pollIntervalMs: { type: "integer", minimum: 15000, maximum: 600000 },
      },
      required: ["repository", "prNumber"],
      additionalProperties: false,
    },
  },
  {
    name: "unwatch_pull_request",
    description: "Stop watching a GitHub PR by watch id or thread + repository + PR number.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        threadId: { type: "string" },
        repository: { type: "string" },
        prNumber: { type: "integer", minimum: 1, maximum: 10000000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_watched_pull_requests",
    description: "List active/completed PR watches, optionally filtered by thread or status.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        status: { type: "string", enum: ["watching", "completed", "paused"] },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "plugin_scaffold",
    description: "Scaffold a safe Noodlecup plugin directory (manifest + optional SKILL.md + code entry staged for explicit human approval).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        trustLevel: { type: "string", enum: ["declarative", "code"] },
      },
      required: ["id", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "processes_list",
    description: "List managed services, live terminals, and Noodlecup tmux sessions with honest PID-tree RSS memory, CPU %, uptime, and child counts.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "process_read",
    description: "Read recent service logs, terminal scrollback, or tmux pane output for one monitored process id.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        lines: { type: "integer", minimum: 1, maximum: 2000 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "docker_compose_status",
    description: "Read-only docker compose ps --format json; returns honest available:false when docker is not installed.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        file: { type: "string" },
        all: { type: "boolean" },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "docker_compose_action",
    description: "Run docker compose up/down/restart (requires explicit confirm:true; never uses a shell).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["up", "down", "restart"] },
        confirm: { type: "boolean" },
        cwd: { type: "string" },
        file: { type: "string" },
        projectName: { type: "string" },
        services: { type: "array", items: { type: "string" } },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "k8s_pods",
    description: "List Kubernetes pods via kubectl get pods -o json; honest available:false when kubectl is not installed.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        namespace: { type: "string" },
        allNamespaces: { type: "boolean" },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "k8s_logs",
    description: "Read Kubernetes pod logs via kubectl logs; honest available:false when kubectl is not installed.",
    inputSchema: {
      type: "object",
      properties: {
        pod: { type: "string" },
        cwd: { type: "string" },
        namespace: { type: "string" },
        container: { type: "string" },
        tail: { type: "integer", minimum: 1, maximum: 2000 },
        previous: { type: "boolean" },
        timestamps: { type: "boolean" },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      },
      required: ["pod"],
      additionalProperties: false,
    },
  },
  {
    name: "k8s_events",
    description: "List Kubernetes events via kubectl get events -o json; honest available:false when kubectl is not installed.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        namespace: { type: "string" },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "k8s_rollout_status",
    description: "Check Kubernetes deployment/statefulset/daemonset rollout status; honest available:false when kubectl is not installed.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["deployment", "statefulset", "daemonset", "deploy"] },
        name: { type: "string" },
        cwd: { type: "string" },
        namespace: { type: "string" },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "time_now",
    description: "Honest current time in the user's configured IANA timezone: local date/time, weekday, ISO week, UTC offset, and whether the user is within working hours.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "calendar_list",
    description: "List calendar events (optionally merged with enabled scheduled agent prompts) over an epoch-ms UTC window in the user's timezone.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "integer" },
        to: { type: "integer" },
        projectId: { type: "string" },
        threadId: { type: "string" },
        includeSchedules: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "calendar_create_event",
    description: "Create a calendar event (epoch ms UTC bounds); optional schedulePrompt creates a real one-shot scheduled agent prompt at the event start. Requires the agentCanModifyCalendar permission.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        startAt: { type: "integer" },
        endAt: { type: "integer" },
        description: { type: "string" },
        allDay: { type: "boolean" },
        timezone: { type: "string" },
        projectId: { type: "string" },
        threadId: { type: "string" },
        colorToken: { type: "string", enum: ["primary", "success", "warning", "destructive", "neutral"] },
        reminderMinutes: { type: "integer", minimum: 0, maximum: 10080 },
        schedulePrompt: { type: "string" },
      },
      required: ["title", "startAt", "endAt"],
      additionalProperties: false,
    },
  },
  {
    name: "calendar_update_event",
    description: "Update an existing calendar event by id (partial fields). Requires the agentCanModifyCalendar permission.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        startAt: { type: "integer" },
        endAt: { type: "integer" },
        allDay: { type: "boolean" },
        timezone: { type: "string" },
        colorToken: { type: "string", enum: ["primary", "success", "warning", "destructive", "neutral"] },
        reminderMinutes: { type: "integer", minimum: 0, maximum: 10080 },
        status: { type: "string", enum: ["scheduled", "completed", "cancelled"] },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "calendar_delete_event",
    description: "Delete a calendar event by id; optional cancelSchedule also cancels its linked scheduled agent prompt. Requires the agentCanModifyCalendar permission.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        cancelSchedule: { type: "boolean" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "perf_smoke",
    description: "Benchmark a loopback (or explicitly allowlisted) URL with bounded HTTP requests (1..50, concurrency<=10): honest completed/failed counts, min/p50/p95/max/avg latency ms, and status counts. Persists a kind=perf test run when the run service is present.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        requests: { type: "integer", minimum: 1, maximum: 50 },
        concurrency: { type: "integer", minimum: 1, maximum: 10 },
        timeoutMs: { type: "integer", minimum: 500, maximum: 15000 },
        method: { type: "string", enum: ["GET", "HEAD"] },
        allowedOrigins: { type: "array", items: { type: "string" } },
        projectId: { type: "string" },
        threadId: { type: "string" },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "bundle_size_check",
    description: "Measure real raw + gzip(level 6) bytes of a built dist/ directory (bounded, traversal-safe) with optional exact byte deltas vs a previous baseline snapshot. Persists a kind=perf test run when the run service is present.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string" },
        baselinePath: { type: "string" },
        projectId: { type: "string" },
        threadId: { type: "string" },
      },
      required: ["dir"],
      additionalProperties: false,
    },
  },
  {
    name: "health_monitors_list",
    description: "List configured endpoint health monitors with their honest last status, latency, and error (null fields mean never checked).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "health_check_now",
    description: "Run one immediate health check for a configured monitor (same SSRF/allowlist rules as http_request) and return the updated record with the real result.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "graph_overview",
    description: "GraphRAG overview of a project's real file-dependency and markdown-link graph (gitignore, package/lockfiles, and Python venvs excluded): node/edge counts, communities/clusters, and top hub files by degree.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID (defaults to the active project)." },
        maxFiles: { type: "integer", minimum: 50, maximum: 1500 },
        refresh: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "graph_context",
    description: "GraphRAG local retrieval: return the real 1–2 hop ego-graph neighborhood (imports, markdown links, wikilinks, backlinks, and cluster siblings) around a project-relative file path.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Project-relative file path (e.g. apps/server/src/app.ts)." },
        hops: { type: "integer", minimum: 1, maximum: 2 },
        projectId: { type: "string", description: "Project ID (defaults to the active project)." },
        maxFiles: { type: "integer", minimum: 50, maximum: 1500 },
        refresh: { type: "boolean" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "symbol_search",
    description: "Token-budgeted code symbol search over the per-project index (exact + FTS5 BM25 + trigram fallback): name | kind | file:lines | source | signature | doc, with honest provenance (ts-ast vs regex-heuristic).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        kind: { type: "string", enum: ["function", "component", "hook", "class", "method", "interface", "type", "enum", "const", "route"] },
        language: { type: "string" },
        pathPrefix: { type: "string" },
        exportedOnly: { type: "boolean" },
        maxResults: { type: "integer", minimum: 1, maximum: 50 },
        tokenBudget: { type: "integer", minimum: 50, maximum: 4000 },
        projectId: { type: "string", description: "Project ID (defaults to the active project)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "symbol_read",
    description: "O(1) byte-sliced read of one indexed symbol from the real file (verifies hash/staleness; refreshes that single file with an honest notice when it changed since indexing).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Symbol id from symbol_search." },
        file: { type: "string", description: "Project-relative file (with name, alternative to id)." },
        name: { type: "string", description: "Symbol name (with file)." },
        maxLines: { type: "integer", minimum: 1, maximum: 500 },
        projectId: { type: "string", description: "Project ID (defaults to the active project)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "symbol_refs",
    description: "Real callers/callees/renders/imports/extends references for one symbol (1–2 hop BFS over the code_edges graph, honest per-edge confidence: ast vs heuristic).",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Symbol name or id." },
        file: { type: "string", description: "Optional project-relative file to disambiguate the name." },
        direction: { type: "string", enum: ["callers", "callees", "both"] },
        depth: { type: "integer", minimum: 1, maximum: 2 },
        tokenBudget: { type: "integer", minimum: 50, maximum: 4000 },
        projectId: { type: "string", description: "Project ID (defaults to the active project)." },
      },
      required: ["symbol"],
      additionalProperties: false,
    },
  },
  {
    name: "repo_map",
    description: "Aider-style ranked repo map (files + top symbols by real in-degree) strictly within a token budget — check what exists before writing new code.",
    inputSchema: {
      type: "object",
      properties: {
        pathPrefix: { type: "string" },
        maxSymbolsPerFile: { type: "integer", minimum: 1, maximum: 20 },
        tokenBudget: { type: "integer", minimum: 100, maximum: 6000 },
        projectId: { type: "string", description: "Project ID (defaults to the active project)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "index_status",
    description: "Honest freshness of the per-project code symbol index: backend, state, files indexed/stale, symbol/edge counts, languages, db bytes, last error.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project ID (defaults to the active project)." },
      },
      additionalProperties: false,
    },
  },

  // --- Brainstorm dual-surface tools (brainstorm-dual-surface-blueprint §5) ---
  {
    name: "brainstorm_list",
    description: "List brainstorm board summaries filtered by projectId, threadId, or search query q (metadata only — never returns raw Excalidraw scene JSON).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Optional project ID filter." },
        threadId: { type: "string", description: "Optional thread ID filter." },
        q: { type: "string", description: "Optional case-insensitive title search query." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "brainstorm_create",
    description: "Create a new brainstorm board from a starter template (blank | ui_shell | flowchart | sequence). Defaults threadId and projectId to the caller context when omitted; pass null to create standalone/unscoped. Broadcasts brainstorm_updated.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Board title." },
        projectId: { type: ["string", "null"], description: "Optional project ID (defaults to active project)." },
        threadId: { type: ["string", "null"], description: "Optional thread ID (defaults to caller thread; pass null for standalone)." },
        templateId: { type: "string", enum: [...BRAINSTORM_TEMPLATE_IDS], description: "Starter template (default blank)." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "brainstorm_read",
    description: "Read a brainstorm board as a compact compiled view (ascii | mermaid | semantic) plus decisions, tasks, and honest approxTokens (estimated: true). Never returns raw Excalidraw scene JSON. Defaults to the caller thread's linked board.",
    inputSchema: {
      type: "object",
      properties: {
        boardId: { type: "string", description: "Board ID (defaults to the caller thread's latest linked board)." },
        format: { type: "string", enum: [...BRAINSTORM_COMPILE_FORMATS], description: "Compiled format (default ascii)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "brainstorm_upsert_nodes",
    description: "Deterministically patch a brainstorm board with agent-created/updated nodes and edges. Preserves existing human node positions, places new nodes on a clean non-overlapping grid, increments board version, and broadcasts brainstorm_updated.",
    inputSchema: {
      type: "object",
      properties: {
        boardId: { type: "string", description: "Board ID (defaults to the caller thread's latest linked board)." },
        nodes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              kind: { type: "string", enum: [...BRAINSTORM_NODE_KINDS] },
              note: { type: ["string", "null"] },
              parentId: { type: ["string", "null"] },
              x: { type: "number" },
              y: { type: "number" },
              w: { type: "number", minimum: 0 },
              h: { type: "number", minimum: 0 },
            },
            additionalProperties: false,
          },
        },
        edges: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              from: { type: "string" },
              to: { type: "string" },
              label: { type: ["string", "null"] },
            },
            required: ["from", "to"],
            additionalProperties: false,
          },
        },
      },
      required: ["nodes", "edges"],
      additionalProperties: false,
    },
  },
  {
    name: "brainstorm_log_decision",
    description: "Log an open | accepted | rejected decision (with rationale and optional node id) on a brainstorm board; broadcasts brainstorm_updated.",
    inputSchema: {
      type: "object",
      properties: {
        boardId: { type: "string", description: "Board ID (defaults to the caller thread's latest linked board)." },
        title: { type: "string" },
        status: { type: "string", enum: [...BRAINSTORM_DECISION_STATUSES] },
        rationale: { type: "string" },
        nodeId: { type: ["string", "null"] },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "brainstorm_propose_tasks",
    description: "Persist draft brainstorm task-DAG items with honest ~ P50–P90 token estimates from the caller (null when unknown — never fabricated); broadcasts brainstorm_updated.",
    inputSchema: {
      type: "object",
      properties: {
        boardId: { type: "string", description: "Board ID (defaults to the caller thread's latest linked board)." },
        tasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              description: { type: "string" },
              dependsOn: { type: "array", items: { type: "string" } },
              taskKind: { type: "string" },
              estTokensP50: { type: ["integer", "null"], minimum: 0 },
              estTokensP90: { type: ["integer", "null"], minimum: 0 },
            },
            required: ["title"],
            additionalProperties: false,
          },
        },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
  },

  // --- Host app discovery & detached launch (harness-token-efficiency-blueprint §2.3) ---
  {
    name: "apps_list",
    description: "List installed/local host apps from .desktop entries, ~/Applications/*.AppImage, and optional flatpak/snap (safe spawn, no shell). Supports case-insensitive query and limit (1..100, default 30).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "app_launch_detached",
    description: "Launch a host executable detached (no shell interpolation, stdio ignored, unref'd), stripping ELECTRON_RUN_AS_NODE by default, and check liveness after waitMs.",
    inputSchema: {
      type: "object",
      properties: {
        executable: { type: "string" },
        args: { type: "array", items: { type: "string" }, maxItems: 64 },
        cwd: { type: "string" },
        waitMs: { type: "integer", minimum: 250, maximum: 10_000 },
        stripEnvKeys: { type: "array", items: { type: "string" } },
      },
      required: ["executable"],
      additionalProperties: false,
    },
  },

  // --- Ops (observability & deploy) tools — schema-derived in ops-mcp-tools.ts ---
  ...OPS_MCP_TOOLS,
] as const;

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
  artifactStore?: ArtifactStore;
  prWatcher?: PrWatcher;
  pluginLoader?: PluginLoader;
  /** Directory root allowed for `plugin_scaffold` writes. */
  pluginScaffoldRoot?: string;
  infraTools?: InfraTools;
  testRunService?: TestRunService;
  processMonitor?: ProcessMonitor;
  terminals?: TerminalManager;
  /** Optional health monitor service for `health_check_now` (uptime blueprint D3). */
  healthMonitor?: HealthMonitorService;
  /** Optional per-project code symbol index service (code-symbol-index blueprint §6). */
  codeIndexService?: CodeIndexService;
  /**
   * Optional ops handler for the 5 observability/deploy MCP tools
   * (observability-and-deploy-tools-blueprint §3.4). Absent → those tools
   * fail with an honest wiring error (never fabricated results).
   */
  opsHandler?: OpsMcpHandler;
  /** Optional WS broadcast hook for brainstorm mutation tools. */
  broadcast?: (payload: unknown) => void;
  /** Optional default project/thread/actor binding for context-aware tools. */
  projectId?: string;
  threadId?: string;
  actorId?: string;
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

  private infra(): InfraTools {
    return (
      this.ctx.infraTools ??
      new InfraTools({
        ...(this.ctx.defaultCwd ? { defaultCwd: this.ctx.defaultCwd } : {}),
      })
    );
  }

  private parseBrainstormGraph(
    board: Pick<BrainstormBoardRecord, "sceneJson" | "semanticJson">,
  ): BrainstormSceneGraph {
    try {
      const parsed = BrainstormSceneGraphSchema.safeParse(JSON.parse(board.semanticJson));
      if (parsed.success) return parsed.data;
    } catch {
      /* fall back to compiling the scene */
    }
    return compileExcalidrawToGraph(board.sceneJson);
  }

  private resolveBrainstormBoard(args: Record<string, unknown>): BrainstormBoardRecord {
    const explicitId = typeof args.boardId === "string" ? args.boardId.trim() : "";
    if (explicitId) {
      const board = this.ctx.repos.brainstorm.get(explicitId);
      if (!board) throw new Error(`Brainstorm board not found: ${explicitId}`);
      return board;
    }
    if (this.ctx.threadId) {
      const linked = this.ctx.repos.brainstorm.getLatestByThread(this.ctx.threadId);
      if (linked) return linked;
      throw new Error(`No brainstorm board linked to thread: ${this.ctx.threadId}`);
    }
    throw new Error('brainstorm tool requires "boardId" (no linked thread board on this session)');
  }

  private broadcastBrainstorm(board: BrainstormBoardRecord): void {
    this.ctx.broadcast?.({
      type: "brainstorm_updated",
      boardId: board.id,
      threadId: board.threadId,
      projectId: board.projectId,
      version: board.version,
      updatedAt: board.updatedAt,
    });
  }

  private async callBrainstormTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (name === "brainstorm_list") {
      const projectId =
        typeof args.projectId === "string" && args.projectId.trim() ? args.projectId.trim() : undefined;
      const threadId =
        typeof args.threadId === "string" && args.threadId.trim() ? args.threadId.trim() : undefined;
      const q = typeof args.q === "string" && args.q.trim() ? args.q.trim() : undefined;
      const boards = this.ctx.repos.brainstorm.listSummaries({
        ...(projectId !== undefined ? { projectId } : {}),
        ...(threadId !== undefined ? { threadId } : {}),
        ...(q !== undefined ? { q } : {}),
      });
      return { boards };
    }
    if (name === "brainstorm_create") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (!title) throw new Error('brainstorm_create requires a non-empty "title"');
      const projectId =
        args.projectId === null
          ? null
          : typeof args.projectId === "string" && args.projectId.trim()
            ? args.projectId.trim()
            : (this.ctx.projectId ?? null);
      const threadId =
        args.threadId === null
          ? null
          : typeof args.threadId === "string" && args.threadId.trim()
            ? args.threadId.trim()
            : (this.ctx.threadId ?? null);
      const rawTemplate =
        typeof args.templateId === "string" && args.templateId.trim() ? args.templateId.trim() : "blank";
      const parsedTemplate = BrainstormTemplateIdSchema.safeParse(rawTemplate);
      if (!parsedTemplate.success) {
        throw new Error(`templateId must be one of ${BRAINSTORM_TEMPLATE_IDS.join(", ")}`);
      }
      const template = buildBrainstormTemplate(parsedTemplate.data);
      const graph = compileExcalidrawToGraph(template.sceneJson);
      const created = this.ctx.repos.brainstorm.create({
        title,
        projectId,
        threadId,
        sceneJson: template.sceneJson,
        semanticJson: JSON.stringify(graph),
        asciiCache: renderGraphAsAscii(graph),
      });
      this.broadcastBrainstorm(created);
      return {
        id: created.id,
        title: created.title,
        projectId: created.projectId,
        threadId: created.threadId,
        version: created.version,
        updatedAt: created.updatedAt,
      };
    }
    if (name === "brainstorm_read") {
      const rawFormat = typeof args.format === "string" && args.format.trim() ? args.format.trim() : "ascii";
      const parsedFormat = BrainstormCompileFormatSchema.safeParse(rawFormat);
      if (!parsedFormat.success) {
        throw new Error('format must be one of "ascii", "mermaid", "semantic"');
      }
      const board = this.resolveBrainstormBoard(args);
      const graph = this.parseBrainstormGraph(board);
      const format = parsedFormat.data;
      const content =
        format === "semantic"
          ? JSON.stringify(graph)
          : format === "mermaid"
            ? renderGraphAsMermaid(graph)
            : board.asciiCache || renderGraphAsAscii(graph);
      return {
        boardId: board.id,
        title: board.title,
        projectId: board.projectId,
        threadId: board.threadId,
        version: board.version,
        updatedAt: board.updatedAt,
        format,
        content,
        approxTokens: estimateTokens(content),
        estimated: true,
        decisions: this.ctx.repos.brainstorm.listDecisions(board.id),
        tasks: this.ctx.repos.brainstorm.listTasks(board.id),
      };
    }
    if (name === "brainstorm_upsert_nodes") {
      const board = this.resolveBrainstormBoard(args);
      const rawNodes = Array.isArray(args.nodes) ? args.nodes : [];
      const rawEdges = Array.isArray(args.edges) ? args.edges : [];
      if (rawNodes.length === 0 && rawEdges.length === 0) {
        throw new Error('brainstorm_upsert_nodes requires non-empty "nodes" or "edges"');
      }
      const parsed = BrainstormGraphPatchSchema.safeParse({ nodes: rawNodes, edges: rawEdges });
      if (!parsed.success) {
        throw new Error(
          parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
            .join("; "),
        );
      }
      const patched = applyAgentGraphPatch(board.sceneJson, parsed.data);
      const result = this.ctx.repos.brainstorm.update(board.id, {
        sceneJson: patched.sceneJson,
        semanticJson: JSON.stringify(patched.graph),
        asciiCache: renderGraphAsAscii(patched.graph),
      });
      if (!result.ok) {
        throw new Error(
          result.reason === "not_found"
            ? `Brainstorm board not found: ${board.id}`
            : "Brainstorm board update conflict",
        );
      }
      const saved = result.board;
      this.broadcastBrainstorm(saved);
      return {
        boardId: saved.id,
        version: saved.version,
        updatedAt: saved.updatedAt,
        graph: patched.graph,
        ascii: saved.asciiCache,
        approxTokens: estimateTokens(saved.asciiCache),
        estimated: true,
      };
    }
    if (name === "brainstorm_log_decision") {
      const board = this.resolveBrainstormBoard(args);
      const parsed = BrainstormDecisionInputSchema.safeParse({
        title: args.title,
        ...(args.status !== undefined ? { status: args.status } : {}),
        ...(args.rationale !== undefined ? { rationale: args.rationale } : {}),
        ...(args.nodeId !== undefined ? { nodeId: args.nodeId } : {}),
      });
      if (!parsed.success) {
        throw new Error(
          parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
            .join("; "),
        );
      }
      const decision = this.ctx.repos.brainstorm.createDecision(board.id, {
        title: parsed.data.title,
        ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
        ...(parsed.data.rationale !== undefined ? { rationale: parsed.data.rationale } : {}),
        ...(parsed.data.nodeId !== undefined ? { nodeId: parsed.data.nodeId } : {}),
      });
      const fresh = this.ctx.repos.brainstorm.get(board.id) ?? board;
      this.broadcastBrainstorm(fresh);
      return {
        boardId: fresh.id,
        version: fresh.version,
        updatedAt: fresh.updatedAt,
        decision,
      };
    }
    if (name === "brainstorm_propose_tasks") {
      const board = this.resolveBrainstormBoard(args);
      if (!Array.isArray(args.tasks) || args.tasks.length === 0) {
        throw new Error('brainstorm_propose_tasks requires a non-empty "tasks" array');
      }
      if (args.tasks.length > 100) {
        throw new Error("brainstorm_propose_tasks accepts at most 100 tasks");
      }
      const proposals = args.tasks.map((raw, index) => {
        const parsed = BrainstormTaskProposalSchema.safeParse(raw);
        if (!parsed.success) {
          throw new Error(
            `tasks[${index}]: ${parsed.error.issues
              .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
              .join("; ")}`,
          );
        }
        return parsed.data;
      });
      const tasks = proposals.map((proposal) =>
        this.ctx.repos.brainstorm.createTask(board.id, {
          title: proposal.title,
          ...(proposal.description !== undefined ? { description: proposal.description } : {}),
          ...(proposal.dependsOn !== undefined ? { dependsOn: proposal.dependsOn } : {}),
          ...(proposal.taskKind !== undefined ? { taskKind: proposal.taskKind } : {}),
          estTokensP50: proposal.estTokensP50 ?? null,
          estTokensP90: proposal.estTokensP90 ?? null,
          status: "draft",
        }),
      );
      const fresh = this.ctx.repos.brainstorm.get(board.id) ?? board;
      this.broadcastBrainstorm(fresh);
      return {
        boardId: fresh.id,
        version: fresh.version,
        updatedAt: fresh.updatedAt,
        tasks,
      };
    }
    throw new Error(`unknown tool: ${name}`);
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    // Ops tools (observability/deploy) live behind the optional shared handler
    // so HTTP routes and MCP dispatch can never drift apart.
    if ((OPS_TOOL_NAMES as readonly string[]).includes(name)) {
      if (!this.ctx.opsHandler) {
        throw new Error(`ops tool "${name}" is not wired into this server context (no ops handler)`);
      }
      return this.ctx.opsHandler.call(name, args);
    }
    switch (name) {
      case "brainstorm_list":
      case "brainstorm_create":
      case "brainstorm_read":
      case "brainstorm_upsert_nodes":
      case "brainstorm_log_decision":
      case "brainstorm_propose_tasks":
        return this.callBrainstormTool(name, args);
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
        const res = await runSpawnCapture("pnpm", pnpmArgs, { cwd, timeoutMs });
        const missingPnpm = spawnMissingCli("pnpm", res);
        const combined = `${res.stdout}\n${res.stderr}`;
        const errors = parseCheckErrors(combined);
        const passed = !res.timedOut && res.code === 0;
        const tail = combined.trim().slice(-Math.min(1200, MAX_OUTPUT_CHARS));
        const summaryTail = passed ? tail.split(/\r?\n/).slice(-8).join("\n") : tail;
        if (this.ctx.testRunService) {
          const projectId =
            typeof args.projectId === "string" && args.projectId.trim()
              ? args.projectId.trim()
              : (this.ctx.projectId ?? null);
          const threadId =
            typeof args.threadId === "string" && args.threadId.trim()
              ? args.threadId.trim()
              : (this.ctx.threadId ?? null);
          const run: TestRunCreateInput = {
            projectId,
            threadId,
            kind: "checks",
            status: missingPnpm ? "skipped" : passed ? "passed" : "failed",
            summary: {
              check,
              ...(filter ? { filter } : {}),
              exitCode: res.code,
              timedOut: res.timedOut,
              errorCount: errors.length,
              errors,
              summaryTail,
              ...(missingPnpm ? { skipped: true, reason: "pnpm_not_installed" } : {}),
            },
            durationMs: res.durationMs,
          };
          this.ctx.testRunService.record(run);
        }
        return {
          ok: passed,
          check,
          exitCode: res.code,
          timedOut: res.timedOut,
          durationMs: res.durationMs,
          errorCount: errors.length,
          errors,
          summaryTail,
          ...(missingPnpm ? { skipped: true, reason: "pnpm_not_installed" } : {}),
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
          : undefined;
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
        const headerSecretRefs: Record<string, string> = {};
        if (isObject(args.headerSecretRefs)) {
          for (const [k, v] of Object.entries(args.headerSecretRefs)) {
            if (typeof v === "string") headerSecretRefs[k] = v;
          }
        }
        const pick = Array.isArray(args.pick)
          ? args.pick.filter((p): p is string => typeof p === "string")
          : undefined;
        const maxOutputChars = typeof args.maxBodyChars === "number" && Number.isFinite(args.maxBodyChars)
          ? Math.min(MAX_HTTP_OUTPUT_CHARS, Math.max(200, Math.floor(args.maxBodyChars)))
          : undefined;
        return executeSafeHttpRequest({
          url: rawUrl,
          method,
          timeoutMs,
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          ...(Object.keys(headerSecretRefs).length > 0 ? { headerSecretRefs } : {}),
          ...(typeof args.body === "string" ? { body: args.body } : {}),
          ...(this.ctx.secretStore ? { secretStore: this.ctx.secretStore } : {}),
          ...(allowedOrigins !== undefined ? { allowedOrigins } : {}),
          ...(pick !== undefined && pick.length > 0 ? { pick } : {}),
          ...(maxOutputChars !== undefined ? { maxOutputChars } : {}),
        });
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
          const r = await runSpawnCapture("gh", ["pr", "view", "--json", "number,title,state,url,headRefName,baseRefName,mergeable"], { cwd, timeoutMs: 20_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "checks") {
          const r = await runSpawnCapture("gh", ["pr", "checks"], { cwd, timeoutMs: 20_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "comments") {
          const r = await runSpawnCapture("gh", ["pr", "view", "--comments"], { cwd, timeoutMs: 20_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "create_draft") {
          const title = typeof args.title === "string" ? args.title.trim() : "";
          if (!title) throw new Error('create_draft requires "title"');
          const ghArgs = ["pr", "create", "--draft", "--title", title];
          if (typeof args.body === "string") ghArgs.push("--body", args.body);
          if (typeof args.base === "string" && args.base.trim()) ghArgs.push("--base", args.base.trim());
          const r = await runSpawnCapture("gh", ghArgs, { cwd, timeoutMs: 30_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        if (action === "ci_logs") {
          const ghArgs = ["run", "view"];
          if (runId) ghArgs.push(runId);
          if (job) ghArgs.push("--job", job);
          ghArgs.push("--log-failed");
          const r = await runSpawnCapture("gh", ghArgs, { cwd, timeoutMs: 30_000 });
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
          const r = await runSpawnCapture("gh", ghArgs, { cwd, timeoutMs: 30_000 });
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
          const r = await runSpawnCapture("gh", ghArgs, { cwd, timeoutMs: 30_000 });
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
          const r = await runSpawnCapture("gh", ghArgs, { cwd, timeoutMs: 30_000 });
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
          const r = await runSpawnCapture("gh", ["issue", "comment", issue, "--body", body], { cwd, timeoutMs: 20_000 });
          return { ok: r.code === 0, stdout: r.stdout.slice(0, MAX_OUTPUT_CHARS), stderr: r.stderr.slice(0, 1000) };
        }
        throw new Error(`Unsupported git_pr action: ${action}`);
      }
      case "deploy_smoke": {
        const smokeStartedAt = Date.now();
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
        if (this.ctx.testRunService) {
          const projectId =
            typeof args.projectId === "string" && args.projectId.trim()
              ? args.projectId.trim()
              : (this.ctx.projectId ?? null);
          const threadId =
            typeof args.threadId === "string" && args.threadId.trim()
              ? args.threadId.trim()
              : (this.ctx.threadId ?? null);
          this.ctx.testRunService.record({
            projectId,
            threadId,
            kind: "deploy_smoke",
            status: result.ok === true ? "passed" : "failed",
            summary: { ...result },
            durationMs: Math.max(0, Date.now() - smokeStartedAt),
          });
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
        const r = await runSpawnCapture("docker", dockerArgs, { cwd, timeoutMs: 20_000 });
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
        const r = await runSpawnCapture("docker", dockerArgs, { cwd, timeoutMs: 20_000 });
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
      case "html_preview": {
        if (!this.ctx.artifactStore) {
          throw new Error("Artifact store is not available");
        }
        let html: string;
        if (typeof args.html === "string" && args.html.trim()) {
          html = args.html;
        } else if (typeof args.filePath === "string" && args.filePath.trim()) {
          const filePath = resolve(this.ctx.defaultCwd ?? process.cwd(), args.filePath.trim());
          html = await readHtmlFileBounded(filePath);
        } else {
          throw new Error('html_preview requires "html" or "filePath"');
        }
        const threadId =
          typeof args.threadId === "string" && args.threadId.trim()
            ? args.threadId.trim()
            : this.ctx.threadId;
        const meta = await this.ctx.artifactStore.createFromHtml({
          html,
          ...(typeof args.title === "string" ? { title: args.title } : {}),
          ...(typeof args.heightPx === "number" && Number.isFinite(args.heightPx)
            ? { heightPx: args.heightPx }
            : {}),
          ...(threadId ? { threadId } : {}),
        });
        return {
          ok: true,
          artifactId: meta.id,
          artifact: meta,
          previewUrl: `/api/artifacts/${meta.id}`,
          imageUrl: `/api/artifacts/${meta.id}/image`,
        };
      }
      case "html_render": {
        if (!this.ctx.artifactStore) {
          throw new Error("Artifact store is not available");
        }
        const artifactId =
          typeof args.artifactId === "string" && args.artifactId.trim()
            ? args.artifactId.trim()
            : undefined;
        let html: string | undefined;
        if (typeof args.html === "string" && args.html.trim()) {
          html = args.html;
        } else if (typeof args.filePath === "string" && args.filePath.trim()) {
          html = await readHtmlFileBounded(
            resolve(this.ctx.defaultCwd ?? process.cwd(), args.filePath.trim()),
          );
        }
        const summary = await this.ctx.artifactStore.render({
          ...(artifactId !== undefined ? { artifactId } : {}),
          ...(html !== undefined ? { html } : {}),
          ...(typeof args.width === "number" && Number.isFinite(args.width) ? { width: args.width } : {}),
          ...(typeof args.height === "number" && Number.isFinite(args.height) ? { height: args.height } : {}),
          ...(typeof args.fullPage === "boolean" ? { fullPage: args.fullPage } : {}),
          ...(typeof args.allowExternal === "boolean" ? { allowExternal: args.allowExternal } : {}),
        });
        return { ok: true, ...summary, imageUrl: `/api/artifacts/${summary.artifactId}/image` };
      }
      case "watch_pull_request": {
        if (!this.ctx.prWatcher) {
          throw new Error("PR watcher is not available");
        }
        const raw: Record<string, unknown> = {
          repository: args.repository,
          prNumber: args.prNumber,
          threadId:
            typeof args.threadId === "string" && args.threadId.trim()
              ? args.threadId.trim()
              : this.ctx.threadId,
        };
        if (args.projectId !== undefined) raw.projectId = args.projectId;
        else if (this.ctx.projectId) raw.projectId = this.ctx.projectId;
        if (args.untilState !== undefined) raw.untilState = args.untilState;
        if (args.pollIntervalMs !== undefined) raw.pollIntervalMs = args.pollIntervalMs;
        const parsed = CreatePrWatchInputSchema.safeParse(raw);
        if (!parsed.success) {
          throw new Error(
            parsed.error.issues
              .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
              .join("; "),
          );
        }
        const watch = this.ctx.prWatcher.addWatch(this.ctx.actorId ?? "devtools-mcp", parsed.data);
        return { ok: true, watch };
      }
      case "unwatch_pull_request": {
        if (!this.ctx.prWatcher) {
          throw new Error("PR watcher is not available");
        }
        let id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : "";
        if (!id) {
          const threadId =
            typeof args.threadId === "string" && args.threadId.trim()
              ? args.threadId.trim()
              : this.ctx.threadId;
          const repository = typeof args.repository === "string" ? args.repository.trim() : "";
          const prNumber =
            typeof args.prNumber === "number" && Number.isFinite(args.prNumber)
              ? Math.floor(args.prNumber)
              : NaN;
          if (!threadId || !repository || !Number.isFinite(prNumber)) {
            throw new Error('unwatch_pull_request requires "id" or threadId + repository + prNumber');
          }
          const existing = this.ctx.repos.prWatches.findByThreadPr(threadId, repository, prNumber);
          if (!existing) return { ok: true, removed: false, id: null };
          id = existing.id;
        }
        const removed = this.ctx.prWatcher.removeWatch(id);
        return { ok: true, removed, id };
      }
      case "list_watched_pull_requests": {
        if (!this.ctx.prWatcher) {
          throw new Error("PR watcher is not available");
        }
        const filter: {
          threadId?: string;
          status?: "watching" | "completed" | "paused";
          limit?: number;
        } = {};
        const threadId =
          typeof args.threadId === "string" && args.threadId.trim()
            ? args.threadId.trim()
            : this.ctx.threadId;
        if (threadId) filter.threadId = threadId;
        if (args.status === "watching" || args.status === "completed" || args.status === "paused") {
          filter.status = args.status;
        }
        if (typeof args.limit === "number" && Number.isFinite(args.limit)) {
          filter.limit = Math.min(200, Math.max(1, Math.floor(args.limit)));
        }
        const watches = this.ctx.prWatcher.list(filter);
        return { ok: true, watches, count: watches.length };
      }
      case "plugin_scaffold": {
        if (!this.ctx.pluginScaffoldRoot) {
          throw new Error("Plugin scaffold root is not configured");
        }
        const input: {
          id: string;
          name: string;
          description?: string;
          trustLevel?: "declarative" | "code";
        } = {
          id: typeof args.id === "string" ? args.id : "",
          name: typeof args.name === "string" ? args.name : "",
        };
        if (typeof args.description === "string") input.description = args.description;
        if (args.trustLevel === "declarative" || args.trustLevel === "code") {
          input.trustLevel = args.trustLevel;
        }
        const result = await scaffoldPluginDirectory(this.ctx.pluginScaffoldRoot, input);
        return { ok: true, ...result };
      }
      case "processes_list": {
        if (!this.ctx.processMonitor) {
          throw new Error("Process monitor is not available");
        }
        const listed = this.ctx.processMonitor.list();
        return { ok: true, ...listed };
      }
      case "process_read": {
        if (!this.ctx.processMonitor) {
          throw new Error("Process monitor is not available");
        }
        const id = typeof args.id === "string" ? args.id.trim() : "";
        if (!id) throw new Error('process_read requires "id"');
        const output = this.ctx.processMonitor.readOutput(id, args.lines);
        if (!output) throw new Error("Process not found");
        return { ok: true, ...output };
      }
      case "docker_compose_status": {
        const infra = this.infra();
        return infra.dockerComposeStatus({
          cwd: this.resolveCwd(args),
          ...(typeof args.file === "string" && args.file.trim() ? { file: args.file } : {}),
          ...(typeof args.all === "boolean" ? { all: args.all } : {}),
          ...(typeof args.timeoutMs === "number" ? { timeoutMs: args.timeoutMs } : {}),
        });
      }
      case "docker_compose_action": {
        const infra = this.infra();
        const action = typeof args.action === "string" ? args.action : "";
        const cwd = this.resolveCwd(args);
        const services = Array.isArray(args.services)
          ? args.services.filter((s): s is string => typeof s === "string")
          : undefined;
        try {
          const result = await infra.dockerComposeAction({
            action,
            confirm: args.confirm === true,
            cwd,
            ...(typeof args.file === "string" && args.file.trim() ? { file: args.file } : {}),
            ...(typeof args.projectName === "string" && args.projectName.trim()
              ? { projectName: args.projectName }
              : {}),
            ...(services !== undefined ? { services } : {}),
            ...(typeof args.timeoutMs === "number" ? { timeoutMs: args.timeoutMs } : {}),
          });
          auditLog(
            this.ctx.repos,
            "devtools-mcp",
            "docker.compose.action",
            { type: "docker_compose", id: typeof args.projectName === "string" ? args.projectName : cwd },
            result.ok ? "ok" : "error",
            { action, exitCode: result.exitCode, timedOut: result.timedOut },
          );
          return result;
        } catch (err) {
          auditLog(
            this.ctx.repos,
            "devtools-mcp",
            "docker.compose.action",
            { type: "docker_compose", id: typeof args.projectName === "string" ? args.projectName : cwd },
            "denied",
            { action, error: err instanceof Error ? err.message.slice(0, 200) : "invalid" },
          );
          throw err;
        }
      }
      case "k8s_pods": {
        const infra = this.infra();
        return infra.k8sPods({
          cwd: this.resolveCwd(args),
          ...(typeof args.namespace === "string" && args.namespace.trim()
            ? { namespace: args.namespace.trim() }
            : {}),
          ...(typeof args.allNamespaces === "boolean" ? { allNamespaces: args.allNamespaces } : {}),
          ...(typeof args.timeoutMs === "number" ? { timeoutMs: args.timeoutMs } : {}),
        });
      }
      case "k8s_logs": {
        const infra = this.infra();
        const pod = typeof args.pod === "string" ? args.pod.trim() : "";
        return infra.k8sLogs({
          pod,
          cwd: this.resolveCwd(args),
          ...(typeof args.namespace === "string" && args.namespace.trim()
            ? { namespace: args.namespace.trim() }
            : {}),
          ...(typeof args.container === "string" && args.container.trim()
            ? { container: args.container.trim() }
            : {}),
          ...(typeof args.tail === "number" && Number.isFinite(args.tail) ? { tail: args.tail } : {}),
          ...(typeof args.previous === "boolean" ? { previous: args.previous } : {}),
          ...(typeof args.timestamps === "boolean" ? { timestamps: args.timestamps } : {}),
          ...(typeof args.timeoutMs === "number" ? { timeoutMs: args.timeoutMs } : {}),
        });
      }
      case "k8s_events": {
        const infra = this.infra();
        return infra.k8sEvents({
          cwd: this.resolveCwd(args),
          ...(typeof args.namespace === "string" && args.namespace.trim()
            ? { namespace: args.namespace.trim() }
            : {}),
          ...(typeof args.timeoutMs === "number" ? { timeoutMs: args.timeoutMs } : {}),
        });
      }
      case "k8s_rollout_status": {
        const infra = this.infra();
        const kind =
          typeof args.kind === "string" && args.kind.trim() ? args.kind.trim() : "deployment";
        const name = typeof args.name === "string" ? args.name.trim() : "";
        return infra.k8sRolloutStatus({
          kind,
          name,
          cwd: this.resolveCwd(args),
          ...(typeof args.namespace === "string" && args.namespace.trim()
            ? { namespace: args.namespace.trim() }
            : {}),
          ...(typeof args.timeoutMs === "number" ? { timeoutMs: args.timeoutMs } : {}),
        });
      }
      case "time_now": {
        const settings = getEffectiveTimeSettings(this.ctx.repos.timeSettings);
        const snapshot = buildTimeNowSnapshot(settings);
        return { ok: true, snapshot, timezone: snapshot.timezone };
      }
      case "calendar_list": {
        const fromMs = typeof args.from === "number" && Number.isFinite(args.from)
          ? Math.floor(args.from)
          : null;
        const toMs = typeof args.to === "number" && Number.isFinite(args.to)
          ? Math.floor(args.to)
          : null;
        if (fromMs !== null && toMs !== null && toMs < fromMs) {
          throw new Error("to must be greater than or equal to from");
        }
        const projectId = typeof args.projectId === "string" && args.projectId.trim()
          ? args.projectId.trim()
          : undefined;
        const threadId = typeof args.threadId === "string" && args.threadId.trim()
          ? args.threadId.trim()
          : undefined;
        const includeSchedules = args.includeSchedules !== false;
        const events = this.ctx.repos.calendarEvents.list({
          ...(fromMs !== null ? { from: fromMs } : {}),
          ...(toMs !== null ? { to: toMs } : {}),
          ...(projectId !== undefined ? { projectId } : {}),
          ...(threadId !== undefined ? { threadId } : {}),
        });
        const schedules = this.ctx.scheduler
          ? this.ctx.scheduler
              .list()
              .filter((t) => t.enabled)
              .filter((t) => {
                const at = t.nextRunAt ?? t.runAt ?? null;
                if (at === null) return false;
                if (fromMs !== null && at < fromMs) return false;
                if (toMs !== null && at > toMs) return false;
                return true;
              })
          : [];
        const items = buildCalendarFeed({
          events,
          schedules: includeSchedules ? schedules : [],
          fromMs: fromMs ?? -8_640_000_000_000_000,
          toMs: toMs ?? 8_640_000_000_000_000,
        });
        return { ok: true, events, items, schedules, count: items.length };
      }
      case "calendar_create_event":
      case "calendar_update_event":
      case "calendar_delete_event": {
        // Honest permission guard (time-date-calendar blueprint §2): agents may
        // only mutate the calendar when the user enabled agentCanModifyCalendar.
        const timeSettings = this.ctx.repos.timeSettings.get();
        if (!timeSettings.agentCanModifyCalendar) {
          throw new Error(
            "Calendar modifications are disabled: the user has not granted agents the agentCanModifyCalendar permission (Settings → Time & Date)",
          );
        }
        if (name === "calendar_create_event") {
          const parsed = CreateCalendarEventSchema.safeParse(args);
          if (!parsed.success) {
            throw new Error(
              parsed.error.issues
                .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
                .join("; "),
            );
          }
          const input = parsed.data;
          if (input.timezone !== undefined && !isValidTimeZone(input.timezone)) {
            throw new Error(`invalid IANA timezone: ${input.timezone}`);
          }
          let scheduledTaskId: string | null = null;
          if (input.schedulePrompt !== undefined) {
            if (!this.ctx.scheduler) throw new Error("Scheduler is not available");
            const task = this.ctx.scheduler.create({
              name: `Calendar: ${input.title}`.slice(0, 200),
              prompt: input.schedulePrompt,
              runAt: input.startAt,
              ...(input.projectId !== undefined && input.projectId !== null
                ? { projectId: input.projectId }
                : {}),
              ...(input.threadId !== undefined && input.threadId !== null
                ? { threadId: input.threadId }
                : {}),
              enabled: true,
            });
            scheduledTaskId = task.id;
          }
          const created = this.ctx.repos.calendarEvents.create({
            actorId: this.ctx.actorId ?? "devtools-mcp",
            projectId: input.projectId ?? null,
            threadId: input.threadId ?? null,
            title: input.title,
            description: input.description ?? "",
            startAt: input.startAt,
            endAt: input.endAt,
            allDay: input.allDay === true,
            timezone: input.timezone ?? detectTimeZone(),
            colorToken: input.colorToken ?? "primary",
            reminderMinutes: input.reminderMinutes ?? null,
            scheduledTaskId,
          });
          auditLog(
            this.ctx.repos,
            this.ctx.actorId ?? "devtools-mcp",
            "calendar.event.create",
            { type: "calendar_event", id: created.id },
            "ok",
            { title: created.title, scheduledTaskId, scheduled: input.schedulePrompt !== undefined },
          );
          return { ok: true, event: created, scheduledTaskId };
        }
        if (name === "calendar_update_event") {
          const id = typeof args.id === "string" ? args.id.trim() : "";
          if (!id) throw new Error('calendar_update_event requires "id"');
          const existing = this.ctx.repos.calendarEvents.get(id);
          if (!existing) throw new Error(`Calendar event not found: ${id}`);
          const parsed = PatchCalendarEventSchema.safeParse(args);
          if (!parsed.success) {
            throw new Error(
              parsed.error.issues
                .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
                .join("; "),
            );
          }
          const patch = parsed.data;
          const startAt = patch.startAt ?? existing.startAt;
          const endAt = patch.endAt ?? existing.endAt;
          if (endAt < startAt) throw new Error("endAt must be greater than or equal to startAt");
          if (patch.timezone !== undefined && !isValidTimeZone(patch.timezone)) {
            throw new Error(`invalid IANA timezone: ${patch.timezone}`);
          }
          const updated = this.ctx.repos.calendarEvents.patch(id, patch);
          if (!updated) throw new Error(`Calendar event not found: ${id}`);
          auditLog(
            this.ctx.repos,
            this.ctx.actorId ?? "devtools-mcp",
            "calendar.event.update",
            { type: "calendar_event", id },
            "ok",
            { fields: Object.keys(patch) },
          );
          return { ok: true, event: updated };
        }
        // calendar_delete_event
        const delId = typeof args.id === "string" ? args.id.trim() : "";
        if (!delId) throw new Error('calendar_delete_event requires "id"');
        const existing = this.ctx.repos.calendarEvents.get(delId);
        if (!existing) throw new Error(`Calendar event not found: ${delId}`);
        let scheduleCancelled = false;
        if (args.cancelSchedule === true && existing.scheduledTaskId && this.ctx.scheduler) {
          scheduleCancelled = this.ctx.scheduler.remove(existing.scheduledTaskId);
        }
        const deleted = this.ctx.repos.calendarEvents.delete(delId);
        if (!deleted) throw new Error(`Calendar event not found: ${delId}`);
        auditLog(
          this.ctx.repos,
          this.ctx.actorId ?? "devtools-mcp",
          "calendar.event.delete",
          { type: "calendar_event", id: delId },
          "ok",
          { scheduledTaskId: existing.scheduledTaskId, scheduleCancelled },
        );
        return { ok: true, deleted: delId, scheduleCancelled };
      }
      case "perf_smoke": {
        const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
        if (!rawUrl) throw new Error('perf_smoke requires "url"');
        const allowedOrigins = Array.isArray(args.allowedOrigins)
          ? args.allowedOrigins.filter((o): o is string => typeof o === "string")
          : undefined;
        const result = await runPerfSmoke({
          url: rawUrl,
          ...(typeof args.requests === "number" ? { requests: args.requests } : {}),
          ...(typeof args.concurrency === "number" ? { concurrency: args.concurrency } : {}),
          ...(typeof args.timeoutMs === "number" ? { timeoutMs: args.timeoutMs } : {}),
          ...(args.method === "HEAD" ? { method: "HEAD" as const } : {}),
          ...(allowedOrigins !== undefined ? { allowedOrigins } : {}),
        });
        const okRun = result.completed > 0 && result.failed === 0;
        if (this.ctx.testRunService) {
          const projectId =
            typeof args.projectId === "string" && args.projectId.trim()
              ? args.projectId.trim()
              : (this.ctx.projectId ?? null);
          const threadId =
            typeof args.threadId === "string" && args.threadId.trim()
              ? args.threadId.trim()
              : (this.ctx.threadId ?? null);
          this.ctx.testRunService.record({
            projectId,
            threadId,
            kind: "perf",
            status: okRun ? "passed" : "failed",
            summary: { benchmark: "perf_smoke", ...result },
            durationMs: result.durationMs,
          });
        }
        return { ok: okRun, ...result };
      }
      case "bundle_size_check": {
        const rawDir = typeof args.dir === "string" ? args.dir.trim() : "";
        if (!rawDir) throw new Error('bundle_size_check requires "dir"');
        const dir = resolve(this.ctx.defaultCwd ?? process.cwd(), rawDir);
        const result = measureBundleSizes(dir, {
          ...(typeof args.baselinePath === "string" && args.baselinePath.trim()
            ? { baselinePath: args.baselinePath.trim() }
            : {}),
        });
        if (this.ctx.testRunService) {
          const projectId =
            typeof args.projectId === "string" && args.projectId.trim()
              ? args.projectId.trim()
              : (this.ctx.projectId ?? null);
          const threadId =
            typeof args.threadId === "string" && args.threadId.trim()
              ? args.threadId.trim()
              : (this.ctx.threadId ?? null);
          this.ctx.testRunService.record({
            projectId,
            threadId,
            kind: "perf",
            status: "passed",
            summary: { benchmark: "bundle_size_check", ...result },
            durationMs: 0,
          });
        }
        return { ok: true, ...result };
      }
      case "health_monitors_list": {
        const projectId = typeof args.projectId === "string" && args.projectId.trim()
          ? args.projectId.trim()
          : undefined;
        const monitors = this.ctx.repos.healthMonitors.list({
          ...(projectId !== undefined ? { projectId } : {}),
        });
        return { ok: true, monitors, count: monitors.length };
      }
      case "health_check_now": {
        if (!this.ctx.healthMonitor) {
          throw new Error("Health monitor service is not available");
        }
        const id = typeof args.id === "string" ? args.id.trim() : "";
        if (!id) throw new Error('health_check_now requires "id"');
        const monitor = await this.ctx.healthMonitor.checkNow(id);
        return { ok: true, monitor };
      }
      case "graph_overview":
      case "graph_context": {
        const requestedProjectId = typeof args.projectId === "string" && args.projectId.trim()
          ? args.projectId.trim()
          : this.ctx.projectId ?? null;
        if (!requestedProjectId) {
          throw new Error(`${name} requires "projectId" (no active project on this session)`);
        }
        const project = this.ctx.repos.projects.get(requestedProjectId);
        if (!project) throw new Error(`Project not found: ${requestedProjectId}`);
        const maxFiles = clampMaxFiles(typeof args.maxFiles === "number" ? args.maxFiles : undefined);
        const refresh = args.refresh === true;
        let graph = refresh ? undefined : readCachedGraph(project.id, maxFiles);
        if (!graph) {
          graph = buildProjectGraph({ projectId: project.id, rootPath: project.rootPath, maxFiles });
          storeGraph(graph, maxFiles);
        }
        if (name === "graph_overview") {
          const topHubs = [...graph.nodes]
            .sort((a, b) => b.degree - a.degree || a.path.localeCompare(b.path))
            .slice(0, 15)
            .map((n) => ({
              path: n.path,
              kind: n.kind,
              degree: n.degree,
              inDegree: n.inDegree,
              outDegree: n.outDegree,
              clusterId: n.clusterId,
              clusterLabel: n.clusterLabel,
            }));
          return {
            ok: true,
            projectId: project.id,
            stats: graph.stats,
            truncated: graph.truncated,
            clusters: graph.clusters,
            topHubs,
          };
        }
        const targetPath = typeof args.path === "string" ? args.path.trim().replace(/^\/+/, "") : "";
        if (!targetPath) throw new Error('graph_context requires "path"');
        const hops = typeof args.hops === "number" && Number.isFinite(args.hops) ? Math.floor(args.hops) : 1;
        const context = buildProjectGraphContext(graph, targetPath, hops);
        if (!context) throw new Error(`File not found in project graph: ${targetPath}`);
        return { ok: true, projectId: project.id, ...context };
      }
      case "symbol_search":
      case "symbol_read":
      case "symbol_refs":
      case "repo_map":
      case "index_status": {
        // Code Symbol Index tools (code-symbol-index blueprint §6) — same
        // project resolution pattern as graph_overview / graph_context.
        if (!this.ctx.codeIndexService) {
          throw new Error("Code index service is not available");
        }
        const requestedProjectId =
          typeof args.projectId === "string" && args.projectId.trim()
            ? args.projectId.trim()
            : (this.ctx.projectId ?? null);
        if (!requestedProjectId) {
          throw new Error(`${name} requires "projectId" (no active project on this session)`);
        }
        const project = this.ctx.repos.projects.get(requestedProjectId);
        if (!project) throw new Error(`Project not found: ${requestedProjectId}`);
        const codeIndex = this.ctx.codeIndexService;
        const zodError = (error: { issues: Array<{ path: PropertyKey[]; message: string }> }): Error =>
          new Error(error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "));
        if (name === "symbol_search") {
          const parsed = SymbolSearchInputSchema.safeParse(args);
          if (!parsed.success) throw zodError(parsed.error);
          return codeIndex.symbol_search(project.id, project.rootPath, parsed.data);
        }
        if (name === "symbol_read") {
          const parsed = SymbolReadInputSchema.safeParse(args);
          if (!parsed.success) throw zodError(parsed.error);
          return codeIndex.symbol_read(project.id, project.rootPath, parsed.data);
        }
        if (name === "symbol_refs") {
          const parsed = SymbolRefsInputSchema.safeParse(args);
          if (!parsed.success) throw zodError(parsed.error);
          return codeIndex.symbol_refs(project.id, project.rootPath, parsed.data);
        }
        if (name === "repo_map") {
          const parsed = RepoMapInputSchema.safeParse(args);
          if (!parsed.success) throw zodError(parsed.error);
          return codeIndex.repo_map(project.id, project.rootPath, parsed.data);
        }
        return codeIndex.index_status(project.id, project.rootPath);
      }
      case "apps_list": {
        return listSystemApps({
          ...(typeof args.query === "string" ? { query: args.query } : {}),
          ...(typeof args.limit === "number" && Number.isFinite(args.limit) ? { limit: args.limit } : {}),
        });
      }
      case "app_launch_detached": {
        const executable = typeof args.executable === "string" ? args.executable : "";
        const launchArgs = Array.isArray(args.args)
          ? args.args.filter((a): a is string => typeof a === "string")
          : undefined;
        const stripEnvKeys = Array.isArray(args.stripEnvKeys)
          ? args.stripEnvKeys.filter((k): k is string => typeof k === "string")
          : undefined;
        return launchAppDetached({
          executable,
          ...(launchArgs !== undefined ? { args: launchArgs } : {}),
          ...(typeof args.cwd === "string" ? { cwd: args.cwd } : {}),
          ...(typeof args.waitMs === "number" && Number.isFinite(args.waitMs) ? { waitMs: args.waitMs } : {}),
          ...(stripEnvKeys !== undefined ? { stripEnvKeys } : {}),
        });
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
  projectId?: string;
  defaultCwd?: string;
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
    ...(opts.projectId ? { projectId: opts.projectId } : {}),
    ...(opts.defaultCwd ? { defaultCwd: opts.defaultCwd } : {}),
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
  if (hasInternalMcpBridgeEnv(process.env)) {
    await serveStdioViaBridge({ server: "devtools", env: process.env });
    return;
  }
  const home = process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
  const dbPath = process.env.NOODLECUP_DB ?? join(home, "noodlecup.db");
  const projectId = process.env.NOODLECUP_PROJECT_ID?.trim() || undefined;
  const threadId = process.env.NOODLECUP_THREAD_ID?.trim() || undefined;
  const defaultCwd = process.env.NOODLECUP_CWD?.trim() || process.cwd();
  const db = openDb(dbPath);
  const repos = createRepositories(db);
  const secretStore = await createSecretStore({ homeDir: home });
  const serviceManager = new ServiceManager({ repos });
  const scheduler = new Scheduler({ repos });
  // Check-only service instance (scheduler never started in stdio mode).
  const healthMonitor = new HealthMonitorService({ repos });
  const codeIndexService = new CodeIndexService({ noodlecupHome: home });
  try {
    await serveDevtoolsMcpStdio({
      repos,
      defaultDbPath: dbPath,
      ...(projectId ? { projectId } : {}),
      ...(defaultCwd ? { defaultCwd } : {}),
      context: {
        secretStore,
        serviceManager,
        scheduler,
        healthMonitor,
        codeIndexService,
        ...(threadId ? { threadId } : {}),
      },
    });
  } finally {
    scheduler.close();
    try { await codeIndexService.closeAll(); } catch { /* noop */ }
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
