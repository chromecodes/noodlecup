import { Buffer } from "node:buffer";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  BrowserDriverRegistry,
  BrowserMcpServer,
  BrowserPolicyError,
  ManagedCdpDriver,
  evaluateUrl,
  normalizeNavigationUrl,
  sanitizeProfileKey,
  type BrowserDriver,
  type BrowserPerfMetrics,
  type BrowserPerfMetricsOptions,
  type A11yAuditOptions,
  type A11yAuditReport,
  type PreviewVerifyOptions,
  type PreviewVerifyReport,
  type ComputedStylesOptions,
  type ComputedStylesResult,
  type ConsoleLogEntry,
  type ConsoleLogsOptions,
  type ManagedDriverOptions,
  type NavigateOptions,
  type NetworkErrorEntry,
  type NetworkErrorsOptions,
  type OffscreenScrapeExecutor,
  type OffscreenScrapeOptions,
  type OffscreenScrapeResult,
  type OpenOptions,
  type ScreencastHandle,
  type ViewportOptions,
} from "@noodlecup/browser";
import {
  BrowserPolicySchema,
  DEFAULT_BROWSER_POLICY,
  type BrowserDriverSource,
  type BrowserInput,
  type BrowserPolicy,
  type BrowserSessionState,
  type BrowserTabInfo,
  type BrowserTakeoverEvent,
  type BrowserUsageSummary,
} from "@noodlecup/domain";

/** Shared live-session key used by the right panel and unscoped API calls. */
export const DEFAULT_BROWSER_SESSION = "default";
/**
 * Screencast poll cadence: ~5 frames/s (JPEG, in-flight guarded) keeps typing,
 * hovering and scrolling feel responsive like a real browser without CPU churn.
 */
export const DEFAULT_FRAME_INTERVAL_MS = 200;

/**
 * Best-effort image dimensions from a base64 PNG/JPEG payload, so the console
 * can map screencast click coordinates 1:1 to Chromium viewport pixels at any
 * panel width. Pure + driver-agnostic; null when the payload is not decodable.
 */
export function detectImageSize(mimeType: string, base64: string): { width: number; height: number } | null {
  let buf: Buffer;
  try {
    buf = Buffer.from(base64, "base64");
  } catch {
    return null;
  }
  if (buf.length < 4) return null;
  if (mimeType === "image/png") {
    // IHDR chunk: bytes 12..16 signature, 16..20 width, 20..24 height (big endian).
    if (buf.length < 24 || buf.readUInt32BE(12) !== 0x49484452) return null;
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (mimeType === "image/jpeg") {
    // Walk markers from SOI; SOF0–SOF15 (minus DHT etc.) carry dimensions.
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1]!;
      if (marker === 0xff) {
        i += 1;
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = buf.readUInt16BE(i + 2);
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && len >= 7) {
        const height = buf.readUInt16BE(i + 5);
        const width = buf.readUInt16BE(i + 7);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return null;
}

/** User-input forwarding failures that map to a `browser_error` WS message. */
export class BrowserInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserInputError";
  }
}

export interface BrowserServiceOptions {
  /** Noodlecup home; policy files live under `<home>/browser-policy/`. */
  home?: string;
  /** Registry idle eviction; <= 0 disables. Defaults to the registry default. */
  idleTimeoutMs?: number;
  /** Screencast poll cadence in ms (tests inject a small value). */
  frameIntervalMs?: number;
  /** Custom driver factory (tests inject a fake driver — never real Chrome). */
  createDriver?: (sessionKey: string) => BrowserDriver;
  /** Launch mode for the default ManagedCdpDriver factory. */
  headless?: boolean;
  /** Screencast viewport for the default factory. */
  viewport?: { width: number; height: number };
  /** Extra options merged into the default ManagedCdpDriver factory. */
  driverOptions?: Partial<Omit<ManagedDriverOptions, "profileKey" | "policy">>;
}

/** Server → client messages pushed to every watcher of a browser session. */
export type BrowserServiceMessage =
  | { type: "browser_state"; session: string; state: BrowserSessionState }
  | {
      type: "browser_frame";
      session: string;
      seq: number;
      mimeType: string;
      data: string;
      /** Source viewport pixels (decoded from the frame payload when possible). */
      width?: number;
      height?: number;
    }
  | { type: "browser_takeover"; session: string; paused: boolean; request?: BrowserTakeoverEvent }
  | { type: "browser_error"; session: string; error: string };

type WatcherSend = (msg: BrowserServiceMessage) => void;

