/**
 * Pure, React-free helpers + verified catalogs for the UI Guide
 * "Harness Environment" group (docs/ui-guide-harness-environment-blueprint.md).
 *
 * Honesty rules enforced here:
 * - Unknown tool counts stay `null` / "—" (never guessed).
 * - No secret values ever pass through this module — env vars are documented
 *   as name + purpose + injection point only.
 * - Built-in tool names are verified against `apps/server/src/runtime/`
 *   (`packages/browser/src/mcp-server.ts`, `devtools-mcp-server.ts`,
 *   `orchestration/mcp-server.ts`) — never invented.
 */

import type { HarnessInfo } from "../api.js";
import type { ProfileRecord } from "@noodlecup/domain";
import type { McpPresetRecord, McpServerRecordExtended } from "./connectionsTypes.js";

// ---------------------------------------------------------------------------
// Harness status math
// ---------------------------------------------------------------------------

export interface HarnessStatusCounts {
  ready: number;
  needs_auth: number;
  error: number;
  /** Everything else (`rate_limited` and any future status) — kept honest, not folded into the other buckets. */
  other: number;
  total: number;
}

/** Count profiles by honest status bucket, optionally scoped to one harness. */
export function summarizeProfileStatuses(
  profiles: readonly ProfileRecord[],
  harnessId?: string,
): HarnessStatusCounts {
  const counts: HarnessStatusCounts = { ready: 0, needs_auth: 0, error: 0, other: 0, total: 0 };
  for (const profile of profiles) {
    if (harnessId !== undefined && profile.harnessId !== harnessId) continue;
    counts.total += 1;
    if (profile.status === "ready") counts.ready += 1;
    else if (profile.status === "needs_auth") counts.needs_auth += 1;
    else if (profile.status === "error") counts.error += 1;
    else counts.other += 1;
  }
  return counts;
}

/** Compact "3 ready · 1 needs auth" style status summary; "No profiles" when empty. */
export function formatHarnessStatusSummary(counts: HarnessStatusCounts): string {
  if (counts.total === 0) return "No profiles";
  const parts: string[] = [];
  if (counts.ready > 0) parts.push(`${counts.ready} ready`);
  if (counts.needs_auth > 0) parts.push(`${counts.needs_auth} need${counts.needs_auth === 1 ? "s" : ""} auth`);
  if (counts.error > 0) parts.push(`${counts.error} error${counts.error === 1 ? "" : "s"}`);
  if (counts.other > 0) parts.push(`${counts.other} other`);
  return parts.join(" · ");
}

/** Harness capability labels — data-driven from the live `HarnessCapabilities` flags. */
export function summarizeHarnessCapabilities(harness: HarnessInfo): string[] {
  const out: string[] = [];
  if (harness.capabilities.fork) out.push("fork");
  if (harness.capabilities.contextUsage) out.push("context usage");
  if (harness.capabilities.manualCompaction) out.push("manual compaction");
  if (harness.capabilities.editMessage) out.push("edit message");
  return out;
}

// ---------------------------------------------------------------------------
// Runtime environment variables (names + purpose ONLY — never values)
// ---------------------------------------------------------------------------

export interface RuntimeEnvVarDoc {
  name: string;
  purpose: string;
  injectedBy: string;
  /** `true` marks an ephemeral secret that is env-only and never persisted. */
  isSecret: boolean;
}

export const RUNTIME_ENV_VARS: readonly RuntimeEnvVarDoc[] = [
  {
    name: "NOODLECUP_HOME",
    purpose: "Noodlecup data home directory (default ~/.noodlecup) — worktrees, MCP session configs, plugins.",
    injectedBy: "Built-in MCP servers (gateway `builtinEnv`)",
    isSecret: false,
  },
  {
    name: "NOODLECUP_DB",
    purpose: "Absolute path to the Noodlecup SQLite database used by runtime tooling.",
    injectedBy: "Built-in MCP servers (gateway `builtinEnv`)",
    isSecret: false,
  },
  {
    name: "NOODLECUP_PROJECT_ID",
    purpose: "Project id of the thread's active project (omitted for projectless threads).",
    injectedBy: "Built-in MCP servers, per thread",
    isSecret: false,
  },
  {
    name: "NOODLECUP_THREAD_ID",
    purpose: "Id of the thread the MCP server session was built for.",
    injectedBy: "Built-in MCP servers, per thread",
    isSecret: false,
  },
  {
    name: "NOODLECUP_CWD",
    purpose: "Default working directory anchors for devtools process/log/file tools.",
    injectedBy: "Devtools runtime (consumed, defaults to process cwd)",
    isSecret: false,
  },
  {
    name: "NOODLECUP_BROWSER_SESSION",
    purpose: "Per-profile browser session key so each profile gets an isolated Chrome profile.",
    injectedBy: "Browser MCP server child process",
    isSecret: false,
  },
  {
    name: "NOODLECUP_SERVER_URL",
    purpose: "Loopback base URL of the running Noodlecup server for the internal MCP bridge.",
    injectedBy: "Internal MCP bridge env (in-memory only)",
    isSecret: false,
  },
  {
    name: "NOODLECUP_INTERNAL_MCP_TOKEN",
    purpose:
      "Ephemeral per-boot bearer token for the loopback internal MCP bridge. Secret: held strictly in memory and injected via child env — never written to disk, SQLite, SecretStore, or logs.",
    injectedBy: "Internal MCP bridge env (in-memory only)",
    isSecret: true,
  },
  {
    name: "ELECTRON_RUN_AS_NODE",
    purpose: "Inside Electron, forces `process.execPath` (the GUI binary) to run stdio MCP shims as plain Node.",
    injectedBy: "Built-in MCP servers when running under Electron",
    isSecret: false,
  },
];

