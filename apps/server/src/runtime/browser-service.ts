import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  BrowserDriverRegistry,
  BrowserPolicyError,
  ManagedCdpDriver,
  evaluateUrl,
  sanitizeProfileKey,
  type BrowserDriver,
  type ManagedDriverOptions,
  type NavigateOptions,
  type OpenOptions,
} from "@noodlecup/browser";
import {
  BrowserPolicySchema,
  DEFAULT_BROWSER_POLICY,
  type BrowserInput,
  type BrowserPolicy,
  type BrowserSessionState,
  type BrowserTabInfo,
  type BrowserTakeoverEvent,
} from "@noodlecup/domain";

/** Shared live-session key used by the right panel and unscoped API calls. */
export const DEFAULT_BROWSER_SESSION = "default";
/** Screencast poll cadence: ~2 frames/s keeps the panel fluid without CPU churn. */
export const DEFAULT_FRAME_INTERVAL_MS = 450;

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
  | { type: "browser_frame"; session: string; seq: number; mimeType: string; data: string }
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
  private readonly inFlight = new Set<string>();
  private readonly frameSeq = new Map<string, number>();
  private readonly paused = new Map<string, boolean>();
  private readonly takeovers = new Map<string, BrowserTakeoverEvent>();
  private readonly lastErrors = new Map<string, string | null>();
  private readonly lastStateJson = new Map<string, string>();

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
    await this.registry.evict(sessionKey);
    await this.emitState(sessionKey, true);
    return saved;
  }

  // ---- Tab operations (policy-guarded; drivers never launch implicitly) ----

  /** Open tabs without creating a driver — an empty list means "no browser yet". */
  async listTabs(sessionKey: string): Promise<BrowserTabInfo[]> {
    const driver = this.registry.get(sessionKey);
    if (!driver) return [];
    try {
      return await driver.tabs();
    } catch {
      return [];
    }
  }

  hasSession(sessionKey: string): boolean {
    return this.registry.has(sessionKey);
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
      streaming: this.timers.has(sessionKey),
      takeover: this.takeovers.get(sessionKey) ?? null,
      error: this.lastErrors.get(sessionKey) ?? null,
    };
  }

  async open(sessionKey: string, rawUrl: string, opts: OpenOptions = {}): Promise<BrowserTabInfo> {
    this.assertUrlAllowed(rawUrl, sessionKey);
    const tab = await this.registry.withDriver(sessionKey, (driver) => driver.open(rawUrl, opts));
    await this.emitState(sessionKey, true);
    return tab;
  }

  async navigate(sessionKey: string, opts: NavigateOptions): Promise<BrowserTabInfo> {
    if (opts.url === undefined && !opts.back && !opts.forward && !opts.reload) {
      throw new BrowserInputError("navigate requires url, back, forward, or reload");
    }
    if (opts.url !== undefined) this.assertUrlAllowed(opts.url, sessionKey);
    const tab = await this.registry.withDriver(sessionKey, (driver) => driver.navigate(opts));
    await this.emitState(sessionKey, true);
    return tab;
  }

  async closeTab(sessionKey: string, tabId?: string): Promise<void> {
    if (!this.registry.has(sessionKey)) return; // nothing open: honest no-op
    await this.registry.withDriver(sessionKey, (driver) => driver.closeTab(tabId));
    await this.emitState(sessionKey, true);
  }

  /** Drop a session driver entirely (used on project deletion / policy change). */
  async evict(sessionKey: string): Promise<void> {
    await this.registry.evict(sessionKey);
    await this.emitState(sessionKey, true);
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
    if (!this.registry.has(sessionKey)) {
      throw new BrowserInputError("no open browser session — open a URL first");
    }
    await this.registry.withDriver(sessionKey, (driver) => this.dispatchInput(driver, input));
  }

  private async dispatchInput(driver: BrowserDriver, input: BrowserInput): Promise<void> {
    switch (input.kind) {
      case "click": {
        if (input.refOrSelector) {
          await driver.click(input.refOrSelector);
          return;
        }
        if (input.x !== undefined && input.y !== undefined) {
          throw new BrowserInputError(
            "coordinate clicks are not supported by the current browser driver — target an element (ref/selector) or use keyboard capture (Tab/Enter)",
          );
        }
        throw new BrowserInputError("click needs a target element (ref or CSS selector)");
      }
      case "type": {
        if (!input.refOrSelector) {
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
    const driver = this.registry.get(sessionKey);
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
   * stream while the watcher is attached. Polling stops when the last watcher
   * leaves — and the poll loop itself never launches a browser.
   */
  addWatcher(sessionKey: string, send: WatcherSend): () => void {
    let set = this.watchers.get(sessionKey);
    if (!set) {
      set = new Set();
      this.watchers.set(sessionKey, set);
    }
    set.add(send);
    this.startPolling(sessionKey);
    void this.emitState(sessionKey, true);
    return () => {
      set.delete(send);
      if (set.size === 0) {
        this.watchers.delete(sessionKey);
        this.stopPolling(sessionKey);
        void this.emitState(sessionKey, true);
      }
    };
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
    const driver = this.registry.get(sessionKey);
    if (!driver) return; // browser not open yet: never launch silently
    this.inFlight.add(sessionKey);
    try {
      const tabs = await driver.tabs();
      if (tabs.length > 0) {
        const shot = await driver.screenshot();
        const seq = (this.frameSeq.get(sessionKey) ?? 0) + 1;
        this.frameSeq.set(sessionKey, seq);
        this.broadcast(sessionKey, {
          type: "browser_frame",
          session: sessionKey,
          seq,
          mimeType: shot.mimeType,
          data: shot.data,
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

  // ---- Lifecycle ----

  async closeAll(): Promise<void> {
    for (const sessionKey of [...this.timers.keys()]) this.stopPolling(sessionKey);
    this.watchers.clear();
    this.inFlight.clear();
    this.paused.clear();
    this.takeovers.clear();
    this.lastErrors.clear();
    this.lastStateJson.clear();
    await this.registry.closeAll();
  }
}
