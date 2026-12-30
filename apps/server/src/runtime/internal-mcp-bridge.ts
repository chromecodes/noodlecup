import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Repositories } from "@noodlecup/db";
import type { InternalMcpServerName } from "@noodlecup/domain";
import type { SecretStore } from "../secrets/store.js";
import type { ArtifactStore } from "./artifacts.js";
import { normalizeSessionKey, type BrowserService } from "./browser-service.js";
import { DevtoolsMcpHandler } from "./devtools-mcp-server.js";
import { isLoopbackRemoteAddress } from "./extension-bridge-hub.js";
import type { InfraTools } from "./infra-tools.js";
import { verifyBearerToken } from "./mcp-http.js";
import type { OrchestrationConfig } from "./orchestration/config.js";
import type { HandoverEngine } from "./orchestration/handover-engine.js";
import type { HealthMonitorService } from "./health-monitor.js";
import type { CodeIndexService } from "./code-index/service.js";
import type { OpsMcpHandler } from "./ops-mcp-tools.js";
import { McpHandler } from "./orchestration/mcp-server.js";
import type { OrchestratorLoop } from "./orchestration/orchestrator-loop.js";
import type { SwitchEngine } from "./orchestration/switch-engine.js";
import type { WorktreeHandoff } from "./orchestration/worktree-handoff.js";
import type { PluginLoader } from "./plugins/plugin-loader.js";
import type { PrWatcher } from "./pr-watcher.js";
import type { ProcessMonitor } from "./process-monitor.js";
import type { Scheduler } from "./scheduler.js";
import type { SecretRequestsService } from "./secret-requests.js";
import type { ServiceManager } from "./service-manager.js";
import type { SubagentService } from "./subagent-service.js";
import type { TerminalManager } from "./terminal-manager.js";
import type { TestRunService } from "./test-runs.js";

export interface InternalMcpBridgeDeps {
  repos: Repositories;
  home: string;
  dbPath: string | null;
  browserService: BrowserService;
  secretStore: SecretStore;
  secretRequests: SecretRequestsService;
  serviceManager: ServiceManager;
  scheduler: Scheduler;
  processMonitor: ProcessMonitor;
  prWatcher: PrWatcher;
  artifactStore: ArtifactStore;
  pluginLoader: PluginLoader;
  pluginScaffoldRoot?: string;
  infraTools: InfraTools;
  testRunService: TestRunService;
  healthMonitor?: HealthMonitorService;
  codeIndexService?: CodeIndexService;
  /** Optional shared ops handler for the 5 observability/deploy devtools tools. */
  opsHandler?: OpsMcpHandler;
  /** Optional WS broadcast hook forwarded to devtools MCP brainstorm tools. */
  broadcast?: (payload: unknown) => void;
  terminals: TerminalManager;
  orchestrationConfig: OrchestrationConfig;
  switches: SwitchEngine;
  handovers: HandoverEngine;
  worktreeHandoff: WorktreeHandoff;
  orchestrator: OrchestratorLoop;
  subagentService: SubagentService;
  worktreesRoot?: string;
}

export interface InternalMcpBridgeResult {
  status: number;
  body: unknown | null;
}