// ---------------------------------------------------------------------------
// Built-in tool catalog — every name verified from apps/server/src/runtime/
// ---------------------------------------------------------------------------

export type BuiltinMcpServerId = "browser" | "devtools" | "orchestration";

export interface BuiltinToolDoc {
  server: BuiltinMcpServerId;
  name: string;
  usage: string;
  exampleArgs: string;
}

export const BUILTIN_SERVER_LABELS: Readonly<Record<BuiltinMcpServerId, string>> = {
  browser: "Browser",
  devtools: "Devtools",
  orchestration: "Orchestration",
};

export const BUILTIN_TOOL_CATALOG: readonly BuiltinToolDoc[] = [
  // --- noodlecup-browser (27 tools, verified in packages/browser/src/mcp-server.ts) ---
  { server: "browser", name: "web_search", usage: "Web search with summarized results.", exampleArgs: `{"query": "vite 6 release notes"}` },
  { server: "browser", name: "web_fetch", usage: "Fetch a URL and return readable main text.", exampleArgs: `{"url": "https://example.com/docs"}` },
  { server: "browser", name: "browser_tabs_list", usage: "List open browser tabs with ids and titles.", exampleArgs: `{}` },
  { server: "browser", name: "browser_open", usage: "Open a URL in a managed browser tab.", exampleArgs: `{"url": "http://localhost:5173"}` },
  { server: "browser", name: "browser_navigate", usage: "Navigate the active tab to a URL.", exampleArgs: `{"url": "http://localhost:5173/settings"}` },
  { server: "browser", name: "browser_close", usage: "Close a managed browser tab.", exampleArgs: `{"tabId": "t1"}` },
  { server: "browser", name: "browser_snapshot", usage: "Accessibility snapshot with `@eN` element refs for acting.", exampleArgs: `{}` },
  { server: "browser", name: "browser_screenshot", usage: "Capture a PNG screenshot of the page.", exampleArgs: `{"fullPage": true}` },
  { server: "browser", name: "browser_read_markdown", usage: "Read the page as clean markdown.", exampleArgs: `{}` },
  { server: "browser", name: "browser_extract_table", usage: "Extract a table from the page as rows.", exampleArgs: `{"selector": "table.prices"}` },
  { server: "browser", name: "browser_click", usage: "Click an element by `@eN` snapshot ref.", exampleArgs: `{"element": "@e12"}` },
  { server: "browser", name: "browser_type", usage: "Type text into an editable element.", exampleArgs: `{"element": "@e4", "text": "hello"}` },
  { server: "browser", name: "browser_select", usage: "Choose options in a select control.", exampleArgs: `{"element": "@e7", "values": ["dark"]}` },
  { server: "browser", name: "browser_scroll", usage: "Scroll the page or a container.", exampleArgs: `{"deltaY": 600}` },
  { server: "browser", name: "browser_press_key", usage: "Press a key with optional modifiers.", exampleArgs: `{"key": "Enter"}` },
  { server: "browser", name: "browser_wait", usage: "Wait for text, a selector, or time to pass.", exampleArgs: `{"text": "Loaded"}` },
  { server: "browser", name: "browser_console_logs", usage: "Read recent browser console messages.", exampleArgs: `{}` },
  { server: "browser", name: "browser_network_errors", usage: "List failed network requests.", exampleArgs: `{}` },
  { server: "browser", name: "browser_computed_styles", usage: "Inspect computed styles of an element.", exampleArgs: `{"element": "@e9"}` },
  { server: "browser", name: "browser_eval_js", usage: "Run JavaScript in the page (per-project policy gate).", exampleArgs: `{"expression": "location.href"}` },
  { server: "browser", name: "browser_run_playwright", usage: "Run a Playwright snippet against the managed browser.", exampleArgs: `{"code": "await page.click('button')"}` },
  { server: "browser", name: "browser_preview_verify", usage: "Verify a rendered preview and report issues.", exampleArgs: `{"url": "http://localhost:5173"}` },
  { server: "browser", name: "browser_a11y_audit", usage: "Run a lightweight in-page accessibility and responsive audit.", exampleArgs: `{}` },
  { server: "browser", name: "browser_perf_metrics", usage: "Collect page performance metrics.", exampleArgs: `{}` },
  { server: "browser", name: "browser_webmcp_list", usage: "List WebMCP tools offered by the current page.", exampleArgs: `{}` },
  { server: "browser", name: "browser_webmcp_call", usage: "Call a WebMCP tool exposed by the page.", exampleArgs: `{"name": "pageTool", "args": {}}` },
  { server: "browser", name: "browser_request_takeover", usage: "Hand the browser session to/from the user.", exampleArgs: `{}` },

  // --- noodlecup-orchestration (10 tools, verified in apps/server/src/runtime/orchestration/mcp-server.ts) ---
  { server: "orchestration", name: "spawn_subagent", usage: "Spawn a live thread-native subagent (or a ticket workflow when `useTicket: true`).", exampleArgs: `{"task": "Write tests", "workspaceMode": "worktree"}` },
  { server: "orchestration", name: "subagent_status", usage: "Read one delegated subagent's status and latest result.", exampleArgs: `{"taskId": "t-123"}` },
  { server: "orchestration", name: "subagent_list", usage: "List this thread's subagents and their states.", exampleArgs: `{}` },
  { server: "orchestration", name: "subagent_cancel", usage: "Cancel a running or queued subagent.", exampleArgs: `{"taskId": "t-123"}` },
  { server: "orchestration", name: "delegate_task", usage: "Delegate one task to a child agent with its own checkout when `workspaceMode: \"worktree\"`.", exampleArgs: `{"task": "Refactor lib", "notifyParent": "auto"}` },
  { server: "orchestration", name: "worktree_handoff", usage: "Move the current thread into a fresh git worktree + branch.", exampleArgs: `{"branch": "feature/x"}` },
  { server: "orchestration", name: "lock_acquire", usage: "Acquire a file/section lock for cross-agent coordination.", exampleArgs: `{"projectId": "p1", "path": "apps/server/src/app.ts"}` },
  { server: "orchestration", name: "lock_read", usage: "Read current locks and their holders.", exampleArgs: `{"projectId": "p1"}` },
  { server: "orchestration", name: "lock_edit_temp", usage: "Propose an edit to a locked file via the 3-way handover engine.", exampleArgs: `{"projectId": "p1", "ticketId": "t1", "path": "a.ts", "content": "..."}` },
  { server: "orchestration", name: "lock_release", usage: "Release a lock by id or ticket.", exampleArgs: `{"id": "lock-1"}` },

  // --- noodlecup-devtools (56 tools, verified in apps/server/src/runtime/devtools-mcp-server.ts) ---
  { server: "devtools", name: "run_checks", usage: "Run lint / typecheck / build / test checks for a project.", exampleArgs: `{"projectId": "p1", "check": "typecheck"}` },
  { server: "devtools", name: "logs_tail", usage: "Tail recent server/service logs.", exampleArgs: `{"lines": 200}` },
  { server: "devtools", name: "service_status", usage: "Report managed service instances and health.", exampleArgs: `{}` },
  { server: "devtools", name: "service_control", usage: "Start/stop/restart a managed service.", exampleArgs: `{"service": "server", "action": "restart"}` },
  { server: "devtools", name: "processes_list", usage: "List tracked child processes.", exampleArgs: `{}` },
  { server: "devtools", name: "process_read", usage: "Read a tracked process's captured output.", exampleArgs: `{"processId": "proc-1"}` },
  { server: "devtools", name: "git_pr", usage: "PR actions: create_draft, pr_create, pr_merge (confirm: true), ci_logs, ci_rerun, link_issue.", exampleArgs: `{"repository": "org/repo", "number": 12, "action": "ci_logs"}` },
  { server: "devtools", name: "watch_pull_request", usage: "Watch a PR and wake the thread on state changes.", exampleArgs: `{"repository": "org/repo", "number": 12}` },
  { server: "devtools", name: "unwatch_pull_request", usage: "Stop watching a previously watched PR.", exampleArgs: `{"watchId": "w-1"}` },
  { server: "devtools", name: "list_watched_pull_requests", usage: "List PRs currently watched by this thread.", exampleArgs: `{}` },
  { server: "devtools", name: "docker_status", usage: "Report Docker engine/containers status.", exampleArgs: `{}` },
  { server: "devtools", name: "docker_logs", usage: "Fetch logs for a Docker container.", exampleArgs: `{"container": "web", "tail": 100}` },
  { server: "devtools", name: "docker_compose_status", usage: "Report docker compose services for a project.", exampleArgs: `{"projectId": "p1"}` },
  { server: "devtools", name: "docker_compose_action", usage: "Run a docker compose action (up/down/restart).", exampleArgs: `{"projectId": "p1", "action": "restart"}` },
  { server: "devtools", name: "k8s_pods", usage: "List Kubernetes pods for a context/namespace.", exampleArgs: `{"namespace": "default"}` },
  { server: "devtools", name: "k8s_logs", usage: "Fetch logs from a Kubernetes pod.", exampleArgs: `{"pod": "api-0", "tail": 100}` },
  { server: "devtools", name: "k8s_events", usage: "List recent Kubernetes events.", exampleArgs: `{"namespace": "default"}` },
  { server: "devtools", name: "k8s_rollout_status", usage: "Report rollout status of a Deployment/DaemonSet/StatefulSet.", exampleArgs: `{"kind": "deployment", "name": "api"}` },
  { server: "devtools", name: "db_schema", usage: "Inspect the SQLite schema (tables, columns, indexes).", exampleArgs: `{}` },
  { server: "devtools", name: "db_query_readonly", usage: "Run a read-only SELECT against the Noodlecup database.", exampleArgs: `{"sql": "SELECT count(*) FROM threads"}` },
  { server: "devtools", name: "http_request", usage: "Issue an HTTP request (loopback + allowlist policy applies).", exampleArgs: `{"method": "GET", "url": "http://localhost:4317/api/harnesses"}` },
  { server: "devtools", name: "deploy_smoke", usage: "Run a post-deploy smoke check.", exampleArgs: `{"projectId": "p1"}` },
  { server: "devtools", name: "env_check", usage: "Compare `.env.example` keys against `.env`/process env — names and booleans only, never values.", exampleArgs: `{"cwd": "apps/server"}` },
  { server: "devtools", name: "plugin_scaffold", usage: "Scaffold a new plugin skeleton under the plugins root.", exampleArgs: `{"name": "my-plugin"}` },
  { server: "devtools", name: "html_preview", usage: "Render local HTML to check layout/content height.", exampleArgs: `{"path": "report.html"}` },
  { server: "devtools", name: "html_render", usage: "Render finished HTML inline for the user.", exampleArgs: `{"path": "chart.html", "title": "Usage"}` },
  { server: "devtools", name: "graph_overview", usage: "GraphRAG overview: node/edge counts, clusters, hub files (gitignore-aware).", exampleArgs: `{"projectId": "p1", "refresh": false}` },
  { server: "devtools", name: "graph_context", usage: "GraphRAG 1–2 hop ego-graph neighborhood around a project file.", exampleArgs: `{"path": "apps/server/src/app.ts", "hops": 2}` },
  { server: "devtools", name: "memory_save", usage: "Save a durable project memory note.", exampleArgs: `{"key": "deploy-runbook", "content": "..."}` },
  { server: "devtools", name: "memory_search", usage: "Search saved project memories.", exampleArgs: `{"query": "runbook"}` },
  { server: "devtools", name: "memory_get", usage: "Fetch one saved memory by key.", exampleArgs: `{"key": "deploy-runbook"}` },
  { server: "devtools", name: "time_now", usage: "Current time in the configured timezone.", exampleArgs: `{}` },
  { server: "devtools", name: "calendar_list", usage: "List calendar events in a range.", exampleArgs: `{"from": "2026-01-01", "to": "2026-01-31"}` },
  { server: "devtools", name: "calendar_create_event", usage: "Create a calendar event.", exampleArgs: `{"title": "Sync", "start": "2026-01-05T10:00:00Z"}` },
  { server: "devtools", name: "calendar_update_event", usage: "Update an existing calendar event.", exampleArgs: `{"id": "ev-1", "title": "Sync (moved)"}` },
  { server: "devtools", name: "calendar_delete_event", usage: "Delete a calendar event.", exampleArgs: `{"id": "ev-1"}` },
  { server: "devtools", name: "schedule_task", usage: "Schedule a recurring or one-shot task for this thread.", exampleArgs: `{"prompt": "Check CI", "schedule": {"type": "interval", "everyMs": 3600000}}` },
  { server: "devtools", name: "request_secret", usage: "Ask the user for a credential via a secure private card — never ask for keys in chat.", exampleArgs: `{"label": "Registry token", "reason": "docker pull"}` },
  { server: "devtools", name: "perf_smoke", usage: "Bounded HTTP latency smoke benchmark (1..50 req, concurrency <=10) with honest p50/p95/max ms.", exampleArgs: `{"url": "http://127.0.0.1:4317/api/harnesses", "requests": 10}` },
  { server: "devtools", name: "bundle_size_check", usage: "Measure raw and gzip(level 6) bytes of a built dist/ directory with optional baseline deltas.", exampleArgs: `{"dir": "apps/console/dist"}` },
  { server: "devtools", name: "health_monitors_list", usage: "List configured endpoint health monitors with honest last status, latency, and error.", exampleArgs: `{}` },
  { server: "devtools", name: "health_check_now", usage: "Run one immediate health check for a configured monitor (SSRF/allowlist policy applies).", exampleArgs: `{"id": "hm-1"}` },
  { server: "devtools", name: "symbol_search", usage: "Token-budgeted code symbol search over the per-project index (exact + FTS5 BM25 + trigram fallback) with honest provenance.", exampleArgs: `{"query": "buildApp", "tokenBudget": 600}` },
  { server: "devtools", name: "symbol_read", usage: "O(1) byte-sliced read of one indexed symbol from the real file (refreshes stale files with an honest notice).", exampleArgs: `{"file": "apps/server/src/app.ts", "name": "buildApp"}` },
  { server: "devtools", name: "symbol_refs", usage: "Real callers/callees/renders/imports/extends references for one symbol (1–2 hop BFS with honest per-edge confidence).", exampleArgs: `{"symbol": "buildApp", "direction": "both", "depth": 1}` },
  { server: "devtools", name: "repo_map", usage: "Aider-style ranked repo map (files + top symbols by real in-degree) strictly within a token budget.", exampleArgs: `{"pathPrefix": "apps/server/src", "tokenBudget": 1200}` },
  { server: "devtools", name: "index_status", usage: "Honest freshness of the per-project code symbol index: backend, state, files indexed/stale, counts, languages, db bytes.", exampleArgs: `{}` },
  { server: "devtools", name: "observability_sentry_issues", usage: "List recent Sentry issues via the real REST API using a SecretStore-resolved token (honest configured:false when unset).", exampleArgs: `{"org": "acme", "limit": 10}` },
  { server: "devtools", name: "observability_otel_summary", usage: "Summarize OTLP/Jaeger/Tempo-style spans: count, errors, nearest-rank p50/p95 ms, slowest spans (nulls stay null).", exampleArgs: `{"spansJson": "[{\\"name\\": \\"handler\\", \\"durationMs\\": 12}]"}` },
  { server: "devtools", name: "deploy_status", usage: "Normalized deployment status for vercel/cloudflare/fly/railway via official API or CLI fallback (honest configured flags).", exampleArgs: `{"provider": "vercel"}` },
  { server: "devtools", name: "deploy_logs", usage: "Recent deploy logs for vercel/cloudflare/fly/railway via API or bounded CLI fallback; tokens never echoed.", exampleArgs: `{"provider": "fly", "app": "web"}` },
  { server: "devtools", name: "deploy_smoke_browser", usage: "Real headless-browser deploy smoke: console errors, network errors, and vitals from the target URL (tab always closed).", exampleArgs: `{"url": "http://localhost:4317/api/health"}` },
  { server: "devtools", name: "brainstorm_list", usage: "List brainstorm board summaries filtered by projectId, threadId, or search query q (metadata only — never raw scene JSON).", exampleArgs: `{"projectId": "p1"}` },
  { server: "devtools", name: "brainstorm_create", usage: "Create a brainstorm board from a starter template (blank | ui_shell | flowchart | sequence); defaults threadId/projectId from context and broadcasts brainstorm_updated.", exampleArgs: `{"title": "API Flow", "templateId": "flowchart"}` },
  { server: "devtools", name: "brainstorm_read", usage: "Read a brainstorm board as a compiled ascii/mermaid/semantic view plus decisions, tasks, and honest approxTokens (estimated: true) — never raw scene JSON. Defaults to the caller thread's linked board.", exampleArgs: `{"boardId": "b-1", "format": "ascii"}` },
  { server: "devtools", name: "brainstorm_upsert_nodes", usage: "Deterministically patch a brainstorm board with nodes/edges (existing human positions preserved, new nodes on a clean grid); increments version and broadcasts brainstorm_updated.", exampleArgs: `{"boardId": "b-1", "nodes": [{"id": "n-1", "label": "API", "kind": "process"}], "edges": []}` },
  { server: "devtools", name: "brainstorm_log_decision", usage: "Log an open/accepted/rejected decision with rationale (and optional nodeId) on a brainstorm board.", exampleArgs: `{"boardId": "b-1", "title": "Use SQLite", "status": "accepted", "rationale": "Local-first storage"}` },
  { server: "devtools", name: "brainstorm_propose_tasks", usage: "Persist draft brainstorm task-DAG items with honest ~ P50–P90 token estimates from the caller (null when unknown).", exampleArgs: `{"boardId": "b-1", "tasks": [{"title": "Build route", "estTokensP50": 1200, "estTokensP90": 2400}]}` },
];