/**
 * Normalize an untrusted session key into a safe registry/profile segment.
 * Empty/invalid values fall back to the shared default session — never throws.
 */
export function normalizeSessionKey(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_BROWSER_SESSION;
  if (typeof raw !== "string") return DEFAULT_BROWSER_SESSION;
  return sanitizeProfileKey(raw) || DEFAULT_BROWSER_SESSION;
}

function policyFilePath(home: string, sessionKey: string): string {
  return join(home, "browser-policy", `${sanitizeProfileKey(sessionKey)}.json`);
}

/** Read a stored policy; missing/invalid files fall back to the defaults. */
export function readBrowserPolicy(home: string, sessionKey: string): BrowserPolicy {
  try {
    const parsed = BrowserPolicySchema.safeParse(JSON.parse(readFileSync(policyFilePath(home, sessionKey), "utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    /* missing or invalid: defaults */
  }
  return { ...DEFAULT_BROWSER_POLICY };
}

/** Validate and persist a policy file (private mode; never contains secrets). */
export function writeBrowserPolicy(home: string, sessionKey: string, policy: BrowserPolicy): BrowserPolicy {
  const parsed = BrowserPolicySchema.safeParse(policy);
  if (!parsed.success) throw new BrowserInputError("invalid browser policy payload");
  mkdirSync(join(home, "browser-policy"), { recursive: true, mode: 0o700 });
  writeFileSync(policyFilePath(home, sessionKey), JSON.stringify(parsed.data, null, 2), { mode: 0o600 });
  return parsed.data;
}

/**
 * Thin lifecycle wrapper over `@noodlecup/browser`: owns one
 * `BrowserDriverRegistry` (lazy per-session ManagedCdpDrivers), policy-guarded
 * tab operations, the human Take Over state machine, and the screencast poll
 * loop that streams PNG frames + state to `/ws` watchers. Drivers are created
 * only on explicit operations — `listTabs`/`tick` never launch a browser, and
 * `closeAll()` (wired into server shutdown) tears every driver down.
 */
export class BrowserService {
  private readonly registry: BrowserDriverRegistry;
  private readonly home: string;
  private readonly frameIntervalMs: number;
  private readonly watchers = new Map<string, Set<WatcherSend>>();
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly screencasts = new Map<string, { handle: ScreencastHandle; driver: BrowserDriver }>();
  private readonly screencastStarting = new Map<string, Promise<void>>();
  private readonly inFlight = new Set<string>();
  private offscreenExecutor: OffscreenScrapeExecutor | null = null;
  private readonly frameSeq = new Map<string, number>();
  private readonly paused = new Map<string, boolean>();
  private readonly takeovers = new Map<string, BrowserTakeoverEvent>();
  private readonly lastErrors = new Map<string, string | null>();
  private readonly lastStateJson = new Map<string, string>();
  /** Per-session MCP servers sharing live drivers/policy and preserving snapshot refs. */
  private readonly mcpServers = new Map<string, BrowserMcpServer>();
  /** Optional connected MV3 extension driver (owned by ExtensionBridgeHub). */
  private extensionDriver: BrowserDriver | null = null;
  private driverSource: BrowserDriverSource = "managed";
  /** Lightweight in-memory usage counters; reset on process restart. */
  private readonly usage = {
    startedAt: Date.now(),
    toolCalls: 0,
    frames: 0,
    screenshots: 0,
    bytesTransferred: 0,
  };

  constructor(opts: BrowserServiceOptions = {}) {
    this.home = opts.home ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
    this.frameIntervalMs =
      typeof opts.frameIntervalMs === "number" && opts.frameIntervalMs > 0 ? opts.frameIntervalMs : DEFAULT_FRAME_INTERVAL_MS;
    this.registry = new BrowserDriverRegistry({
      ...(opts.idleTimeoutMs !== undefined ? { idleTimeoutMs: opts.idleTimeoutMs } : {}),
      createDriver:
        opts.createDriver ??
        ((sessionKey: string) =>
          new ManagedCdpDriver({
            profileKey: sessionKey,
            headless: opts.headless ?? true,
            viewport: opts.viewport ?? { width: 1024, height: 640 },
            policy: readBrowserPolicy(this.home, sessionKey),
            ...(opts.driverOptions ?? {}),
          })),
    });
  }

  // ---- Driver source (Managed Chromium vs connected MV3 extension) ----

  /** Hub-owned extension driver; `null` when the extension disconnects. */
  setExtensionDriver(driver: BrowserDriver | null): void {
    this.extensionDriver = driver;
    if (!driver && this.driverSource === "extension") {
      // Fall back to Managed Chromium when the extension goes away.
      this.driverSource = "managed";
    }
    this.restreamAllSessions();
  }

  hasExtensionDriver(): boolean {
    return this.extensionDriver !== null;
  }

  /** Switch driver source; returns false when extension is requested but absent. */
  setDriverSource(source: BrowserDriverSource): boolean {
    if (source === "extension" && !this.extensionDriver) return false;
    this.driverSource = source;
    this.restreamAllSessions();
    return true;
  }

  /** Rebind active screencasts after the driver source changes. */
  private restreamAllSessions(): void {
    for (const sessionKey of [...this.watchers.keys()]) {
      this.stopStreaming(sessionKey);
      void this.syncStreaming(sessionKey);
    }
  }

  getDriverSource(): BrowserDriverSource {
    return this.driverSource;
  }

  private extensionForUse(): BrowserDriver | null {
    return this.driverSource === "extension" && this.extensionDriver ? this.extensionDriver : null;
  }

  private currentDriver(sessionKey: string): BrowserDriver | undefined {
    return this.extensionForUse() ?? this.registry.get(sessionKey);
  }

  private async withActiveDriver<T>(
    sessionKey: string,
    fn: (driver: BrowserDriver) => Promise<T> | T,
  ): Promise<T> {
    const extension = this.extensionForUse();
    if (extension) return await fn(extension);
    return await this.registry.withDriver(sessionKey, fn);
  }

  /** Browser-agent usage counters (current server process only). */
  getUsage(): BrowserUsageSummary {
    const extensionSession = this.extensionForUse() ? 1 : 0;
    return {
      scope: "since-server-start",
      startedAt: this.usage.startedAt,
      toolCalls: this.usage.toolCalls,
      frames: this.usage.frames,
      screenshots: this.usage.screenshots,
      openSessions: this.registry.size + extensionSession,
      bytesTransferred: this.usage.bytesTransferred,
    };
  }

  // ---- Policy store ----

  getPolicy(sessionKey: string): BrowserPolicy {
    return readBrowserPolicy(this.home, sessionKey);
  }

  /**
   * Validate + persist a policy and evict any live driver for the session:
   * a driver bakes its policy in at creation, so the next use must rebuild.
   */
  async putPolicy(sessionKey: string, policy: BrowserPolicy): Promise<BrowserPolicy> {
    const saved = writeBrowserPolicy(this.home, sessionKey, policy);
    this.stopStreaming(sessionKey);
    await this.registry.evict(sessionKey);
    await this.emitState(sessionKey, true);
    return saved;
  }

  // ---- Tab operations (policy-guarded; drivers never launch implicitly) ----

  /** Open tabs without creating a driver — an empty list means "no browser yet". */
  async listTabs(sessionKey: string): Promise<BrowserTabInfo[]> {
    const driver = this.currentDriver(sessionKey);
    if (!driver) return [];
    try {
      return await driver.tabs();
    } catch {
      return [];
    }
  }

  hasSession(sessionKey: string): boolean {
    return this.extensionForUse() !== null || this.registry.has(sessionKey);
  }

  async getState(sessionKey: string): Promise<BrowserSessionState> {
    const tabs = await this.listTabs(sessionKey);
    const active = tabs.find((t) => t.active) ?? null;
    return {
      session: sessionKey,
      tabs,
      activeTabId: active?.id ?? null,
      url: active?.url ? active.url : null,
      title: active?.title ? active.title : null,
      loading: tabs.some((t) => t.loading === true),
      paused: this.paused.get(sessionKey) ?? false,
      streaming: (this.watchers.get(sessionKey)?.size ?? 0) > 0,
      takeover: this.takeovers.get(sessionKey) ?? null,
      error: this.lastErrors.get(sessionKey) ?? null,
    };
  }

  async open(sessionKey: string, rawUrl: string, opts: OpenOptions = {}): Promise<BrowserTabInfo> {
    // Bare hosts (`google.com`, `localhost:3000`) get a scheme here — single
    // source of truth in @noodlecup/domain; dangerous schemes survive and are
    // rejected by the policy check below.
    const url = normalizeNavigationUrl(rawUrl);
    this.assertUrlAllowed(url, sessionKey);
    const tab = await this.withActiveDriver(sessionKey, (driver) => driver.open(url, opts));
    this.usage.toolCalls += 1;
    await this.syncStreaming(sessionKey);
    await this.emitState(sessionKey, true);
    return tab;
  }

  async navigate(sessionKey: string, input: NavigateOptions): Promise<BrowserTabInfo> {
    const opts: NavigateOptions =
      input.url !== undefined ? { ...input, url: normalizeNavigationUrl(input.url) } : input;
    if (opts.url === undefined && !opts.back && !opts.forward && !opts.reload) {
      throw new BrowserInputError("navigate requires url, back, forward, or reload");
    }
    if (opts.url !== undefined) this.assertUrlAllowed(opts.url, sessionKey);
    const tab = await this.withActiveDriver(sessionKey, (driver) => driver.navigate(opts));
    this.usage.toolCalls += 1;
    await this.syncStreaming(sessionKey);
    await this.emitState(sessionKey, true);
    return tab;
  }

  async closeTab(sessionKey: string, tabId?: string): Promise<void> {
    if (!this.hasSession(sessionKey)) return; // nothing open: honest no-op
    await this.withActiveDriver(sessionKey, (driver) => driver.closeTab(tabId));
    this.usage.toolCalls += 1;
    await this.emitState(sessionKey, true);
    // If the last tab closed, stop streaming immediately (never create a page
    // just to stream an empty session).
    if (this.screencasts.has(sessionKey) || this.timers.has(sessionKey)) {
      const tabs = await this.listTabs(sessionKey);
      if (tabs.length === 0) this.stopStreaming(sessionKey);
    }
  }

  /** Drop a session driver entirely (used on project deletion / policy change). */
  async evict(sessionKey: string): Promise<void> {
    this.stopStreaming(sessionKey);
    await this.registry.evict(sessionKey);
    await this.emitState(sessionKey, true);
  }

  // ---- Viewport + UI inspection helpers (Phase D3) ----

  /** Electron main injects its hidden-worker pool here (capped at 4). */
  setOffscreenExecutor(executor: OffscreenScrapeExecutor | null): void {
    this.offscreenExecutor = executor;
  }

  hasOffscreenExecutor(): boolean {
    return this.offscreenExecutor !== null;
  }

  /**
   * Run one hidden offscreen scraping worker (auto-closed by the desktop pool).
   * URL policy is enforced before any worker is created.
   */
  async scrapeOffscreen(
    sessionKey: string,
    opts: OffscreenScrapeOptions,
  ): Promise<OffscreenScrapeResult> {
    const url = normalizeNavigationUrl(opts.url);
    this.assertUrlAllowed(url, sessionKey);
    if (!this.offscreenExecutor) {
      throw new BrowserInputError(
        "offscreen scraping is only available while the Noodlecup desktop app is hosting this server",
      );
    }
    const result = await this.offscreenExecutor({ ...opts, url });
    this.usage.toolCalls += 1;
    return result;
  }

  async setViewport(sessionKey: string, opts: ViewportOptions): Promise<void> {
    if (!this.hasSession(sessionKey)) {
      throw new BrowserInputError("no open browser session — open a URL first");
    }
    await this.withActiveDriver(sessionKey, async (driver) => {
      if (typeof driver.setViewport !== "function") {
        throw new BrowserInputError("viewport switching is not supported by the current browser driver");
      }
      await driver.setViewport(opts);
      this.usage.toolCalls += 1;
    });
    await this.emitState(sessionKey, true);
  }

  private liveDriverForInspection(sessionKey: string): BrowserDriver {
    const driver = this.currentDriver(sessionKey);
    if (!driver) throw new BrowserInputError("no open browser session — open a URL first");
    return driver;
  }

  async consoleLogs(sessionKey: string, opts: ConsoleLogsOptions = {}): Promise<ConsoleLogEntry[]> {
    const driver = this.liveDriverForInspection(sessionKey);
    if (typeof driver.consoleLogs !== "function") {
      throw new BrowserInputError("console log inspection is not supported by the current browser driver");
    }
    const entries = await driver.consoleLogs(opts);
    this.usage.toolCalls += 1;
    return entries;
  }

  async networkErrors(sessionKey: string, opts: NetworkErrorsOptions = {}): Promise<NetworkErrorEntry[]> {
    const driver = this.liveDriverForInspection(sessionKey);
    if (typeof driver.networkErrors !== "function") {
      throw new BrowserInputError("network error inspection is not supported by the current browser driver");
    }
    const entries = await driver.networkErrors(opts);
    this.usage.toolCalls += 1;
    return entries;
  }

  async computedStyles(
    sessionKey: string,
    selector: string,
    properties: string[] = [],
    opts: ComputedStylesOptions = {},
  ): Promise<ComputedStylesResult> {
    const driver = this.liveDriverForInspection(sessionKey);
    if (typeof driver.computedStyles !== "function") {
      throw new BrowserInputError("computed style inspection is not supported by the current browser driver");
    }
    const result = await driver.computedStyles(selector, properties, opts);
    this.usage.toolCalls += 1;
    return result;
  }

  async runPlaywright(sessionKey: string, script: string, opts: { tabId?: string } = {}): Promise<unknown> {
    const policy = this.getPolicy(sessionKey);
    if (!(policy.allowEvalJs === true || policy.permissionMode === "full")) {
      throw new BrowserInputError(
        "browser_run_playwright is gated: enable script execution for this project or use full permission mode",
      );
    }
    const driver = this.liveDriverForInspection(sessionKey);
    if (typeof driver.runPlaywright !== "function") {
      throw new BrowserInputError("Playwright script execution is not supported by the current browser driver");
    }
    const result = await driver.runPlaywright(script, opts);
    this.usage.toolCalls += 1;
    return result;
  }

  // ---- Phase D5: perf / a11y / preview pass-throughs + real-browser smoke ----

  /** Multi-viewport/theme visual + error + overflow verification report. */
  async previewVerify(sessionKey: string, opts: PreviewVerifyOptions = {}): Promise<PreviewVerifyReport> {
    const report = await this.withActiveDriver(sessionKey, async (driver) => {
      if (typeof driver.previewVerify !== "function") {
        throw new BrowserInputError("preview verification is not supported by the current browser driver");
      }
      return await driver.previewVerify(opts);
    });
    this.usage.toolCalls += 1;
    return report;
  }

  async a11yAudit(sessionKey: string, opts: A11yAuditOptions = {}): Promise<A11yAuditReport> {
    const report = await this.withActiveDriver(sessionKey, async (driver) => {
      if (typeof driver.a11yAudit !== "function") {
        throw new BrowserInputError("accessibility audit is not supported by the current browser driver");
      }
      return await driver.a11yAudit(opts);
    });
    this.usage.toolCalls += 1;
    return report;
  }

  async perfMetrics(sessionKey: string, opts: BrowserPerfMetricsOptions = {}): Promise<BrowserPerfMetrics> {
    const metrics = await this.withActiveDriver(sessionKey, async (driver) => {
      if (typeof driver.perfMetrics !== "function") {
        throw new BrowserInputError("performance metrics are not supported by the current browser driver");
      }
      return await driver.perfMetrics(opts);
    });
    this.usage.toolCalls += 1;
    return metrics;
  }

  /**
   * Real-browser `deploy_smoke` check: open/navigate the URL, then collect
   * console errors, network errors, and whether the snapshot mounted any nodes.
   */
  async checkPage(
    sessionKey: string,
    rawUrl: string,
  ): Promise<{
    ok: boolean;
    url: string;
    consoleErrors: ConsoleLogEntry[];
    networkErrors: NetworkErrorEntry[];
    rootMounted: boolean;
    nodeCount: number;
  }> {
    const tab = await this.open(sessionKey, rawUrl);
    const driver = this.liveDriverForInspection(sessionKey);
    const consoleErrors =
      typeof driver.consoleLogs === "function" ? await driver.consoleLogs({ limit: 50 }) : [];
    const networkErrors =
      typeof driver.networkErrors === "function" ? await driver.networkErrors({ limit: 50 }) : [];
    const snapshot = await driver.snapshot({ maxNodes: 50 });
    const nodeCount = snapshot.nodes.length;
    const rootMounted = nodeCount > 0;
    return {
      ok: rootMounted && consoleErrors.length === 0 && networkErrors.length === 0,
      url: tab.url || rawUrl,
      consoleErrors,
      networkErrors,
      rootMounted,
      nodeCount,
    };
  }

  private assertUrlAllowed(rawUrl: string, sessionKey: string): void {
    const decision = evaluateUrl(rawUrl, this.getPolicy(sessionKey));
    if (!decision.allowed) throw new BrowserPolicyError(decision.code, decision.reason);
  }

  // ---- User input forwarding (Take Over) ----

  async applyInput(sessionKey: string, input: BrowserInput): Promise<void> {
    if (input.kind === "takeover") {
      if (input.active) await this.requestTakeover(sessionKey, { ...(input.reason ? { reason: input.reason } : {}) });
      else await this.resumeTakeover(sessionKey);
      return;
    }
    if (!this.hasSession(sessionKey)) {
      throw new BrowserInputError("no open browser session — open a URL first");
    }
    await this.withActiveDriver(sessionKey, async (driver) => {
      await this.dispatchInput(driver, input);
      this.usage.toolCalls += 1;
    });
  }

  private async dispatchInput(driver: BrowserDriver, input: BrowserInput): Promise<void> {
    switch (input.kind) {
      case "click": {
        if (input.refOrSelector) {
          await driver.click(input.refOrSelector);
          return;
        }
        if (input.x !== undefined && input.y !== undefined) {
          if (typeof driver.clickAt !== "function") {
            throw new BrowserInputError(
              "coordinate clicks are not supported by the current browser driver — target an element (ref/selector) or use keyboard capture (Tab/Enter)",
            );
          }
          const x = Number.isFinite(input.x) ? Math.max(0, input.x) : 0;
          const y = Number.isFinite(input.y) ? Math.max(0, input.y) : 0;
          await driver.clickAt(x, y);
          return;
        }
        throw new BrowserInputError("click needs a target element (ref or CSS selector)");
      }
      case "type": {
        if (!input.refOrSelector) {
          // Keyboard capture: type into the focused element when supported.
          if (typeof driver.typeText === "function") {
            await driver.typeText(input.text);
            return;
          }
          throw new BrowserInputError(
            "typing needs a target element (ref or CSS selector) — or enable keyboard capture to type into the focused element",
          );
        }
        await driver.type(input.refOrSelector, input.text, { ...(input.submit ? { submit: true } : {}) });
        return;
      }
      case "scroll": {
        await driver.scroll({
          ...(input.refOrSelector ? { refOrSelector: input.refOrSelector } : {}),
          ...(input.deltaX !== undefined ? { deltaX: input.deltaX } : {}),
          ...(input.deltaY !== undefined ? { deltaY: input.deltaY } : {}),
        });
        return;
      }
      case "wheel": {
        const deltaX = typeof input.deltaX === "number" && Number.isFinite(input.deltaX) ? input.deltaX : 0;
        const deltaY = typeof input.deltaY === "number" && Number.isFinite(input.deltaY) ? input.deltaY : 0;
        if (input.x !== undefined && input.y !== undefined && typeof driver.wheelAt === "function") {
          await driver.wheelAt(Math.max(0, input.x), Math.max(0, input.y), deltaX, deltaY);
          return;
        }
        // No coordinates (or a driver without wheelAt): whole-page scroll fallback.
        await driver.scroll({ deltaX, deltaY });
        return;
      }
      case "key": {
        await driver.pressKey(input.key);
        return;
      }
      default: {
        // Exhaustive: `takeover` is handled in applyInput before dispatch.
        throw new BrowserInputError("unsupported browser input");
      }
    }
  }

  // ---- Take Over state machine ----

  async requestTakeover(
    sessionKey: string,
    req: { reason?: BrowserTakeoverEvent["reason"]; message?: string; tabId?: string } = {},
  ): Promise<BrowserTakeoverEvent> {
    const driver = this.currentDriver(sessionKey);
    let event: BrowserTakeoverEvent;
    if (driver) {
      const core = await driver.requestTakeover(req);
      event = {
        reason: core.reason,
        message: core.message,
        requestedAt: core.requestedAt,
        ...(core.tabId ? { tabId: core.tabId } : {}),
        ...(core.url ? { url: core.url } : {}),
        ...(core.title ? { title: core.title } : {}),
      };
    } else {
      const reason = req.reason ?? "manual";
      event = {
        reason,
        message: req.message ?? "User takeover requested for the browser tab.",
        requestedAt: Date.now(),
        ...(req.tabId ? { tabId: req.tabId } : {}),
      };
    }
    this.paused.set(sessionKey, true);
    this.takeovers.set(sessionKey, event);
    this.broadcast(sessionKey, { type: "browser_takeover", session: sessionKey, paused: true, request: event });
    await this.emitState(sessionKey, true);
    return event;
  }

  async resumeTakeover(sessionKey: string): Promise<void> {
    this.paused.set(sessionKey, false);
    this.takeovers.delete(sessionKey);
    this.broadcast(sessionKey, { type: "browser_takeover", session: sessionKey, paused: false });
    await this.emitState(sessionKey, true);
  }

  // ---- Screencast polling + WS watchers ----

  /**
   * Register a watcher for a session; returns its unsubscribe. The first
   * state snapshot goes out immediately, then `browser_frame` + delta state
   * stream while the watcher is attached. Drivers that support CDP screencast
   * push frames on paint (0 polling); fake/legacy drivers fall back to the
   * bounded interval poll. Both stop immediately when the last watcher leaves
   * — and neither ever launches a browser implicitly.
   */
  addWatcher(sessionKey: string, send: WatcherSend): () => void {
    let set = this.watchers.get(sessionKey);
    if (!set) {
      set = new Set();
      this.watchers.set(sessionKey, set);
    }
    set.add(send);
    void this.syncStreaming(sessionKey);
    void this.emitState(sessionKey, true);
    return () => {
      set.delete(send);
      if (set.size === 0) {
        this.watchers.delete(sessionKey);
        this.stopStreaming(sessionKey);
        void this.emitState(sessionKey, true);
      }
    };
  }

  /** Pick event-driven CDP screencast when available, else interval polling. */
  private async syncStreaming(sessionKey: string): Promise<void> {
    const set = this.watchers.get(sessionKey);
    if (!set || set.size === 0) {
      this.stopStreaming(sessionKey);
      return;
    }
    const driver = this.currentDriver(sessionKey);
    if (driver && typeof driver.startScreencast === "function") {
      if (this.screencasts.has(sessionKey)) return;
      const starting = this.screencastStarting.get(sessionKey);
      if (starting) return starting;
      this.stopPolling(sessionKey);
      const task = this.startScreencast(sessionKey, driver).finally(() => {
        this.screencastStarting.delete(sessionKey);
      });
      this.screencastStarting.set(sessionKey, task);
      return task;
    }
    if (!this.screencasts.has(sessionKey)) this.startPolling(sessionKey);
  }

  private async startScreencast(sessionKey: string, driver: BrowserDriver): Promise<void> {
    if (typeof driver.startScreencast !== "function") return;
    try {
      const handle = await driver.startScreencast({
        quality: 70,
        everyNthFrame: 1,
        onFrame: (frame) => {
          if ((this.watchers.get(sessionKey)?.size ?? 0) === 0) return;
          this.usage.screenshots += 1;
          this.usage.bytesTransferred += Math.floor(frame.data.length * 0.75);
          const seq = (this.frameSeq.get(sessionKey) ?? 0) + 1;
          this.frameSeq.set(sessionKey, seq);
          this.usage.frames += 1;
          this.broadcast(sessionKey, {
            type: "browser_frame",
            session: sessionKey,
            seq,
            mimeType: frame.mimeType,
            data: frame.data,
            ...(frame.width !== undefined ? { width: frame.width } : {}),
            ...(frame.height !== undefined ? { height: frame.height } : {}),
          });
        },
      });
      if (!handle) {
        if ((this.watchers.get(sessionKey)?.size ?? 0) > 0) this.startPolling(sessionKey);
        return;
      }
      if ((this.watchers.get(sessionKey)?.size ?? 0) === 0) {
        await handle.stop().catch(() => {});
        return;
      }
      this.screencasts.set(sessionKey, { handle, driver });
      if (this.lastErrors.get(sessionKey)) {
        this.lastErrors.set(sessionKey, null);
        await this.emitState(sessionKey, false);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.lastErrors.set(sessionKey, msg);
      // CDP screencast unavailable/refused: fall back to polling frames.
      if ((this.watchers.get(sessionKey)?.size ?? 0) > 0) this.startPolling(sessionKey);
      await this.emitState(sessionKey, false);
    }
  }

  private stopStreaming(sessionKey: string): void {
    this.stopPolling(sessionKey);
    const active = this.screencasts.get(sessionKey);
    if (active) {
      this.screencasts.delete(sessionKey);
      void active.handle.stop().catch(() => {});
    }
  }

  private broadcast(sessionKey: string, msg: BrowserServiceMessage): void {
    const set = this.watchers.get(sessionKey);
    if (!set) return;
    for (const send of set) {
      try {
        send(msg);
      } catch {
        /* dropped watcher */
      }
    }
  }

  private async emitState(sessionKey: string, force: boolean): Promise<void> {
    try {
      const state = await this.getState(sessionKey);
      const json = JSON.stringify(state);
      if (!force && this.lastStateJson.get(sessionKey) === json) return;
      this.lastStateJson.set(sessionKey, json);
      this.broadcast(sessionKey, { type: "browser_state", session: sessionKey, state });
    } catch {
      /* a state read failure must never kill the poll loop */
    }
  }

  private startPolling(sessionKey: string): void {
    if (this.timers.has(sessionKey)) return;
    const timer = setInterval(() => {
      void this.tick(sessionKey);
    }, this.frameIntervalMs);
    timer.unref?.();
    this.timers.set(sessionKey, timer);
  }

  private stopPolling(sessionKey: string): void {
    const timer = this.timers.get(sessionKey);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(sessionKey);
    }
  }

  private async tick(sessionKey: string): Promise<void> {
    if (this.inFlight.has(sessionKey)) return;
    const driver = this.currentDriver(sessionKey);
    if (!driver) return; // browser not open yet: never launch silently
    this.inFlight.add(sessionKey);
    try {
      const tabs = await driver.tabs();
      if (tabs.length > 0) {
        // Streaming frames: JPEG q70, never persisted to the screenshots dir.
        const shot = await driver.screenshot({ format: "jpeg", quality: 70, save: false });
        this.usage.screenshots += 1;
        this.usage.bytesTransferred += Math.floor(shot.data.length * 0.75);
        const seq = (this.frameSeq.get(sessionKey) ?? 0) + 1;
        this.frameSeq.set(sessionKey, seq);
        this.usage.frames += 1;
        const size = detectImageSize(shot.mimeType, shot.data);
        this.broadcast(sessionKey, {
          type: "browser_frame",
          session: sessionKey,
          seq,
          mimeType: shot.mimeType,
          data: shot.data,
          ...(size ? { width: size.width, height: size.height } : {}),
        });
      }
      if (this.lastErrors.get(sessionKey)) this.lastErrors.set(sessionKey, null);
      await this.emitState(sessionKey, false);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if ((this.lastErrors.get(sessionKey) ?? null) !== msg) this.lastErrors.set(sessionKey, msg);
      await this.emitState(sessionKey, false);
    } finally {
      this.inFlight.delete(sessionKey);
    }
  }

  /**
   * Handle one JSON-RPC MCP message against the live BrowserService singleton.
   * Shares tabs, policy, extension driver source, takeover state, and
   * desktop CDP/Playwright while preserving SnapshotRefRegistry per session.
   */
  async handleMcpMessage(rawSessionKey: unknown, message: unknown): Promise<unknown | null> {
    const sessionKey = normalizeSessionKey(rawSessionKey);
    let server = this.mcpServers.get(sessionKey);
    if (!server) {
      server = new BrowserMcpServer({
        sessionKey,
        getPolicy: () => this.getPolicy(sessionKey),
        withDriver: (fn) => this.withActiveDriver(sessionKey, fn),
      });
      this.mcpServers.set(sessionKey, server);
    }
    const response = await server.handleMessage(message);
    if (
      message &&
      typeof message === "object" &&
      !Array.isArray(message) &&
      (message as { method?: unknown }).method === "tools/call"
    ) {
      const toolName = String(
        ((message as { params?: { name?: unknown } }).params?.name) ?? "",
      );
      if (toolName === "browser_open" || toolName === "browser_navigate" || toolName === "browser_close") {
        this.usage.toolCalls += 1;
        await this.syncStreaming(sessionKey);
        await this.emitState(sessionKey, true);
      } else if (toolName === "browser_request_takeover") {
        const resObj = response as { result?: { isError?: boolean; structuredContent?: BrowserTakeoverEvent } } | null;
        if (resObj?.result && !resObj.result.isError && resObj.result.structuredContent) {
          const event = resObj.result.structuredContent;
          this.paused.set(sessionKey, true);
          this.takeovers.set(sessionKey, event);
          this.broadcast(sessionKey, { type: "browser_takeover", session: sessionKey, paused: true, request: event });
          await this.emitState(sessionKey, true);
        }
      } else if (toolName.startsWith("browser_")) {
        this.usage.toolCalls += 1;
      }
    }
    return response;
  }

  // ---- Lifecycle ----

  async closeAll(): Promise<void> {
    for (const sessionKey of [...this.timers.keys()]) this.stopPolling(sessionKey);
    for (const sessionKey of [...this.screencasts.keys()]) this.stopStreaming(sessionKey);
    this.screencasts.clear();
    this.screencastStarting.clear();
    this.mcpServers.clear();
    this.watchers.clear();
    this.inFlight.clear();
    this.paused.clear();
    this.takeovers.clear();
    this.lastErrors.clear();
    this.lastStateJson.clear();
    this.extensionDriver = null;
    this.driverSource = "managed";
    await this.registry.closeAll();
  }
}
