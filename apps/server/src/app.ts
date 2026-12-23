import { join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import { BRIDGE_DEFAULT_SERVER_URL, BRIDGE_WS_PATH, BrowserPolicyError } from "@noodlecup/browser";
import {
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
  CreateBrowserRecipeSchema,
  CreateNoteSchema,
  CreateProfileSchema,
  CreateProjectSchema,
  CreateThreadSchema,
  ForkThreadSchema,
  FsMkdirSchema,
  GitCheckoutInputSchema,
  GitCreateBranchInputSchema,
  LoginStartSchema,
  OpenInAppInputSchema,
  PatchNoteSchema,
  PatchProfileSchema,
  PatchProjectSchema,
  PatchThreadSchema,
  PermissionResponseSchema,
  PutVaultFileSchema,
  SecretInputSchema,
  SendMessageSchema,
  UpdateBrowserRecipeSchema,
  VaultArchiveInputSchema,
  VaultRestoreInputSchema,
  VaultSourceSchema,
  type HarnessBridge,
  type HarnessId,
  type ProfileRecord,
  type ThreadEventRecord,
  type ThreadStats,
} from "@noodlecup/domain";
import { createAllBridges } from "@noodlecup/bridges";
import { type Repositories } from "@noodlecup/db";
import { createSecretStore, type SecretStore } from "./secrets/store.js";
import { ConflictError, SessionManager, UnsupportedError } from "./runtime/session-manager.js";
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
  createBranch,
  getGitStatus,
  getProjectGitDiff,
  getProjectGitInfo,
  isCleanWorkingTree,
  listProjectGitBranches,
} from "./runtime/git-info.js";
import { openProjectInApp } from "./runtime/open-in-app.js";
import {
  TERMINAL_MAX_COLS,
  TERMINAL_MAX_ROWS,
  TERMINAL_MIN_COLS,
  TERMINAL_MIN_ROWS,
  TerminalManager,
} from "./runtime/terminal-manager.js";
import { deriveThreadTitle } from "./runtime/title-gen.js";
import { VaultError, VaultService } from "./runtime/vault-service.js";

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
   * `mcpConfigPath` seam. Defaults to enabled only when NOODLECUP_BROWSER_MCP=1;
   * cliPath defaults to NOODLECUP_BROWSER_MCP_CLI or the workspace
   * packages/browser/dist/cli.js. Disabled by default so tests never spawn a
   * browser.
   */
  browserMcp?: { enabled?: boolean; cliPath?: string };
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
}

export interface BuiltApp {
  app: FastifyInstance;
  sessionManager: SessionManager;
  loginRunner: LoginRunner;
  secretStore: SecretStore;
  bridges: Record<string, HarnessBridge>;
  browserService: BrowserService;
  extensionBridgeHub: ExtensionBridgeHub;
  close: () => Promise<void>;
}