/** Filter the tool catalog by server (`null` = all) and a case-insensitive query. */
export function filterToolCatalog(
  entries: readonly BuiltinToolDoc[],
  query: string,
  server: BuiltinMcpServerId | null,
): BuiltinToolDoc[] {
  const needle = query.trim().toLowerCase();
  return entries.filter(
    (t) =>
      (server === null || t.server === server) &&
      (needle === "" ||
        t.name.toLowerCase().includes(needle) ||
        t.usage.toLowerCase().includes(needle)),
  );
}

/** Count tools per built-in server id from the catalog. */
export function countToolsByServer(entries: readonly BuiltinToolDoc[]): Record<BuiltinMcpServerId, number> {
  const counts: Record<BuiltinMcpServerId, number> = { browser: 0, devtools: 0, orchestration: 0 };
  for (const t of entries) counts[t.server] += 1;
  return counts;
}

// ---------------------------------------------------------------------------
// Live MCP server display helpers
// ---------------------------------------------------------------------------

/** Honest tool count label: the real number, or "—" when never probed. */
export function formatToolCount(count: number | null | undefined): string {
  return typeof count === "number" && Number.isFinite(count) ? String(count) : "—";
}

/** Scope label for a live MCP server record. */
export function formatMcpScope(server: Pick<McpServerRecordExtended, "scope" | "projectId">): string {
  return server.scope === "project" ? "project" : "global";
}

