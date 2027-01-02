import { randomBytes, randomUUID } from "node:crypto";
import { isAbsolute, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import { BRIDGE_DEFAULT_SERVER_URL, BRIDGE_WS_PATH, BrowserPolicyError, TOOL_DEFINITIONS as BROWSER_TOOL_DEFINITIONS } from "@noodlecup/browser";
import {
  AdminDbBackupInputSchema,
  AdminDbPruneInputSchema,
  AuditOutcomeSchema,
  BrowserCloseInputSchema,
  BrowserComputedStylesInputSchema,
  BrowserExtensionDriverSourceInputSchema,
  BrowserInputSchema,
  BrowserNavigateInputSchema,
  BrowserOffscreenScrapeInputSchema,
  BrowserOpenInputSchema,
  BrowserPlaywrightInputSchema,
  BrowserPolicySchema,
  BrowserTakeoverResumeInputSchema,
  BrowserViewportInputSchema,
  CloneProjectInputSchema,
  CreateApiCollectionInputSchema,
  CreateApiRequestInputSchema,
  CreateAttachmentSchema,
  CreateBrowserRecipeSchema,
  CreateDbConnectionSchema,
  CreateMcpServerSchema,
  CreateMemorySchema,
  CreateNoteSchema,
  CreatePluginMarketplaceInputSchema,
  CreateProfileSchema,
  CreateProjectSchema,
  CreatePromptSchema,
  CreatePrWatchInputSchema,
  CreateQueuedMessageSchema,
  CreateScheduledTaskSchema,
  CreateSecretRequestSchema,
  CreateServiceInstanceSchema,
  CreateHealthMonitorSchema,
  CreateSshHostSchema,
  CreateTerminalSchema,
  CreateThreadSchema,
  CreateTicketSchema,
  FulfillSecretRequestSchema,
  ForkThreadSchema,
  FsMkdirSchema,
  GitCheckoutInputSchema,
  GitCommitInputSchema,
  GitCreateBranchInputSchema,
  GitPushInputSchema,
  GitStageInputSchema,
  HeadscalePreauthKeyInputSchema,
  InstallPluginInputSchema,
  LoginStartSchema,
  McpImportApplySchema,
  McpOauthStatusInputSchema,
  OauthClientRegistrationSchema,
  OpenInAppInputSchema,
  PatchApiRequestInputSchema,
  PatchDbConnectionSchema,
  PatchHealthMonitorSchema,
  PatchMcpServerSchema,
  PatchMemorySchema,
  PatchNoteSchema,
  PatchProfileSchema,
  PatchProjectSchema,
  PatchPromptSchema,
  PatchScheduledTaskSchema,
  PatchServiceInstanceSchema,
  PatchSshHostSchema,
  PatchThreadSchema,
  PatchTicketSchema,
  PermissionResponseSchema,
  PrWatchStatusSchema,
  PutMeshSettingsInputSchema,
  PutThreadMcpOverrideInputSchema,
  PutVaultFileSchema,
  ResizeTerminalSchema,
  ResolveHandoverSchema,
  RetryMessageSchema,
  RunApiRequestInputSchema,
  RunTestKindInputSchema,
  SecretInputSchema,
  SendMessageSchema,
  SettleThreadInputSchema,
  SNOOZE_INDEFINITELY,
  SnoozeThreadInputSchema,
  SshExecInputSchema,
  TailscaleServeInputSchema,
  TailscaleServeOffInputSchema,
  TerminalInputSchema,
  TestRunKindSchema,
  ThreadNotifyParentSchema,
  ThreadSettingsSchema,
  ThreadVisibilitySchema,
  UpdateBrowserRecipeSchema,
  UsageRangeSchema,
  UsageSourceFilterSchema,
  VaultArchiveInputSchema,
  VaultRestoreInputSchema,
  VaultSourceSchema,
  WaitlistSchema,
  type HarnessBridge,
  type HarnessId,
  type McpServerRecord,
  type ProfileRecord,
  type ThreadEventRecord,
  type ThreadStats,
} from "@noodlecup/domain";
import { createAllBridges } from "@noodlecup/bridges";
import {
  backupSqliteDb,
  computeUsageWindow,
  getDbStatus,
  probeDbConnection,
  pruneRetentionTables,
  runDbIntegrityCheck,
  type Repositories,
} from "@noodlecup/db";
import { createSecretStore, type SecretStore } from "./secrets/store.js";
import {
  installHttpGuards,
  isOriginAllowed,
  NATIVE_MOBILE_ORIGINS,
  parseOriginList,
  SlidingWindowRateLimiter,
} from "./security/http-guards.js";
import {
  MobileAuthService,
  type MobileAuthServiceOptions,
} from "./runtime/mobile-auth.js";
import {
  NotificationRouter,
  type PushSender,
} from "./runtime/notification-router.js";
import {
  createMobileAuthHook,
  registerMobileRoutes,
} from "./runtime/mobile-routes.js";
import { RelayBridge } from "./runtime/relay-bridge.js";
import { registerRelayRoutes } from "./runtime/relay-routes.js";
import { safeErrorResponse } from "./security/redact.js";
import { auditLog, resolveAuditActor } from "./security/audit.js";
import { importSessions, previewLocalSession, scanLocalSessionsAsync } from "./runtime/session-import/importer.js";
import { mergeUsageSummaries, scanLocalUsage } from "./runtime/session-import/usage-scan.js";
import {
  SessionImportInputSchema,
  SessionImportPreviewQuerySchema,
  SessionImportScanQuerySchema,
} from "./runtime/session-import/schema.js";
import {
  McpOauthStateStore,
  exchangeMcpOauthCode,
  parseStoredExpiresAt,
  refreshMcpOauthToken,
  renderOauthCallbackHtml,
  shouldRefreshOauthToken,
  startMcpOauthFlow,
  validateOauthUrl,
} from "./runtime/mcp-oauth.js";
import {
  discoverMcpOauthMetadata,
  registerDynamicOauthClient,
  revokeMcpOauthToken,
} from "./runtime/mcp-oauth-discovery.js";
import {
  ConflictError,
  SessionManager,
  UnsupportedError,
  buildNoodlecupEnvironmentContext,
} from "./runtime/session-manager.js";
import {
  createDbNoticeStore,
  findHarnessUpdateSpec,
  getHarnessVersions,
  recordHarnessUpdateNotice,
  updateAllHarnesses,
  updateHarness,
} from "./runtime/harness-updater.js";
import { checkAppUpdate } from "./runtime/app-update-checker.js";
import { BrowserService, DEFAULT_BROWSER_SESSION, normalizeSessionKey } from "./runtime/browser-service.js";
import {
  EXTENSION_PAIRING_TTL_SEC,
  ExtensionBridgeHub,
  isLoopbackRemoteAddress,
  type HubSocket,
} from "./runtime/extension-bridge-hub.js";
import { LoginRunner } from "./runtime/login-runner.js";
import { createDirectory, FsBrowserError, listDirectories } from "./runtime/fs-browser.js";
import {
  checkoutBranch,
  commitStagedWithStatus,
  createBranch,
  getCommitDetail,
  getGitStatus,
  getProjectGitDiff,
  getProjectGitGraph,
  getProjectGitInfo,
  isCleanWorkingTree,
  listProjectGitBranches,
  listProjectPullRequests,
  pushBranch,
  stagePaths,
  unstagePaths,
  validateBranchName,
} from "./runtime/git-info.js";
import {
  AttachmentError,
  AttachmentStore,
  formatAttachmentContext,
} from "./runtime/attachment-store.js";
import { listProjectFiles } from "./runtime/project-files.js";
import { registerProjectGraphRoutes } from "./runtime/project-graph-routes.js";
import {
  McpGateway,
  mcpOauthAccessTokenRef,
  mcpOauthClientSecretRef,
  mcpOauthExpiresAtRef,
  mcpOauthRefreshTokenRef,
} from "./runtime/mcp-gateway.js";
import { previewMcpImports } from "./runtime/mcp-importer.js";
import { listMcpPresets } from "./runtime/mcp-presets.js";
import {
  HTTP_MCP_TOOLS,
  HTTP_MCP_TOKEN_SECRET_REF,
  ensureHttpMcpToken,
  handleHttpMcpRequest,
  verifyBearerToken,
} from "./runtime/mcp-http.js";
import {
  SecretRequestError,
  SecretRequestsService,
  dbConnectionSecretRef,
} from "./runtime/secret-requests.js";
import { ServiceManager } from "./runtime/service-manager.js";
import { Scheduler } from "./runtime/scheduler.js";
import { registerCalendarRoutes } from "./runtime/calendar-routes.js";
import { BenchmarkService } from "./runtime/benchmark-service.js";
import { registerBenchmarkRoutes } from "./runtime/benchmark-routes.js";
import { LocalBenchmarkService } from "./runtime/local-benchmark-service.js";
import { registerLocalBenchmarkRoutes } from "./runtime/local-benchmark-routes.js";
import { registerRatingRoutes } from "./runtime/rating-routes.js";
import { registerBrainstormRoutes } from "./runtime/brainstorm-routes.js";
import { KokoroTtsService } from "./runtime/tts-service.js";
import { registerTtsRoutes } from "./runtime/tts-routes.js";
import { formatAgentTimeContext, getEffectiveTimeSettings } from "./runtime/time-service.js";
import { SshManager } from "./runtime/connections/ssh-manager.js";
import {
  disableTailscaleServe,
  enableTailscaleServe,
  getTailscaleStatus,
} from "./runtime/connections/tailscale-service.js";
import { assertMemoryHasNoSecrets } from "./runtime/memory-guard.js";
import { scanSkills } from "./runtime/skill-scanner.js";
import {
  resolveOrchestrationConfig,
  type OrchestrationConfig,
} from "./runtime/orchestration/config.js";
import { SwitchEngine } from "./runtime/orchestration/switch-engine.js";
import { HandoverEngine } from "./runtime/orchestration/handover-engine.js";
import { DiffGuard } from "./runtime/orchestration/diff-guard.js";
import { LeaseWatchdog } from "./runtime/orchestration/lease-watchdog.js";
import {
  CheckpointError,
  CheckpointService,
} from "./runtime/orchestration/checkpoint-service.js";
import { WorktreeHandoff } from "./runtime/orchestration/worktree-handoff.js";
import { ConflictRadar } from "./runtime/orchestration/conflict-radar.js";
import { OrchestratorLoop } from "./runtime/orchestration/orchestrator-loop.js";
import { openProjectInApp } from "./runtime/open-in-app.js";
import {
  TERMINAL_MAX_COLS,
  TERMINAL_MAX_ROWS,
  TERMINAL_MIN_COLS,
  TERMINAL_MIN_ROWS,
  TerminalManager,
} from "./runtime/terminal-manager.js";
import { deriveThreadTitle, runTextGeneration } from "./runtime/title-gen.js";
import { cloneRepository } from "./runtime/git-clone.js";
import { ThreadLifecycleWorker, parseModelPreference } from "./runtime/thread-lifecycle.js";
import { VaultError, VaultService } from "./runtime/vault-service.js";
import { ArtifactError, ArtifactStore, HTML_ARTIFACT_CSP } from "./runtime/artifacts.js";
import {
  HeadscaleService,
  buildHeadscaleComposeTemplate,
} from "./runtime/connections/headscale-service.js";
import {
  McpOAuthServer,
  appendOAuthRedirect,
  parseFormBody,
  renderOAuthConsentHtml,
} from "./runtime/mcp-oauth-server.js";
import { PrWatcher, verifyGithubWebhookSignature } from "./runtime/pr-watcher.js";
import { PluginError, PluginLoader } from "./runtime/plugins/plugin-loader.js";
import { MarketplaceError, PluginMarketplaceService } from "./runtime/plugins/plugin-marketplace.js";
import { FileReadError, checkProjectFilesExist, readProjectTextFile } from "./runtime/file-reader.js";
import { detectDevScripts } from "./runtime/dev-scripts.js";
import { PortKillError, PortKiller } from "./runtime/port-killer.js";
import { ApiRequestError, ApiRequestRunner } from "./runtime/api-requests.js";
import { InfraToolError, InfraTools } from "./runtime/infra-tools.js";
import { TestRunError, TestRunService } from "./runtime/test-runs.js";
import { ProcessMonitor, ProcessMonitorError } from "./runtime/process-monitor.js";
import { InternalMcpBridge } from "./runtime/internal-mcp-bridge.js";
import { registerOpsRoutes } from "./runtime/ops-routes.js";
import { createOpsMcpHandler } from "./runtime/ops-mcp-tools.js";
import { createFileWebhookSourceStore } from "./runtime/event-webhooks.js";
import { registerWebhookRoutes } from "./runtime/webhook-routes.js";
import { summarizeToolProfiles } from "./runtime/tool-profiles.js";
import { TOOL_DEFINITIONS as ORCHESTRATION_TOOL_DEFINITIONS } from "./runtime/orchestration/mcp-server.js";
import { DEVTOOLS_TOOL_DEFINITIONS } from "./runtime/devtools-mcp-server.js";
import type {
  DeploySmokeBrowserRunner,
  DeploySmokeConsoleEntry,
  DeploySmokeNetworkError,
  DeploySmokeOpenTab,
  DeploySmokePerfMetrics,
} from "./runtime/deploy-smoke-browser.js";
import { SubagentService } from "./runtime/subagent-service.js";
import { HealthMonitorService } from "./runtime/health-monitor.js";
import { CodeIndexService } from "./runtime/code-index/service.js";
import { runPerfSmoke, measureBundleSizes } from "./runtime/perf-smoke.js";
import { z } from "zod";

const SpawnSubagentBodySchema = z.object({
  task: z.string().min(1),
  title: z.string().optional(),
  projectId: z.string().nullable().optional(),
  profileId: z.string().optional(),
  model: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
  permissionMode: z.enum(["prompt", "auto"]).optional(),
  workspaceMode: z.enum(["shared", "worktree"]).optional(),
  branchName: z.string().optional(),
  visibility: ThreadVisibilitySchema.optional(),
  notifyParent: ThreadNotifyParentSchema.optional(),
  wait: z.boolean().optional(),
  timeoutMs: z.number().finite().positive().optional(),
});

export interface BuildAppOptions {
  repos: Repositories;
  secretStore?: SecretStore;
  bridges?: Partial<Record<HarnessId, HarnessBridge>>;
  allowMock?: boolean;
  noodlecupHome?: string;
  sessionIdleMs?: number;
  logger?: boolean;
  /** Live browser service (tests inject one with a fake driver factory). */
  browserService?: BrowserService;
  /**
   * Auto-attach the noodlecup-browser MCP server to harness sessions via the
   * unified MCP Gateway. Defaults to enabled unless NOODLECUP_BROWSER_MCP=0.
   */
  browserMcp?: { enabled?: boolean; cliPath?: string; extraArgs?: string[] };
  /**
   * Auto-attach the noodlecup-orchestration MCP server to harness sessions via
   * the unified MCP Gateway. Defaults to enabled unless NOODLECUP_ORCHESTRATION_MCP=0.
   */
  orchestrationMcp?: { enabled?: boolean; cliPath?: string };
  /**
   * Auto-attach the noodlecup-devtools MCP server to harness sessions via the
   * unified MCP Gateway. Defaults to enabled unless NOODLECUP_DEVTOOLS_MCP=0.
   */
  devtoolsMcp?: { enabled?: boolean; cliPath?: string };
  /** Optional SQLite DB path forwarded to spawned orchestration MCP server. */
  dbPath?: string;
  /** Opt-in loopback `POST /mcp` endpoint (defaults to NOODLECUP_EXPOSE_MCP=1). */
  exposeMcp?: boolean;
  /** Override built-in skill directories scanned by GET /api/skills. */
  skillBuiltinRoots?: string[];
  /** Optional MV3 extension bridge limits (loopback-only by default). */
  extensionBridge?: { allowNonLoopback?: boolean };
  /**
   * Optional built console directory (`apps/console/dist`). When present,
   * unmatched GET routes serve static files with an index.html SPA fallback
   * so desktop production + mobile share one origin. Absent in tests by default.
   */
  staticDir?: string;
  /**
   * Optional built landing-page directory (`apps/web/dist`). When it contains
   * an `index.html`, it is mounted at `/site/` (and `/welcome` redirects
   * there) as explicit GET routes — existing routes/tests are untouched.
   * Defaults to the workspace `apps/web/dist` when present.
   */
  siteDir?: string;
  /** Override orchestration tuning knobs (watchdog/checkpoints/conflict radar). */
  orchestrationConfig?: Partial<OrchestrationConfig>;
  /** Override worktree base dir (defaults to `<NOODLECUP_HOME>/worktrees`). */
  worktreesRoot?: string;
  /** Override home for user skill scanning (`~/.agents/skills`). */
  skillHome?: string;
  /** Optional override git clone runner (for deterministic unit tests). */
  gitCloneRunner?: Parameters<typeof cloneRepository>[0]["runGit"];
  /** Optional Mobile Connect v2 auth overrides (tests). */
  mobileAuth?: Pick<MobileAuthServiceOptions, "mobileAuthEnabled" | "requireAuthLocal" | "trustProxy">;
  /** Optional Web Push sender override (tests). */
  sendPush?: PushSender;
  /** Optional VAPID subject override (`mailto:` or `https://`). */
  vapidSubject?: string;
}

export interface BuiltApp {
  app: FastifyInstance;
  rateLimiter: SlidingWindowRateLimiter;
  mobileAuth: MobileAuthService;
  notificationRouter: NotificationRouter;
  sessionManager: SessionManager;
  loginRunner: LoginRunner;
  secretStore: SecretStore;
  mcpGateway: McpGateway;
  bridges: Record<string, HarnessBridge>;
  browserService: BrowserService;
  extensionBridgeHub: ExtensionBridgeHub;
  attachmentStore: AttachmentStore;
  switches: SwitchEngine;
  handovers: HandoverEngine;
  diffGuard: DiffGuard;
  checkpoints: CheckpointService;
  worktreeHandoff: WorktreeHandoff;
  conflictRadar: ConflictRadar;
  leaseWatchdog: LeaseWatchdog;
  orchestrator: OrchestratorLoop;
  subagentService: SubagentService;
  healthMonitor: HealthMonitorService;
  threadLifecycle: ThreadLifecycleWorker;
  /** Register the actual bound HTTP URL for the loopback internal MCP bridge (handles port 0). */
  setInternalMcpUrl: (url: string | null) => void;
  close: () => Promise<void>;
}

/** Workspace defaults for built-in SKILL.md playbooks (Phase T1 blueprint). */
function defaultBuiltinSkillRoots(): string[] {
  return [
    fileURLToPath(new URL("../../../packages/browser/skills", import.meta.url)),
    fileURLToPath(new URL("../skills", import.meta.url)),
  ];
}

function bridgeList(bridges: Record<string, HarnessBridge>) {
  return Object.values(bridges).map((b) => ({
    harnessId: b.harnessId,
    displayName: b.displayName,
    capabilities: b.capabilities(),
    authMethods: b.authMethods(),
  }));
}

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

function staticMimeType(filePath: string): string {
  const lower = filePath.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  return STATIC_MIME_TYPES[lower.slice(dot)] ?? "application/octet-stream";
}

/**
 * Loopback-only guard that still permits `app.inject`/in-process calls where
 * no socket remote address exists (same convention as extension pairing).
 */
function isLoopbackRequest(req: {
  socket?: { remoteAddress?: string | null };
  ip?: string;
  raw?: { socket?: { remoteAddress?: string | null } };
}): boolean {
  const remote = req.raw?.socket?.remoteAddress ?? req.socket?.remoteAddress;
  if (remote === undefined || remote === null) return true;
  if (isLoopbackRemoteAddress(remote)) return true;
  return typeof req.ip === "string" && isLoopbackRemoteAddress(req.ip);
}

/**
 * Map the live `BrowserService` onto the injectable `DeploySmokeBrowserRunner`
 * seam (observability-and-deploy-tools-blueprint §7): open/consoleLogs/
 * networkErrors/perfMetrics/closeTab on the shared default session. The smoke
 * runner always closes the tab it opened (`runDeploySmokeBrowser` guarantees
 * it), so sharing the session is safe.
 */
function browserServiceDeploySmokeRunner(browserService: BrowserService): DeploySmokeBrowserRunner {
  const session = DEFAULT_BROWSER_SESSION;
  return {
    open: async (url: string): Promise<DeploySmokeOpenTab> => {
      const tab = await browserService.open(session, url);
      return { tabId: tab.id, url: tab.url };
    },
    consoleLogs: async (opts?: { limit?: number }): Promise<DeploySmokeConsoleEntry[]> =>
      (await browserService.consoleLogs(session, { ...(opts?.limit !== undefined ? { limit: opts.limit } : {}) })).map(
        (e) => ({ level: e.level, text: e.text }),
      ),
    networkErrors: async (opts?: { limit?: number }): Promise<DeploySmokeNetworkError[]> =>
      (await browserService.networkErrors(session, { ...(opts?.limit !== undefined ? { limit: opts.limit } : {}) })).map(
        (e) => ({ url: e.url, ...(e.method !== undefined ? { method: e.method } : {}), ...(e.status !== undefined ? { status: e.status } : {}), ...(e.error !== undefined ? { error: e.error } : {}) }),
      ),
    perfMetrics: async (opts?: { tabId?: string }): Promise<DeploySmokePerfMetrics> => {
      const m = await browserService.perfMetrics(session, { ...(opts?.tabId !== undefined ? { tabId: opts.tabId } : {}) });
      return {
        supported: m.supported,
        ...(m.ttfbMs !== null ? { ttfbMs: m.ttfbMs } : {}),
        ...(m.domContentLoadedMs !== null ? { domContentLoadedMs: m.domContentLoadedMs } : {}),
        ...(m.loadMs !== null ? { loadMs: m.loadMs } : {}),
        ...(m.lcpMs !== null ? { lcpMs: m.lcpMs } : {}),
        ...(m.cls !== null ? { cls: m.cls } : {}),
        ...(m.error !== undefined ? { error: m.error } : {}),
      };
    },
    closeTab: async (tabId?: string) => {
      await browserService.closeTab(session, tabId);
    },
  };
}

export async function buildApp(opts: BuildAppOptions): Promise<BuiltApp> {
  const home = opts.noodlecupHome ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
  const secretStore = opts.secretStore ?? (await createSecretStore({ homeDir: home }));
  const allowMock = opts.allowMock ?? (process.env.NOODLECUP_ALLOW_MOCK === "1" || process.env.NODE_ENV === "test");
  const all = createAllBridges();
  const bridges: Record<string, HarnessBridge> = {
    pi: opts.bridges?.pi ?? all.pi,
    antigravity: opts.bridges?.antigravity ?? all.antigravity,
    opencode: opts.bridges?.opencode ?? all.opencode,
    ...(allowMock ? { mock: opts.bridges?.mock ?? all.mock } : {}),
  };

  const app = Fastify({ logger: opts.logger ?? false });
  // Support OAuth 2.0 HTML form POSTs (`application/x-www-form-urlencoded`).
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => {
      done(null, typeof body === "string" ? body : "");
    },
  );
  const repos = opts.repos;
  // Phase T8+T9: security headers, Host/Origin guards (extended dynamically
  // from mesh_settings for Headscale/Tailscale domains), and rate limits.
  const meshAllowedHosts = (): string[] => {
    const ms = repos.meshSettings.get();
    const out: string[] = [];
    if (ms.mode !== "local_only") {
      if (ms.baseDomain) {
        const d = ms.baseDomain.trim().toLowerCase().replace(/^\.+/, "");
        if (d) {
          out.push(d, `*.${d}`);
        }
      }
      if (ms.loginServerUrl) {
        try {
          const u = new URL(ms.loginServerUrl);
          if (u.hostname) out.push(u.hostname.toLowerCase());
        } catch {
          /* ignore malformed loginServerUrl */
        }
      }
    }
    return out;
  };
  // Assigned right after MobileAuthService construction; the origins getter
  // below is invoked per request, so native Capacitor origins join the allowlist
  // automatically whenever Mobile Connect is enabled (zero env vars).
  let mobileAuthForOrigins: MobileAuthService | null = null;
  const meshAllowedOrigins = (): string[] => {
    const ms = repos.meshSettings.get();
    const out: string[] = [];
    if (ms.mode !== "local_only") {
      if (ms.baseDomain) {
        const d = ms.baseDomain.trim().toLowerCase().replace(/^\.+/, "");
        if (d) out.push(`https://*.${d}`);
      }
      if (ms.loginServerUrl) {
        try {
          const u = new URL(ms.loginServerUrl);
          out.push(u.origin.toLowerCase());
        } catch {
          /* ignore */
        }
      }
    }
    if (mobileAuthForOrigins?.enabled === true) {
      out.push(...NATIVE_MOBILE_ORIGINS);
    }
    return out;
  };
  const rateLimiter = installHttpGuards(app, {
    getAllowedHosts: meshAllowedHosts,
    getAllowedOrigins: meshAllowedOrigins,
  });
  const allowedOriginsEnv = parseOriginList(process.env.NOODLECUP_ALLOWED_ORIGINS);
  const mobileAuth = new MobileAuthService({
    repos,
    rateLimiter,
    ...(opts.mobileAuth?.mobileAuthEnabled !== undefined
      ? { mobileAuthEnabled: opts.mobileAuth.mobileAuthEnabled }
      : {}),
    ...(opts.mobileAuth?.requireAuthLocal !== undefined
      ? { requireAuthLocal: opts.mobileAuth.requireAuthLocal }
      : {}),
    ...(opts.mobileAuth?.trustProxy !== undefined ? { trustProxy: opts.mobileAuth.trustProxy } : {}),
  });
  mobileAuthForOrigins = mobileAuth;
  app.addHook("onRequest", createMobileAuthHook(mobileAuth));
  app.setErrorHandler((err, _req, reply) => {
    const payload = safeErrorResponse(err);
    return reply.code(payload.statusCode).send(payload);
  });
  const loginRunner = new LoginRunner();

  // Optional static console serving (desktop prod + single-port mobile): only
  // unmatched GET requests are handled; API/WS routes and existing tests are
  // untouched. Path traversal is rejected by resolving under staticDir.
  if (opts.staticDir) {
    const staticRoot = resolve(opts.staticDir);
    const indexFile = join(staticRoot, "index.html");
    app.setNotFoundHandler(async (req, reply) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return reply.code(404).send({ statusCode: 404, error: "not found" });
      }
      const rawUrl = req.raw.url ?? "/";
      const q = rawUrl.indexOf("?");
      const rawPath = q >= 0 ? rawUrl.slice(0, q) : rawUrl;
      if (rawPath === "/api" || rawPath.startsWith("/api/") || rawPath === "/ws" || rawPath.startsWith("/ws/")) {
        return reply.code(404).send({ statusCode: 404, error: "not found" });
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(rawPath);
      } catch {
        return reply.code(400).send({ statusCode: 400, error: "invalid path" });
      }
      // NUL bytes and traversal segments are never valid static paths.
      if (decoded.includes("\u0000")) return reply.code(400).send({ statusCode: 400, error: "invalid path" });
      const relative = normalize(decoded).replace(/^([/\\]|\.\.[/\\])+/, "");
      const candidate = resolve(staticRoot, relative);
      if (candidate === staticRoot || candidate.startsWith(staticRoot + sep)) {
        try {
          const info = await stat(candidate);
          if (info.isFile()) {
            const data = await readFile(candidate);
            const normalizedPath = `/${relative.replace(/\\/g, "/")}`;
            if (normalizedPath === "/sw.js" || normalizedPath === "/index.html") {
              reply.header("Cache-Control", "no-cache");
            } else if (normalizedPath.startsWith("/assets/")) {
              reply.header("Cache-Control", "public, max-age=31536000, immutable");
            }
            return reply.type(staticMimeType(candidate)).send(data);
          }
        } catch {
          /* fall through to SPA index.html */
        }
      }
      try {
        const html = await readFile(indexFile);
        reply.header("Cache-Control", "no-cache");
        return reply.type("text/html; charset=utf-8").send(html);
      } catch {
        return reply.code(404).send({ statusCode: 404, error: "not found" });
      }
    });
  }

  // Optional landing-page mount at `/site/` (explicit routes win over the
  // SPA not-found fallback; `/welcome` redirects for readability). Only
  // mounted when a built `apps/web/dist` actually exists; traversal-safe,
  // and API/WS paths are never shadowed.
  const siteRoot = resolve(
    opts.siteDir ?? process.env.NOODLECUP_SITE_DIR ?? fileURLToPath(new URL("../../../apps/web/dist", import.meta.url)),
  );
  if (existsSync(join(siteRoot, "index.html"))) {
    app.get("/site", async (_req, reply) => reply.redirect("/site/"));
    app.get("/welcome", async (_req, reply) => reply.redirect("/site/"));
    app.get("/site/*", async (req, reply) => {
      const rawUrl = req.raw.url ?? "/site/";
      const q = rawUrl.indexOf("?");
      const rawPath = q >= 0 ? rawUrl.slice(0, q) : rawUrl;
      let decoded: string;
      try {
        decoded = decodeURIComponent(rawPath.slice("/site".length) || "/");
      } catch {
        return reply.code(400).send({ statusCode: 400, error: "invalid path" });
      }
      if (decoded.includes("\u0000")) return reply.code(400).send({ statusCode: 400, error: "invalid path" });
      const relative = normalize(decoded).replace(/^([/\\]|\.\.[/\\])+/, "");
      const candidate = resolve(siteRoot, relative);
      if (candidate === siteRoot || candidate.startsWith(siteRoot + sep)) {
        try {
          const info = await stat(candidate);
          if (info.isFile()) {
            const data = await readFile(candidate);
            return reply.type(staticMimeType(candidate)).send(data);
          }
        } catch {
          /* fall through to the landing index for extensionless paths */
        }
        const hasExtension = relative.split("/").pop()?.includes(".") ?? false;
        if (!hasExtension) {
          try {
            const html = await readFile(join(siteRoot, "index.html"));
            return reply.type("text/html; charset=utf-8").send(html);
          } catch {
            /* index vanished between the mount check and now */
          }
        }
      }
      return reply.code(404).send({ statusCode: 404, error: "not found" });
    });
  }

  // WS subscribers per thread.
  const threadSubs = new Map<string, Set<WebSocket>>();
  const errorNotifiedThreads = new Set<string>();
  let notificationRouterRef: NotificationRouter | null = null;
  // Noodlecup Mobile v2 E2EE relay bridge (constructed after mobile routes;
  // the event seam below forwards persisted thread events to it).
  let relayBridge: RelayBridge | null = null;
  const broadcastThread = (record: ThreadEventRecord) => {
    relayBridge?.publishThreadEvent(record);
    const subs = threadSubs.get(record.threadId);
    if (subs) {
      const payload = JSON.stringify({ type: "event", record });
      for (const ws of subs) { try { if (ws.readyState === ws.OPEN) ws.send(payload); } catch { /* dropped */ } }
    }
    if (notificationRouterRef && (record.type === "permission_request" || record.type === "error")) {
      const thread = repos.threads.get(record.threadId);
      const title = thread?.title ?? "Noodlecup";
      let ev: { title?: string; description?: string; message?: string; requestId?: string } | undefined;
      try {
        const parsed = JSON.parse(record.payloadJson) as unknown;
        if (parsed && typeof parsed === "object") {
          ev = parsed as { title?: string; description?: string; message?: string; requestId?: string };
        }
      } catch {
        ev = undefined;
      }
      if (record.type === "permission_request") {
        void notificationRouterRef
          .notifyEvent({
            threadId: record.threadId,
            kind: "permission_request",
            title,
            body: ev?.title || ev?.description || "Approval required to continue.",
            eventAt: record.createdAt,
            ...(typeof ev?.requestId === "string" && ev.requestId ? { requestId: ev.requestId } : {}),
          })
          .catch(() => {});
      } else {
        errorNotifiedThreads.add(record.threadId);
        void notificationRouterRef
          .notifyEvent({
            threadId: record.threadId,
            kind: "error",
            title,
            body: ev?.message || "Agent stopped on an error.",
            eventAt: record.createdAt,
          })
          .catch(() => {});
      }
    }
  };

  const resolveSecrets = (profile: ProfileRecord | string): Record<string, string> => {
    // Synchronous lookup is not possible for the async SecretStore; secrets are
    // resolved and cached by the async route/discover paths below. Session
    // launch uses the cache populated on demand (see resolveSecretsAsync).
    void profile;
    return secretCache.get(typeof profile === "string" ? profile : profile.id) ?? {};
  };
  const secretCache = new Map<string, Record<string, string>>();
  const resolveSecretsAsync = async (profile: ProfileRecord): Promise<Record<string, string>> => {
    if (!profile.secretRef) return {};
    const value = await secretStore.get(profile.secretRef);
    const out: Record<string, string> = value ? { [profile.envVarName ?? "API_KEY"]: value } : {};
    secretCache.set(profile.id, out);
    return out;
  };

  // Live browser agent (blueprint §4): one registry-backed service; drivers
  // launch only on explicit operations, and closeAll() runs on shutdown.
  const browserService = opts.browserService ?? new BrowserService({ home });

  // Ops (observability & deploy) wiring — one shared smoke runner + MCP handler
  // for the HTTP routes, the internal MCP bridge, and the devtools MCP server
  // (0-1-integration-wiring-blueprint §2.A). allowRemote stays false: ops
  // targets are loopback by default, per-call args can widen explicitly.
  const deploySmokeRunner = browserServiceDeploySmokeRunner(browserService);
  const opsMcpHandler = createOpsMcpHandler({
    secretStore,
    browserRunner: deploySmokeRunner,
    allowRemote: false,
  });
  const extensionBridgeHub = new ExtensionBridgeHub({
    allowNonLoopback: opts.extensionBridge?.allowNonLoopback === true,
    getPolicy: () => browserService.getPolicy(DEFAULT_BROWSER_SESSION),
    onDriverChange: (driver) => browserService.setExtensionDriver(driver),
  });

  const runtimeDbPath = repos.dbPath ?? opts.dbPath ?? process.env.NOODLECUP_DB ?? null;
  const orchestrationConfig = resolveOrchestrationConfig(opts.orchestrationConfig ?? {});
  let broadcastAll: (payload: unknown) => void = () => {};
  const notificationRouter = new NotificationRouter({
    repos,
    secretStore,
    broadcast: (payload) => broadcastAll(payload),
    ...(opts.sendPush ? { sendPush: opts.sendPush } : {}),
    ...(opts.vapidSubject ?? process.env.NOODLECUP_VAPID_SUBJECT
      ? { vapidSubject: opts.vapidSubject ?? process.env.NOODLECUP_VAPID_SUBJECT }
      : {}),
  });
  notificationRouterRef = notificationRouter;
  registerMobileRoutes(app, {
    repos,
    mobileAuth,
    notificationRouter,
    getPort: () => {
      const addr = app.server.address();
      return typeof addr === "object" && addr
        ? addr.port
        : Number(process.env.PORT ?? process.env.NOODLECUP_PORT ?? "4317");
    },
  });
  // Noodlecup Mobile v2 E2EE relay: outbound-only bridge + desktop-loopback
  // admin routes (disabled by default; identity key lives in SecretStore).
  relayBridge = new RelayBridge({
    db: repos.db,
    secretStore,
    app,
    threadEvents: repos.threadEvents,
  });
  registerRelayRoutes(app, { bridge: relayBridge, mobileAuth, repos });
  void relayBridge.start().catch(() => undefined);
  const gitDiffTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const oauthStateStore = new McpOauthStateStore();

  let internalMcpBridge: InternalMcpBridge | null = null;
  let subagentService: SubagentService | null = null;

  const mcpGateway = new McpGateway(repos, secretStore, {
    home,
    ...(opts.dbPath ? { dbPath: opts.dbPath } : {}),
    ...(opts.browserMcp ? { browserMcp: opts.browserMcp } : {}),
    ...(opts.orchestrationMcp ? { orchestrationMcp: opts.orchestrationMcp } : {}),
    ...(opts.devtoolsMcp ? { devtoolsMcp: opts.devtoolsMcp } : {}),
    internalBridge: {
      getUrl: () => internalMcpBridge?.getServerUrl() ?? null,
      getToken: () => internalMcpBridge?.getToken() ?? "",
    },
    oauthRefresh: (server) => refreshMcpOauthToken(server, secretStore),
  });
  const exposeMcp = opts.exposeMcp ?? process.env.NOODLECUP_EXPOSE_MCP === "1";
  const attachmentStore = new AttachmentStore(repos, { home });
  const switches = new SwitchEngine(repos, orchestrationConfig);
  const handovers = new HandoverEngine(repos, orchestrationConfig, switches);
  const diffGuard = new DiffGuard(repos, { config: orchestrationConfig, handoverEngine: handovers });
  const checkpoints = new CheckpointService(repos, orchestrationConfig);
  const worktreeHandoff = new WorktreeHandoff(repos, {
    config: orchestrationConfig,
    home,
    ...(opts.worktreesRoot ? { worktreesRoot: opts.worktreesRoot } : {}),
  });
  const conflictRadar = new ConflictRadar(repos, {
    config: orchestrationConfig,
    onConflicts: (projectId, pairs) => broadcastAll({ type: "conflicts_updated", projectId, pairs }),
  });
  const leaseWatchdog = new LeaseWatchdog(repos, {
    config: orchestrationConfig,
    onLockUpdate: (projectId, locks) => broadcastAll({ type: "lock_updated", projectId, locks }),
    onTicketUpdate: (ticket) => broadcastAll({ type: "ticket_updated", ticket }),
  });

  let beforeTurnHandler: (threadId: string, cwd: string) => Promise<void> | void = () => {};
  let afterTurnHandler: (threadId: string, cwd: string) => Promise<void> | void = () => {};
  let onWorkspaceChangedHandler: (threadId: string) => void = () => {};

  const harnessNoticeStore = createDbNoticeStore(repos.harnessUpdateNotices);

  const sessionManager = new SessionManager(repos, (harnessId) => {
    const b = bridges[harnessId];
    if (!b) throw new Error(`no bridge registered for harness: ${harnessId}`);
    return b;
  }, (profileId) => resolveSecrets(profileId), broadcastThread, {
    noodlecupHome: home,
    ...(opts.sessionIdleMs !== undefined ? { idleMs: opts.sessionIdleMs } : {}),
    mcpGateway,
    onWorkspaceChanged: (threadId) => onWorkspaceChangedHandler(threadId),
    resolveThreadCwd: (thread) => subagentService?.resolveThreadCwd(thread) ?? null,
    onTurnSettled: (thread, outcome) => {
      const alreadyNotifiedError = errorNotifiedThreads.delete(thread.id);
      subagentService?.handleTurnSettled(thread, outcome);
      if (outcome.cancelled) return;
      if (outcome.status === "idle") {
        void notificationRouter
          .notifyEvent({
            threadId: thread.id,
            kind: "turn_complete",
            title: thread.title,
            body: outcome.lastAssistantText?.slice(0, 180) || "Turn complete.",
            eventAt: Date.now(),
          })
          .catch(() => {});
      } else if (outcome.status === "error" && !alreadyNotifiedError) {
        void notificationRouter
          .notifyEvent({
            threadId: thread.id,
            kind: "error",
            title: thread.title,
            body: outcome.error || "Agent stopped on an error.",
            eventAt: Date.now(),
          })
          .catch(() => {});
      }
    },
    beforeTurn: (threadId, cwd) => beforeTurnHandler(threadId, cwd),
    afterTurn: (threadId, cwd) => afterTurnHandler(threadId, cwd),
    onThreadUpdated: (thread) => broadcastAll({ type: "thread_updated", thread }),
    resolveSecretsAsync,
    formatEnvironmentContext: (thread, attachedMcpServers) => {
      const project = thread.projectId ? repos.projects.get(thread.projectId) : null;
      return buildNoodlecupEnvironmentContext({
        projectName: project?.name ?? null,
        projectId: project?.id ?? thread.projectId ?? null,
        rootPath: project?.rootPath ?? null,
        attachedMcpServers,
      });
    },
    onHarnessOutputLine: (harnessId, line) => {
      // Only scans real child process stderr; writes to SQLite strictly on explicit update banners.
      recordHarnessUpdateNotice(harnessId, line, null, harnessNoticeStore, Date.now(), "session");
    },
    // Time & Date settings (time-date-calendar blueprint §5): prepend ONE
    // concise honest `[Current local time: …]` line to outgoing harness
    // payloads only — persisted timeline events keep the clean user text.
    formatTimeContext: () => {
      try {
        const settings = getEffectiveTimeSettings(repos.timeSettings);
        if (!settings.injectTimeContext) return null;
        return formatAgentTimeContext(settings);
      } catch {
        return null; // honest fallback: never break a turn over time context
      }
    },
  });
  const threadLifecycle = new ThreadLifecycleWorker({
    repos,
    sendMessage: (threadId, text) => sessionManager.sendMessage(threadId, text),
    onThreadUpdated: (thread) => broadcastAll({ type: "thread_updated", thread }),
    onEventPersisted: (event) => broadcastThread(event),
  });
  // Prime the secret cache whenever a profile is about to be used via routes.

  // ---- Phase T4-T7 runtime services (tools, connections, secrets, DB, services) ----
  const secretRequests = new SecretRequestsService({
    repos,
    secretStore,
    broadcast: (payload) => broadcastAll(payload),
  });
  const serviceManager = new ServiceManager({ repos });
  const sshManager = new SshManager();
  const scheduler = new Scheduler({
    repos,
    broadcast: (payload) => broadcastAll(payload),
    sessionManager: {
      sendMessage: (threadId, text) => sessionManager.sendMessage(threadId, text),
    },
  });

  // ---- Phase T9 runtime services ----
  const artifactStore = new ArtifactStore({
    repos,
    home,
    onThreadEvent: (record) => broadcastThread(record),
  });
  const headscaleService = new HeadscaleService({ repos, secretStore, home });
  const mcpOauthServer = new McpOAuthServer({ repos });
  const prWatcher = new PrWatcher({
    repos,
    home,
    sessionManager: {
      sendMessage: (threadId, text) => sessionManager.sendMessage(threadId, text),
    },
    onUpdate: (watch) => broadcastAll({ type: "pr_watch_updated", watch }),
    onPrStateChange: (watch, prState) => {
      threadLifecycle.handlePrStateChange(watch.threadId, prState);
    },
  });
  const pluginLoader = new PluginLoader({ repos, secretStore, home });
  const pluginMarketplace = new PluginMarketplaceService({ repos, home });
  const apiRequestRunner = new ApiRequestRunner({ repos, secretStore });
  const portKiller = new PortKiller();
  const infraTools = new InfraTools();
  const testRunService = new TestRunService({ repos, browserService });
  // Uptime / endpoint health monitors (priority-dev-tools blueprint D3):
  // loopback-only checks unless NOODLECUP_HEALTH_ALLOW_REMOTE=1 opts in.
  const healthMonitor = new HealthMonitorService({
    repos,
    onUpdate: (monitor) => broadcastAll({ type: "health_monitor_updated", monitor }),
    allowRemote: process.env.NOODLECUP_HEALTH_ALLOW_REMOTE === "1",
  });
  // Per-project disposable SQLite WAL+FTS5 code symbol index (code-symbol-index blueprint §7.3).
  const codeIndexService = new CodeIndexService({ noodlecupHome: home });

  // Detached PTY registry shared by REST `/api/terminals` and `/ws` clients.
  // REST-created sessions have no owning socket and survive socket closes;
  // socket-opened sessions are killed when their opener closes (unless detached).
  const terminals = new TerminalManager();
  const processMonitor = new ProcessMonitor({
    serviceManager,
    terminalManager: terminals,
  });
  const termOwners = new Map<string, Set<WebSocket>>();
  const validTermId = (v: unknown): v is string =>
    typeof v === "string" && v.length > 0 && v.length <= 128 && !/[\u0000-\u001f\u007f]/.test(v);
  const clampTermDimension = (v: unknown, min: number, max: number, fallback: number): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(v)));
  };

  terminals.onOutput((termId, data, stream) => {
    const owners = termOwners.get(termId);
    if (!owners) return;
    const payload = JSON.stringify({ type: "terminal_output", termId, data, stream });
    for (const ws of owners) { try { if (ws.readyState === ws.OPEN) ws.send(payload); } catch { /* dropped */ } }
  });
  terminals.onExit((termId, code) => {
    const owners = termOwners.get(termId);
    if (!owners) return;
    termOwners.delete(termId);
    const payload = JSON.stringify({ type: "terminal_exit", termId, code });
    for (const ws of owners) { try { if (ws.readyState === ws.OPEN) ws.send(payload); } catch { /* dropped */ } }
  });

  /**
   * Terminal cwd from a project/thread reference: the given project's or the
   * thread's project root. `null` when neither resolves (callers fall back to
   * the shared scratch dir). Synchronous so a WS open can attach input written
   * right behind `terminal_open`.
   */
  const resolveTerminalCwd = (msg: { projectId?: unknown; threadId?: unknown }): string | null => {
    if (typeof msg.projectId === "string") {
      const project = repos.projects.get(msg.projectId);
      if (project) return project.rootPath;
    }
    if (typeof msg.threadId === "string") {
      const thread = repos.threads.get(msg.threadId);
      if (thread?.projectId) {
        const project = repos.projects.get(thread.projectId);
        if (project) return project.rootPath;
      }
    }
    return null;
  };

  const scheduleGitDiffChanged = (projectId: string): void => {
    if (!projectId || gitDiffTimers.has(projectId)) return;
    const timer = setTimeout(() => {
      gitDiffTimers.delete(projectId);
      broadcastAll({ type: "git_diff_changed", projectId });
      conflictRadar.schedule(projectId);
    }, 200);
    timer.unref?.();
    gitDiffTimers.set(projectId, timer);
  };

  onWorkspaceChangedHandler = (threadId: string): void => {
    const thread = repos.threads.get(threadId);
    if (thread?.projectId) scheduleGitDiffChanged(thread.projectId);
  };

  const drainingQueue = new Set<string>();
  const drainQueue = async (threadId: string): Promise<void> => {
    if (drainingQueue.has(threadId)) return;
    drainingQueue.add(threadId);
    try {
      for (;;) {
        const items = repos.threadQueue.listByThread(threadId);
        if (items.length === 0) return;
        const next = items[0]!;
        if (!repos.threadQueue.delete(next.id)) return;
        const remaining = repos.threadQueue.listByThread(threadId);
        broadcastAll({ type: "queue_updated", threadId, items: remaining });
        if (!repos.threads.get(threadId)) return;
        let resolved: ReturnType<AttachmentStore["resolveForMessage"]>;
        try {
          resolved = attachmentStore.resolveForMessage(threadId, next.attachmentIds);
        } catch (e) {
          const rec = repos.threadEvents.append(threadId, "system", {
            type: "error",
            message: e instanceof Error ? e.message : String(e),
          });
          broadcastThread(rec);
          continue;
        }
        try {
          await sessionManager.sendMessage(threadId, next.text, {
            attachments: resolved,
            attachmentContext: formatAttachmentContext(resolved),
            ...(next.actorId === "system" ? { skipUserMessage: true } : {}),
          });
        } catch (e) {
          const rec = repos.threadEvents.append(threadId, "system", {
            type: "error",
            message: e instanceof Error ? e.message : String(e),
          });
          broadcastThread(rec);
        }
        return;
      }
    } finally {
      drainingQueue.delete(threadId);
    }
  };

  beforeTurnHandler = (threadId: string, cwd: string): void => {
    const thread = repos.threads.get(threadId);
    if (!thread?.projectId) return;
    try {
      diffGuard.captureBaseline(threadId, cwd, { projectId: thread.projectId });
    } catch {
      /* passive guard: baseline capture is best-effort */
    }
  };

  afterTurnHandler = async (threadId: string, cwd: string): Promise<void> => {
    const thread = repos.threads.get(threadId);
    if (!thread) return;
    if (thread.projectId) {
      const projectId = thread.projectId;
      try {
        if (diffGuard.hasBaseline(threadId)) {
          const activeTicket = repos.tickets
            .list({ projectId })
            .find(
              (t) =>
                t.threadId === threadId &&
                t.status !== "done" &&
                t.status !== "failed" &&
                t.status !== "blocked",
            );
          const guard = await diffGuard.checkAfterTurn({
            threadId,
            projectId,
            rootPath: cwd,
            ...(activeTicket ? { ticketId: activeTicket.id } : {}),
            actorId: "local-user",
          });
          for (const handover of guard.quarantined) {
            broadcastAll({ type: "handover_updated", handover });
          }
          if (guard.changed.length > 0 || guard.restored.length > 0) {
            scheduleGitDiffChanged(projectId);
          }
        }
      } catch {
        /* passive guard must never fail a turn */
      }
      if (orchestrationConfig.checkpointsEnabled && existsSync(cwd)) {
        try {
          await checkpoints.captureAndPrune(cwd, threadId);
        } catch {
          /* non-git cwd or transient git failure: no checkpoint */
        }
      }
    }
    await drainQueue(threadId).catch(() => undefined);
  };

  const orchestrator = new OrchestratorLoop(repos, {
    config: orchestrationConfig,
    onTicketUpdate: (ticket) => broadcastAll({ type: "ticket_updated", ticket }),
    dispatch: async (ticket, prompt) => {
      if (!ticket.threadId) return { ok: true };
      const thread = repos.threads.get(ticket.threadId);
      if (!thread) return { ok: false, error: "ticket thread not found" };
      const profile = repos.profiles.get(thread.profileId);
      if (profile) {
        await resolveSecretsAsync(profile).catch(() => undefined);
        if (profile.status === "needs_auth") {
          return { ok: false, error: `Profile "${profile.name}" is not signed in` };
        }
      }
      try {
        await sessionManager.sendMessageAndWait(thread.id, prompt);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      const updated = repos.threads.get(thread.id);
      if (updated?.status === "error" && updated.lastError) {
        return { ok: false, error: updated.lastError };
      }
      return { ok: true };
    },
  });

  subagentService = new SubagentService(
    repos,
    {
      sendMessage: (threadId, text, sendOpts) => sessionManager.sendMessage(threadId, text, sendOpts),
      cancel: (threadId) => sessionManager.cancel(threadId),
      isRunning: (threadId) => sessionManager.isRunning(threadId),
    },
    {
      worktreeHandoff,
      broadcast: (payload) => broadcastAll(payload),
      onEventPersisted: (record) => broadcastThread(record),
    },
  );

  internalMcpBridge = new InternalMcpBridge({
    repos,
    home,
    dbPath: runtimeDbPath,
    browserService,
    secretStore,
    secretRequests,
    serviceManager,
    scheduler,
    processMonitor,
    prWatcher,
    artifactStore,
    pluginLoader,
    pluginScaffoldRoot: join(home, "plugins"),
    infraTools,
    testRunService,
    healthMonitor,
    codeIndexService,
    opsHandler: opsMcpHandler,
    broadcast: (payload) => broadcastAll(payload),
    terminals,
    orchestrationConfig,
    switches,
    handovers,
    worktreeHandoff,
    orchestrator,
    subagentService,
    ...(opts.worktreesRoot ? { worktreesRoot: opts.worktreesRoot } : {}),
  });

  // Vault over allowlisted roots only (vault-service enforces realpath +
  // symlink containment); project-docs resolves through the project repo.
  const vaultService = new VaultService({
    home,
    getProjectDocsRoot: (projectId) => {
      if (!projectId) return null;
      const project = repos.projects.get(projectId);
      return project ? join(project.rootPath, "docs") : null;
    },
  });
  const vaultErrorReply = (reply: FastifyReply, e: unknown) => {
    if (e instanceof VaultError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
    const msg = e instanceof Error ? e.message : String(e);
    return reply.code(500).send(bad(500, msg));
  };
  const parseVaultSource = (raw: unknown): "vault" | "scratch" | "archive" | "project-docs" | null => {
    const p = VaultSourceSchema.safeParse(raw ?? "vault");
    return p.success ? p.data : null;
  };

  const bad = (code: number, message: string) => ({ statusCode: code, error: message });
  const parse = <T>(schema: { safeParse: (v: unknown) => { success: boolean; data?: T; error?: unknown } }, body: unknown) => schema.safeParse(body);
  const sendSecretRequestError = (reply: FastifyReply, e: unknown) => {
    if (e instanceof SecretRequestError) {
      const code = e.code === "not_found" ? 404 : 400;
      return reply.code(code).send(bad(code, e.message));
    }
    throw e;
  };

  app.get("/api/harnesses", async () => bridgeList(bridges));
  app.get("/api/harnesses/versions", async () => getHarnessVersions({ noticeStore: harnessNoticeStore }));
  app.get("/api/app/update-check", async (req) => {
    const query = req.query as { refresh?: string } | undefined;
    const refresh = query?.refresh === "1" || query?.refresh === "true";
    return checkAppUpdate({ refresh });
  });
  app.post("/api/harnesses/update-all", async (req, reply) => {
    const batch = await updateAllHarnesses({ noticeStore: harnessNoticeStore });
    auditLog(repos, req, "harness.update_all", { type: "harness", id: "all" }, batch.ok ? "ok" : "error", {
      count: batch.results.length,
      succeeded: batch.results.filter((r) => r.ok).length,
      failed: batch.results.filter((r) => !r.ok).length,
    });
    return reply.code(batch.ok ? 200 : 207).send(batch);
  });
  app.post("/api/harnesses/:harnessId/update", async (req, reply) => {
    const { harnessId } = req.params as { harnessId: string };
    const spec = findHarnessUpdateSpec(harnessId);
    if (!spec) return reply.code(400).send(bad(400, `unsupported harness: ${harnessId}`));
    const result = await updateHarness(harnessId, { noticeStore: harnessNoticeStore });
    auditLog(repos, req, "harness.update", { type: "harness", id: harnessId }, result.ok ? "ok" : "error", {
      previousVersion: result.previousVersion,
      newVersion: result.newVersion,
      exitCode: result.exitCode,
    });
    return reply.code(result.ok ? 200 : 502).send(result);
  });
  app.get("/api/health", async () => ({ ok: true, secretBackend: secretStore.backend() }));

  // ---- Waitlist (Phase T8) ----
  app.post("/api/waitlist", async (req, reply) => {
    const p = parse(WaitlistSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid waitlist signup payload"));
    const data = p.data!;
    const added = repos.waitlist.add({
      email: data.email,
      ...(data.source !== undefined ? { source: data.source } : {}),
    });
    return { ok: true as const, duplicate: added.duplicate };
  });
  const isDesktopLoopback = (req: {
    headers: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string | null };
    raw?: { socket?: { remoteAddress?: string | null } };
  }): boolean =>
    mobileAuth.isDesktopAllowed({
      headers: req.headers,
      socketRemoteAddress: req.raw?.socket?.remoteAddress ?? req.socket?.remoteAddress ?? undefined,
    });
  app.get("/api/waitlist/count", async (req, reply) => {
    if (!isDesktopLoopback(req)) return reply.code(403).send(bad(403, "waitlist count is loopback-only"));
    return { count: repos.waitlist.count() };
  });

  // ---- Admin DB maintenance + audit trail (loopback-only) ----
  const backupsDir = resolve(home, "backups");
  app.get("/api/admin/db/status", async (req, reply) => {
    if (!isDesktopLoopback(req)) return reply.code(403).send(bad(403, "admin endpoints are loopback-only"));
    return getDbStatus(repos.db, runtimeDbPath);
  });
  app.post("/api/admin/db/integrity-check", async (req, reply) => {
    if (!isDesktopLoopback(req)) return reply.code(403).send(bad(403, "admin endpoints are loopback-only"));
    return runDbIntegrityCheck(repos.db);
  });
  app.post("/api/admin/db/backup", async (req, reply) => {
    if (!isDesktopLoopback(req)) return reply.code(403).send(bad(403, "admin endpoints are loopback-only"));
    const p = parse(AdminDbBackupInputSchema, req.body ?? {});
    if (!p.success) {
      auditLog(repos, req, "db.backup", { type: "database", id: "sqlite" }, "error", {
        reason: "invalid_payload",
      });
      return reply.code(400).send(bad(400, "invalid database backup payload"));
    }
    const data = p.data!;
    const filename = data.filename ?? `noodlecup-${new Date().toISOString().replace(/[:.]/g, "-")}.db`;
    // Schema restricts to safe filename chars; belt-and-suspenders containment.
    if (filename.includes("/") || filename.includes("\\") || filename.includes("\u0000")) {
      auditLog(repos, req, "db.backup", { type: "database", id: "sqlite" }, "error", {
        reason: "invalid_filename",
      });
      return reply.code(400).send(bad(400, "invalid backup filename"));
    }
    const dest = resolve(backupsDir, filename);
    if (!dest.startsWith(backupsDir + sep)) {
      auditLog(repos, req, "db.backup", { type: "database", id: "sqlite" }, "error", {
        reason: "invalid_filename",
      });
      return reply.code(400).send(bad(400, "invalid backup filename"));
    }
    try {
      const result = backupSqliteDb(repos.db, dest, { overwrite: data.overwrite === true });
      auditLog(repos, req, "db.backup", { type: "database", id: "sqlite" }, "ok", {
        filename,
        sizeBytes: result.sizeBytes,
        overwrite: data.overwrite === true,
      });
      return result;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const status = /already exists/i.test(msg)
        ? 409
        : /required|invalid|must differ|must be a file/i.test(msg)
          ? 400
          : 500;
      const payload = safeErrorResponse(e, status);
      auditLog(repos, req, "db.backup", { type: "database", id: "sqlite" }, "error", {
        filename,
        reason: payload.error,
      });
      return reply.code(status).send(payload);
    }
  });
  app.post("/api/admin/db/prune", async (req, reply) => {
    if (!isDesktopLoopback(req)) return reply.code(403).send(bad(403, "admin endpoints are loopback-only"));
    const p = parse(AdminDbPruneInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid database prune payload"));
    const data = p.data!;
    const result = pruneRetentionTables(repos.db, {
      ...(data.maxAuditRows !== undefined ? { maxAuditRows: data.maxAuditRows } : {}),
      ...(data.maxAuditAgeDays !== undefined ? { maxAuditAgeDays: data.maxAuditAgeDays } : {}),
      ...(data.maxResolvedSecretAgeDays !== undefined ? { maxResolvedSecretAgeDays: data.maxResolvedSecretAgeDays } : {}),
    });
    auditLog(repos, req, "db.prune", { type: "database", id: "sqlite" }, "ok", {
      maxAuditRows: data.maxAuditRows ?? null,
      maxAuditAgeDays: data.maxAuditAgeDays ?? null,
      maxResolvedRequestAgeDays: data.maxResolvedSecretAgeDays ?? null,
      deletedAuditEvents: result.deletedAuditEvents,
      deletedRequests: result.deletedSecretRequests,
    });
    return result;
  });
  app.get("/api/admin/audit", async (req, reply) => {
    if (!isDesktopLoopback(req)) return reply.code(403).send(bad(403, "admin endpoints are loopback-only"));
    const q = req.query as { action?: string; outcome?: string; limit?: string; beforeCreatedAt?: string };
    const filter: { action?: string; outcome?: "ok" | "denied" | "error"; limit?: number; beforeCreatedAt?: number } = {};
    if (typeof q.action === "string" && q.action.trim().length > 0) filter.action = q.action.trim();
    if (typeof q.outcome === "string" && q.outcome.trim().length > 0) {
      const parsedOutcome = AuditOutcomeSchema.safeParse(q.outcome.trim());
      if (!parsedOutcome.success) return reply.code(400).send(bad(400, "invalid audit outcome filter"));
      filter.outcome = parsedOutcome.data;
    }
    if (typeof q.limit === "string" && q.limit.trim().length > 0) {
      const n = Number(q.limit);
      if (!Number.isFinite(n) || n <= 0) return reply.code(400).send(bad(400, "invalid audit limit"));
      filter.limit = Math.floor(n);
    }
    if (typeof q.beforeCreatedAt === "string" && q.beforeCreatedAt.trim().length > 0) {
      const n = Number(q.beforeCreatedAt);
      if (!Number.isFinite(n)) return reply.code(400).send(bad(400, "invalid beforeCreatedAt filter"));
      filter.beforeCreatedAt = Math.floor(n);
    }
    return repos.auditEvents.list(filter);
  });

  // Settings → Threads (server-persisted, runtime-enforced)
  app.get("/api/settings/threads", async () => repos.threadSettings.get());
  app.put("/api/settings/threads", async (req, reply) => {
    const p = parse(ThreadSettingsSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid thread settings payload"));
    const saved = repos.threadSettings.put(p.data!);
    broadcastAll({ type: "settings_threads", settings: saved });
    return saved;
  });

  // Projects
  app.get("/api/projects", async () => repos.projects.list());
  app.post("/api/projects", async (req, reply) => {
    const p = parse(CreateProjectSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid project payload"));
    try {
      const created = repos.projects.create(p.data!);
      return reply.code(201).send(created);
    } catch { return reply.code(409).send(bad(409, "project rootPath already exists")); }
  });
  app.post("/api/projects/clone", async (req, reply) => {
    const p = parse(CloneProjectInputSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid clone payload"));
    const settings = repos.threadSettings.get();
    const baseDir = p.data!.baseDir && p.data!.baseDir.trim()
      ? p.data!.baseDir.trim()
      : settings.projectStartDir.trim() || "~";
    const cloned = await cloneRepository({
      url: p.data!.url,
      baseDir,
      cloneIntoHostFolders: settings.cloneIntoHostFolders,
      ...(opts.gitCloneRunner ? { runGit: opts.gitCloneRunner } : {}),
    });
    if (!cloned.ok) {
      return reply.code(cloned.status).send(bad(cloned.status, cloned.error));
    }
    try {
      const created = repos.projects.create({
        name: p.data!.name?.trim() || cloned.repoName,
        rootPath: cloned.destPath,
      });
      return reply.code(201).send(created);
    } catch {
      return reply.code(409).send(bad(409, "project rootPath already exists"));
    }
  });
  app.patch("/api/projects/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchProjectSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid project payload"));
    if (!p.data!.name && !p.data!.rootPath) return reply.code(400).send(bad(400, "nothing to update"));
    try {
      const updated = repos.projects.patch(id, p.data!);
      return updated ? updated : reply.code(404).send(bad(404, "project not found"));
    } catch { return reply.code(409).send(bad(409, "project rootPath already exists")); }
  });
  app.delete("/api/projects/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    for (const t of repos.threads.list(id)) {
      await sessionManager.close(t.id).catch(() => {});
      try { attachmentStore.deleteThreadAttachments(t.id); } catch { /* best-effort */ }
    }
    // The project's browser session (if any) goes away with it.
    await browserService.evict(id).catch(() => {});
    return repos.projects.delete(id) ? reply.code(204).send() : reply.code(404).send(bad(404, "project not found"));
  });
  // Local git branches + current HEAD for a project root (non-git dirs are fine).
  app.get("/api/projects/:id/git/branches", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    return listProjectGitBranches(project.rootPath);
  });

  // Full git state for a project root: branch, dirty summary, ahead/behind,
  // linked-worktree detection, and local branches.
  app.get("/api/projects/:id/git/status", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    return getGitStatus(project.rootPath);
  });

  // Switch branches. Only ever a plain checkout: a dirty working tree is
  // refused with 409 rather than discarded.
  app.post("/api/projects/:id/git/checkout", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const p = parse(GitCheckoutInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid git checkout payload"));
    if (!(await isCleanWorkingTree(project.rootPath))) {
      return reply.code(409).send(bad(409, "Working tree has uncommitted changes. Commit or stash before switching branches."));
    }
    const result = await checkoutBranch(project.rootPath, p.data!.branch);
    if (!result.ok) return reply.code(400).send(bad(400, result.error));
    return reply.code(200).send(await getGitStatus(project.rootPath));
  });

  // Create a local branch, checking it out unless `checkout: false`. Never
  // `--force`: git's own duplicate-name error surfaces as 400.
  app.post("/api/projects/:id/git/branches", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const p = parse(GitCreateBranchInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid git branch payload"));
    const result = await createBranch(project.rootPath, p.data!.name, p.data!.checkout ?? true);
    if (!result.ok) return reply.code(400).send(bad(400, result.error));
    return reply.code(201).send(await getGitStatus(project.rootPath));
  });

  // Read-only git info for a project (branch, detached HEAD).
  app.get("/api/projects/:id/git", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    return getProjectGitInfo(project.rootPath);
  });

  // Working-tree diff for a project root: porcelain status + numstat counts +
  // bounded patches. Huge diffs degrade to `truncated: true`, never blow up.
  app.get("/api/projects/:id/git/diff", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    return getProjectGitDiff(project.rootPath);
  });

  // History graph for a project root: topo-ordered commits, branches, and
  // worktrees. Non-integer limits and invalid branch names are 400; non-git
  // folders return an honest `{ isGitRepo: false, ... }` payload.
  app.get("/api/projects/:id/git/graph", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const query = req.query as { limit?: string; branch?: string };
    let limit: number | undefined;
    if (query.limit !== undefined && query.limit !== "") {
      limit = Number.parseInt(query.limit, 10);
      if (!Number.isFinite(limit)) return reply.code(400).send(bad(400, "invalid limit: must be an integer"));
    }
    if (query.branch !== undefined && query.branch !== "" && validateBranchName(query.branch) !== null) {
      return reply.code(400).send(bad(400, validateBranchName(query.branch) ?? "invalid branch name"));
    }
    const result = await getProjectGitGraph(project.rootPath, {
      ...(limit !== undefined ? { limit } : {}),
      ...(query.branch ? { branch: query.branch } : {}),
    });
    if (!result.ok) return reply.code(400).send(bad(400, result.error));
    return result.graph;
  });

  // Pull requests for a project root (read-only `gh pr list`, 60s cache):
  // honest `{ available: false, reason }` when gh is missing/unauthenticated
  // or the repo is not on GitHub — PRs are never fabricated.
  app.get("/api/projects/:id/git/prs", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const query = req.query as { refresh?: string };
    if (query.refresh !== undefined && query.refresh !== "" && query.refresh !== "0" && query.refresh !== "1") {
      return reply.code(400).send(bad(400, "invalid refresh: use 0 or 1"));
    }
    return listProjectPullRequests(project.rootPath, { refresh: query.refresh === "1" });
  });

  // Single-commit detail: metadata, refs, changed files, bounded patch.
  // Invalid (non-hex) hashes are 400 before any git call; unknown commits 404.
  app.get("/api/projects/:id/git/commits/:hash", async (req, reply) => {
    const { id, hash } = req.params as { id: string; hash: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const result = await getCommitDetail(project.rootPath, hash);
    if (!result.ok) {
      const status = result.code === "invalid_hash" ? 400 : result.code === "not_found" ? 404 : 400;
      return reply.code(status).send(bad(status, result.error));
    }
    return result.detail;
  });

  // Launch an external app (VS Code / Cursor / Zed / OS file manager) on the
  // project root or a traversal-safe file:line:col target (Phase T9 D1).
  app.post("/api/projects/:id/open-in", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const p = parse(OpenInAppInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid open-in payload"));
    const data = p.data!;
    const result = openProjectInApp(project.rootPath, data.app, {
      ...(data.path !== undefined ? { path: data.path } : {}),
      ...(data.line !== undefined ? { line: data.line } : {}),
      ...(data.column !== undefined ? { column: data.column } : {}),
    });
    if (!result.ok) return reply.code(result.statusCode).send(bad(result.statusCode, result.error));
    return reply.code(200).send({ ok: true as const, app: result.app });
  });
  app.post("/api/threads/:id/open-in", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    const project = thread.projectId ? repos.projects.get(thread.projectId) : null;
    const ticket = thread.projectId
      ? repos.tickets.list({ projectId: thread.projectId }).find((t) => t.threadId === id && t.worktreePath)
      : undefined;
    const rootPath = ticket?.worktreePath ?? project?.rootPath ?? null;
    const p = parse(OpenInAppInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid open-in payload"));
    const data = p.data!;
    const hasAbsolutePath = typeof data.path === "string" && isAbsolute(data.path);
    if (!rootPath && !hasAbsolutePath) {
      return reply.code(404).send(bad(404, "thread has no project or worktree path"));
    }
    const result = openProjectInApp(rootPath ?? "", data.app, {
      ...(data.path !== undefined ? { path: data.path } : {}),
      ...(data.line !== undefined ? { line: data.line } : {}),
      ...(data.column !== undefined ? { column: data.column } : {}),
    });
    if (!result.ok) return reply.code(result.statusCode).send(bad(result.statusCode, result.error));
    return reply.code(200).send({ ok: true as const, app: result.app });
  });

  // Device folder browser — directories only, never file contents.
  app.get("/api/fs/list", async (req, reply) => {
    const q = req.query as { path?: string; showHidden?: string };
    const showHidden = q.showHidden === "1" || q.showHidden === "true";
    try {
      return await listDirectories(q.path && q.path.length > 0 ? q.path : undefined, showHidden);
    } catch (e) {
      if (e instanceof FsBrowserError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      return reply.code(500).send(bad(500, "failed to list directory"));
    }
  });
  app.post("/api/fs/mkdir", async (req, reply) => {
    const p = parse(FsMkdirSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid mkdir payload"));
    try {
      const created = await createDirectory(p.data!.parentPath, p.data!.name);
      return reply.code(201).send(created);
    } catch (e) {
      if (e instanceof FsBrowserError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      return reply.code(500).send(bad(500, "failed to create directory"));
    }
  });

  // ---- Live browser agent (blueprint §4) ----
  // Policy errors → 400 with the policy code; unknown tabs → 404; a missing
  // Chrome/Chromium → 503; any other driver failure → 502. Never a crash.
  const browserErrorReply = (reply: FastifyReply, e: unknown) => {
    if (e instanceof BrowserPolicyError) {
      return reply.code(400).send({ statusCode: 400, error: e.message, code: e.code });
    }
    const msg = e instanceof Error ? e.message : String(e);
    if (/Unknown browser tab/.test(msg)) return reply.code(404).send(bad(404, msg));
    if (/No Chrome\/Chromium executable found/.test(msg)) return reply.code(503).send(bad(503, msg));
    if (/is gated|requires permission|not supported by the current browser driver/.test(msg)) {
      return reply.code(403).send(bad(403, msg));
    }
    if (/only available while the Noodlecup desktop app/.test(msg)) {
      return reply.code(503).send(bad(503, msg));
    }
    if (/no open browser session/.test(msg)) return reply.code(409).send(bad(409, msg));
    return reply.code(502).send(bad(502, msg));
  };

  // Full live-session state (tabs + paused/streaming flags). Never launches a
  // browser: an empty tab list simply means no driver exists yet.
  app.get("/api/browser/tabs", async (req) => {
    const q = req.query as { session?: string };
    return browserService.getState(normalizeSessionKey(q.session));
  });

  app.post("/api/browser/open", async (req, reply) => {
    const p = parse(BrowserOpenInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid browser open payload"));
    const session = normalizeSessionKey(p.data!.session);
    try {
      const tab = await browserService.open(session, p.data!.url, {
        ...(p.data!.newTab !== undefined ? { newTab: p.data!.newTab } : {}),
      });
      return reply.code(201).send({ session, tab });
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  app.post("/api/browser/navigate", async (req, reply) => {
    const p = parse(BrowserNavigateInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid browser navigate payload"));
    const { url, back, forward, reload, tabId, session: rawSession } = p.data!;
    if (url === undefined && !back && !forward && !reload) {
      return reply.code(400).send(bad(400, "navigate requires url, back, forward, or reload"));
    }
    const session = normalizeSessionKey(rawSession);
    try {
      const tab = await browserService.navigate(session, {
        ...(tabId !== undefined ? { tabId } : {}),
        ...(url !== undefined ? { url } : {}),
        ...(back !== undefined ? { back } : {}),
        ...(forward !== undefined ? { forward } : {}),
        ...(reload !== undefined ? { reload } : {}),
      });
      return reply.code(200).send({ session, tab });
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  app.post("/api/browser/close", async (req, reply) => {
    const p = parse(BrowserCloseInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid browser close payload"));
    const session = normalizeSessionKey(p.data!.session);
    try {
      await browserService.closeTab(session, p.data!.tabId);
      return reply.code(204).send();
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  // Ends a human Take Over: the paused flag clears and watchers are told.
  app.post("/api/browser/takeover/resume", async (req, reply) => {
    const p = parse(BrowserTakeoverResumeInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid takeover resume payload"));
    const session = normalizeSessionKey(p.data!.session);
    await browserService.resumeTakeover(session);
    return reply.code(200).send({ ok: true as const, session, paused: false });
  });

  // Viewport presets (desktop / mobile 390x844 @2x + touch / fullscreen).
  app.post("/api/browser/viewport", async (req, reply) => {
    const p = parse(BrowserViewportInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid browser viewport payload"));
    const { session: rawSession, tabId, mode, width, height } = p.data!;
    const session = normalizeSessionKey(rawSession);
    try {
      await browserService.setViewport(session, {
        mode,
        ...(tabId !== undefined ? { tabId } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
      });
      return reply.code(200).send({ ok: true as const, session, mode });
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  // Zero-latency UI inspection mirrors the MCP tools over HTTP.
  app.get("/api/browser/console-logs", async (req, reply) => {
    const q = req.query as { session?: string; tabId?: string; limit?: string };
    const session = normalizeSessionKey(q.session);
    const limit = q.limit !== undefined ? Number(q.limit) : undefined;
    try {
      const logs = await browserService.consoleLogs(session, {
        ...(q.tabId ? { tabId: q.tabId } : {}),
        ...(limit !== undefined && Number.isFinite(limit) ? { limit: Math.max(1, Math.min(500, Math.floor(limit))) } : {}),
      });
      return reply.code(200).send({ session, logs });
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  app.get("/api/browser/network-errors", async (req, reply) => {
    const q = req.query as { session?: string; tabId?: string; limit?: string };
    const session = normalizeSessionKey(q.session);
    const limit = q.limit !== undefined ? Number(q.limit) : undefined;
    try {
      const errors = await browserService.networkErrors(session, {
        ...(q.tabId ? { tabId: q.tabId } : {}),
        ...(limit !== undefined && Number.isFinite(limit) ? { limit: Math.max(1, Math.min(500, Math.floor(limit))) } : {}),
      });
      return reply.code(200).send({ session, errors });
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  app.post("/api/browser/computed-styles", async (req, reply) => {
    const p = parse(BrowserComputedStylesInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid computed styles payload"));
    const session = normalizeSessionKey(p.data!.session);
    try {
      const result = await browserService.computedStyles(
        session,
        p.data!.selector,
        p.data!.properties ?? [],
        p.data!.tabId ? { tabId: p.data!.tabId } : {},
      );
      return reply.code(200).send({ session, ...result });
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  app.post("/api/browser/offscreen-scrape", async (req, reply) => {
    const p = parse(BrowserOffscreenScrapeInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid offscreen scrape payload"));
    const session = normalizeSessionKey(p.data!.session);
    try {
      const result = await browserService.scrapeOffscreen(session, {
        url: p.data!.url,
        ...(p.data!.partition ? { partition: p.data!.partition } : {}),
        ...(p.data!.timeoutMs !== undefined ? { timeoutMs: p.data!.timeoutMs } : {}),
        ...(p.data!.includeHtml !== undefined ? { includeHtml: p.data!.includeHtml } : {}),
        ...(p.data!.maxChars !== undefined ? { maxChars: p.data!.maxChars } : {}),
      });
      return reply.code(200).send({ session, ...result });
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  app.post("/api/browser/playwright", async (req, reply) => {
    const p = parse(BrowserPlaywrightInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid playwright payload"));
    const session = normalizeSessionKey(p.data!.session);
    try {
      const result = await browserService.runPlaywright(
        session,
        p.data!.script,
        p.data!.tabId ? { tabId: p.data!.tabId } : {},
      );
      return reply.code(200).send({ session, result });
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  // Per-project browser policy store. `:id` resolves to an existing project or
  // the literal "default" live-session key; anything else is a clean 404.
  const resolvePolicySession = (id: string): string | null => {
    if (repos.projects.get(id)) return normalizeSessionKey(id);
    if (id === DEFAULT_BROWSER_SESSION) return DEFAULT_BROWSER_SESSION;
    return null;
  };
  app.get("/api/projects/:id/browser-policy", async (req, reply) => {
    const { id } = req.params as { id: string };
    const session = resolvePolicySession(id);
    if (!session) return reply.code(404).send(bad(404, "project not found"));
    return browserService.getPolicy(session);
  });
  app.put("/api/projects/:id/browser-policy", async (req, reply) => {
    const { id } = req.params as { id: string };
    const session = resolvePolicySession(id);
    if (!session) return reply.code(404).send(bad(404, "project not found"));
    const p = parse(BrowserPolicySchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid browser policy payload"));
    try {
      const saved = await browserService.putPolicy(session, p.data!);
      return reply.code(200).send(saved);
    } catch (e) {
      return browserErrorReply(reply, e);
    }
  });

  // ---- Browser Agent Phase 4: usage, recipes, optional extension bridge ----

  const extensionStatus = () => ({
    ...extensionBridgeHub.getStatus(),
    driverSource: browserService.getDriverSource(),
  });

  app.get("/api/browser/usage", async () => browserService.getUsage());

  app.get("/api/browser/recipes", async (req) => {
    const q = req.query as { projectId?: string };
    return repos.browserRecipes.list(q.projectId && q.projectId.length > 0 ? q.projectId : undefined);
  });
  app.post("/api/browser/recipes", async (req, reply) => {
    const p = parse(CreateBrowserRecipeSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid browser recipe payload"));
    if (p.data!.projectId && !repos.projects.get(p.data!.projectId)) {
      return reply.code(404).send(bad(404, "project not found"));
    }
    try {
      return reply.code(201).send(repos.browserRecipes.create(p.data!));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return reply.code(400).send(bad(400, msg));
    }
  });
  app.patch("/api/browser/recipes/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(UpdateBrowserRecipeSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid browser recipe payload"));
    if (p.data!.projectId && !repos.projects.get(p.data!.projectId)) {
      return reply.code(404).send(bad(404, "project not found"));
    }
    try {
      const updated = repos.browserRecipes.update(id, p.data!);
      return updated ? updated : reply.code(404).send(bad(404, "browser recipe not found"));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return reply.code(400).send(bad(400, msg));
    }
  });
  app.delete("/api/browser/recipes/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    return repos.browserRecipes.delete(id) ? reply.code(204).send() : reply.code(404).send(bad(404, "browser recipe not found"));
  });

  // One-time pairing token for the optional MV3 extension (loopback-only).
  app.post("/api/browser/extension/pair", async (req, reply) => {
    if (!isDesktopLoopback(req)) {
      return reply.code(403).send(bad(403, "extension pairing is loopback-only"));
    }
    const token = extensionBridgeHub.createPairingToken();
    return reply.code(200).send({
      token,
      wsUrl: BRIDGE_DEFAULT_SERVER_URL,
      expiresInSec: EXTENSION_PAIRING_TTL_SEC,
    });
  });
  app.get("/api/browser/extension/status", async () => extensionStatus());
  app.post("/api/browser/extension/disconnect", async (_req, reply) => {
    await extensionBridgeHub.disconnect();
    return reply.code(200).send({ ok: true as const, ...extensionStatus() });
  });
  app.post("/api/browser/extension/driver", async (req, reply) => {
    const p = parse(BrowserExtensionDriverSourceInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid browser driver source payload"));
    if (!browserService.setDriverSource(p.data!.source)) {
      return reply.code(409).send(bad(409, "extension is not connected"));
    }
    return reply.code(200).send(extensionStatus());
  });

  // ---- Notes (Google-Keep-style lightweight notes) ----
  app.get("/api/notes", async (req) => {
    const q = req.query as { archived?: string; tag?: string; q?: string; projectId?: string };
    // archived: absent → unarchived only; "true" → archived only; "false"/"all" → everything.
    const archived =
      q.archived === undefined ? undefined : q.archived === "true" ? true : q.archived === "all" ? false : false;
    return repos.notes.list({
      ...(q.archived !== undefined ? { archived } : {}),
      ...(q.tag ? { tag: q.tag } : {}),
      ...(q.q ? { q: q.q } : {}),
      ...(q.projectId ? { projectId: q.projectId } : {}),
    });
  });
  app.post("/api/notes", async (req, reply) => {
    const p = parse(CreateNoteSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid note payload"));
    if (p.data!.projectId && !repos.projects.get(p.data!.projectId)) {
      return reply.code(404).send(bad(404, "project not found"));
    }
    try {
      return reply.code(201).send(repos.notes.create(p.data!));
    } catch (e) {
      return reply.code(400).send(bad(400, e instanceof Error ? e.message : String(e)));
    }
  });
  app.patch("/api/notes/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchNoteSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid note payload"));
    if (p.data!.projectId && !repos.projects.get(p.data!.projectId)) {
      return reply.code(404).send(bad(404, "project not found"));
    }
    try {
      const updated = repos.notes.patch(id, p.data!);
      return updated ? updated : reply.code(404).send(bad(404, "note not found"));
    } catch (e) {
      return reply.code(400).send(bad(400, e instanceof Error ? e.message : String(e)));
    }
  });
  app.delete("/api/notes/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    return repos.notes.delete(id) ? reply.code(204).send() : reply.code(404).send(bad(404, "note not found"));
  });

  // ---- Old Session Importer (docs/session-import-blueprint.md §4) ----
  // Read-only scans + idempotent imports of local Pi/OpenCode/Antigravity
  // sessions. Callers only pass { source, id }; the importer re-resolves ids
  // inside allowlisted roots — arbitrary paths are never accepted.
  const activeSessionImports = new Set<string>();
  app.get("/api/sessions/import/scan", async (req, reply) => {
    const p = parse(SessionImportScanQuerySchema, req.query ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid scan query"));
    try {
      return await scanLocalSessionsAsync({ repos, source: p.data!.source, limit: p.data!.limit });
    } catch (e) {
      return reply.code(500).send(bad(500, safeErrorResponse(e).error));
    }
  });
  app.get("/api/sessions/import/preview", async (req, reply) => {
    const p = parse(SessionImportPreviewQuerySchema, req.query ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid preview query"));
    try {
      const preview = previewLocalSession({ repos, source: p.data!.source, id: p.data!.id });
      if (!preview) return reply.code(404).send(bad(404, "session not found"));
      return preview;
    } catch (e) {
      return reply.code(500).send(bad(500, safeErrorResponse(e).error));
    }
  });
  app.post("/api/sessions/import", async (req, reply) => {
    const p = parse(SessionImportInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid import payload"));
    const body = p.data!;
    const itemKeys = body.items.map((item) => `${item.source}:${item.id}`);
    const busyKey = itemKeys.find((k) => activeSessionImports.has(k));
    if (busyKey) {
      return reply.code(409).send(bad(409, "import or subagent sync already running for this thread"));
    }
    for (const k of itemKeys) activeSessionImports.add(k);
    let result;
    try {
      result = await importSessions({
        repos,
        items: body.items,
        projectId: body.projectId ?? null,
        profileId: body.profileId ?? null,
        includeSubagents: body.includeSubagents,
        forkMode: body.forkMode,
      });
    } finally {
      for (const k of itemKeys) activeSessionImports.delete(k);
    }
    // Audit: counts only — never message bodies (blueprint §3.3).
    auditLog(repos, req, "session.import", { type: "thread", id: result.threadIds[0] ?? null }, result.failed === 0 ? "ok" : "error", {
      requested: body.items.length,
      imported: result.imported,
      skippedAlreadyImported: result.skippedAlreadyImported,
      backfilledSubagents: result.backfilledSubagents,
      repairedImports: result.repairedImports,
      repairedEvents: result.repairedEvents,
      failed: result.failed,
      subagents: result.subagentThreadIds.length,
      forkMode: body.forkMode,
    });
    return {
      imported: result.imported,
      skippedAlreadyImported: result.skippedAlreadyImported,
      backfilledSubagents: result.backfilledSubagents,
      repairedImports: result.repairedImports,
      repairedEvents: result.repairedEvents,
      failed: result.failed,
      threadIds: result.threadIds,
      subagentThreadIds: result.subagentThreadIds,
      failures: result.failures,
    };
  });

  // ---- Vault (Obsidian-style local markdown vault; allowlisted roots only) ----
  app.get("/api/vault/tree", async (req, reply) => {
    const q = req.query as { source?: string; projectId?: string; includeArchived?: string };
    const source = parseVaultSource(q.source);
    if (!source) return reply.code(400).send(bad(400, "invalid vault source"));
    try {
      return await vaultService.getTree(source, {
        projectId: q.projectId,
        includeArchived: q.includeArchived === "1" || q.includeArchived === "true",
      });
    } catch (e) {
      return vaultErrorReply(reply, e);
    }
  });
  app.get("/api/vault/file", async (req, reply) => {
    const q = req.query as { source?: string; path?: string; projectId?: string };
    const source = parseVaultSource(q.source);
    if (!source) return reply.code(400).send(bad(400, "invalid vault source"));
    if (!q.path) return reply.code(400).send(bad(400, "path is required"));
    try {
      return await vaultService.getFile(source, q.path, q.projectId);
    } catch (e) {
      return vaultErrorReply(reply, e);
    }
  });
  app.put("/api/vault/file", async (req, reply) => {
    const p = parse(PutVaultFileSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid vault file payload"));
    try {
      const saved = await vaultService.putFile(p.data!.source, p.data!.path, p.data!.content, p.data!.projectId);
      return reply.code(200).send(saved);
    } catch (e) {
      return vaultErrorReply(reply, e);
    }
  });
  app.post("/api/vault/archive", async (req, reply) => {
    const p = parse(VaultArchiveInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid vault archive payload"));
    try {
      return await vaultService.archiveFile(p.data!.source, p.data!.path, {
        projectId: p.data!.projectId,
        confirm: p.data!.confirm === true,
      });
    } catch (e) {
      return vaultErrorReply(reply, e);
    }
  });
  app.post("/api/vault/restore", async (req, reply) => {
    const p = parse(VaultRestoreInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid vault restore payload"));
    const body = (req.body ?? {}) as { projectId?: string };
    try {
      return await vaultService.restoreFile(p.data!.path, {
        projectId: body.projectId,
        confirm: p.data!.confirm === true,
      });
    } catch (e) {
      return vaultErrorReply(reply, e);
    }
  });
  app.delete("/api/vault/file", async (req, reply) => {
    const q = req.query as { source?: string; path?: string; projectId?: string; confirm?: string };
    const source = parseVaultSource(q.source);
    if (!source) return reply.code(400).send(bad(400, "invalid vault source"));
    if (!q.path) return reply.code(400).send(bad(400, "path is required"));
    try {
      await vaultService.deleteFile(source, q.path, {
        projectId: q.projectId,
        confirm: q.confirm === "1" || q.confirm === "true",
      });
      return reply.code(204).send();
    } catch (e) {
      return vaultErrorReply(reply, e);
    }
  });

  // Profiles
  app.get("/api/profiles", async () => repos.profiles.list());
  app.post("/api/profiles", async (req, reply) => {
    const p = parse(CreateProfileSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid profile payload"));
    if (!bridges[p.data!.harnessId]) return reply.code(400).send(bad(400, `unknown harness: ${p.data!.harnessId}`));
    const created = repos.profiles.create(p.data!);
    const credentialDir = p.data!.credentialDir ?? join(home, "profiles", created.id);
    const patched = repos.profiles.patch(created.id, { credentialDir }) ?? created;
    await mkdir(credentialDir, { recursive: true }).catch(() => {});
    return reply.code(201).send(patched);
  });
  app.patch("/api/profiles/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchProfileSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid profile payload"));
    const updated = repos.profiles.patch(id, p.data!);
    return updated ? updated : reply.code(404).send(bad(404, "profile not found"));
  });
  app.delete("/api/profiles/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { cascade?: string; reassignTo?: string };
    const cascade = q.cascade === "1" || q.cascade === "true";
    const reassignTo = typeof q.reassignTo === "string" && q.reassignTo.trim() ? q.reassignTo.trim() : undefined;
    if (cascade && reassignTo) {
      return reply.code(400).send(bad(400, "cannot combine cascade and reassignTo"));
    }
    if (reassignTo && reassignTo === id) {
      return reply.code(400).send(bad(400, "cannot reassign threads to the profile being deleted"));
    }
    const profile = repos.profiles.get(id);
    if (!profile) return reply.code(404).send(bad(404, "profile not found"));
    if (reassignTo && !repos.profiles.get(reassignTo)) {
      return reply.code(404).send(bad(404, "target profile not found"));
    }
    const dependentThreads = repos.threads.listByProfile(id);
    if (dependentThreads.length > 0 && !cascade && !reassignTo) {
      return reply.code(409).send({
        statusCode: 409,
        error: `Profile is used by ${dependentThreads.length} thread(s). Choose a target account to reassign them or confirm cascade delete.`,
        threadCount: dependentThreads.length,
      });
    }
    for (const t of dependentThreads) {
      await sessionManager.close(t.id).catch(() => {});
      if (cascade) {
        try { attachmentStore.deleteThreadAttachments(t.id); } catch { /* best-effort */ }
      }
    }
    const deleted = repos.profiles.delete(id, reassignTo ? { reassignToProfileId: reassignTo } : { cascade });
    if (!deleted) return reply.code(404).send(bad(404, "profile not found"));
    if (profile.secretRef) await secretStore.delete(profile.secretRef).catch(() => {});
    secretCache.delete(id);
    if (reassignTo) {
      for (const t of dependentThreads) {
        const updated = repos.threads.get(t.id);
        if (updated) broadcastAll({ type: "thread_updated", thread: updated });
      }
    }
    return reply.code(204).send();
  });
  app.post("/api/profiles/:id/secret", async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = repos.profiles.get(id);
    if (!profile) return reply.code(404).send(bad(404, "profile not found"));
    const p = parse(SecretInputSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid secret payload"));
    const trimmedSecret = p.data!.secret.trim();
    if (!trimmedSecret) return reply.code(400).send(bad(400, "secret cannot be empty"));
    const ref = profile.secretRef ?? `profile:${id}:secret`;
    if (!profile.secretRef) repos.profiles.patch(id, { secretRef: ref });
    await secretStore.set(ref, trimmedSecret);
    secretCache.set(id, { [profile.envVarName ?? "API_KEY"]: trimmedSecret });
    if (profile.status !== "ready") repos.profiles.patch(id, { status: "needs_auth" });
    return { ok: true as const };
  });
  app.post("/api/profiles/:id/login", async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = repos.profiles.get(id);
    if (!profile) return reply.code(404).send(bad(404, "profile not found"));
    const bridge = bridges[profile.harnessId];
    if (!bridge) return reply.code(400).send(bad(400, "no bridge for harness"));
    const p = parse(LoginStartSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid login payload"));
    let handle: ReturnType<typeof bridge.startLogin>;
    try {
      handle = bridge.startLogin(profile, p.data);
    } catch (err: unknown) {
      return reply.code(400).send(bad(400, err instanceof Error ? err.message : "invalid login options"));
    }
    const loginId = loginRunner.start(handle, (lid, event) => broadcastLogin(lid, event));
    return reply.code(201).send({ loginId });
  });
  app.post("/api/profiles/:id/login-pty", async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = repos.profiles.get(id);
    if (!profile) return reply.code(404).send(bad(404, "profile not found"));
    const bridge = bridges[profile.harnessId];
    if (!bridge) return reply.code(400).send(bad(400, "no bridge for harness"));
    if (typeof bridge.loginCommandSpec !== "function") {
      return reply.code(400).send(bad(400, "harness does not support interactive PTY login"));
    }
    const p = parse(LoginStartSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid login payload"));
    let spec: ReturnType<NonNullable<typeof bridge.loginCommandSpec>>;
    try {
      spec = bridge.loginCommandSpec(profile, p.data);
    } catch (err: unknown) {
      return reply.code(400).send(bad(400, err instanceof Error ? err.message : "invalid login options"));
    }
    await mkdir(spec.cwd, { recursive: true }).catch(() => { /* terminal manager falls back to tmpdir */ });
    const termId = randomUUID();
    const opened = terminals.open(termId, spec.cwd, {
      command: spec.command,
      args: spec.args,
      env: spec.env,
    });
    if (!opened) return reply.code(500).send(bad(500, "failed to start PTY login session"));
    return reply.code(201).send({ termId, profileId: profile.id });
  });
  app.post("/api/profiles/:id/discover", async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = repos.profiles.get(id);
    if (!profile) return reply.code(404).send(bad(404, "profile not found"));
    const bridge = bridges[profile.harnessId];
    if (!bridge) return reply.code(400).send(bad(400, "no bridge for harness"));
    const resolved = await resolveSecretsAsync(profile);
    const discovery = await bridge.discover(profile, resolved);
    // Signed in is not necessarily usable: a profile can have valid Google
    // credentials but still fail provider eligibility (surfaced via `error`).
    const status = !discovery.authenticated ? "needs_auth" : discovery.error ? "error" : "ready";
    repos.profiles.patch(id, {
      status,
      // Clear stale labels when the profile is signed out, so the console never
      // shows an account the profile is no longer authenticated as.
      ...(discovery.accountLabel !== undefined
        ? { accountLabel: discovery.accountLabel }
        : discovery.authenticated ? {} : { accountLabel: null }),
      ...(discovery.planLabel !== undefined
        ? { planLabel: discovery.planLabel }
        : discovery.authenticated ? {} : { planLabel: null }),
      quotaSnapshotJson: discovery.quota ? JSON.stringify(discovery.quota) : null,
      ...(discovery.models[0] && !profile.defaultModel ? { defaultModel: discovery.models[0].id } : {}),
    });
    return discovery;
  });

  // Threads
  app.get("/api/threads", async (req) => {
    const q = req.query as { projectId?: string };
    return repos.threads.list(q.projectId);
  });
  app.post("/api/threads", async (req, reply) => {
    const p = parse(CreateThreadSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid thread payload"));
    const input = p.data!;
    // Apply server-persisted Settings → Threads defaults whenever omitted by caller.
    const threadDefaults = repos.threadSettings.get();
    const parsedDefaultModel = parseModelPreference(threadDefaults.defaultModel);
    const effectiveModel =
      input.model ??
      (parsedDefaultModel && parsedDefaultModel.profileId === input.profileId
        ? parsedDefaultModel.modelId
        : undefined);
    const effectivePermissionMode = input.permissionMode ?? threadDefaults.defaultPermissionMode;
    const effectiveWorkspaceMode = input.workspaceMode ?? threadDefaults.defaultWorkspaceMode;
    // Projectless threads (projectId null/omitted) are allowed; a provided
    // project and the profile must exist.
    if (input.projectId && !repos.projects.get(input.projectId)) {
      return reply.code(400).send(bad(400, "project or profile not found"));
    }
    if (!repos.profiles.get(input.profileId)) {
      return reply.code(400).send(bad(400, "project or profile not found"));
    }
    // Branch selection on a git project: the branch must exist, and switching
    // only happens on a clean working tree via plain checkout — never forced.
    const branchName = input.branchName ?? null;
    if (branchName && input.projectId) {
      const project = repos.projects.get(input.projectId)!;
      const info = await listProjectGitBranches(project.rootPath);
      if (info.isGitRepo && branchName !== info.currentBranch) {
        if (!info.branches.includes(branchName)) {
          return reply.code(409).send(bad(409, `branch "${branchName}" does not exist in ${project.name}`));
        }
        if (!(await isCleanWorkingTree(project.rootPath))) {
          return reply.code(409).send(bad(409, `working tree has uncommitted changes; commit or stash before switching to "${branchName}"`));
        }
        const checkedOut = await checkoutBranch(project.rootPath, branchName);
        if (!checkedOut.ok) {
          return reply.code(409).send(bad(409, `checkout "${branchName}" failed: ${checkedOut.error}`));
        }
      }
    }
    try {
      const created = repos.threads.create({
        ...input,
        ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
        permissionMode: effectivePermissionMode,
        workspaceMode: effectiveWorkspaceMode,
      });
      return reply.code(201).send(created);
    } catch { return reply.code(400).send(bad(400, "project or profile not found")); }
  });
  app.get("/api/threads/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const t = repos.threads.get(id);
    return t ? t : reply.code(404).send(bad(404, "thread not found"));
  });
  app.patch("/api/threads/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchThreadSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid thread payload"));
    const updated = repos.threads.patch(id, p.data!);
    return updated ? updated : reply.code(404).send(bad(404, "thread not found"));
  });
  app.delete("/api/threads/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    await sessionManager.close(id);
    try { attachmentStore.deleteThreadAttachments(id); } catch { /* best-effort */ }
    return repos.threads.delete(id) ? reply.code(204).send() : reply.code(404).send(bad(404, "thread not found"));
  });
  app.post("/api/threads/:id/fork", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(ForkThreadSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid fork payload"));
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    try {
      const forked = repos.threads.fork(id, p.data!.upToSeq, p.data!.title);
      return forked ? reply.code(201).send(forked) : reply.code(404).send(bad(404, "thread not found"));
    } catch (e: any) {
      if (/upToSeq out of range/.test(String(e?.message ?? e))) return reply.code(400).send(bad(400, "upToSeq out of range"));
      throw e;
    }
  });
  app.post("/api/threads/:id/regenerate-title", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    const settings = repos.threadSettings.get();
    const events = repos.threadEvents.listByThread(id);
    let title: string | null = null;
    if (settings.textGenerationModel) {
      const firstUser = events.find((e) => e.type === "user_message");
      if (firstUser) {
        let excerpt = "";
        try {
          excerpt = String((JSON.parse(firstUser.payloadJson) as { text?: unknown }).text ?? "").slice(0, 600);
        } catch {
          excerpt = "";
        }
        if (excerpt.trim()) {
          title = await runTextGeneration({
            settings,
            profiles: repos.profiles.list(),
            bridges,
            resolveSecrets,
            fallbackProfileId: thread.profileId,
            prompt: `Generate ONE concise thread title (3-7 words, plain text, no quotes or punctuation at the end) for this request:\n\n${excerpt}`,
            maxChars: 80,
          });
        }
      }
    }
    const finalTitle = title ?? deriveThreadTitle(events);
    const updated = repos.threads.patch(id, { title: finalTitle });
    return updated ? updated : reply.code(404).send(bad(404, "thread not found"));
  });
  app.post("/api/threads/:id/snooze", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(SnoozeThreadInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid snooze payload"));
    const until = p.data!.until === "indefinitely" ? SNOOZE_INDEFINITELY : p.data!.until;
    const updated = repos.threads.patch(id, { snoozedUntil: until });
    if (!updated) return reply.code(404).send(bad(404, "thread not found"));
    broadcastAll({ type: "thread_updated", thread: updated });
    return updated;
  });
  app.post("/api/threads/:id/settle", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(SettleThreadInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid settle payload"));
    const updated = repos.threads.patch(id, { settledAt: p.data!.settled ? Date.now() : null });
    if (!updated) return reply.code(404).send(bad(404, "thread not found"));
    broadcastAll({ type: "thread_updated", thread: updated });
    return updated;
  });
  app.post("/api/threads/:id/auto-resume/cancel", async (req, reply) => {
    const { id } = req.params as { id: string };
    const updated = repos.threads.patch(id, { autoResumeAt: null, autoResumeCancelled: true });
    if (!updated) return reply.code(404).send(bad(404, "thread not found"));
    broadcastAll({ type: "thread_updated", thread: updated });
    return updated;
  });
  app.post("/api/threads/:id/suggest-next-prompt", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    const settings = repos.threadSettings.get();
    if (!settings.suggestNextPrompt || thread.status === "running") {
      return { suggestion: null };
    }
    const events = repos.threadEvents.listByThread(id, 40);
    const hasAssistant = events.some((e) => e.type === "assistant_message" || e.type === "assistant_delta");
    if (!hasAssistant) return { suggestion: null };
    const recentText = events
      .filter((e) => e.type === "user_message" || e.type === "assistant_message" || e.type === "assistant_delta")
      .slice(-8)
      .map((e) => {
        try {
          const payload = JSON.parse(e.payloadJson) as { text?: string };
          return `${e.type === "user_message" ? "User" : "Assistant"}: ${(payload.text ?? "").slice(0, 400)}`;
        } catch {
          return "";
        }
      })
      .filter(Boolean)
      .join("\n");
    const suggestion = await runTextGeneration({
      settings,
      profiles: repos.profiles.list(),
      bridges,
      resolveSecrets,
      fallbackProfileId: thread.profileId,
      prompt: `Based on this recent conversation, suggest ONE concise next user prompt (max 15 words, plain text, no quotes or explanation):\n\n${recentText}`,
      maxChars: 240,
    });
    return { suggestion };
  });
  app.get("/api/threads/:id/stats", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    // Honest stats: aggregate only real persisted `usage` events; absent
    // fields stay null (never estimated or fabricated). Context fields come
    // from the active profile's persisted context_usage snapshot.
    const usage = repos.threadEvents.aggregateUsage(id);
    const sessionRow = repos.threadSessions.get(id, thread.profileId);
    const stats: ThreadStats = {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      reasoningTokens: usage.reasoningTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      costUsd: usage.costUsd,
      contextUsedPct: sessionRow?.contextUsedPct ?? null,
      contextUsedTokens: sessionRow?.contextUsedTokens ?? null,
      contextLimitTokens: sessionRow?.contextLimitTokens ?? null,
    };
    return stats;
  });

  // ---- Usage module analytics (T3-popup blueprint + local usage visibility):
  // honest windowed aggregation over real persisted `usage` events AND
  // read-only local harness sessions (Pi, OpenCode, Antigravity). All SQL
  // stays strictly in packages/db; imported keys are deduplicated.
  app.get("/api/usage/summary", async (req, reply) => {
    const q = req.query as { range?: string; tzOffsetMin?: string; source?: string; refresh?: string };
    const rangeParsed = UsageRangeSchema.safeParse(q.range);
    if (!rangeParsed.success) return reply.code(400).send(bad(400, "invalid range"));
    const sourceRaw = q.source === undefined || q.source === "" ? "all" : q.source;
    const sourceParsed = UsageSourceFilterSchema.safeParse(sourceRaw);
    if (!sourceParsed.success) return reply.code(400).send(bad(400, "invalid source"));
    // Minutes EAST of UTC (JS `-getTimezoneOffset()` convention); default is
    // the server's own local offset so "1d" means the server's today.
    let tzOffsetMin = -new Date().getTimezoneOffset();
    if (q.tzOffsetMin !== undefined && q.tzOffsetMin.length > 0) {
      const tz = Number(q.tzOffsetMin);
      if (!Number.isInteger(tz) || tz < -840 || tz > 840) {
        return reply.code(400).send(bad(400, "invalid tzOffsetMin"));
      }
      tzOffsetMin = tz;
    }
    const nowMs = Date.now();
    const window = computeUsageWindow(rangeParsed.data, nowMs, tzOffsetMin);
    const noodlecup = repos.threadEvents.summarizeUsage({
      sinceMs: window.sinceMs,
      untilMs: window.untilMs,
      range: rangeParsed.data,
      tzOffsetMin,
    });
    if (sourceParsed.data === "noodlecup") {
      return mergeUsageSummaries(noodlecup, [], {
        source: "noodlecup",
        importedKeys: new Set(),
      });
    }
    const refresh = q.refresh === "1" || q.refresh === "true";
    const localScan = scanLocalUsage({ refresh, nowMs });
    const importedKeys = repos.threads.listImportedSessionKeys();
    return mergeUsageSummaries(noodlecup, localScan.sessions, {
      source: sourceParsed.data,
      importedKeys,
      localInfo: localScan.info,
    });
  });

  app.get("/api/threads/:id/subagents", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    return repos.threads.listSubagentsWithCounts(id);
  });
  app.post("/api/threads/:id/subagents", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    const p = parse(SpawnSubagentBodySchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid subagent payload"));
    try {
      const result = await subagentService!.spawnSubagent({
        ...p.data!,
        parentThreadId: id,
      });
      return reply.code(p.data!.wait ? 200 : 201).send(result);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/not found/i.test(msg)) return reply.code(404).send(bad(404, msg));
      return reply.code(400).send(bad(400, msg));
    }
  });
  app.get("/api/threads/:id/events", async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as {
      afterSeq?: string;
      limit?: string;
      lazy?: string;
      beforeSeq?: string;
      maxResponses?: string;
      maxBytes?: string;
      maxEvents?: string;
    };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    if (q.lazy === "1" || q.lazy === "true") {
      const numOrUndef = (raw: string | undefined): number | undefined => {
        if (raw === undefined || raw === "") return undefined;
        const n = Number(raw);
        return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
      };
      return repos.threadEvents.listTailByResponses(id, {
        beforeSeq: numOrUndef(q.beforeSeq) ?? null,
        ...(numOrUndef(q.maxResponses) !== undefined ? { maxResponses: numOrUndef(q.maxResponses)! } : {}),
        ...(numOrUndef(q.maxBytes) !== undefined ? { maxBytes: numOrUndef(q.maxBytes)! } : {}),
        ...(numOrUndef(q.maxEvents) !== undefined ? { maxEvents: numOrUndef(q.maxEvents)! } : {}),
      });
    }
    const parsedLimit = Number(q.limit);
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(Math.floor(parsedLimit), 20_000) : 1000;
    return repos.threadEvents.listAfterSeq(id, Number(q.afterSeq ?? 0) || 0, limit);
  });
  app.post("/api/threads/:id/messages", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    const p = parse(SendMessageSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid message"));
    const profile = repos.profiles.get(thread.profileId);
    if (profile) await resolveSecretsAsync(profile);
    if (profile && profile.status === "needs_auth") {
      return reply.code(409).send({
        statusCode: 409,
        error: `Profile "${profile.name}" is not signed in. Sign in via Profiles → ${profile.name} before sending messages.`,
      });
    }
    try {
      await sessionManager.sendMessage(id, p.data!.text);
    } catch (e: any) {
      // Thread is already marked error by the session manager.
      const msg = String(e?.message ?? e);
      if (profile && /\bAuthentication required\b|\bnot signed in\b|\bnot authenticated\b|\bEligibility check failed\b/i.test(msg)) {
        const ineligible = /Eligibility check failed/i.test(msg) || profile.status === "error";
        repos.profiles.patch(profile.id, {
          status: ineligible ? "error" : "needs_auth",
          ...(ineligible ? {} : { accountLabel: null, planLabel: null }),
        });
        return reply.code(409).send(bad(409, msg));
      }
      return reply.code(502).send(bad(502, msg));
    }
    return reply.code(202).send({ ok: true as const });
  });
  app.post("/api/threads/:id/cancel", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    await sessionManager.cancel(id);
    return { ok: true as const };
  });
  app.post("/api/threads/:id/permissions/all", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    const p = parse(PermissionResponseSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "decision must be allow|deny"));
    const profile = repos.profiles.get(thread.profileId);
    if (profile) await resolveSecretsAsync(profile);
    try {
      const count = await sessionManager.respondAllPermissions(id, p.data!.decision);
      return { ok: true as const, count };
    } catch (e: any) {
      return reply.code(409).send(bad(409, String(e?.message ?? e)));
    }
  });
  app.post("/api/threads/:id/permissions/:reqId", async (req, reply) => {
    const { id, reqId } = req.params as { id: string; reqId: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    const p = parse(PermissionResponseSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "decision must be allow|deny"));
    const profile = repos.profiles.get(thread.profileId);
    if (profile) await resolveSecretsAsync(profile);
    try { await sessionManager.respondPermission(id, reqId, p.data!.decision); }
    catch (e: any) { return reply.code(409).send(bad(409, String(e?.message ?? e))); }
    return { ok: true as const };
  });

  // Context management (blueprint §6)
  app.get("/api/threads/:id/context", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await sessionManager.contextInfo(id);
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      if (/thread not found/.test(msg)) return reply.code(404).send(bad(404, "thread not found"));
      return reply.code(409).send(bad(409, msg));
    }
  });
  app.post("/api/threads/:id/compact", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    const thread = repos.threads.get(id)!;
    const profile = repos.profiles.get(thread.profileId);
    if (profile) await resolveSecretsAsync(profile);
    try {
      await sessionManager.compact(id);
      return { ok: true as const };
    } catch (e) {
      if (e instanceof ConflictError) return reply.code(409).send(bad(409, e.message));
      if (e instanceof UnsupportedError) return reply.code(400).send(bad(400, e.message));
      const msg = e instanceof Error ? e.message : String(e);
      if (/thread not found|profile not found/.test(msg)) return reply.code(404).send(bad(404, msg));
      return reply.code(502).send(bad(502, msg));
    }
  });
  app.post("/api/threads/:id/reset-context", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    const body = (req.body ?? {}) as { withHandoff?: unknown };
    const withHandoff = body.withHandoff === true;
    try {
      await sessionManager.resetContext(id, { withHandoff });
      return { ok: true as const };
    } catch (e) {
      if (e instanceof ConflictError) return reply.code(409).send(bad(409, e.message));
      const msg = e instanceof Error ? e.message : String(e);
      if (/thread not found/.test(msg)) return reply.code(404).send(bad(404, msg));
      return reply.code(502).send(bad(502, msg));
    }
  });

  // ---- M0 orchestration REST routes (blueprint §3.1) ----
  app.get("/api/tickets", async (req) => {
    const q = req.query as { projectId?: string; status?: string };
    const filter: { projectId?: string; status?: string } = {};
    if (q.projectId !== undefined && q.projectId.length > 0) filter.projectId = q.projectId;
    if (q.status !== undefined && q.status.length > 0) filter.status = q.status;
    return repos.tickets.list(filter);
  });
  app.post("/api/tickets", async (req, reply) => {
    const p = parse(CreateTicketSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid ticket payload"));
    const input = p.data!;
    if (!repos.projects.get(input.projectId)) {
      return reply.code(400).send(bad(400, "project not found"));
    }
    if (input.parentTicketId && !repos.tickets.get(input.parentTicketId)) {
      return reply.code(400).send(bad(400, "parent ticket not found"));
    }
    if (input.threadId) {
      const th = repos.threads.get(input.threadId);
      if (!th) return reply.code(400).send(bad(400, "thread not found"));
      if (th.projectId !== input.projectId) {
        return reply.code(400).send(bad(400, "thread does not belong to project"));
      }
    }
    const created = repos.tickets.create(input);
    broadcastAll({ type: "ticket_updated", ticket: created });
    return reply.code(201).send(created);
  });
  app.get("/api/tickets/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const ticket = repos.tickets.get(id);
    if (!ticket) return reply.code(404).send(bad(404, "ticket not found"));
    return {
      ticket,
      steps: repos.ticketSteps.listByTicket(id),
      locks: repos.fileLocks.listByTicket(id),
      handovers: repos.handovers.list({ ticketId: id }),
    };
  });
  app.patch("/api/tickets/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchTicketSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid ticket payload"));
    if (Object.keys(p.data!).length === 0) {
      return reply.code(400).send(bad(400, "nothing to update"));
    }
    const updated = repos.tickets.patch(id, p.data!);
    if (!updated) return reply.code(404).send(bad(404, "ticket not found"));
    broadcastAll({ type: "ticket_updated", ticket: updated });
    return updated;
  });
  app.post("/api/tickets/:id/run", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.tickets.get(id)) return reply.code(404).send(bad(404, "ticket not found"));
    const updated = orchestrator.start(id);
    if (!updated) return reply.code(404).send(bad(404, "ticket not found"));
    return updated;
  });
  app.post("/api/tickets/:id/worktree-handoff", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.tickets.get(id)) return reply.code(404).send(bad(404, "ticket not found"));
    const body = (req.body ?? {}) as { branchName?: unknown };
    if (body.branchName !== undefined && typeof body.branchName !== "string") {
      return reply.code(400).send(bad(400, "branchName must be a string"));
    }
    const result = await worktreeHandoff.promote(
      id,
      body.branchName !== undefined ? { branchName: body.branchName } : {},
    );
    if (!result.ok) return reply.code(result.statusCode).send(bad(result.statusCode, result.error));
    broadcastAll({ type: "ticket_updated", ticket: result.ticket });
    broadcastAll({
      type: "lock_updated",
      projectId: result.ticket.projectId,
      locks: repos.fileLocks.listByProject(result.ticket.projectId),
    });
    scheduleGitDiffChanged(result.ticket.projectId);
    return result.ticket;
  });
  app.get("/api/locks", async (req) => {
    const q = req.query as { projectId?: string };
    if (q.projectId !== undefined && q.projectId.length > 0) {
      return repos.fileLocks.listByProject(q.projectId);
    }
    return repos.fileLocks.listAll();
  });
  app.post("/api/locks/:id/force-release", async (req, reply) => {
    const { id } = req.params as { id: string };
    const released = leaseWatchdog.forceReleaseLock(id, { actorId: "local-user" });
    if (!released) {
      auditLog(repos, req, "lock.force_release", { type: "file_lock", id }, "error", { reason: "not_found" });
      return reply.code(404).send(bad(404, "lock not found"));
    }
    auditLog(repos, req, "lock.force_release", { type: "file_lock", id: released.id }, "ok", {
      projectId: released.projectId,
      ticketId: released.ticketId,
      relPath: released.relPath,
    });
    return { ok: true as const, ...released };
  });
  app.get("/api/handovers", async (req) => {
    const q = req.query as { projectId?: string; status?: string };
    const filter: { projectId?: string; status?: string } = {};
    if (q.projectId !== undefined && q.projectId.length > 0) filter.projectId = q.projectId;
    if (q.status !== undefined && q.status.length > 0) filter.status = q.status;
    return repos.handovers.list(filter);
  });
  app.post("/api/handovers/:id/resolve", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(ResolveHandoverSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid handover resolution payload"));
    const rec = repos.handovers.get(id);
    if (!rec) return reply.code(404).send(bad(404, "handover not found"));
    if (rec.status !== "pending" && rec.status !== "conflict") {
      return reply.code(409).send(bad(409, "handover already resolved"));
    }
    const input: { decision: "apply" | "reject"; resolvedContent?: string | null } = {
      decision: p.data!.decision,
    };
    if (p.data!.resolvedContent !== undefined) input.resolvedContent = p.data!.resolvedContent;
    try {
      const resolved = await handovers.resolve(id, input);
      if (!resolved) return reply.code(404).send(bad(404, "handover not found"));
      broadcastAll({ type: "handover_updated", handover: resolved });
      if (resolved.status === "applied") {
        const projectId = resolved.projectId;
        scheduleGitDiffChanged(projectId);
      }
      return resolved;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/already resolved/.test(msg)) return reply.code(409).send(bad(409, msg));
      return reply.code(500).send(bad(500, msg));
    }
  });
  app.get("/api/threads/:id/checkpoints", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    if (!thread.projectId) return [];
    const project = repos.projects.get(thread.projectId);
    if (!project) return [];
    try {
      return await checkpoints.list(project.rootPath, id);
    } catch (e) {
      if (e instanceof CheckpointError) {
        return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      }
      return reply.code(500).send(bad(500, "failed to list checkpoints"));
    }
  });
  app.post("/api/threads/:id/checkpoints/:turn/restore", async (req, reply) => {
    const { id, turn: turnRaw } = req.params as { id: string; turn: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    if (!/^\d+$/.test(turnRaw)) return reply.code(400).send(bad(400, "invalid checkpoint turn"));
    const turn = Number(turnRaw);
    if (!Number.isSafeInteger(turn) || turn < 1) {
      return reply.code(400).send(bad(400, "invalid checkpoint turn"));
    }
    if (!thread.projectId) return reply.code(404).send(bad(404, "project not found"));
    const project = repos.projects.get(thread.projectId);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    try {
      const restored = await checkpoints.restore(project.rootPath, id, turn, {
        projectId: project.id,
      });
      scheduleGitDiffChanged(project.id);
      conflictRadar.schedule(project.id);
      return restored;
    } catch (e) {
      if (e instanceof CheckpointError) {
        return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      }
      return reply.code(500).send(bad(500, "failed to restore checkpoint"));
    }
  });
  app.get("/api/projects/:id/git/conflicts", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const res = await conflictRadar.scan(id);
    return { pairs: res.pairs };
  });

  // ---- Chat backend P0/P1/P2 routes (blueprint §3.2) ----
  app.post("/api/threads/:id/attachments", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(CreateAttachmentSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid attachment payload"));
    try {
      const created = attachmentStore.create(id, {
        name: p.data!.name,
        mimeType: p.data!.mimeType,
        dataBase64: p.data!.dataBase64,
        actorId: "local-user",
      });
      return reply.code(201).send(created);
    } catch (e) {
      if (e instanceof AttachmentError) {
        return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      }
      return reply.code(500).send(bad(500, "failed to store attachment"));
    }
  });
  app.get("/api/threads/:id/attachments", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    return attachmentStore.list(id);
  });
  app.get("/api/threads/:id/attachments/:attId", async (req, reply) => {
    const { id, attId } = req.params as { id: string; attId: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    let file: ReturnType<AttachmentStore["readFile"]>;
    try {
      file = attachmentStore.readFile(id, attId);
    } catch {
      file = null;
    }
    if (!file) return reply.code(404).send(bad(404, "attachment not found"));
    return reply
      .code(200)
      .header("Content-Type", file.record.mimeType)
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Length", String(file.buffer.length))
      .send(file.buffer);
  });
  app.get("/api/skills", async (req, reply) => {
    const q = req.query as { projectId?: string };
    let projectRoot: string | null = null;
    if (q.projectId !== undefined && q.projectId.length > 0) {
      const project = repos.projects.get(q.projectId);
      if (!project) return reply.code(404).send(bad(404, "project not found"));
      projectRoot = project.rootPath;
    }
    return scanSkills({
      projectRoot,
      ...(opts.skillHome !== undefined ? { home: opts.skillHome } : {}),
      builtinRoots: opts.skillBuiltinRoots ?? defaultBuiltinSkillRoots(),
    });
  });

  // ---- Unified MCP Gateway (Phase T1 blueprint) ----
  app.get("/api/mcp/servers", async (req, reply) => {
    const q = req.query as { projectId?: string };
    if (q.projectId && !repos.projects.get(q.projectId)) {
      return reply.code(404).send(bad(404, "project not found"));
    }
    return mcpGateway.listServers(q.projectId ?? null);
  });
  app.post("/api/mcp/servers", async (req, reply) => {
    const p = parse(CreateMcpServerSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid MCP server payload"));
    const data = p.data!;
    if (data.transport === "stdio" && !data.command) {
      return reply.code(400).send(bad(400, "stdio MCP server requires a command"));
    }
    if (data.transport === "http" && !data.url) {
      return reply.code(400).send(bad(400, "http MCP server requires a url"));
    }
    const scope = data.scope ?? (data.projectId ? "project" : "global");
    if (scope === "project" && (!data.projectId || !repos.projects.get(data.projectId))) {
      return reply.code(400).send(bad(400, "project-scoped MCP server requires an existing projectId"));
    }
    const envNames = [
      ...new Set([
        ...(data.envNames ?? []).map((k) => k.trim()).filter(Boolean),
        ...Object.entries(data.envValues ?? {})
          .filter(([k, v]) => k.trim().length > 0 && v.length > 0)
          .map(([k]) => k.trim()),
      ]),
    ];
    const headerNames = [
      ...new Set([
        ...(data.headerNames ?? []).map((k) => k.trim()).filter(Boolean),
        ...Object.entries(data.headerValues ?? {})
          .filter(([k, v]) => k.trim().length > 0 && v.length > 0)
          .map(([k]) => k.trim()),
      ]),
    ];
    let created;
    try {
      created = repos.mcpServers.create({
        name: data.name,
        transport: data.transport,
        command: data.transport === "stdio" ? (data.command ?? null) : null,
        args: data.transport === "stdio" ? (data.args ?? []) : [],
        url: data.transport === "http" ? (data.url ?? null) : null,
        envNames,
        headerNames,
        oauthClientId: data.oauthClientId ?? null,
        oauthScopes: data.oauthScopes ?? [],
        oauthAuthUrl: data.oauthAuthUrl ?? null,
        oauthTokenUrl: data.oauthTokenUrl ?? null,
        oauthConnected: false,
        allowedTools: data.allowedTools === undefined ? null : data.allowedTools,
        deniedTools: data.deniedTools ?? [],
        enabled: data.enabled ?? true,
        scope,
        projectId: scope === "project" ? (data.projectId ?? null) : null,
      });
    } catch {
      return reply.code(409).send(bad(409, "MCP server name already exists"));
    }
    try {
      if (data.envValues) await mcpGateway.saveEnvSecrets(created.id, data.envValues);
      if (data.headerValues) await mcpGateway.saveHeaderSecrets(created.id, data.headerValues);
      if (data.oauthClientSecret !== undefined) {
        await mcpGateway.saveOauthClientSecret(created.id, data.oauthClientSecret);
      }
    } catch {
      await mcpGateway.deleteEnvSecrets(created.id, envNames).catch(() => {});
      await mcpGateway.deleteHeaderSecrets(created.id, headerNames).catch(() => {});
      await mcpGateway.deleteOauthSecrets(created.id).catch(() => {});
      repos.mcpServers.delete(created.id);
      return reply.code(500).send(bad(500, "failed to store MCP server secrets"));
    }
    return reply.code(201).send(created);
  });
  app.patch("/api/mcp/servers/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchMcpServerSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid MCP server payload"));
    const data = p.data!;
    if (mcpGateway.isBuiltin(id)) {
      if (data.enabled === undefined) {
        return reply.code(400).send(bad(400, "built-in MCP servers only support toggling enabled"));
      }
      const updated = mcpGateway.setBuiltinEnabled(id, data.enabled);
      return updated ? updated : reply.code(404).send(bad(404, "MCP server not found"));
    }
    const existing = repos.mcpServers.get(id);
    if (!existing) return reply.code(404).send(bad(404, "MCP server not found"));
    const nextScope = data.scope ?? existing.scope;
    const nextProjectId = nextScope === "project" ? (data.projectId !== undefined ? data.projectId : existing.projectId) : null;
    if (nextScope === "project" && (!nextProjectId || !repos.projects.get(nextProjectId))) {
      return reply.code(400).send(bad(400, "project-scoped MCP server requires an existing projectId"));
    }
    let nextEnvNames = [
      ...new Set((data.envNames ?? existing.envNames).map((k) => k.trim()).filter(Boolean)),
    ];
    if (data.envValues) {
      const nameSet = new Set(nextEnvNames);
      for (const [rawKey, value] of Object.entries(data.envValues)) {
        const key = rawKey.trim();
        if (!key) continue;
        if (value.length === 0) nameSet.delete(key);
        else nameSet.add(key);
      }
      nextEnvNames = [...nameSet];
      await mcpGateway.saveEnvSecrets(id, data.envValues);
    }
    const removedEnvNames = existing.envNames.filter((n) => !nextEnvNames.includes(n));
    if (removedEnvNames.length > 0) await mcpGateway.deleteEnvSecrets(id, removedEnvNames);

    let nextHeaderNames = [
      ...new Set((data.headerNames ?? existing.headerNames).map((k) => k.trim()).filter(Boolean)),
    ];
    if (data.headerValues) {
      const nameSet = new Set(nextHeaderNames);
      for (const [rawKey, value] of Object.entries(data.headerValues)) {
        const key = rawKey.trim();
        if (!key) continue;
        if (value.length === 0) nameSet.delete(key);
        else nameSet.add(key);
      }
      nextHeaderNames = [...nameSet];
      await mcpGateway.saveHeaderSecrets(id, data.headerValues);
    }
    const removedHeaderNames = existing.headerNames.filter((n) => !nextHeaderNames.includes(n));
    if (removedHeaderNames.length > 0) await mcpGateway.deleteHeaderSecrets(id, removedHeaderNames);
    if (data.oauthClientSecret !== undefined) {
      await mcpGateway.saveOauthClientSecret(id, data.oauthClientSecret);
    }
    try {
      const updated = repos.mcpServers.patch(id, {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.transport !== undefined ? { transport: data.transport } : {}),
        ...(data.command !== undefined ? { command: data.command } : {}),
        ...(data.args !== undefined ? { args: data.args } : {}),
        ...(data.url !== undefined ? { url: data.url } : {}),
        envNames: nextEnvNames,
        headerNames: nextHeaderNames,
        ...(data.oauthClientId !== undefined ? { oauthClientId: data.oauthClientId } : {}),
        ...(data.oauthScopes !== undefined ? { oauthScopes: data.oauthScopes } : {}),
        ...(data.oauthAuthUrl !== undefined ? { oauthAuthUrl: data.oauthAuthUrl } : {}),
        ...(data.oauthTokenUrl !== undefined ? { oauthTokenUrl: data.oauthTokenUrl } : {}),
        ...(data.allowedTools !== undefined ? { allowedTools: data.allowedTools } : {}),
        ...(data.deniedTools !== undefined ? { deniedTools: data.deniedTools } : {}),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        scope: nextScope,
        projectId: nextProjectId,
      });
      return updated ? updated : reply.code(404).send(bad(404, "MCP server not found"));
    } catch {
      return reply.code(409).send(bad(409, "MCP server name already exists"));
    }
  });
  app.delete("/api/mcp/servers/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (mcpGateway.isBuiltin(id)) {
      return reply.code(400).send(bad(400, "built-in MCP servers cannot be deleted; disable them instead"));
    }
    const existing = repos.mcpServers.get(id);
    if (!existing) return reply.code(404).send(bad(404, "MCP server not found"));
    await mcpGateway.deleteEnvSecrets(existing.id, existing.envNames);
    await mcpGateway.deleteHeaderSecrets(existing.id, existing.headerNames);
    await mcpGateway.deleteOauthSecrets(existing.id);
    repos.mcpServers.delete(existing.id);
    return reply.code(204).send();
  });
  app.post("/api/mcp/servers/:id/test", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!mcpGateway.getServer(id)) return reply.code(404).send(bad(404, "MCP server not found"));
    const result = await mcpGateway.testServer(id);
    if (repos.mcpServers.get(id)) {
      const updated = repos.mcpServers.patch(id, {
        lastToolCount: result.ok ? result.toolCount : null,
        oauthLastTestedAt: Date.now(),
        oauthLastError: result.ok ? null : (result.error ?? "MCP probe failed").slice(0, 240),
      });
      if (updated) broadcastAll({ type: "mcp_server_updated", server: updated });
    }
    return result;
  });
  app.get("/api/mcp/presets", async () => listMcpPresets());
  // Live tool-profile summaries over the real built-in tool definitions
  // (webhooks-tool-profiles-and-ui-debug blueprint §2 — zero hardcoded counts).
  app.get("/api/mcp/tool-profiles", () => {
    const liveTools = [
      ...BROWSER_TOOL_DEFINITIONS.map((t) => ({ ...t, server: "browser" })),
      ...DEVTOOLS_TOOL_DEFINITIONS.map((t) => ({ ...t, server: "devtools" })),
      ...ORCHESTRATION_TOOL_DEFINITIONS.map((t) => ({ ...t, server: "orchestration" })),
    ];
    return { profiles: summarizeToolProfiles(liveTools) };
  });
  app.post("/api/mcp/import-preview", async () => {
    const existingNames = [
      ...new Set([
        ...mcpGateway.listServers().map((s) => s.name),
        ...repos.mcpServers.list().map((s) => s.name),
      ]),
    ];
    const preview = previewMcpImports({ existingNames });
    return preview.candidates;
  });
  app.post("/api/mcp/import", async (req, reply) => {
    const p = parse(McpImportApplySchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid MCP import payload"));
    const data = p.data!;
    const existingNames = new Set(
      [...mcpGateway.listServers().map((s) => s.name), ...repos.mcpServers.list().map((s) => s.name)].map((n) =>
        n.trim(),
      ),
    );
    const created: ReturnType<Repositories["mcpServers"]["create"]>[] = [];
    for (const candidate of data.candidates) {
      const name = candidate.name.trim();
      if (!name || existingNames.has(name)) continue;
      if (candidate.transport === "stdio" && !candidate.command) continue;
      if (candidate.transport === "http" && !candidate.url) continue;
      const envNames = [...new Set(candidate.envNames.map((k) => k.trim()).filter(Boolean))];
      const headerNames = [...new Set(candidate.headerNames.map((k) => k.trim()).filter(Boolean))];
      try {
        const row = repos.mcpServers.create({
          name,
          transport: candidate.transport,
          command: candidate.transport === "stdio" ? candidate.command : null,
          args: candidate.transport === "stdio" ? candidate.args : [],
          url: candidate.transport === "http" ? candidate.url : null,
          envNames,
          headerNames,
          enabled: true,
          scope: "global",
          projectId: null,
        });
        existingNames.add(name);
        created.push(row);
      } catch {
        // Duplicate / constraint failure: skip honestly, continue with rest.
      }
    }
    return {
      ok: true as const,
      imported: created.length,
      created,
      servers: mcpGateway.listServers(),
    };
  });
  const mcpOauthRedirectUri = (): string => {
    const configured = process.env.NOODLECUP_OAUTH_REDIRECT_URI?.trim();
    if (configured) return configured;
    const addr = app.server.address();
    const listenPort =
      addr && typeof addr === "object" && typeof addr.port === "number"
        ? addr.port
        : Number(process.env.PORT ?? 4317) || 4317;
    return `http://127.0.0.1:${listenPort}/api/mcp/oauth/callback`;
  };
  const computeOauthHealth = async (server: McpServerRecord) => {
    const [accessToken, refreshToken, expiresRaw] = await Promise.all([
      secretStore.get(mcpOauthAccessTokenRef(server.id)),
      secretStore.get(mcpOauthRefreshTokenRef(server.id)),
      secretStore.get(mcpOauthExpiresAtRef(server.id)),
    ]);
    const hasAccess = Boolean(accessToken && accessToken.length > 0);
    const hasRefreshToken = Boolean(refreshToken && refreshToken.length > 0);
    const expiresAt = parseStoredExpiresAt(expiresRaw);
    const nowMs = Date.now();
    let state: "not_connected" | "configured" | "connected" | "expiring_soon" | "expired" | "needs_reauth";
    if (server.oauthLastError && !server.oauthConnected) {
      state = "needs_reauth";
    } else if (server.oauthConnected && hasAccess) {
      if (expiresAt !== null && expiresAt <= nowMs) {
        state = hasRefreshToken ? "expired" : "needs_reauth";
      } else if (shouldRefreshOauthToken(expiresAt, nowMs)) {
        state = "expiring_soon";
      } else {
        state = "connected";
      }
    } else if (server.oauthConnected && !hasAccess) {
      state = hasRefreshToken ? "expired" : "needs_reauth";
    } else if (server.oauthClientId || server.oauthAuthUrl || server.oauthTokenUrl) {
      state = "configured";
    } else {
      state = "not_connected";
    }
    return {
      state,
      expiresAt,
      hasRefreshToken,
      scopes: server.oauthScopes,
      lastError: server.oauthLastError ?? null,
      lastToolCount: server.lastToolCount ?? null,
      lastTestedAt: server.oauthLastTestedAt ?? null,
    };
  };
  const runDiscoverAndPersist = async (
    server: McpServerRecord,
    opts: { registerClient?: boolean; redirectUri?: string } = {},
  ) => {
    if (server.transport !== "http" || !server.url) {
      return {
        ok: false as const,
        statusCode: 400,
        reason: "not_http",
        error: "OAuth discovery only applies to HTTP MCP servers",
      };
    }
    const discovered = await discoverMcpOauthMetadata(server.url);
    if (!discovered.ok) {
      const patched = repos.mcpServers.patch(server.id, { oauthLastError: discovered.error.slice(0, 240) });
      if (patched) broadcastAll({ type: "mcp_server_updated", server: patched });
      return { ok: false as const, statusCode: 400, reason: discovered.reason, error: discovered.error };
    }
    const meta = discovered.metadata;
    let nextClientId = server.oauthClientId;
    let registeredClient = false;
    let dcrError: string | null = null;
    if (opts.registerClient && !nextClientId && meta.registrationEndpoint && opts.redirectUri) {
      const dcr = await registerDynamicOauthClient(meta.registrationEndpoint, {
        redirectUri: opts.redirectUri,
        scopes: server.oauthScopes.length > 0 ? server.oauthScopes : meta.scopesSupported,
      });
      if (dcr.ok) {
        nextClientId = dcr.clientId;
        registeredClient = true;
        if (dcr.clientSecret) {
          await secretStore.set(mcpOauthClientSecretRef(server.id), dcr.clientSecret);
        }
      } else {
        dcrError = dcr.error;
      }
    }
    const updated = repos.mcpServers.patch(server.id, {
      oauthAuthUrl: meta.authorizationEndpoint,
      oauthTokenUrl: meta.tokenEndpoint,
      oauthIssuer: meta.issuer,
      oauthRegistrationUrl: meta.registrationEndpoint,
      oauthRevocationUrl: meta.revocationEndpoint,
      oauthResourceUrl: meta.resourceUrl,
      oauthClientId: nextClientId ?? null,
      ...(server.oauthScopes.length === 0 && meta.scopesSupported.length > 0
        ? { oauthScopes: meta.scopesSupported }
        : {}),
      oauthLastError: dcrError ? dcrError.slice(0, 240) : null,
    });
    if (updated) broadcastAll({ type: "mcp_server_updated", server: updated });
    return {
      ok: true as const,
      server: updated ?? server,
      supportsDcr: Boolean(meta.registrationEndpoint),
      registeredClient,
      requiresClientId: !nextClientId,
      scopesSupported: meta.scopesSupported,
      dcrError,
    };
  };
  app.post("/api/mcp/servers/:id/oauth/discover", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = repos.mcpServers.get(id);
    if (!existing) return reply.code(404).send(bad(404, "MCP server not found"));
    const body = (req.body ?? {}) as { registerClient?: boolean };
    const res = await runDiscoverAndPersist(existing, {
      registerClient: body.registerClient !== false,
      redirectUri: mcpOauthRedirectUri(),
    });
    if (!res.ok) {
      return reply.code(res.statusCode).send({ error: res.error, reason: res.reason });
    }
    return res;
  });
  app.get("/api/mcp/servers/:id/oauth/health", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = repos.mcpServers.get(id);
    if (!existing) return reply.code(404).send(bad(404, "MCP server not found"));
    return computeOauthHealth(existing);
  });
  app.post("/api/mcp/servers/:id/oauth/refresh", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = repos.mcpServers.get(id);
    if (!existing) return reply.code(404).send(bad(404, "MCP server not found"));
    const refreshed = await refreshMcpOauthToken(existing, secretStore, { force: true });
    if (!refreshed.ok) {
      const msg = refreshed.error.slice(0, 240);
      const patched = repos.mcpServers.patch(id, { oauthLastError: msg });
      if (patched) broadcastAll({ type: "mcp_server_updated", server: patched });
      auditLog(repos, req, "mcp.oauth.refresh", { type: "mcp_server", id }, "error", { reason: msg });
      return reply.code(400).send({ error: msg, reason: "refresh_failed" });
    }
    if (!refreshed.refreshed) {
      const msg =
        refreshed.reason === "no_refresh_token"
          ? "No refresh token stored — reconnect to sign in again."
          : "Access token is still fresh.";
      const patched =
        refreshed.reason === "no_refresh_token"
          ? repos.mcpServers.patch(id, { oauthConnected: false, oauthLastError: msg })
          : existing;
      if (patched && refreshed.reason === "no_refresh_token") {
        broadcastAll({ type: "mcp_server_updated", server: patched });
        return reply.code(400).send({ error: msg, reason: "no_refresh_token" });
      }
      return {
        ok: true as const,
        server: patched ?? existing,
        health: await computeOauthHealth(patched ?? existing),
      };
    }
    const updated = repos.mcpServers.patch(id, { oauthConnected: true, oauthLastError: null });
    if (updated) broadcastAll({ type: "mcp_server_updated", server: updated });
    auditLog(repos, req, "mcp.oauth.refresh", { type: "mcp_server", id }, "ok", { expiresAt: refreshed.expiresAt });
    return {
      ok: true as const,
      server: updated ?? existing,
      health: await computeOauthHealth(updated ?? existing),
    };
  });
  app.post("/api/mcp/servers/:id/oauth/start", async (req, reply) => {
    const { id } = req.params as { id: string };
    const found = repos.mcpServers.get(id);
    if (!found) {
      auditLog(repos, req, "mcp.oauth.start", { type: "mcp_server", id }, "error", { reason: "not_found" });
      return reply.code(404).send(bad(404, "MCP server not found"));
    }
    let current: McpServerRecord = found;
    const redirectUri = mcpOauthRedirectUri();
    const redirectCheck = validateOauthUrl(redirectUri);
    if (!redirectCheck.ok) {
      auditLog(repos, req, "mcp.oauth.start", { type: "mcp_server", id }, "error", {
        reason: "invalid_redirect_uri",
      });
      return reply.code(500).send(bad(500, "invalid OAuth redirect URI configuration"));
    }
    let discovered = false;
    let registeredClient = false;
    if (!current.oauthAuthUrl || !current.oauthTokenUrl || (!current.oauthClientId && current.transport === "http")) {
      const disc = await runDiscoverAndPersist(current, { registerClient: true, redirectUri });
      if (disc.ok) {
        current = disc.server;
        discovered = true;
        registeredClient = disc.registeredClient;
      } else if (!current.oauthAuthUrl || !current.oauthTokenUrl) {
        auditLog(repos, req, "mcp.oauth.start", { type: "mcp_server", id }, "error", { reason: disc.reason });
        return reply.code(disc.statusCode).send({ error: disc.error, reason: disc.reason });
      }
    }
    if (!current.oauthClientId) {
      auditLog(repos, req, "mcp.oauth.start", { type: "mcp_server", id }, "error", { reason: "client_id_required" });
      return reply.code(400).send({
        error: "OAuth Client ID is required for this server. Enter it in OAuth App Credentials and try again.",
        reason: "client_id_required",
      });
    }
    const started = startMcpOauthFlow(current, oauthStateStore, { redirectUri });
    if (!started.ok) {
      auditLog(repos, req, "mcp.oauth.start", { type: "mcp_server", id }, "error", { reason: started.error });
      return reply.code(started.statusCode).send(bad(started.statusCode, started.error));
    }
    auditLog(repos, req, "mcp.oauth.start", { type: "mcp_server", id }, "ok", { serverName: current.name, discovered, registeredClient });
    return { authUrl: started.authUrl, state: started.state, discovered, registeredClient };
  });
  app.get("/api/mcp/oauth/callback", async (req, reply) => {
    const q = req.query as { code?: unknown; state?: unknown; error?: unknown };
    const wantsHtml =
      typeof req.headers.accept === "string" && req.headers.accept.toLowerCase().includes("text/html");
    const respondError = (status: number, message: string, serverName?: string | null) => {
      if (wantsHtml) {
        return reply
          .code(status)
          .type("text/html; charset=utf-8")
          .send(renderOauthCallbackHtml({ ok: false, serverName: serverName ?? null }));
      }
      return reply.code(status).send(bad(status, message));
    };
    const state = typeof q.state === "string" ? q.state : undefined;
    if (typeof q.error === "string" && q.error.length > 0) {
      if (state) oauthStateStore.consume(state);
      auditLog(repos, req, "mcp.oauth.callback", { type: "mcp_server", id: null }, "denied", {
        reason: "authorization_denied",
      });
      return respondError(400, "OAuth authorization was denied");
    }
    const consumed = oauthStateStore.consume(state);
    if (!consumed.ok) {
      auditLog(repos, req, "mcp.oauth.callback", { type: "mcp_server", id: null }, "denied", {
        reason: consumed.reason,
      });
      return respondError(400, `OAuth state ${consumed.reason}`);
    }
    const entry = consumed.entry;
    const existing = repos.mcpServers.get(entry.serverId);
    if (!existing) {
      auditLog(repos, req, "mcp.oauth.callback", { type: "mcp_server", id: entry.serverId }, "error", {
        reason: "server_not_found",
      });
      return respondError(404, "MCP server not found");
    }
    if (typeof q.code !== "string" || q.code.length === 0) {
      auditLog(repos, req, "mcp.oauth.callback", { type: "mcp_server", id: existing.id }, "error", {
        reason: "missing_code",
      });
      return respondError(400, "missing authorization code", existing.name);
    }
    const exchange = await exchangeMcpOauthCode(
      { ...existing, oauthTokenUrl: existing.oauthTokenUrl ?? entry.tokenUrl },
      { code: q.code, redirectUri: entry.redirectUri, codeVerifier: entry.codeVerifier },
      secretStore,
    );
    if (!exchange.ok) {
      const patched = repos.mcpServers.patch(existing.id, { oauthLastError: exchange.error.slice(0, 240) });
      if (patched) broadcastAll({ type: "mcp_server_updated", server: patched });
      auditLog(repos, req, "mcp.oauth.callback", { type: "mcp_server", id: existing.id }, "error", {
        reason: exchange.error,
      });
      return respondError(400, exchange.error, existing.name);
    }
    let updated = repos.mcpServers.patch(existing.id, { oauthConnected: true, oauthLastError: null });
    // Best-effort post-connect tools/list probe so UI immediately displays live tool count.
    try {
      const probe = await mcpGateway.testServer(existing.id);
      updated = repos.mcpServers.patch(existing.id, {
        lastToolCount: probe.ok ? probe.toolCount : null,
        oauthLastTestedAt: Date.now(),
        oauthLastError: probe.ok ? null : (probe.error ?? "Post-connect probe failed").slice(0, 240),
      }) ?? updated;
    } catch {
      /* token saved; probe can be retried from Settings */
    }
    if (updated) broadcastAll({ type: "mcp_server_updated", server: updated });
    auditLog(repos, req, "mcp.oauth.callback", { type: "mcp_server", id: existing.id }, "ok", {
      serverName: existing.name,
      expiresAt: exchange.expiresAt,
      refreshIssued: exchange.hasRefreshToken,
    });
    if (wantsHtml) {
      return reply
        .code(200)
        .type("text/html; charset=utf-8")
        .send(renderOauthCallbackHtml({ ok: true, serverName: existing.name }));
    }
    return {
      ok: true as const,
      serverId: existing.id,
      oauthConnected: updated?.oauthConnected ?? true,
      lastToolCount: updated?.lastToolCount ?? null,
    };
  });
  app.post("/api/mcp/servers/:id/oauth/status", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = repos.mcpServers.get(id);
    if (!existing) return reply.code(404).send(bad(404, "MCP server not found"));
    const p = parse(McpOauthStatusInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid OAuth status payload"));
    const data = p.data!;
    let nextConnected = existing.oauthConnected;
    const explicit = data.oauthConnected ?? data.connected;
    if (explicit !== undefined) nextConnected = explicit;
    if (data.test === true) {
      const token = await secretStore.get(mcpOauthAccessTokenRef(id));
      nextConnected = token !== null && token.length > 0;
    }
    const updated = repos.mcpServers.patch(id, { oauthConnected: nextConnected });
    if (!updated) return reply.code(404).send(bad(404, "MCP server not found"));
    const health = await computeOauthHealth(updated);
    return { ...updated, health };
  });
  app.delete("/api/mcp/servers/:id/oauth", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = repos.mcpServers.get(id);
    if (!existing) {
      auditLog(repos, req, "mcp.oauth.disconnect", { type: "mcp_server", id }, "error", { reason: "not_found" });
      return reply.code(404).send(bad(404, "MCP server not found"));
    }
    if (existing.oauthRevocationUrl) {
      const [accessToken, refreshToken, clientSecret] = await Promise.all([
        secretStore.get(mcpOauthAccessTokenRef(id)),
        secretStore.get(mcpOauthRefreshTokenRef(id)),
        secretStore.get(mcpOauthClientSecretRef(id)),
      ]);
      if (refreshToken) {
        await revokeMcpOauthToken(existing.oauthRevocationUrl, {
          token: refreshToken,
          tokenTypeHint: "refresh_token",
          clientId: existing.oauthClientId,
          clientSecret,
        });
      }
      if (accessToken) {
        await revokeMcpOauthToken(existing.oauthRevocationUrl, {
          token: accessToken,
          tokenTypeHint: "access_token",
          clientId: existing.oauthClientId,
          clientSecret,
        });
      }
    }
    await mcpGateway.deleteOauthSecrets(id);
    const updated = repos.mcpServers.patch(id, { oauthConnected: false, oauthLastError: null });
    if (!updated) return reply.code(404).send(bad(404, "MCP server not found"));
    broadcastAll({ type: "mcp_server_updated", server: updated });
    auditLog(repos, req, "mcp.oauth.disconnect", { type: "mcp_server", id }, "ok", { serverName: existing.name });
    return { ...updated, ok: true as const };
  });
  app.get("/api/mcp/expose", async () => {
    const addr = app.server.address();
    const listenPort =
      addr && typeof addr === "object" && typeof addr.port === "number"
        ? addr.port
        : Number(process.env.PORT ?? 4317) || 4317;
    const token = await secretStore.get(HTTP_MCP_TOKEN_SECRET_REF);
    return {
      enabled: exposeMcp,
      url: `http://127.0.0.1:${listenPort}/mcp`,
      toolCount: HTTP_MCP_TOOLS.length,
      tokenConfigured: token !== null && token.length > 0,
    };
  });
  app.post("/api/mcp/expose/rotate-token", async (req) => {
    const token = randomBytes(32).toString("base64url");
    await secretStore.set(HTTP_MCP_TOKEN_SECRET_REF, token);
    auditLog(repos, req, "mcp.token.rotate", { type: "http_mcp", id: "expose" }, "ok", {});
    return { ok: true as const, token };
  });

  // ---- Secret requests (Phase T4-T7) ----
  app.get("/api/secrets/requests", async (req) => {
    const q = req.query as { status?: string };
    return secretRequests.list(q.status ? { status: q.status } : {});
  });
  app.post("/api/secrets/requests", async (req, reply) => {
    const p = parse(CreateSecretRequestSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid secret request payload"));
    try {
      const created = secretRequests.create(p.data!);
      return reply.code(201).send(created);
    } catch (e) {
      return sendSecretRequestError(reply, e);
    }
  });
  app.post("/api/secrets/requests/:id/fulfill", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(FulfillSecretRequestSchema, req.body);
    if (!p.success) {
      auditLog(repos, req, "secret.fulfill", { type: "secret_request", id }, "error", { reason: "invalid_payload" });
      return reply.code(400).send(bad(400, "invalid secret request fulfillment payload"));
    }
    try {
      const updated = await secretRequests.fulfill(id, p.data!.value);
      auditLog(repos, req, "secret.fulfill", { type: "secret_request", id }, "ok", {
        label: updated.label,
        envName: updated.envName,
        targetScope: updated.targetScope,
        targetId: updated.targetId,
      });
      return { ...updated, ok: true as const };
    } catch (e) {
      auditLog(repos, req, "secret.fulfill", { type: "secret_request", id }, "error", {
        reason: e instanceof SecretRequestError ? e.code : "error",
      });
      return sendSecretRequestError(reply, e);
    }
  });
  app.post("/api/secrets/requests/:id/cancel", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const updated = secretRequests.cancel(id);
      auditLog(repos, req, "secret.cancel", { type: "secret_request", id }, "ok", {
        label: updated.label,
        targetScope: updated.targetScope,
        targetId: updated.targetId,
      });
      return { ...updated, ok: true as const };
    } catch (e) {
      auditLog(repos, req, "secret.cancel", { type: "secret_request", id }, "error", {
        reason: e instanceof SecretRequestError ? e.code : "error",
      });
      return sendSecretRequestError(reply, e);
    }
  });

  // ---- SSH hosts, config aliases, bounded test/exec ----
  app.get("/api/connections/ssh/config-aliases", async () => sshManager.configAliases());
  app.get("/api/connections/ssh", async () => repos.sshHosts.list());
  app.post("/api/connections/ssh", async (req, reply) => {
    const p = parse(CreateSshHostSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid SSH host payload"));
    const data = p.data!;
    const created = repos.sshHosts.create({
      label: data.label,
      hostname: data.hostname,
      ...(data.actorId !== undefined ? { actorId: data.actorId } : {}),
      ...(data.alias !== undefined ? { alias: data.alias } : {}),
      ...(data.user !== undefined ? { user: data.user } : {}),
      ...(data.port !== undefined ? { port: data.port } : {}),
      ...(data.identityNote !== undefined ? { identityNote: data.identityNote } : {}),
      ...(data.remoteRuntimeDir !== undefined ? { remoteRuntimeDir: data.remoteRuntimeDir } : {}),
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
    });
    return reply.code(201).send(created);
  });
  app.patch("/api/connections/ssh/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.sshHosts.get(id)) return reply.code(404).send(bad(404, "SSH host not found"));
    const p = parse(PatchSshHostSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid SSH host payload"));
    const data = p.data!;
    const updated = repos.sshHosts.patch(id, {
      ...(data.label !== undefined ? { label: data.label } : {}),
      ...(data.alias !== undefined ? { alias: data.alias } : {}),
      ...(data.hostname !== undefined ? { hostname: data.hostname } : {}),
      ...(data.user !== undefined ? { user: data.user } : {}),
      ...(data.port !== undefined ? { port: data.port } : {}),
      ...(data.identityNote !== undefined ? { identityNote: data.identityNote } : {}),
      ...(data.remoteRuntimeDir !== undefined ? { remoteRuntimeDir: data.remoteRuntimeDir } : {}),
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
    });
    return updated ? updated : reply.code(404).send(bad(404, "SSH host not found"));
  });
  app.delete("/api/connections/ssh/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.sshHosts.delete(id)) return reply.code(404).send(bad(404, "SSH host not found"));
    return reply.code(204).send();
  });
  app.post("/api/connections/ssh/:id/test", async (req, reply) => {
    const { id } = req.params as { id: string };
    const host = repos.sshHosts.get(id);
    if (!host) return reply.code(404).send(bad(404, "SSH host not found"));
    return sshManager.test(host);
  });
  app.post("/api/connections/ssh/:id/exec", async (req, reply) => {
    const { id } = req.params as { id: string };
    const host = repos.sshHosts.get(id);
    if (!host) return reply.code(404).send(bad(404, "SSH host not found"));
    const p = parse(SshExecInputSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid SSH exec payload"));
    const result = await sshManager.exec(host, p.data!);
    auditLog(repos, req, "ssh.exec", { type: "ssh_host", id }, result.ok ? "ok" : "error", {
      label: host.label,
      hostname: host.hostname,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
    });
    return result;
  });

  // ---- Tailscale status + opt-in serve (explicit confirm) ----
  // Resolves the real listener port so serve target-matching and the default
  // serve target never hardcode 4317 when PORT/NOODLECUP_PORT differs.
  const resolveNoodlecupServePort = (): number => {
    const addr = app.server.address();
    if (typeof addr === "object" && addr !== null) return addr.port;
    return Number(process.env.PORT ?? process.env.NOODLECUP_PORT ?? "4317");
  };
  app.get("/api/connections/tailscale/status", async () =>
    getTailscaleStatus({ serveTargetPort: resolveNoodlecupServePort() }),
  );
  app.post("/api/connections/tailscale/serve", async (req, reply) => {
    const p = parse(TailscaleServeInputSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "tailscale serve requires explicit confirm: true"));
    const data = p.data!;
    const targetPort = data.port ?? resolveNoodlecupServePort();
    const result = await enableTailscaleServe(targetPort, true, {
      ...(data.httpsPort !== undefined ? { httpsPort: data.httpsPort } : {}),
    });
    auditLog(repos, req, "tailscale.serve.enable", { type: "tailscale", id: "serve" }, result.ok ? "ok" : "error", {
      port: targetPort,
      ...(data.httpsPort !== undefined ? { httpsPort: data.httpsPort } : {}),
      serveUrl: result.serveUrl,
    });
    return result;
  });
  app.post("/api/connections/tailscale/serve/off", async (req, reply) => {
    const p = parse(TailscaleServeOffInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid tailscale serve off payload"));
    const data = p.data!;
    const result = await disableTailscaleServe({
      ...(data.httpsPort !== undefined ? { httpsPort: data.httpsPort } : {}),
    });
    auditLog(repos, req, "tailscale.serve.disable", { type: "tailscale", id: "serve" }, result.ok ? "ok" : "error", {
      ...(data.httpsPort !== undefined ? { httpsPort: data.httpsPort } : {}),
    });
    return result;
  });

  // ---- Read-only database connection registry ----
  app.get("/api/connections/databases", async (req) => {
    const q = req.query as { projectId?: string };
    return q.projectId !== undefined && q.projectId.length > 0
      ? repos.dbConnections.list(q.projectId)
      : repos.dbConnections.list();
  });
  app.post("/api/connections/databases", async (req, reply) => {
    const p = parse(CreateDbConnectionSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid database connection payload"));
    const data = p.data!;
    const hasSecret = typeof data.secretValue === "string" && data.secretValue.length > 0;
    const created = repos.dbConnections.create({
      label: data.label,
      engine: data.engine,
      ...(data.actorId !== undefined ? { actorId: data.actorId } : {}),
      ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
      ...(data.host !== undefined ? { host: data.host } : {}),
      ...(data.port !== undefined ? { port: data.port } : {}),
      ...(data.databaseName !== undefined ? { databaseName: data.databaseName } : {}),
      ...(data.filePath !== undefined ? { filePath: data.filePath } : {}),
      ...(data.sslMode !== undefined ? { sslMode: data.sslMode } : {}),
      hasSecret,
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
    });
    if (hasSecret) {
      try {
        await secretStore.set(dbConnectionSecretRef(created.id), data.secretValue!);
      } catch {
        repos.dbConnections.delete(created.id);
        return reply.code(500).send(bad(500, "failed to store database secret"));
      }
    }
    return reply.code(201).send(created);
  });
  app.patch("/api/connections/databases/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = repos.dbConnections.get(id);
    if (!existing) return reply.code(404).send(bad(404, "database connection not found"));
    const p = parse(PatchDbConnectionSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid database connection payload"));
    const data = p.data!;
    let hasSecret = existing.hasSecret;
    if (data.secretValue !== undefined) {
      hasSecret = data.secretValue.length > 0;
      const ref = dbConnectionSecretRef(id);
      if (hasSecret) await secretStore.set(ref, data.secretValue);
      else await secretStore.delete(ref).catch(() => {});
    }
    const updated = repos.dbConnections.patch(id, {
      ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
      ...(data.label !== undefined ? { label: data.label } : {}),
      ...(data.engine !== undefined ? { engine: data.engine } : {}),
      ...(data.host !== undefined ? { host: data.host } : {}),
      ...(data.port !== undefined ? { port: data.port } : {}),
      ...(data.databaseName !== undefined ? { databaseName: data.databaseName } : {}),
      ...(data.filePath !== undefined ? { filePath: data.filePath } : {}),
      ...(data.sslMode !== undefined ? { sslMode: data.sslMode } : {}),
      ...(data.secretValue !== undefined ? { hasSecret } : {}),
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
    });
    return updated ? updated : reply.code(404).send(bad(404, "database connection not found"));
  });
  app.delete("/api/connections/databases/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.dbConnections.get(id)) return reply.code(404).send(bad(404, "database connection not found"));
    await secretStore.delete(dbConnectionSecretRef(id)).catch(() => {});
    repos.dbConnections.delete(id);
    return reply.code(204).send();
  });
  app.post("/api/connections/databases/:id/test", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = repos.dbConnections.get(id);
    if (!existing) return reply.code(404).send(bad(404, "database connection not found"));
    const secret = await secretStore.get(dbConnectionSecretRef(id));
    return probeDbConnection(existing, { secretValue: secret });
  });

  // ---- Managed local services ----
  app.get("/api/services", async () => serviceManager.list());
  app.post("/api/services", async (req, reply) => {
    const p = parse(CreateServiceInstanceSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid service payload"));
    const data = p.data!;
    const created = repos.serviceInstances.create({
      name: data.name,
      command: data.command,
      ...(data.actorId !== undefined ? { actorId: data.actorId } : {}),
      ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
      ...(data.args !== undefined ? { args: data.args } : {}),
      ...(data.cwd !== undefined ? { cwd: data.cwd } : {}),
      ...(data.port !== undefined ? { port: data.port } : {}),
      ...(data.autoRestart !== undefined ? { autoRestart: data.autoRestart } : {}),
    });
    return reply.code(201).send(created);
  });
  app.patch("/api/services/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.serviceInstances.get(id)) return reply.code(404).send(bad(404, "service not found"));
    const p = parse(PatchServiceInstanceSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid service payload"));
    const data = p.data!;
    const updated = repos.serviceInstances.patch(id, {
      ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.command !== undefined ? { command: data.command } : {}),
      ...(data.args !== undefined ? { args: data.args } : {}),
      ...(data.cwd !== undefined ? { cwd: data.cwd } : {}),
      ...(data.port !== undefined ? { port: data.port } : {}),
      ...(data.autoRestart !== undefined ? { autoRestart: data.autoRestart } : {}),
    });
    return updated ? updated : reply.code(404).send(bad(404, "service not found"));
  });
  app.delete("/api/services/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const removed = await serviceManager.remove(id);
    if (!removed) return reply.code(404).send(bad(404, "service not found"));
    return reply.code(204).send();
  });
  app.post("/api/services/:id/start", async (req, reply) => {
    const { id } = req.params as { id: string };
    const updated = serviceManager.start(id);
    return updated ? updated : reply.code(404).send(bad(404, "service not found"));
  });
  app.post("/api/services/:id/stop", async (req, reply) => {
    const { id } = req.params as { id: string };
    const updated = await serviceManager.stop(id);
    return updated ? updated : reply.code(404).send(bad(404, "service not found"));
  });
  app.post("/api/services/:id/restart", async (req, reply) => {
    const { id } = req.params as { id: string };
    const updated = await serviceManager.restart(id);
    return updated ? updated : reply.code(404).send(bad(404, "service not found"));
  });
  app.get("/api/services/:id/logs", async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { lines?: string };
    const n = q.lines !== undefined ? Number(q.lines) : 100;
    const logs = serviceManager.logs(id, Number.isFinite(n) ? n : 100);
    return logs ? logs : reply.code(404).send(bad(404, "service not found"));
  });

  // ---- Time & Date settings + calendar events (time-date-calendar blueprint §5) ----
  registerCalendarRoutes(app, {
    repos,
    scheduler,
    broadcast: (payload) => broadcastAll(payload),
  });

  // ---- Ops: observability & deploy endpoints (observability blueprint §3.5/§7) ----
  registerOpsRoutes(app, {
    secretStore,
    browserRunner: deploySmokeRunner,
    allowRemote: false,
  });

  // ---- Event webhooks: HMAC-verified ingest + source CRUD
  // (webhooks-tool-profiles-and-ui-debug blueprint §Integration Wiring).
  // Source metadata persists atomically (0600) under <home>/webhooks/sources.json;
  // secret values live only in the SecretStore. Verified events append a
  // redacted audit_events entry and broadcast a lightweight WS ping.
  registerWebhookRoutes(app, {
    store: createFileWebhookSourceStore({ file: join(home, "webhooks", "sources.json") }),
    secretStore,
    onVerifiedEvent: (event) => {
      auditLog(repos, "webhook", "webhook.event", { type: "webhook_source", id: event.source.id }, "ok", {
        provider: event.provider,
        event: event.event,
        byteLength: event.byteLength,
      });
      broadcastAll({
        type: "webhook_event",
        sourceId: event.source.id,
        provider: event.provider,
        event: event.event,
        byteLength: event.byteLength,
      });
    },
  });

  // ---- Scheduled tasks ----
  app.get("/api/schedules", async () => scheduler.list());
  app.post("/api/schedules", async (req, reply) => {
    const p = parse(CreateScheduledTaskSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid schedule payload"));
    try {
      const created = scheduler.create(p.data!);
      return reply.code(201).send(created);
    } catch (e) {
      return reply.code(400).send(bad(400, e instanceof Error ? e.message : String(e)));
    }
  });
  app.patch("/api/schedules/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!scheduler.get(id)) return reply.code(404).send(bad(404, "schedule not found"));
    const p = parse(PatchScheduledTaskSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid schedule payload"));
    try {
      const updated = scheduler.patch(id, p.data!);
      return updated ? updated : reply.code(404).send(bad(404, "schedule not found"));
    } catch (e) {
      return reply.code(400).send(bad(400, e instanceof Error ? e.message : String(e)));
    }
  });
  app.delete("/api/schedules/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    return scheduler.remove(id) ? reply.code(204).send() : reply.code(404).send(bad(404, "schedule not found"));
  });
  app.post("/api/schedules/:id/run-now", async (req, reply) => {
    const { id } = req.params as { id: string };
    const updated = await scheduler.runNow(id);
    return updated ? { ...updated, ok: true as const } : reply.code(404).send(bad(404, "schedule not found"));
  });

  // ---- Detached terminals (REST; backs `@noodlecup/cli` `noodlecup pane`) ----
  app.get("/api/terminals", async () => terminals.list());
  app.post("/api/terminals", async (req, reply) => {
    const p = parse(CreateTerminalSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid terminal payload"));
    const data = p.data!;
    const termId = data.termId ?? randomUUID();
    if (!validTermId(termId)) return reply.code(400).send(bad(400, "invalid terminal id"));
    if (terminals.has(termId)) return reply.code(409).send(bad(409, "terminal already open"));
    let cwd = data.cwd ?? resolveTerminalCwd(data) ?? null;
    if (!cwd) {
      const scratch = join(home, "scratch");
      await mkdir(scratch, { recursive: true }).catch(() => { /* manager falls back to tmp */ });
      cwd = scratch;
    }
    const opened = terminals.open(termId, cwd, {
      ...(data.cols !== undefined ? { cols: data.cols } : {}),
      ...(data.rows !== undefined ? { rows: data.rows } : {}),
      ...(data.shell !== undefined ? { shell: data.shell } : {}),
      ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
      ...(data.threadId !== undefined ? { threadId: data.threadId } : {}),
    });
    if (!opened) return reply.code(409).send(bad(409, "terminal already open"));
    const record = terminals.record(termId);
    if (!record) return reply.code(500).send(bad(500, "terminal record unavailable"));
    return reply.code(201).send(record);
  });
  app.get("/api/terminals/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const record = terminals.record(id);
    if (!record) return reply.code(404).send(bad(404, "terminal not found"));
    return { ...record, scrollback: terminals.scrollback(id) };
  });
  app.delete("/api/terminals/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    return terminals.remove(id) ? reply.code(204).send() : reply.code(404).send(bad(404, "terminal not found"));
  });
  app.post("/api/terminals/:id/input", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(TerminalInputSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid terminal input payload"));
    if (!terminals.write(id, p.data!.data)) {
      return reply.code(404).send(bad(404, "terminal not found or not running"));
    }
    return { ok: true as const };
  });
  app.post("/api/terminals/:id/resize", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(ResizeTerminalSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid terminal resize payload"));
    const { cols, rows } = p.data!;
    if (!terminals.resize(id, cols, rows)) {
      return reply.code(404).send(bad(404, "terminal not found or not running"));
    }
    return { ok: true as const, cols, rows };
  });

  // Internal loopback-only bridge for built-in stdio MCP shims (browser,
  // devtools, orchestration). Always active regardless of NOODLECUP_EXPOSE_MCP
  // or mesh_settings; protected by hard loopback check + ephemeral boot token.
  app.post("/internal/mcp/:server", async (req, reply) => {
    const { server } = req.params as { server: string };
    const result = await internalMcpBridge!.handleRequest({
      server,
      remoteAddress: req.raw.socket.remoteAddress,
      headers: req.headers,
      body: req.body,
    });
    if (result.body === null) return reply.code(result.status).send();
    return reply.code(result.status).send(result.body);
  });

  // HTTP MCP server: supports both legacy loopback bearer token (`NOODLECUP_EXPOSE_MCP=1`)
  // and Phase T9.2 mesh OAuth 2.0 Bearer access tokens (`mesh_settings.expose_mcp`).
  app.post("/mcp", async (req, reply) => {
    const meshCfg = repos.meshSettings.get();
    const meshMcpEnabled = meshCfg.exposeMcp && meshCfg.mode !== "local_only";
    if (!exposeMcp && !meshMcpEnabled) {
      return reply.code(404).send(bad(404, "MCP HTTP endpoint is disabled"));
    }
    const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
    const isLoopback = isLoopbackRemoteAddress(req.raw.socket.remoteAddress) && !mobileAuth.isRemote({ headers: req.headers, socketRemoteAddress: req.raw.socket.remoteAddress });

    let authorized = false;
    if (meshMcpEnabled && authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      const verified = mcpOauthServer.verifyAccessToken(token);
      if (verified) authorized = true;
    }
    if (!authorized && exposeMcp && isLoopback) {
      const expectedToken = await ensureHttpMcpToken(secretStore);
      if (verifyBearerToken(authHeader, expectedToken)) authorized = true;
    }
    if (!authorized) {
      if (!meshMcpEnabled && !isLoopback) {
        return reply.code(403).send(bad(403, "MCP HTTP endpoint accepts loopback connections only"));
      }
      return reply.code(401).send(bad(401, "unauthorized"));
    }
    const res = await handleHttpMcpRequest({ repos, sessionManager }, req.body);
    if (res.body === null) return reply.code(res.status).send();
    return reply.code(res.status).send(res.body);
  });

  // ---- Phase T9.1: HTML Preview / Render Artifacts ----
  app.get("/api/artifacts/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const loaded = await artifactStore.readHtml(id);
      if (!loaded) return reply.code(404).send(bad(404, "artifact not found"));
      reply.header("Content-Security-Policy", HTML_ARTIFACT_CSP);
      reply.header("Content-Type", "text/html; charset=utf-8");
      return reply.code(200).send(loaded.html);
    } catch (e) {
      if (e instanceof ArtifactError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.get("/api/artifacts/:id/image", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const loaded = await artifactStore.readImage(id);
      if (!loaded) return reply.code(404).send(bad(404, "artifact image not found"));
      reply.header("Content-Type", "image/png");
      return reply.code(200).send(loaded.png);
    } catch (e) {
      if (e instanceof ArtifactError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });

  // ---- Phase T9.2: OAuth 2.0 Authorization Server for /mcp ----
  const oauthBaseUrl = (req: { protocol?: string; headers: Record<string, unknown> }): string => {
    const proto = typeof req.headers["x-forwarded-proto"] === "string"
      ? req.headers["x-forwarded-proto"].split(",")[0]!.trim()
      : (req.protocol || "http");
    const host = typeof req.headers.host === "string" ? req.headers.host : "127.0.0.1:4317";
    return mcpOauthServer.resolveBaseUrl(`${proto}://${host}`);
  };
  app.get("/.well-known/oauth-protected-resource", async (req) =>
    mcpOauthServer.protectedResourceMetadata(oauthBaseUrl(req)),
  );
  app.get("/.well-known/oauth-authorization-server", async (req) =>
    mcpOauthServer.authorizationServerMetadata(oauthBaseUrl(req)),
  );
  app.post("/oauth/register", async (req, reply) => {
    const p = parse(OauthClientRegistrationSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid oauth client registration payload"));
    const res = mcpOauthServer.registerClient(p.data!, oauthBaseUrl(req));
    return reply.code(res.status).send(res.body);
  });
  app.get("/oauth/authorize", async (req, reply) => {
    const rawUrl = req.raw.url ?? "/oauth/authorize";
    const qIndex = rawUrl.indexOf("?");
    const params = new URLSearchParams(qIndex >= 0 ? rawUrl.slice(qIndex + 1) : "");
    const check = mcpOauthServer.validateAuthorizeParams(params);
    if (!check.ok) {
      return reply.code(400).send({ error: check.error, error_description: check.errorDescription });
    }
    const html = renderOAuthConsentHtml({
      clientName: check.client.name,
      clientId: check.client.id,
      redirectUri: check.redirectUri,
      state: check.state,
      codeChallenge: check.codeChallenge,
      codeChallengeMethod: check.codeChallengeMethod,
      scopes: check.scopes,
    });
    reply.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    reply.header("Content-Type", "text/html; charset=utf-8");
    return reply.code(200).send(html);
  });
  app.post("/oauth/authorize", async (req, reply) => {
    const form = parseFormBody(req.body);
    const check = mcpOauthServer.validateAuthorizeParams(form);
    if (!check.ok) {
      return reply.code(400).send({ error: check.error, error_description: check.errorDescription });
    }
    const decision = (form.get("decision") ?? "approve").toLowerCase();
    if (decision === "deny") {
      const target = appendOAuthRedirect(check.redirectUri, {
        error: "access_denied",
        ...(check.state ? { state: check.state } : {}),
      });
      return reply.redirect(target, 302);
    }
    const minted = mcpOauthServer.mintAuthorizationCode({
      clientId: check.client.id,
      redirectUri: check.redirectUri,
      scopes: check.scopes,
      codeChallenge: check.codeChallenge,
    });
    const target = appendOAuthRedirect(check.redirectUri, {
      code: minted.code,
      ...(check.state ? { state: check.state } : {}),
    });
    return reply.redirect(target, 302);
  });
  app.post("/oauth/token", async (req, reply) => {
    const res = mcpOauthServer.exchangeToken(req.body);
    return reply.code(res.status).send(res.body);
  });
  app.get("/api/mcp/oauth/clients", async () => mcpOauthServer.listClients());
  app.delete("/api/mcp/oauth/clients/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const revoked = mcpOauthServer.revokeClient(id);
    if (!revoked) return reply.code(404).send(bad(404, "oauth client not found"));
    auditLog(repos, req, "mcp.oauth.client.revoke", { type: "mcp_oauth_client", id }, "ok", {
      revokedTokens: revoked.revokedTokens,
    });
    return revoked;
  });

  // ---- Phase T9.2: Mesh (Local / Tailscale SaaS / Headscale Self-Hosted) ----
  app.get("/api/mesh/settings", async () => repos.meshSettings.get());
  app.put("/api/mesh/settings", async (req, reply) => {
    const p = parse(PutMeshSettingsInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid mesh settings payload"));
    const updated = repos.meshSettings.upsert(p.data!);
    auditLog(repos, req, "mesh.settings.update", { type: "mesh_settings", id: updated.id }, "ok", {
      mode: updated.mode,
      headscaleSubmode: updated.headscaleSubmode,
      exposeMcp: updated.exposeMcp,
    });
    return updated;
  });
  app.get("/api/mesh/status", async () => headscaleService.fullStatus());
  app.get("/api/mesh/nodes", async () => headscaleService.syncNodes());
  app.post("/api/mesh/headscale/preauth-key", async (req, reply) => {
    const p = parse(HeadscalePreauthKeyInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid headscale preauth-key payload"));
    const result = await headscaleService.mintPreauthKey(p.data!);
    auditLog(repos, req, "mesh.headscale.preauth_key", { type: "mesh", id: "headscale" }, result.ok ? "ok" : "error", {
      user: p.data!.user,
      reusable: p.data!.reusable,
    });
    if (!result.ok) return reply.code(502).send(result);
    return result;
  });
  app.get("/api/mesh/headscale/compose-template", async (req, reply) => {
    const settings = repos.meshSettings.get();
    const yaml = buildHeadscaleComposeTemplate(settings);
    reply.header("Content-Type", "text/yaml; charset=utf-8");
    return reply.code(200).send(yaml);
  });
  app.post("/api/mesh/headscale/start", async (req, reply) => {
    const res = await headscaleService.startManaged();
    auditLog(repos, req, "mesh.headscale.start", { type: "mesh", id: "headscale" }, res.ok ? "ok" : "error");
    return reply.code(res.ok ? 200 : 501).send(res);
  });
  app.post("/api/mesh/headscale/stop", async (req) => {
    const res = await headscaleService.stopManaged();
    auditLog(repos, req, "mesh.headscale.stop", { type: "mesh", id: "headscale" }, res.ok ? "ok" : "error");
    return res;
  });

  // ---- Phase T9.3: PR Watch Push Wakeups ----
  app.get("/api/pr-watches", async (req) => {
    const q = req.query as { threadId?: string; status?: string; limit?: string };
    const statusParsed = q.status ? PrWatchStatusSchema.safeParse(q.status) : null;
    const limit = q.limit ? Number(q.limit) : undefined;
    return prWatcher.list({
      ...(q.threadId ? { threadId: q.threadId } : {}),
      ...(statusParsed?.success ? { status: statusParsed.data } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
    });
  });
  app.post("/api/pr-watches", async (req, reply) => {
    const p = parse(CreatePrWatchInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid pr watch payload"));
    const watch = prWatcher.addWatch("user", p.data!);
    return reply.code(201).send(watch);
  });
  app.delete("/api/pr-watches/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!prWatcher.removeWatch(id)) return reply.code(404).send(bad(404, "pr watch not found"));
    return { ok: true as const, id };
  });
  app.post("/api/pr-watches/:id/check-now", async (req, reply) => {
    const { id } = req.params as { id: string };
    const res = await prWatcher.checkWatch(id, { manual: true });
    if (!res.watch && res.error === "watch not found") {
      return reply.code(404).send(bad(404, "pr watch not found"));
    }
    return res;
  });
  app.post("/api/webhooks/github", async (req, reply) => {
    const secret = await secretStore.get("github:webhook_secret");
    if (!secret) return reply.code(503).send(bad(503, "github webhook secret is not configured"));
    const sig = typeof req.headers["x-hub-signature-256"] === "string"
      ? req.headers["x-hub-signature-256"]
      : undefined;
    const rawBody = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
    if (!verifyGithubWebhookSignature(rawBody, sig, secret)) {
      return reply.code(401).send(bad(401, "invalid webhook signature"));
    }
    const event = typeof req.headers["x-github-event"] === "string" ? req.headers["x-github-event"] : "";
    const payload = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    return prWatcher.handleWebhookEvent(event, payload);
  });

  // ---- Phase T9.4: Self-Building Plugin SDK & Marketplace ----
  app.get("/api/plugins", async () => pluginLoader.list());
  app.post("/api/plugins/install", async (req, reply) => {
    const p = parse(InstallPluginInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid plugin install payload"));
    try {
      const installed = await pluginLoader.install(p.data!);
      return reply.code(201).send(installed);
    } catch (e) {
      if (e instanceof PluginError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.post("/api/plugins/:id/approve", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await pluginLoader.approve(id);
    } catch (e) {
      if (e instanceof PluginError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.post("/api/plugins/:id/enable", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await pluginLoader.enable(id);
    } catch (e) {
      if (e instanceof PluginError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.post("/api/plugins/:id/disable", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await pluginLoader.disable(id);
    } catch (e) {
      if (e instanceof PluginError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.delete("/api/plugins/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const removed = await pluginLoader.remove(id);
    if (!removed) return reply.code(404).send(bad(404, "plugin not found"));
    return { ok: true as const, id };
  });
  app.get("/api/plugins/:id/skill", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const skill = await pluginLoader.getSkill(id);
      if (skill === null) return reply.code(404).send(bad(404, "plugin skill not found"));
      reply.header("Content-Type", "text/markdown; charset=utf-8");
      return reply.code(200).send(skill);
    } catch (e) {
      if (e instanceof PluginError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.get("/api/plugins/marketplaces", async () => pluginMarketplace.list());
  app.post("/api/plugins/marketplaces", async (req, reply) => {
    const p = parse(CreatePluginMarketplaceInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid marketplace payload"));
    try {
      return reply.code(201).send(pluginMarketplace.add(p.data!));
    } catch (e) {
      if (e instanceof MarketplaceError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.delete("/api/plugins/marketplaces/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!pluginMarketplace.remove(id)) return reply.code(404).send(bad(404, "marketplace not found"));
    return { ok: true as const, id };
  });
  app.post("/api/plugins/marketplaces/:id/sync", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await pluginMarketplace.sync(id);
    } catch (e) {
      if (e instanceof MarketplaceError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });

  // ---- Phase T9.5: Per-Thread MCP Tool Overrides ----
  app.get("/api/threads/:id/mcp-overrides", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    return repos.threadMcpOverrides.listByThread(id);
  });
  app.put("/api/threads/:id/mcp-overrides/:serverId", async (req, reply) => {
    const { id, serverId } = req.params as { id: string; serverId: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    const p = parse(PutThreadMcpOverrideInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid mcp override payload"));
    return repos.threadMcpOverrides.upsert(id, serverId, p.data!);
  });
  app.delete("/api/threads/:id/mcp-overrides/:serverId", async (req, reply) => {
    const { id, serverId } = req.params as { id: string; serverId: string };
    if (!repos.threadMcpOverrides.delete(id, serverId)) {
      return reply.code(404).send(bad(404, "mcp override not found"));
    }
    return { ok: true as const, threadId: id, serverId };
  });

  // ---- Phase T9 D2: Project File Read, Dev Scripts, Port Killer ----
  app.get("/api/projects/:id/file", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const q = req.query as { path?: string };
    if (!q.path || !q.path.trim()) return reply.code(400).send(bad(400, "path query parameter is required"));
    try {
      return await readProjectTextFile(project.rootPath, q.path);
    } catch (e) {
      if (e instanceof FileReadError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.get("/api/projects/:id/dev-scripts", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    return detectDevScripts(project.rootPath);
  });
  app.post("/api/services/kill-port", async (req, reply) => {
    const body = (req.body ?? {}) as { port?: unknown; confirm?: unknown };
    const port = typeof body.port === "number" ? body.port : Number.NaN;
    const confirm = body.confirm === true;
    try {
      const result = await portKiller.killPort({ port, confirm });
      auditLog(repos, req, "services.kill_port", { type: "port", id: String(port) }, "ok", {
        killedCount: result.killed.length,
        stillRunning: result.stillRunning.length,
      });
      return result;
    } catch (e) {
      if (e instanceof PortKillError) {
        auditLog(repos, req, "services.kill_port", { type: "port", id: String(body.port ?? "") }, "denied", {
          reason: e.message,
        });
        return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      }
      throw e;
    }
  });

  // ---- Listening ports discovery (listening-ports blueprint §2.2): read-only ----
  app.get("/api/ports", async () => {
    const ports = await portKiller.listListeningPorts();
    // Enrich with managed-service identity by pid first, then declared port
    // (running services only — honest matching, no port/pid guesswork).
    const byPid = new Map<number, { id: string; name: string }>();
    const byPort = new Map<number, { id: string; name: string }>();
    for (const svc of serviceManager.list()) {
      if (svc.status !== "running") continue;
      if (svc.pid !== null) byPid.set(svc.pid, { id: svc.id, name: svc.name });
      if (svc.port !== null && !byPort.has(svc.port)) byPort.set(svc.port, { id: svc.id, name: svc.name });
    }
    return {
      ports: ports.map((p) => {
        const match = (p.pid !== null ? byPid.get(p.pid) : undefined) ?? byPort.get(p.port);
        return { ...p, serviceId: match?.id ?? null, serviceName: match?.name ?? null };
      }),
    };
  });

  // ---- Phase T9 D3: API Request Collections (Postman-lite) ----
  app.get("/api/api-collections", async (req) => {
    const q = req.query as { projectId?: string };
    return repos.apiCollections.list(q.projectId ? { projectId: q.projectId } : undefined);
  });
  app.post("/api/api-collections", async (req, reply) => {
    const p = parse(CreateApiCollectionInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid api collection payload"));
    return reply.code(201).send(repos.apiCollections.create("user", p.data!));
  });
  app.delete("/api/api-collections/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.apiCollections.delete(id)) return reply.code(404).send(bad(404, "api collection not found"));
    return { ok: true as const, id };
  });
  app.get("/api/api-requests", async (req) => {
    const q = req.query as { projectId?: string; collectionId?: string };
    return repos.apiRequests.list({
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.collectionId ? { collectionId: q.collectionId } : {}),
    });
  });
  app.post("/api/api-requests", async (req, reply) => {
    const p = parse(CreateApiRequestInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid api request payload"));
    return reply.code(201).send(repos.apiRequests.create("user", p.data!));
  });
  app.patch("/api/api-requests/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchApiRequestInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid api request patch"));
    const updated = repos.apiRequests.patch(id, p.data!);
    if (!updated) return reply.code(404).send(bad(404, "api request not found"));
    return updated;
  });
  app.delete("/api/api-requests/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.apiRequests.delete(id)) return reply.code(404).send(bad(404, "api request not found"));
    return { ok: true as const, id };
  });
  app.post("/api/api-requests/:id/run", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(RunApiRequestInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid api request run payload"));
    try {
      return await apiRequestRunner.run(id, p.data!);
    } catch (e) {
      if (e instanceof ApiRequestError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });

  // ---- Phase T9 D4: Docker Compose & Kubernetes Infra Tools ----
  app.get("/api/infra/docker-compose", async (req) => {
    const q = req.query as { cwd?: string; file?: string; all?: string };
    return infraTools.dockerComposeStatus({
      ...(q.cwd ? { cwd: q.cwd } : {}),
      ...(q.file ? { file: q.file } : {}),
      ...(q.all === "1" || q.all === "true" ? { all: true } : {}),
    });
  });
  app.post("/api/infra/docker-compose/action", async (req, reply) => {
    const body = (req.body ?? {}) as {
      action?: string;
      confirm?: boolean;
      cwd?: string;
      file?: string;
      projectName?: string;
      services?: string[];
    };
    if (!body.action || !["up", "down", "restart"].includes(body.action)) {
      return reply.code(400).send(bad(400, "action must be up, down, or restart"));
    }
    try {
      const res = await infraTools.dockerComposeAction({
        action: body.action as "up" | "down" | "restart",
        ...(body.confirm !== undefined ? { confirm: body.confirm } : {}),
        ...(body.cwd ? { cwd: body.cwd } : {}),
        ...(body.file ? { file: body.file } : {}),
        ...(body.projectName ? { projectName: body.projectName } : {}),
        ...(body.services ? { services: body.services } : {}),
      });
      auditLog(repos, req, "infra.docker_compose", { type: "docker_compose", id: body.action }, res.ok ? "ok" : "error");
      return res;
    } catch (e) {
      if (e instanceof InfraToolError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.get("/api/infra/k8s/pods", async (req) => {
    const q = req.query as { cwd?: string; namespace?: string; allNamespaces?: string };
    return infraTools.k8sPods({
      ...(q.cwd ? { cwd: q.cwd } : {}),
      ...(q.namespace ? { namespace: q.namespace } : {}),
      ...(q.allNamespaces === "1" || q.allNamespaces === "true" ? { allNamespaces: true } : {}),
    });
  });
  app.get("/api/infra/k8s/logs", async (req, reply) => {
    const q = req.query as {
      pod?: string;
      cwd?: string;
      namespace?: string;
      container?: string;
      tail?: string;
      previous?: string;
      timestamps?: string;
    };
    if (!q.pod) return reply.code(400).send(bad(400, "pod query parameter is required"));
    try {
      return await infraTools.k8sLogs({
        pod: q.pod,
        ...(q.cwd ? { cwd: q.cwd } : {}),
        ...(q.namespace ? { namespace: q.namespace } : {}),
        ...(q.container ? { container: q.container } : {}),
        ...(q.tail ? { tail: Number(q.tail) } : {}),
        ...(q.previous === "1" || q.previous === "true" ? { previous: true } : {}),
        ...(q.timestamps === "1" || q.timestamps === "true" ? { timestamps: true } : {}),
      });
    } catch (e) {
      if (e instanceof InfraToolError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.get("/api/infra/k8s/events", async (req) => {
    const q = req.query as { cwd?: string; namespace?: string };
    return infraTools.k8sEvents({
      ...(q.cwd ? { cwd: q.cwd } : {}),
      ...(q.namespace ? { namespace: q.namespace } : {}),
    });
  });
  app.get("/api/infra/k8s/rollout-status", async (req, reply) => {
    const q = req.query as { kind?: string; name?: string; cwd?: string; namespace?: string };
    if (!q.name) return reply.code(400).send(bad(400, "name query parameter is required"));
    try {
      return await infraTools.k8sRolloutStatus({
        name: q.name,
        kind:
          q.kind === "deployment" || q.kind === "statefulset" || q.kind === "daemonset" || q.kind === "deploy"
            ? q.kind
            : "deployment",
        ...(q.cwd ? { cwd: q.cwd } : {}),
        ...(q.namespace ? { namespace: q.namespace } : {}),
      });
    } catch (e) {
      if (e instanceof InfraToolError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });

  // ---- Phase T9 D5: Test Runs History & Runner ----
  app.get("/api/test-runs", async (req) => {
    const q = req.query as { projectId?: string; kind?: string; threadId?: string; limit?: string };
    const kindParsed = q.kind ? TestRunKindSchema.safeParse(q.kind) : null;
    const limit = q.limit ? Number(q.limit) : undefined;
    return testRunService.list({
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(kindParsed?.success ? { kind: kindParsed.data } : {}),
      ...(q.threadId ? { threadId: q.threadId } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
    });
  });
  app.post("/api/test-runs/run", async (req, reply) => {
    const p = parse(RunTestKindInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid test run payload"));
    try {
      return reply.code(201).send(await testRunService.run(p.data!));
    } catch (e) {
      if (e instanceof TestRunError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });

  // ---- Priority dev tools: perf smoke + bundle-size (blueprint D2) ----
  app.post("/api/test-runs/perf-smoke", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
    if (!rawUrl) return reply.code(400).send(bad(400, 'perf smoke requires "url"'));
    const allowedOrigins = Array.isArray(body.allowedOrigins)
      ? body.allowedOrigins.filter((o): o is string => typeof o === "string")
      : undefined;
    let result;
    try {
      result = await runPerfSmoke({
        url: rawUrl,
        ...(typeof body.requests === "number" ? { requests: body.requests } : {}),
        ...(typeof body.concurrency === "number" ? { concurrency: body.concurrency } : {}),
        ...(typeof body.timeoutMs === "number" ? { timeoutMs: body.timeoutMs } : {}),
        ...(body.method === "HEAD" ? { method: "HEAD" as const } : {}),
        ...(allowedOrigins !== undefined ? { allowedOrigins } : {}),
      });
    } catch (e) {
      return reply.code(400).send(bad(400, e instanceof Error ? e.message : String(e)));
    }
    const okRun = result.completed > 0 && result.failed === 0;
    const run = testRunService.record({
      projectId: typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null,
      threadId: typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null,
      kind: "perf",
      status: okRun ? "passed" : "failed",
      summary: { benchmark: "perf_smoke", ...result },
      durationMs: result.durationMs,
    });
    return reply.code(201).send({ run, result });
  });

  app.post("/api/test-runs/bundle-size", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
    const rawDir = typeof body.dir === "string" ? body.dir.trim() : "";
    if (!projectId) return reply.code(400).send(bad(400, 'bundle-size requires "projectId"'));
    if (!rawDir) return reply.code(400).send(bad(400, 'bundle-size requires "dir"'));
    const project = repos.projects.get(projectId);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const dir = resolve(rawDir);
    const root = resolve(project.rootPath);
    // Project-root containment: traversal outside the project is rejected.
    if (dir !== root && !dir.startsWith(root + sep)) {
      return reply.code(400).send(bad(400, "dir must be contained within the project root"));
    }
    const baselinePath =
      typeof body.baselinePath === "string" && body.baselinePath.trim()
        ? resolve(body.baselinePath.trim())
        : undefined;
    if (baselinePath && baselinePath !== root && !baselinePath.startsWith(root + sep)) {
      return reply.code(400).send(bad(400, "baselinePath must be contained within the project root"));
    }
    let result;
    try {
      result = measureBundleSizes(dir, baselinePath ? { baselinePath } : {});
    } catch (e) {
      return reply.code(400).send(bad(400, e instanceof Error ? e.message : String(e)));
    }
    const run = testRunService.record({
      projectId,
      threadId: typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null,
      kind: "perf",
      status: "passed",
      summary: { benchmark: "bundle_size_check", ...result },
      durationMs: 0,
    });
    return reply.code(201).send({ run, result });
  });

  // ---- Priority dev tools: endpoint health monitors (blueprint D3) ----
  app.get("/api/health-monitors", async (req) => {
    const q = req.query as { projectId?: string; enabled?: string };
    return repos.healthMonitors.list({
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.enabled === "true" || q.enabled === "false" ? { enabled: q.enabled === "true" } : {}),
    });
  });
  app.post("/api/health-monitors", async (req, reply) => {
    const p = parse(CreateHealthMonitorSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid health monitor payload"));
    const data = p.data!;
    const created = repos.healthMonitors.create({
      actorId: resolveAuditActor(req),
      name: data.name,
      url: data.url,
      ...(data.expectedStatus !== undefined ? { expectedStatus: data.expectedStatus } : {}),
      ...(data.intervalMs !== undefined ? { intervalMs: data.intervalMs } : {}),
      ...(data.timeoutMs !== undefined ? { timeoutMs: data.timeoutMs } : {}),
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
      ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
    });
    broadcastAll({ type: "health_monitor_updated", monitor: created });
    return reply.code(201).send(created);
  });
  app.patch("/api/health-monitors/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchHealthMonitorSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid health monitor patch payload"));
    const updated = repos.healthMonitors.patch(id, p.data!);
    if (!updated) return reply.code(404).send(bad(404, "health monitor not found"));
    broadcastAll({ type: "health_monitor_updated", monitor: updated });
    return updated;
  });
  app.delete("/api/health-monitors/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const deleted = repos.healthMonitors.delete(id);
    if (!deleted) return reply.code(404).send(bad(404, "health monitor not found"));
    return { ok: true as const, deleted: id };
  });
  app.post("/api/health-monitors/:id/check", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const monitor = await healthMonitor.checkNow(id);
      return monitor;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/not found/i.test(msg)) return reply.code(404).send(bad(404, msg));
      throw e;
    }
  });

  // ---- Phase T9 D8: Background Process & Memory Monitor (+ optional tmux) ----
  app.get("/api/processes", async () => processMonitor.list());
  app.get("/api/processes/:id/output", async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { lines?: string };
    try {
      const out = processMonitor.readOutput(id, q.lines ? Number(q.lines) : undefined);
      if (!out) return reply.code(404).send(bad(404, "process not found"));
      return out;
    } catch (e) {
      if (e instanceof ProcessMonitorError) return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      throw e;
    }
  });
  app.post("/api/processes/:id/kill", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { confirm?: unknown };
    try {
      const res = await processMonitor.kill(id, { confirm: body.confirm === true });
      if (!res) return reply.code(404).send(bad(404, "process not found"));
      auditLog(repos, req, "processes.kill", { type: "process", id }, "ok", { stopped: res.stopped });
      return res;
    } catch (e) {
      if (e instanceof ProcessMonitorError) {
        auditLog(repos, req, "processes.kill", { type: "process", id }, "denied", { reason: e.message });
        return reply.code(e.statusCode).send(bad(e.statusCode, e.message));
      }
      throw e;
    }
  });

  // ---- Persistent Project Memory (Phase T3 blueprint §2.2) ----
  app.get("/api/memories", async (req) => {
    const q = req.query as { projectId?: string; q?: string; limit?: string };
    const limit = q.limit ? Number(q.limit) : undefined;
    return repos.projectMemories.list({
      projectId: q.projectId || null,
      ...(q.q ? { q: q.q } : {}),
      ...(limit && Number.isFinite(limit) ? { limit } : {}),
    });
  });
  app.post("/api/memories", async (req, reply) => {
    const p = parse(CreateMemorySchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid memory payload"));
    const data = p.data!;
    try {
      assertMemoryHasNoSecrets(data);
    } catch (e) {
      return reply.code(400).send(bad(400, e instanceof Error ? e.message : String(e)));
    }
    const created = repos.projectMemories.create({
      scope: data.scope ?? (data.projectId ? "project" : "global"),
      projectId: data.projectId ?? null,
      title: data.title,
      summary: data.summary,
      body: data.body,
      tags: data.tags ?? [],
      sourceThreadId: data.sourceThreadId ?? null,
    });
    return reply.code(201).send(created);
  });
  app.get("/api/memories/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const mem = repos.projectMemories.get(id);
    return mem ? mem : reply.code(404).send(bad(404, "memory not found"));
  });
  app.patch("/api/memories/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchMemorySchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid memory payload"));
    const data = p.data!;
    try {
      assertMemoryHasNoSecrets(data);
    } catch (e) {
      return reply.code(400).send(bad(400, e instanceof Error ? e.message : String(e)));
    }
    const updated = repos.projectMemories.patch(id, data);
    return updated ? updated : reply.code(404).send(bad(404, "memory not found"));
  });
  app.delete("/api/memories/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    return repos.projectMemories.delete(id)
      ? reply.code(204).send()
      : reply.code(404).send(bad(404, "memory not found"));
  });

  // ---- Loopback Layout Command Seam (Phase T3 3-primitive CLI) ----
  const layoutState = { module: "chat", nav: "open", sub: "open" };
  app.get("/api/layout", async () => layoutState);
  app.post("/api/layout", async (req, reply) => {
    if (!isDesktopLoopback(req)) {
      return reply.code(403).send(bad(403, "loopback only"));
    }
    const body = (req.body ?? {}) as { module?: unknown; nav?: unknown; sub?: unknown };
    if (typeof body.module === "string" && body.module.trim()) layoutState.module = body.module.trim();
    if (body.nav === "open" || body.nav === "close") layoutState.nav = body.nav;
    else if (body.nav === "toggle") layoutState.nav = layoutState.nav === "open" ? "close" : "open";
    if (body.sub === "open" || body.sub === "close") layoutState.sub = body.sub;
    else if (body.sub === "toggle") layoutState.sub = layoutState.sub === "open" ? "close" : "open";
    broadcastAll({ type: "layout_updated", layout: layoutState });
    return layoutState;
  });
  app.get("/api/prompts", async () => repos.prompts.list());
  app.post("/api/prompts", async (req, reply) => {
    const p = parse(CreatePromptSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid prompt payload"));
    const created = repos.prompts.create({
      title: p.data!.title,
      content: p.data!.content,
      actorId: "local-user",
    });
    return reply.code(201).send(created);
  });
  app.patch("/api/prompts/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = parse(PatchPromptSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid prompt payload"));
    if (p.data!.title === undefined && p.data!.content === undefined) {
      return reply.code(400).send(bad(400, "nothing to update"));
    }
    const updated = repos.prompts.patch(id, p.data!);
    return updated ? updated : reply.code(404).send(bad(404, "prompt not found"));
  });
  app.delete("/api/prompts/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    return repos.prompts.delete(id)
      ? reply.code(204).send()
      : reply.code(404).send(bad(404, "prompt not found"));
  });
  app.get("/api/threads/:id/queue", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    return repos.threadQueue.listByThread(id);
  });
  app.post("/api/threads/:id/queue", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    const p = parse(CreateQueuedMessageSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid queued message payload"));
    const attachmentIds = p.data!.attachmentIds ?? [];
    for (const attId of attachmentIds) {
      const att = repos.threadAttachments.get(attId);
      if (!att || att.threadId !== id) {
        return reply.code(400).send(bad(400, `attachment not found: ${attId}`));
      }
    }
    const created = repos.threadQueue.enqueue({
      threadId: id,
      actorId: "local-user",
      text: p.data!.text,
      attachmentIds,
    });
    const items = repos.threadQueue.listByThread(id);
    broadcastAll({ type: "queue_updated", threadId: id, items });
    return reply.code(201).send(created);
  });
  app.delete("/api/threads/:id/queue/:itemId", async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    const item = repos.threadQueue.get(itemId);
    if (!item || item.threadId !== id) {
      return reply.code(404).send(bad(404, "queued message not found"));
    }
    repos.threadQueue.delete(itemId);
    broadcastAll({ type: "queue_updated", threadId: id, items: repos.threadQueue.listByThread(id) });
    return reply.code(204).send();
  });
  app.post("/api/threads/:id/messages/retry", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    const p = parse(RetryMessageSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid retry payload"));
    const profile = repos.profiles.get(repos.threads.get(id)!.profileId);
    if (profile) await resolveSecretsAsync(profile);
    try {
      const result = await sessionManager.retryLastFailed(
        id,
        p.data!.upToSeq,
      );
      return { ok: true as const, ...result };
    } catch (e) {
      if (e instanceof ConflictError) return reply.code(409).send(bad(409, e.message));
      const msg = e instanceof Error ? e.message : String(e);
      if (/no failed turn/.test(msg)) return reply.code(400).send(bad(400, msg));
      if (/thread not found/.test(msg)) return reply.code(404).send(bad(404, msg));
      return reply.code(502).send(bad(502, msg));
    }
  });
  app.get("/api/threads/:id/export", async (req, reply) => {
    const { id } = req.params as { id: string };
    const thread = repos.threads.get(id);
    if (!thread) return reply.code(404).send(bad(404, "thread not found"));
    const q = req.query as { format?: string };
    const format = (q.format ?? "md").toLowerCase();
    if (format !== "md" && format !== "json") {
      return reply.code(400).send(bad(400, "format must be md or json"));
    }
    const events = repos.threadEvents.listByThread(id, 5000);
    const messages: Array<{ role: "user" | "assistant"; text: string; seq: number; createdAt: number }> = [];
    let pending: { text: string; seq: number; createdAt: number } | null = null;
    const flushPending = () => {
      if (pending && pending.text.length > 0) {
        messages.push({ role: "assistant", ...pending });
      }
      pending = null;
    };
    for (const ev of events) {
      let payload: any = {};
      try { payload = JSON.parse(ev.payloadJson); } catch { /* skip malformed */ }
      if (ev.type === "user_message" && typeof payload?.text === "string") {
        flushPending();
        messages.push({ role: "user", text: payload.text, seq: ev.seq, createdAt: ev.createdAt });
      } else if (ev.type === "assistant_delta" && typeof payload?.text === "string") {
        if (!pending) pending = { text: "", seq: ev.seq, createdAt: ev.createdAt };
        pending.text += payload.text;
      } else if (ev.type === "assistant_message" && typeof payload?.text === "string") {
        if (pending) flushPending();
        else messages.push({ role: "assistant", text: payload.text, seq: ev.seq, createdAt: ev.createdAt });
      }
    }
    flushPending();
    const safeId = id.replace(/[^A-Za-z0-9._-]/g, "_");
    if (format === "json") {
      return reply
        .header("Content-Disposition", `attachment; filename="thread-${safeId}.json"`)
        .type("application/json; charset=utf-8")
        .send(JSON.stringify({
          thread: {
            id: thread.id,
            title: thread.title,
            projectId: thread.projectId,
            profileId: thread.profileId,
            createdAt: thread.createdAt,
          },
          messages,
        }, null, 2));
    }
    let md = `# ${thread.title}\n\n`;
    for (const m of messages) {
      md += `## ${m.role === "user" ? "User" : "Assistant"}\n\n${m.text}\n\n`;
    }
    return reply
      .header("Content-Disposition", `attachment; filename="thread-${safeId}.md"`)
      .type("text/markdown; charset=utf-8")
      .send(md);
  });
  app.get("/api/projects/:id/files", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const q = req.query as { q?: string; limit?: string };
    const rawLimit = q.limit !== undefined ? Number(q.limit) : undefined;
    const limit = rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : 100;
    return listProjectFiles(project.rootPath, {
      ...(q.q !== undefined ? { q: q.q } : {}),
      limit,
    });
  });
  app.post("/api/projects/:id/files/exists", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const body = (req.body ?? {}) as { paths?: unknown };
    const rawPaths = Array.isArray(body.paths) ? body.paths : [];
    const paths = rawPaths.filter((p): p is string => typeof p === "string" && p.length > 0);
    const exists = await checkProjectFilesExist(project.rootPath, paths);
    return { exists };
  });
  // Project file graph (Vault Cluster Map / Graph RAG phase 1) — modular
  // route helper keeps this shared registration file additive.
  registerProjectGraphRoutes(app, repos);

  // ---- Public benchmarks module (docs/benchmark-module-blueprint.md §3.3) ----
  const benchmarkService = new BenchmarkService({ secretStore });
  registerBenchmarkRoutes(app, benchmarkService);
  const localBenchmarkService = new LocalBenchmarkService();
  registerLocalBenchmarkRoutes(app, localBenchmarkService);
  registerRatingRoutes(app, { repos });
  registerBrainstormRoutes(app, { repos, broadcast: (payload) => broadcastAll(payload) });
  const ttsService = new KokoroTtsService();
  registerTtsRoutes(app, ttsService);
  // Kokoro is the default voice engine: auto-start when installed so replies
  // never silently drop to the robotic browser fallback. Skip inside Vitest.
  if (process.env.NOODLECUP_KOKORO_AUTOSTART !== "0" && !process.env.VITEST) {
    void ttsService.start().catch(() => {});
  }
  app.post("/api/projects/:id/git/stage", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const p = parse(GitStageInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid git stage payload"));
    const paths = p.data!.paths;
    if (p.data!.all !== true && (!paths || paths.length === 0)) {
      return reply.code(400).send(bad(400, "paths or all is required"));
    }
    const res = await stagePaths(project.rootPath, {
      ...(paths !== undefined ? { paths } : {}),
      ...(p.data!.all !== undefined ? { all: p.data!.all } : {}),
    });
    if (!res.ok) return reply.code(400).send(bad(400, res.error));
    scheduleGitDiffChanged(id);
    return getGitStatus(project.rootPath);
  });
  app.post("/api/projects/:id/git/unstage", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const p = parse(GitStageInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid git unstage payload"));
    const paths = p.data!.paths;
    if (p.data!.all !== true && (!paths || paths.length === 0)) {
      return reply.code(400).send(bad(400, "paths or all is required"));
    }
    const res = await unstagePaths(project.rootPath, {
      ...(paths !== undefined ? { paths } : {}),
      ...(p.data!.all !== undefined ? { all: p.data!.all } : {}),
    });
    if (!res.ok) return reply.code(400).send(bad(400, res.error));
    scheduleGitDiffChanged(id);
    return getGitStatus(project.rootPath);
  });
  app.post("/api/projects/:id/git/commit", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const p = parse(GitCommitInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid git commit payload"));
    if (p.data!.message.trim().length === 0) {
      return reply.code(400).send(bad(400, "commit message is required"));
    }
    const res = await commitStagedWithStatus(project.rootPath, p.data!.message);
    if (!res.ok) return reply.code(400).send(bad(400, res.error));
    scheduleGitDiffChanged(id);
    return res.result;
  });
  app.post("/api/projects/:id/git/push", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const p = parse(GitPushInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid git push payload"));
    const res = await pushBranch(project.rootPath, {
      ...(p.data!.remote !== undefined ? { remote: p.data!.remote } : {}),
      ...(p.data!.branch !== undefined ? { branch: p.data!.branch } : {}),
    });
    if (!res.ok) {
      const msg = res.output || "git push failed";
      const conflict = /rejected|non-fast-forward|fetch first|no upstream|no configured push destination|detached HEAD|invalid|not a git repository/i.test(msg);
      const code = conflict ? 409 : 502;
      return reply.code(code).send(bad(code, msg));
    }
    return { ok: true as const, remote: res.remote, branch: res.branch, output: res.output };
  });

  // WebSocket: one HTTP upgrade router for the app socket (`/ws`) and the
  // optional MV3 extension bridge (`/ws/browser-bridge`).
  const wss = new WebSocketServer({ noServer: true });
  broadcastAll = (payload: unknown) => {
    const text = JSON.stringify(payload);
    for (const ws of wss.clients) {
      try {
        if (ws.readyState === ws.OPEN) ws.send(text);
      } catch {
        /* dropped */
      }
    }
  };
  const bridgeWss = new WebSocketServer({ noServer: true });
  const wsDeviceIds = new WeakMap<WebSocket, string>();
  app.server.on("upgrade", (req, socket, head) => {
    const rawUrl = req.url ?? "/";
    const qIndex = rawUrl.indexOf("?");
    const pathname = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
    if (pathname === "/ws") {
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
      const hostHeader = typeof req.headers.host === "string" ? req.headers.host : undefined;
      if (
        origin?.trim().toLowerCase() === "null" ||
        !isOriginAllowed(origin, {
          ...(hostHeader !== undefined ? { hostHeader } : {}),
          allowedOrigins: [...allowedOriginsEnv, ...meshAllowedOrigins()],
        })
      ) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const auth = mobileAuth.authenticateWs({
        headers: req.headers,
        socketRemoteAddress: req.socket?.remoteAddress,
        url: rawUrl,
      });
      if (!auth.ok) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        if (auth.deviceId) {
          wsDeviceIds.set(ws, auth.deviceId);
          mobileAuth.registerDeviceSocket(auth.deviceId, ws);
        }
        wss.emit("connection", ws, req);
      });
    } else if (pathname === BRIDGE_WS_PATH) {
      bridgeWss.handleUpgrade(req, socket, head, (ws) => bridgeWss.emit("connection", ws, req));
    } else {
      socket.destroy();
    }
  });
  bridgeWss.on("connection", (ws, req) => {
    const socketAdapter: HubSocket = {
      send: (data) => {
        if (ws.readyState !== ws.OPEN) throw new Error("Extension bridge socket is not open");
        ws.send(data);
      },
      close: (code, reason) => {
        try {
          if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, reason);
        } catch {
          /* already closing */
        }
      },
      onMessage: (handler) => {
        const listener = (raw: unknown) => {
          handler(typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
        };
        ws.on("message", listener);
        return () => {
          ws.off("message", listener);
        };
      },
      onClose: (handler) => {
        const listener = (code: number, reason: Buffer) => {
          handler(reason && reason.length > 0 ? reason.toString("utf8") : `socket_closed:${code}`);
        };
        ws.on("close", listener);
        return () => {
          ws.off("close", listener);
        };
      },
    };
    extensionBridgeHub.attachSocket(socketAdapter, { remoteAddress: req.socket?.remoteAddress });
  });
  const loginSubs = new Map<string, Set<WebSocket>>();
  function broadcastLogin(loginId: string, event: unknown) {
    const subs = loginSubs.get(loginId);
    if (!subs) return;
    const payload = JSON.stringify({ type: "login_event", loginId, event });
    for (const ws of subs) { try { if (ws.readyState === ws.OPEN) ws.send(payload); } catch { /* dropped */ } }
  }

  // --- Interactive terminals over /ws (blueprint §2.3) ---
  // Client → server: `terminal_open { termId, projectId?, threadId?, cols?, rows?, detached? }`,
  // `terminal_input { termId, data }`, `terminal_resize { termId, cols, rows }`,
  // `terminal_close { termId }`.
  // Server → client: `terminal_output { termId, data, stream }`,
  // `terminal_exit { termId, code }`, plus `terminal_error { termId, error }`
  // for refused opens. Sessions opened by a socket are owned by it and killed
  // on close (unless `detached: true`); sessions opened via REST `/api/terminals`
  // (or detached) survive and may be attached to by a socket without being
  // killed when it disconnects.
  wss.on("connection", (ws: WebSocket) => {
    // Terminals opened by *this* socket; killed on close.
    const socketTerms = new Set<string>();
    // Live-browser watchers opened by *this* socket; detached on close.
    const socketBrowserUnsubs: Array<() => void> = [];
    ws.on("message", (raw: Buffer) => {
      let msg: any;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === "subscribe" && typeof msg.threadId === "string") {
        const threadId: string = msg.threadId;
        const afterSeq = Number(msg.afterSeq ?? 0) || 0;
        if (!threadSubs.has(threadId)) threadSubs.set(threadId, new Set());
        threadSubs.get(threadId)!.add(ws);
        // Synchronous replay (single-threaded) before any live broadcast can interleave.
        for (const record of repos.threadEvents.listAfterSeq(threadId, afterSeq)) {
          try { ws.send(JSON.stringify({ type: "event", record })); } catch { /* dropped */ }
        }
      } else if (msg.type === "login_subscribe" && typeof msg.loginId === "string") {
        const loginId: string = msg.loginId;
        // Single fan-out: `broadcastLogin` is already registered once by `loginRunner.start`.
        // Replay buffered history synchronously before live events can interleave.
        if (!loginSubs.has(loginId)) loginSubs.set(loginId, new Set());
        loginSubs.get(loginId)!.add(ws);
        for (const event of loginRunner.log(loginId)) {
          try { ws.send(JSON.stringify({ type: "login_event", loginId, event })); } catch { /* dropped */ }
        }
      } else if (msg.type === "login_input" && typeof msg.loginId === "string") {
        loginRunner.writeInput(msg.loginId, String(msg.text ?? ""));
      } else if (msg.type === "activity" && (msg.channel === "desktop" || msg.channel === "mobile")) {
        notificationRouter.recordActivity(msg.channel, wsDeviceIds.get(ws));
      } else if (msg.type === "notif_ack" && typeof msg.tag === "string" && msg.tag.length > 0) {
        notificationRouter.ackNotification(msg.tag);
      } else if (msg.type === "terminal_open" && validTermId(msg.termId)) {
        const termId: string = msg.termId;
        const cols = clampTermDimension(msg.cols, TERMINAL_MIN_COLS, TERMINAL_MAX_COLS, 80);
        const rows = clampTermDimension(msg.rows, TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS, 24);
        // Attach to an existing unowned (REST-opened or detached) session without
        // taking kill-on-close ownership. Already-owned sessions refuse re-opens.
        const attachExisting = (): boolean => {
          if (!terminals.has(termId)) return false;
          if (ws.readyState !== ws.OPEN) return true;
          const owners = termOwners.get(termId);
          if (owners && owners.size > 0) {
            try { ws.send(JSON.stringify({ type: "terminal_error", termId, error: "terminal already open" })); } catch { /* dropped */ }
            return true;
          }
          let nextOwners = owners;
          if (!nextOwners) { nextOwners = new Set(); termOwners.set(termId, nextOwners); }
          nextOwners.add(ws);
          return true;
        };
        if (!attachExisting()) {
          const openSession = (cwd: string) => {
            if (ws.readyState !== ws.OPEN) return;
            if (terminals.open(termId, cwd, { cols, rows })) {
              if (msg.detached !== true) socketTerms.add(termId);
              let owners = termOwners.get(termId);
              if (!owners) { owners = new Set(); termOwners.set(termId, owners); }
              owners.add(ws);
            } else if (!attachExisting()) {
              try { ws.send(JSON.stringify({ type: "terminal_error", termId, error: "terminal already open" })); } catch { /* dropped */ }
            }
          };
          const known = resolveTerminalCwd(msg);
          if (known !== null) {
            openSession(known);
          } else {
            // Projectless/threadless: the shared scratch dir (created once,
            // best-effort — the manager degrades to the OS temp dir if missing).
            void (async () => {
              const scratch = join(home, "scratch");
              await mkdir(scratch, { recursive: true }).catch(() => { /* fallback */ });
              if (!attachExisting()) openSession(scratch);
            })();
          }
        }
      } else if (msg.type === "terminal_subscribe" && validTermId(msg.termId)) {
        const termId: string = msg.termId;
        const record = terminals.record(termId);
        if (!record && !terminals.has(termId)) {
          try { ws.send(JSON.stringify({ type: "terminal_error", termId, error: "terminal not found" })); } catch { /* dropped */ }
        } else {
          let owners = termOwners.get(termId);
          if (!owners) { owners = new Set(); termOwners.set(termId, owners); }
          owners.add(ws);
          // Replay scrollback synchronously before any live broadcast can interleave.
          const scrollback = terminals.scrollback(termId);
          if (scrollback) {
            try { ws.send(JSON.stringify({ type: "terminal_output", termId, data: scrollback, stream: "stdout" })); } catch { /* dropped */ }
          }
          if (record && !record.alive) {
            try { ws.send(JSON.stringify({ type: "terminal_exit", termId, code: record.exitCode })); } catch { /* dropped */ }
          }
        }
      } else if (msg.type === "terminal_input" && validTermId(msg.termId)) {
        terminals.write(msg.termId, typeof msg.data === "string" ? msg.data : "");
      } else if (msg.type === "terminal_resize" && validTermId(msg.termId)) {
        const termId: string = msg.termId;
        const { cols, rows } = msg;
        const authorized = socketTerms.has(termId) || (termOwners.get(termId)?.has(ws) ?? false);
        if (
          authorized &&
          typeof cols === "number" && Number.isInteger(cols) &&
          cols >= TERMINAL_MIN_COLS && cols <= TERMINAL_MAX_COLS &&
          typeof rows === "number" && Number.isInteger(rows) &&
          rows >= TERMINAL_MIN_ROWS && rows <= TERMINAL_MAX_ROWS
        ) {
          terminals.resize(termId, cols, rows);
        }
      } else if (msg.type === "terminal_close" && validTermId(msg.termId)) {
        terminals.kill(msg.termId);
        socketTerms.delete(msg.termId);
      } else if (msg.type === "browser_subscribe") {
        // Screencast + state streaming for one browser session (blueprint §4).
        const session = normalizeSessionKey(msg.session);
        socketBrowserUnsubs.push(
          browserService.addWatcher(session, (m) => {
            if (ws.readyState !== ws.OPEN) return;
            try { ws.send(JSON.stringify(m)); } catch { /* dropped */ }
          }),
        );
      } else if (msg.type === "browser_input") {
        // User input forwarding (Take Over): scroll/key/element actions plus
        // the takeover toggle itself. Failures surface as browser_error.
        const session = normalizeSessionKey(msg.session);
        const parsed = BrowserInputSchema.safeParse(msg.input);
        if (!parsed.success) {
          if (ws.readyState === ws.OPEN) {
            try { ws.send(JSON.stringify({ type: "browser_error", session, error: "invalid browser input payload" })); } catch { /* dropped */ }
          }
        } else {
          void browserService.applyInput(session, parsed.data).catch((e: unknown) => {
            if (ws.readyState !== ws.OPEN) return;
            const error = e instanceof Error ? e.message : String(e);
            try { ws.send(JSON.stringify({ type: "browser_error", session, error })); } catch { /* dropped */ }
          });
        }
      }
    });
    ws.on("close", () => {
      for (const [tid, subs] of threadSubs) {
        subs.delete(ws);
        if (subs.size === 0) threadSubs.delete(tid);
      }
      for (const [lid, subs] of loginSubs) {
        subs.delete(ws);
        if (subs.size === 0) loginSubs.delete(lid);
      }
      // Every terminal this socket opened dies with it (no orphaned shells);
      // detached/REST sessions only lose this socket as an owner.
      for (const termId of socketTerms) terminals.kill(termId);
      socketTerms.clear();
      for (const [termId, owners] of termOwners) {
        owners.delete(ws);
        if (owners.size === 0) termOwners.delete(termId);
      }
      // Browser watchers detach with the socket (polling stops at zero watchers).
      for (const unsub of socketBrowserUnsubs) { try { unsub(); } catch { /* noop */ } }
      socketBrowserUnsubs.length = 0;
      const devId = wsDeviceIds.get(ws);
      if (devId) mobileAuth.unregisterDeviceSocket(devId, ws);
    });
  });

  const stopOrchestration = () => {
    notificationRouter.stop();
    leaseWatchdog.stop();
    prWatcher.stop();
    threadLifecycle.stop();
    conflictRadar.cancelAll();
    healthMonitor.stop();
    for (const timer of gitDiffTimers.values()) clearTimeout(timer);
    gitDiffTimers.clear();
  };

  const close = async () => {
    stopOrchestration();
    scheduler.close();
    terminals.closeAll();
    await pluginLoader.closeAll().catch(() => {});
    await headscaleService.stopManaged().catch(() => {});
    await serviceManager.closeAll().catch(() => {});
    await codeIndexService.closeAll().catch(() => {});
    await ttsService.shutdown().catch(() => {});
    await loginRunner.cancelAll().catch(() => {});
    await sessionManager.closeAll().catch(() => {});
    await extensionBridgeHub.close().catch(() => {});
    await browserService.closeAll().catch(() => {});
    for (const client of wss.clients) { try { client.close(); } catch { /* noop */ } }
    for (const client of bridgeWss.clients) { try { client.close(); } catch { /* noop */ } }
    await Promise.all([
      new Promise<void>((resolve) => wss.close(() => resolve())),
      new Promise<void>((resolve) => bridgeWss.close(() => resolve())),
    ]);
    await app.close().catch(() => {});
  };
  app.addHook("onClose", async () => {
    relayBridge?.stop();
    stopOrchestration();
    scheduler.close();
    terminals.closeAll();
    await pluginLoader.closeAll().catch(() => {});
    await headscaleService.stopManaged().catch(() => {});
    await serviceManager.closeAll().catch(() => {});
    await codeIndexService.closeAll().catch(() => {});
    await ttsService.shutdown().catch(() => {});
    await sessionManager.closeAll().catch(() => {});
    await extensionBridgeHub.close().catch(() => {});
    await browserService.closeAll().catch(() => {});
  });

  leaseWatchdog.start();
  prWatcher.start();
  threadLifecycle.start();
  // Pauses itself in test environments (NODE_ENV=test / VITEST set).
  healthMonitor.start();
  // Recover any tickets that were open/in_progress/verifying before restart
  // using SQLite state alone (blueprint §5.10). Fire-and-forget: boot never blocks.
  void orchestrator.resumePending().catch(() => undefined);
  // Auto-resume top-level threads and subagents left running when the app closed.
  void sessionManager.resumeRunningThreads().catch(() => undefined);

  return {
    app,
    rateLimiter,
    mobileAuth,
    notificationRouter,
    sessionManager,
    loginRunner,
    secretStore,
    mcpGateway,
    bridges,
    browserService,
    extensionBridgeHub,
    attachmentStore,
    switches,
    handovers,
    diffGuard,
    checkpoints,
    worktreeHandoff,
    conflictRadar,
    leaseWatchdog,
    orchestrator,
    subagentService: subagentService!,
    threadLifecycle,
    healthMonitor,
    setInternalMcpUrl: (url) => internalMcpBridge?.setServerUrl(url),
    close,
  };
}