function headerString(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const raw = headers[name.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * In-memory loopback-only MCP bridge allowing built-in stdio MCP shims
 * (`browser`, `devtools`, `orchestration`) to execute against the live
 * Noodlecup server singletons with zero duplicate processes or missing wiring.
 *
 * Security invariants:
 * - Random 256-bit bearer token generated per server boot, held strictly in
 *   memory (never written to disk, SQLite, SecretStore, or logs).
 * - Hard loopback remoteAddress check (`403` otherwise) regardless of
 *   `mesh_settings` or `NOODLECUP_EXPOSE_MCP`.
 * - Caller context headers (`x-noodlecup-thread-id`, `x-noodlecup-project-id`)
 *   are validated against SQLite before being passed to handlers.
 */
export class InternalMcpBridge {
  private readonly token: string;
  private boundUrl: string | null = null;
  private readonly pluginScaffoldRoot: string;

  constructor(private readonly deps: InternalMcpBridgeDeps) {
    this.token = randomBytes(32).toString("hex");
    this.pluginScaffoldRoot = deps.pluginScaffoldRoot ?? join(deps.home, "plugins");
  }

  /** Ephemeral per-boot bearer token getter (for child env injection only). */
  getToken(): string {
    return this.token;
  }

  /** Register the actual bound HTTP URL (handles ephemeral port `0`). */
  setServerUrl(url: string | null): void {
    this.boundUrl = url ? url.replace(/\/+$/, "") : null;
  }

  getServerUrl(): string | null {
    return this.boundUrl;
  }

  /** Check whether a raw server param names a valid built-in bridge target. */
  isValidServer(server: string): server is InternalMcpServerName {
    return server === "browser" || server === "devtools" || server === "orchestration";
  }

  async handleRequest(opts: {
    server: string;
    remoteAddress: string | undefined | null;
    headers: Record<string, string | string[] | undefined>;
    body: unknown;
  }): Promise<InternalMcpBridgeResult> {
    if (!this.isValidServer(opts.server)) {
      return { status: 404, body: { statusCode: 404, error: "unknown internal MCP server" } };
    }
    if (!isLoopbackRemoteAddress(opts.remoteAddress ?? undefined)) {
      return {
        status: 403,
        body: { statusCode: 403, error: "internal MCP bridge accepts loopback connections only" },
      };
    }
    const authHeader = headerString(opts.headers, "authorization");
    if (!verifyBearerToken(authHeader, this.token)) {
      return { status: 401, body: { statusCode: 401, error: "unauthorized" } };
    }

    const rawThreadId = headerString(opts.headers, "x-noodlecup-thread-id");
    const validThread = rawThreadId ? this.deps.repos.threads.get(rawThreadId) : null;
    const rawProjectId = headerString(opts.headers, "x-noodlecup-project-id");
    const explicitProject = rawProjectId ? this.deps.repos.projects.get(rawProjectId) : null;
    const resolvedProject =
      explicitProject ??
      (validThread?.projectId ? this.deps.repos.projects.get(validThread.projectId) : null);

    const rawBrowserSession = headerString(opts.headers, "x-noodlecup-browser-session");
    const browserSession = normalizeSessionKey(
      rawBrowserSession ?? resolvedProject?.id ?? validThread?.id,
    );

    if (opts.server === "browser") {
      const response = await this.deps.browserService.handleMcpMessage(browserSession, opts.body);
      return response === null ? { status: 202, body: null } : { status: 200, body: response };
    }

    if (opts.server === "devtools") {
      const handler = new DevtoolsMcpHandler({
        repos: this.deps.repos,
        defaultDbPath: this.deps.dbPath ?? join(this.deps.home, "noodlecup.db"),
        ...(resolvedProject?.rootPath ? { defaultCwd: resolvedProject.rootPath } : {}),
        secretStore: this.deps.secretStore,
        secretRequests: this.deps.secretRequests,
        serviceManager: this.deps.serviceManager,
        scheduler: this.deps.scheduler,
        processMonitor: this.deps.processMonitor,
        prWatcher: this.deps.prWatcher,
        artifactStore: this.deps.artifactStore,
        pluginLoader: this.deps.pluginLoader,
        pluginScaffoldRoot: this.pluginScaffoldRoot,
        infraTools: this.deps.infraTools,
        testRunService: this.deps.testRunService,
        ...(this.deps.healthMonitor ? { healthMonitor: this.deps.healthMonitor } : {}),
        ...(this.deps.codeIndexService ? { codeIndexService: this.deps.codeIndexService } : {}),
        ...(this.deps.opsHandler ? { opsHandler: this.deps.opsHandler } : {}),
        ...(this.deps.broadcast ? { broadcast: this.deps.broadcast } : {}),
        terminals: this.deps.terminals,
        browserCheck: async (url) => {
          const check = await this.deps.browserService.checkPage(browserSession, url);
          return {
            ok: check.ok,
            consoleErrors: check.consoleErrors.map((e) => `${e.level}: ${e.text}`),
            networkErrors: check.networkErrors.map(
              (e) => `${e.status ?? e.error ?? "error"} ${e.url}`,
            ),
          };
        },
        ...(resolvedProject ? { projectId: resolvedProject.id } : {}),
        ...(validThread ? { threadId: validThread.id } : {}),
      });
      const response = await handler.handleMessage(opts.body);
      return response === null ? { status: 202, body: null } : { status: 200, body: response };
    }

    const orchHandler = new McpHandler({
      repos: this.deps.repos,
      config: this.deps.orchestrationConfig,
      home: this.deps.home,
      switches: this.deps.switches,
      handovers: this.deps.handovers,
      worktree: this.deps.worktreeHandoff,
      orchestrator: this.deps.orchestrator,
      subagentService: this.deps.subagentService,
      ...(this.deps.worktreesRoot ? { worktreesRoot: this.deps.worktreesRoot } : {}),
      ...(validThread ? { threadId: validThread.id } : {}),
      ...(resolvedProject ? { projectId: resolvedProject.id } : {}),
    });
    const response = await orchHandler.handleMessage(opts.body);
    return response === null ? { status: 202, body: null } : { status: 200, body: response };
  }
}