/** Short built-in id badge text (`builtin:<id>` → `<id>`); `null` for custom servers. */
export function formatBuiltinId(builtinId: string | null | undefined): string | null {
  if (!builtinId) return null;
  return builtinId.startsWith("builtin:") ? builtinId.slice("builtin:".length) : builtinId;
}

// ---------------------------------------------------------------------------
// Agent playbook — copy-ready topic data
// ---------------------------------------------------------------------------

export interface AgentPlaybookTopic {
  id: string;
  title: string;
  summary: string;
  points: string[];
  /** Copy-ready cheat-sheet snippet shown under the points. */
  snippet: string;
}

export const AGENT_PLAYBOOK_TOPICS: readonly AgentPlaybookTopic[] = [
  {
    id: "workspace-files",
    title: "1 · Workspace, Files & Vault GraphRAG",
    summary: "Read project files and reason over the real dependency graph before editing.",
    points: [
      "Open files with verified `file://` markdown links — links outside the project root are rejected, so agents never wander.",
      "Use `graph_overview` for node/edge counts, clusters, and hub files; use `graph_context` for the 1–2 hop neighborhood around a file.",
      "Graph indexing respects `.gitignore`, package lockfiles, and Python venvs — index reflects what git tracks.",
      "Prefer `graph_context` over blind grep to find importers, backlinks, and cluster siblings before refactoring.",
    ],
    snippet: `graph_overview {"projectId": "<id>", "refresh": false}
graph_context {"path": "apps/server/src/app.ts", "hops": 2}`,
  },
  {
    id: "browser-web",
    title: "2 · Browser & Web Automation",
    summary: "Search the web, drive a real Chrome, and verify UI work end-to-end.",
    points: [
      "Research with `web_search`, then fetch page text with `web_fetch` — prefer these for public pages.",
      "Drive the app with `browser_open` → `browser_snapshot` → act on `@eN` refs via `browser_click` / `browser_type` / `browser_select`.",
      "`browser_eval_js` is per-project gated — enable script execution for the project or use full permission mode; otherwise it refuses honestly.",
      "After UI edits verify with `browser_snapshot` + `browser_console_logs` / `browser_network_errors` instead of asking the user to look.",
    ],
    snippet: `web_search {"query": "..."}
browser_open {"url": "http://localhost:5173"}
browser_snapshot {}
browser_click {"element": "@e12"}`,
  },
  {
    id: "subagents",
    title: "3 · Thread-Native Subagent Delegation",
    summary: "Fan out parallel work without losing the parent thread's context.",
    points: [
      "`spawn_subagent` creates a live child thread linked by `parent_thread_id` (fork-safe); completion wakes the parent when `notifyParent` is `auto`.",
      "Live spawns always stamp `origin_kind: \"spawn\"`; imported BB/T3 threads default to `notifyParent: \"off\"` so only your own children wake you.",
      "Track with `subagent_status` / `subagent_list`; stop work you no longer need with `subagent_cancel`.",
      "`delegate_task` spawns a live subagent by default, or starts a ticket workflow when `useTicket: true` or a ticket id is supplied.",
    ],
    snippet: `spawn_subagent {"task": "...", "workspaceMode": "worktree", "notifyParent": "auto"}
subagent_status {"taskId": "<id>"}
subagent_cancel {"taskId": "<id>"}`,
  },
  {
    id: "dev-git-infra",
    title: "4 · Dev, Git, Infra, DB & Services",
    summary: "Build, inspect, and operate without leaving the thread.",
    points: [
      "Validate work with `run_checks` (lint/typecheck/build/test) and read `logs_tail` before guessing at failures.",
      "Operate services with `service_status` / `service_control`; inspect tracked children via `processes_list` / `process_read`.",
      "Git & PRs: `git_pr` (create_draft, pr_create, pr_merge with explicit `confirm: true`, ci_logs, ci_rerun, link_issue) and `watch_pull_request` for state wake-ups.",
      "Infra: `docker_status` / `docker_logs` / `docker_compose_*`, `k8s_pods` / `k8s_logs` / `k8s_events` / `k8s_rollout_status`.",
      "Database: `db_schema` to inspect, `db_query_readonly` for SELECTs — zero SQL outside `packages/db/`; `http_request` is loopback/allowlist-only; `deploy_smoke` after deploys.",
    ],
    snippet: `run_checks {"check": "typecheck"}
logs_tail {"lines": 200}
db_query_readonly {"sql": "SELECT ..."}
git_pr {"action": "ci_logs", "repository": "org/repo", "number": 12}`,
  },
  {
    id: "memory-time-secrets",
    title: "5 · Memory, Time, Calendar & Secrets",
    summary: "Persist knowledge, respect the clock, and handle credentials safely.",
    points: [
      "Durable notes: `memory_save` / `memory_search` / `memory_get` keep project knowledge across sessions.",
      "Time: `time_now` for the configured timezone; `calendar_list` / `calendar_create_event` / `calendar_update_event` / `calendar_delete_event` for schedules.",
      "`schedule_task` sets recurring or one-shot runs for this thread — used for watches and periodic checks.",
      "Secrets: `request_secret` opens a private card — NEVER ask for keys, tokens, or passwords in chat.",
    ],
    snippet: `memory_save {"key": "runbook", "content": "..."}
time_now {}
schedule_task {"prompt": "...", "schedule": {"type": "interval", "everyMs": 3600000}}
request_secret {"label": "API key", "reason": "why it is needed"}`,
  },
  {
    id: "safety-guardrails",
    title: "6 · Safety & Honest-Metrics Guardrails",
    summary: "Non-negotiable rules every agent in Noodlecup follows.",
    points: [
      "Zero SQL outside `packages/db/` — schema changes append idempotent migrations, never rewrite old ones.",
      "Zero hardcoded secrets, tokens, or fabricated metrics — `null` stays `null`, estimates are prefixed with `~`.",
      "No destructive git operations (`--force`, `reset --hard`); pushes and merges only when explicitly instructed.",
      "Data-driven everywhere: read live API data instead of hardcoding fields, labels, or counts.",
    ],
    snippet: `# Guardrails
- SQL only in packages/db/ (append-only migrations)
- Honest metrics: null stays null, ~ marks estimates
- No --force / reset --hard / unrequested pushes
- Secrets only via request_secret / SecretStore`,
  },
];