/** Workspace default for the noodlecup-browser CLI (dist output of packages/browser). */
function defaultBrowserMcpCliPath(): string {
  return fileURLToPath(new URL("../../../packages/browser/dist/cli.js", import.meta.url));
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
            return reply.type(staticMimeType(candidate)).send(data);
          }
        } catch {
          /* fall through to SPA index.html */
        }
      }
      try {
        const html = await readFile(indexFile);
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
  const broadcastThread = (record: ThreadEventRecord) => {
    const subs = threadSubs.get(record.threadId);
    if (!subs) return;
    const payload = JSON.stringify({ type: "event", record });
    for (const ws of subs) { try { if (ws.readyState === ws.OPEN) ws.send(payload); } catch { /* dropped */ } }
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
  const extensionBridgeHub = new ExtensionBridgeHub({
    allowNonLoopback: opts.extensionBridge?.allowNonLoopback === true,
    getPolicy: () => browserService.getPolicy(DEFAULT_BROWSER_SESSION),
    onDriverChange: (driver) => browserService.setExtensionDriver(driver),
  });

  const browserMcpEnabled = opts.browserMcp?.enabled ?? process.env.NOODLECUP_BROWSER_MCP === "1";
  const sessionManager = new SessionManager(opts.repos, (harnessId) => {
    const b = bridges[harnessId];
    if (!b) throw new Error(`no bridge registered for harness: ${harnessId}`);
    return b;
  }, (profileId) => resolveSecrets(profileId), broadcastThread, {
    noodlecupHome: home,
    ...(opts.sessionIdleMs !== undefined ? { idleMs: opts.sessionIdleMs } : {}),
    ...(browserMcpEnabled
      ? {
          browserMcp: {
            cliPath: opts.browserMcp?.cliPath ?? process.env.NOODLECUP_BROWSER_MCP_CLI ?? defaultBrowserMcpCliPath(),
          },
        }
      : {}),
  });
  // Prime the secret cache whenever a profile is about to be used via routes.

  const repos = opts.repos;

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

  app.get("/api/harnesses", async () => bridgeList(bridges));
  app.get("/api/health", async () => ({ ok: true, secretBackend: secretStore.backend() }));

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
    for (const t of repos.threads.list(id)) await sessionManager.close(t.id).catch(() => {});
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

  // Launch an external app (VS Code / Cursor / Zed / OS file manager) on the
  // project root. Data-driven table, never a shell; 404 when the project or
  // its root is missing, 501 when the launcher binary is not on PATH.
  app.post("/api/projects/:id/open-in", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = repos.projects.get(id);
    if (!project) return reply.code(404).send(bad(404, "project not found"));
    const p = parse(OpenInAppInputSchema, req.body ?? {});
    if (!p.success) return reply.code(400).send(bad(400, "invalid open-in payload"));
    const result = openProjectInApp(project.rootPath, p.data!.app);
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
    const remote = req.socket?.remoteAddress;
    if (remote !== undefined && !isLoopbackRemoteAddress(remote) && !isLoopbackRemoteAddress(req.ip)) {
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
    const q = req.query as { cascade?: string };
    const cascade = q.cascade === "1" || q.cascade === "true";
    const profile = repos.profiles.get(id);
    if (!profile) return reply.code(404).send(bad(404, "profile not found"));
    const dependentThreads = repos.threads.listByProfile(id);
    if (dependentThreads.length > 0 && !cascade) {
      return reply.code(409).send({
        statusCode: 409,
        error: `Profile is used by ${dependentThreads.length} thread(s). Confirm cascade delete to remove the profile and its thread history.`,
        threadCount: dependentThreads.length,
      });
    }
    for (const t of dependentThreads) await sessionManager.close(t.id).catch(() => {});
    const deleted = repos.profiles.delete(id, { cascade });
    if (!deleted) return reply.code(404).send(bad(404, "profile not found"));
    if (profile.secretRef) await secretStore.delete(profile.secretRef).catch(() => {});
    secretCache.delete(id);
    return reply.code(204).send();
  });
  app.post("/api/profiles/:id/secret", async (req, reply) => {
    const { id } = req.params as { id: string };
    const profile = repos.profiles.get(id);
    if (!profile) return reply.code(404).send(bad(404, "profile not found"));
    const p = parse(SecretInputSchema, req.body);
    if (!p.success) return reply.code(400).send(bad(400, "invalid secret payload"));
    const ref = profile.secretRef ?? `profile:${id}:secret`;
    if (!profile.secretRef) repos.profiles.patch(id, { secretRef: ref });
    await secretStore.set(ref, p.data!.secret);
    secretCache.set(id, { [profile.envVarName ?? "API_KEY"]: p.data!.secret });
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
    const handle = bridge.startLogin(profile, { noBrowser: p.success ? p.data?.noBrowser : undefined });
    const loginId = loginRunner.start(handle, (lid, event) => broadcastLogin(lid, event));
    return reply.code(201).send({ loginId });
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
      const created = repos.threads.create(input);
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
    await sessionManager.close(id);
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
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    const title = deriveThreadTitle(repos.threadEvents.listByThread(id));
    const updated = repos.threads.patch(id, { title });
    return updated ? updated : reply.code(404).send(bad(404, "thread not found"));
  });
  app.get("/api/threads/:id/stats", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    // Honest stats: no harness bridge currently emits token-usage or cost
    // events, so every field is null rather than fabricated. This endpoint is
    // the stable seam to fill once bridges report real usage.
    const stats: ThreadStats = {
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      contextUsedPct: null,
      contextUsedTokens: null,
      contextLimitTokens: null,
    };
    return stats;
  });
  app.get("/api/threads/:id/events", async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { afterSeq?: string };
    if (!repos.threads.get(id)) return reply.code(404).send(bad(404, "thread not found"));
    return repos.threadEvents.listAfterSeq(id, Number(q.afterSeq ?? 0) || 0);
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

  // WebSocket: one HTTP upgrade router for the app socket (`/ws`) and the
  // optional MV3 extension bridge (`/ws/browser-bridge`).
  const wss = new WebSocketServer({ noServer: true });
  const bridgeWss = new WebSocketServer({ noServer: true });
  app.server.on("upgrade", (req, socket, head) => {
    const rawUrl = req.url ?? "/";
    const qIndex = rawUrl.indexOf("?");
    const pathname = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
    if (pathname === "/ws") {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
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
  // Client → server: `terminal_open { termId, projectId?, threadId?, cols?, rows? }`,
  // `terminal_input { termId, data }`, `terminal_resize { termId, cols, rows }`,
  // `terminal_close { termId }`.
  // Server → client: `terminal_output { termId, data, stream }`,
  // `terminal_exit { termId, code }`, plus `terminal_error { termId, error }`
  // for refused opens. Sessions are owned by the socket that opened them and
  // are killed when that socket closes or the server shuts down.
  const terminals = new TerminalManager();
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
   * Terminal cwd from a `terminal_open` message: the given project's or the
   * thread's project root. `null` when neither resolves (caller falls back to
   * the shared scratch dir). Synchronous on purpose — a project root never
   * needs I/O, and a synchronous open means `terminal_input` frames sent
   * right behind `terminal_open` always find the live session.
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
      } else if (msg.type === "terminal_open" && validTermId(msg.termId)) {
        const termId: string = msg.termId;
        const cols = clampTermDimension(msg.cols, TERMINAL_MIN_COLS, TERMINAL_MAX_COLS, 80);
        const rows = clampTermDimension(msg.rows, TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS, 24);
        const openSession = (cwd: string) => {
          if (ws.readyState !== ws.OPEN) return;
          if (terminals.open(termId, cwd, { cols, rows })) {
            socketTerms.add(termId);
            let owners = termOwners.get(termId);
            if (!owners) { owners = new Set(); termOwners.set(termId, owners); }
            owners.add(ws);
          } else {
            ws.send(JSON.stringify({ type: "terminal_error", termId, error: "terminal already open" }));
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
            openSession(scratch);
          })();
        }
      } else if (msg.type === "terminal_input" && validTermId(msg.termId)) {
        terminals.write(msg.termId, typeof msg.data === "string" ? msg.data : "");
      } else if (msg.type === "terminal_resize" && validTermId(msg.termId)) {
        const termId: string = msg.termId;
        const { cols, rows } = msg;
        if (
          socketTerms.has(termId) &&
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
      // Every terminal this socket opened dies with it (no orphaned shells).
      for (const termId of socketTerms) terminals.kill(termId);
      socketTerms.clear();
      // Browser watchers detach with the socket (polling stops at zero watchers).
      for (const unsub of socketBrowserUnsubs) { try { unsub(); } catch { /* noop */ } }
      socketBrowserUnsubs.length = 0;
    });
  });

  const close = async () => {
    terminals.closeAll();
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
    await sessionManager.closeAll().catch(() => {});
    await extensionBridgeHub.close().catch(() => {});
    await browserService.closeAll().catch(() => {});
  });

  return { app, sessionManager, loginRunner, secretStore, bridges, browserService, extensionBridgeHub, close };
}