// ---------------------------------------------------------------------------
// Live environment snapshot → secret-free markdown preamble
// ---------------------------------------------------------------------------

/** Live data snapshot; `null` means the source was unavailable (honest degradation). */
export interface HarnessGuideSnapshot {
  harnesses: readonly HarnessInfo[] | null;
  profiles: readonly ProfileRecord[] | null;
  servers: readonly McpServerRecordExtended[] | null;
  presets: readonly McpPresetRecord[] | null;
  generatedAt: number | null;
}

export interface SnapshotSourceStatus {
  id: "harnesses" | "profiles" | "servers" | "presets";
  label: string;
  loaded: boolean;
}

/** Honest per-source status for the snapshot section. */
export function deriveSnapshotStatuses(snapshot: HarnessGuideSnapshot): SnapshotSourceStatus[] {
  return [
    { id: "harnesses", label: "Harnesses", loaded: snapshot.harnesses !== null },
    { id: "profiles", label: "Profiles", loaded: snapshot.profiles !== null },
    { id: "servers", label: "MCP servers", loaded: snapshot.servers !== null },
    { id: "presets", label: "App Connect presets", loaded: snapshot.presets !== null },
  ];
}

/**
 * Build a secret-free markdown preamble an agent can paste into its context:
 * harnesses + capabilities, profile counts, MCP servers (names/transports/tool
 * counts only), and the runtime env-var contract (names + purpose — never
 * values). Unavailable sources render explicit "unavailable" notes.
 */
export function buildHarnessGuideMarkdown(snapshot: HarnessGuideSnapshot): string {
  const lines: string[] = [];
  lines.push("# Noodlecup harness environment");
  lines.push("");
  lines.push(
    snapshot.generatedAt !== null
      ? `_Live snapshot — generated ${new Date(snapshot.generatedAt).toISOString()}. Secret-free: names & counts only._`
      : "_Live snapshot — timestamp unavailable. Secret-free: names & counts only._",
  );
  lines.push("");

  lines.push("## Harnesses & profiles");
  lines.push("");
  if (snapshot.harnesses === null) {
    lines.push("- Harness catalog unavailable right now.");
  } else if (snapshot.harnesses.length === 0) {
    lines.push("- No harnesses reported by the server.");
  } else {
    for (const harness of snapshot.harnesses) {
      const caps = summarizeHarnessCapabilities(harness);
      const counts =
        snapshot.profiles === null
          ? null
          : summarizeProfileStatuses(snapshot.profiles, harness.harnessId);
      const authMethods = harness.authMethods.map((m) => m.label).join(", ");
      const parts = [
        caps.length > 0 ? `capabilities: ${caps.join(", ")}` : "capabilities: —",
        authMethods.length > 0 ? `auth: ${authMethods}` : null,
        counts ? `profiles: ${formatHarnessStatusSummary(counts)}` : "profiles: unavailable",
      ].filter((p): p is string => p !== null);
      lines.push(`- **${harness.displayName}** (\`${harness.harnessId}\`) — ${parts.join(" · ")}`);
    }
  }
  if (snapshot.profiles !== null && snapshot.harnesses === null) {
    lines.push(`- Profiles reported: ${snapshot.profiles.length} (harness catalog unavailable).`);
  }
  lines.push("");

  lines.push("## MCP servers");
  lines.push("");
  if (snapshot.servers === null) {
    lines.push("- MCP server list unavailable right now.");
  } else if (snapshot.servers.length === 0) {
    lines.push("- No MCP servers configured.");
  } else {
    for (const server of snapshot.servers) {
      const bits = [
        server.transport,
        formatMcpScope(server),
        server.enabled ? "enabled" : "disabled",
        `tools: ${formatToolCount(server.lastToolCount)}`,
      ];
      const builtin = formatBuiltinId(server.builtinId);
      lines.push(`- **${server.name}**${builtin ? ` (built-in ${builtin})` : ""} — ${bits.join(" · ")}`);
    }
    lines.push("");
    lines.push("Override policy: thread overrides win over project scope, which wins over global.");
  }
  lines.push("");

  lines.push("## App Connect presets");
  lines.push("");
  if (snapshot.presets === null) {
    lines.push("- Preset catalog unavailable on this server (optional endpoint).");
  } else if (snapshot.presets.length === 0) {
    lines.push("- No curated presets available.");
  } else {
    lines.push(`${snapshot.presets.length} curated external integrations are available in Settings → Integrations.`);
  }
  lines.push("");

  lines.push("## Runtime env vars (names + purpose only — values are never exposed)");
  lines.push("");
  for (const envVar of RUNTIME_ENV_VARS) {
    lines.push(`- \`${envVar.name}\`${envVar.isSecret ? " *(ephemeral secret, env-only)*" : ""} — ${envVar.purpose}`);
  }
  lines.push("");

  return lines.join("\n");
}
