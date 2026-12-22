/**
 * `ExtensionBridgeDriver` — BrowserDriver implementation that speaks the
 * localhost JSON-RPC 2.0 protocol to the optional Chrome/Edge companion
 * extension. Transport is injected so the driver is fully unit-testable
 * offline and the server integration can adapt any WebSocket implementation.
 */

import type {
  BrowserDriver,
  BrowserPolicy,
  BrowserTabInfo,
  EvalOptions,
  ExtractOptions,
  ExtractResult,
  MarkdownOptions,
  MarkdownResult,
  NavigateOptions,
  OpenOptions,
  PressKeyOptions,
  ScreenshotOptions,
  ScreenshotResult,
  ScrollOptions,
  SelectOptions,
  SnapshotOptions,
  SnapshotResult,
  TakeoverEvent,
  TakeoverRequest,
  TypeOptions,
  WaitOptions,
  WaitResult,
} from "./types.js";
import { BrowserPolicyError, assessToolCall, evaluateUrl } from "./policy.js";
import {
  BRIDGE_DEFAULT_RPC_TIMEOUT_MS,
  BRIDGE_ERROR_CODES,
  BRIDGE_HELLO_METHOD,
  BRIDGE_METHOD_TOOL_NAMES,
  BridgeRpcError,
  createRpcError,
  createRpcRequest,
  createRpcResponse,
  isBridgeEventMethod,
  isJsonRpcResponse,
  type BridgeEventMethod,
  type BridgeEventParamsMap,
  type BridgeRpcMethod,
  type JsonRpcId,
  type JsonRpcMessage,
} from "./extension-protocol.js";

export interface BridgeTransport {
  /** Send a JSON-RPC envelope to the extension. May be sync or async. */
  send(message: JsonRpcMessage): void | Promise<void>;
  /** Subscribe to parsed inbound messages from the extension. Returns unsubscribe. */
  onMessage(handler: (message: unknown) => void): () => void;
  /** Subscribe to transport disconnect. Returns unsubscribe. */
  onDisconnect(handler: (reason?: unknown) => void): () => void;
  /** Optional transport shutdown hook. */
  close?(): void | Promise<void>;
}

export interface ExtensionBridgeDriverOptions {
  /** URL/SSRF/eval policy enforced before any RPC is dispatched. */
  policy?: BrowserPolicy;
  /** Per-RPC timeout in ms (default 15_000). */
  timeoutMs?: number;
  /** Session ID established during the bridge/hello handshake. */
  sessionId?: string;
  /** RPC id generator; override in tests if desired. */
  createId?: () => string;
  onTabUpdated?: (tab: BrowserTabInfo) => void;
  onPausedChange?: (paused: boolean) => void;
  onEvent?: (method: BridgeEventMethod, params: unknown) => void;
  onDisconnect?: (reason?: unknown) => void;
}

export class BridgeTimeoutError extends Error {
  constructor(
    public readonly method: string,
    public readonly timeoutMs: number,
  ) {
    super(`Extension bridge RPC timed out after ${timeoutMs}ms: ${method}`);
    this.name = "BridgeTimeoutError";
  }
}

export class BridgeDisconnectedError extends Error {
  constructor(message = "Extension bridge disconnected") {
    super(message);
    this.name = "BridgeDisconnectedError";
  }
}

interface PendingRpc {
  method: BridgeRpcMethod;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function compact<T extends object>(input: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) out[key] = value;
  }
  return out as T;
}

function asError(value: unknown, fallback: string): Error {
  if (value instanceof Error) return value;
  if (typeof value === "string" && value.length > 0) return new Error(value);
  return new Error(fallback);
}

export class ExtensionBridgeDriver implements BrowserDriver {
  private readonly transport: BridgeTransport;
  private readonly policy: BrowserPolicy;
  private readonly timeoutMs: number;
  private readonly createId: () => string;
  private readonly options: ExtensionBridgeDriverOptions;
  private readonly pending = new Map<JsonRpcId, PendingRpc>();
  private seq = 0;
  private closed = false;
  private disconnected = false;
  private pausedState = false;
  private disconnectReason: unknown = undefined;
  private closePromise: Promise<void> | null = null;
  private unsubscribeMessage: (() => void) | null = null;
  private unsubscribeDisconnect: (() => void) | null = null;
  readonly sessionId: string | undefined;

  constructor(transport: BridgeTransport, options: ExtensionBridgeDriverOptions = {}) {
    this.transport = transport;
    this.options = options;
    this.policy = options.policy ?? {};
    const requestedTimeout = options.timeoutMs ?? BRIDGE_DEFAULT_RPC_TIMEOUT_MS;
    this.timeoutMs =
      Number.isFinite(requestedTimeout) && requestedTimeout > 0
        ? requestedTimeout
        : BRIDGE_DEFAULT_RPC_TIMEOUT_MS;
    this.seq = 0;
    this.createId = options.createId ?? (() => `rpc-${++this.seq}`);
    this.sessionId = options.sessionId;
    this.unsubscribeMessage = transport.onMessage((message) => this.handleMessage(message));
    this.unsubscribeDisconnect = transport.onDisconnect((reason) => this.handleDisconnect(reason));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get isDisconnected(): boolean {
    return this.disconnected;
  }

  get isPaused(): boolean {
    return this.pausedState;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  private assertUsable(): void {
    if (this.closed) throw new BridgeDisconnectedError("Browser driver is closed");
    if (this.disconnected) throw new BridgeDisconnectedError(this.disconnectMessage());
    if (this.pausedState) {
      throw new BridgeRpcError(BRIDGE_ERROR_CODES.paused, "Extension bridge is paused");
    }
  }

  private disconnectMessage(): string {
    if (this.disconnectReason === undefined || this.disconnectReason === null) {
      return "Extension bridge disconnected";
    }
    const detail =
      this.disconnectReason instanceof Error
        ? this.disconnectReason.message
        : String(this.disconnectReason);
    return detail ? `Extension bridge disconnected: ${detail}` : "Extension bridge disconnected";
  }

  private assertPolicyAllowed(method: BridgeRpcMethod, args: Record<string, unknown>): void {
    const toolName = BRIDGE_METHOD_TOOL_NAMES[method];
    const assessment = assessToolCall(toolName, args, this.policy);
    if (assessment.allowed) return;
    if (assessment.error === "blocked_url") {
      throw new BrowserPolicyError(assessment.code ?? "invalid_url", assessment.message ?? "URL blocked by policy");
    }
    throw new Error(assessment.message ?? `Tool call blocked by policy: ${toolName}`);
  }

  private assertUrlPolicy(url: string): void {
    const decision = evaluateUrl(url, this.policy);
    if (!decision.allowed) throw new BrowserPolicyError(decision.code, decision.reason);
  }

  private rpc<M extends BridgeRpcMethod>(method: M, params: Record<string, unknown>): Promise<unknown> {
    this.assertUsable();
    const id = this.createId();
    const request = createRpcRequest(id, method, params);
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        reject(new BridgeTimeoutError(method, this.timeoutMs));
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        method,
        resolve,
        reject,
        timer,
      });
      try {
        const result = this.transport.send(request);
        if (result && typeof (result as Promise<void>).then === "function") {
          (result as Promise<void>).catch((error: unknown) => {
            this.rejectPendingById(id, asError(error, "Failed to send RPC request"));
          });
        }
      } catch (error) {
        this.rejectPendingById(id, asError(error, "Failed to send RPC request"));
      }
    });
  }

  private rejectPendingById(id: JsonRpcId, error: Error): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.reject(error);
  }

  private rejectAllPending(error: Error): void {
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  private handleMessage(raw: unknown): void {
    if (this.closed) return;
    let message = raw;
    if (typeof message === "string") {
      try {
        message = JSON.parse(message) as unknown;
      } catch {
        return;
      }
    }
    if (typeof message !== "object" || message === null) return;

    if (isJsonRpcResponse(message)) {
      const id = message.id as JsonRpcId;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if ("error" in message) {
        entry.reject(new BridgeRpcError(message.error.code, message.error.message, message.error.data));
      } else {
        entry.resolve(message.result);
      }
      return;
    }

    const record = message as Record<string, unknown>;
    if (record.jsonrpc !== "2.0" || typeof record.method !== "string") return;
    const method = record.method;
    const params = record.params;
    const id = typeof record.id === "string" || typeof record.id === "number" ? record.id : undefined;

    if (method === BRIDGE_HELLO_METHOD) {
      if (id !== undefined) {
        this.sendSafely(
          createRpcError(id, BRIDGE_ERROR_CODES.invalidRequest, "bridge/hello is handled during connection setup"),
        );
      }
      return;
    }

    if (isBridgeEventMethod(method)) {
      this.handleEvent(method, params);
      if (method === "bridge/ping" && id !== undefined) {
        this.sendSafely(createRpcResponse(id, { pong: true }));
      }
      return;
    }

    if (id !== undefined) {
      this.sendSafely(createRpcError(id, BRIDGE_ERROR_CODES.methodNotFound, `Unknown bridge method: ${method}`));
    }
  }

  private handleEvent(method: BridgeEventMethod, params: unknown): void {
    if (method === "bridge/paused") {
      const paused =
        typeof params === "object" && params !== null && (params as Record<string, unknown>).paused === true;
      this.pausedState = paused;
      if (paused) {
        this.rejectAllPending(new BridgeRpcError(BRIDGE_ERROR_CODES.paused, "Extension bridge was paused"));
      }
      try {
        this.options.onPausedChange?.(paused);
      } catch {
        /* listener errors must not break the driver */
      }
      try {
        this.options.onEvent?.(method, params);
      } catch {
        /* listener errors must not break the driver */
      }
      return;
    }
    if (method === "bridge/tab_updated") {
      const tab = params as BridgeEventParamsMap["bridge/tab_updated"];
      if (tab && typeof tab === "object") {
        try {
          this.options.onTabUpdated?.(tab);
        } catch {
          /* listener errors must not break the driver */
        }
      }
      try {
        this.options.onEvent?.(method, params);
      } catch {
        /* listener errors must not break the driver */
      }
      return;
    }
    try {
      this.options.onEvent?.(method, params);
    } catch {
      /* listener errors must not break the driver */
    }
  }

  private sendSafely(message: JsonRpcMessage): void {
    try {
      const result = this.transport.send(message);
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch(() => {});
      }
    } catch {
      /* replies to notifications are best-effort */
    }
  }

  private handleDisconnect(reason: unknown): void {
    if (this.closed) return;
    this.disconnected = true;
    this.disconnectReason = reason;
    const error = new BridgeDisconnectedError(this.disconnectMessage());
    this.rejectAllPending(error);
    try {
      this.options.onDisconnect?.(reason);
    } catch {
      /* listener errors must not break driver teardown */
    }
  }

  async tabs(): Promise<BrowserTabInfo[]> {
    const result = await this.rpc("browser/tabs", {});
    if (!Array.isArray(result)) throw new Error("Extension returned an invalid tabs result");
    return result as BrowserTabInfo[];
  }

  async open(url: string, opts: OpenOptions = {}): Promise<BrowserTabInfo> {
    const params = compact({ url, newTab: opts.newTab });
    this.assertUrlPolicy(url);
    this.assertPolicyAllowed("browser/open", { ...params });
    return (await this.rpc("browser/open", params)) as BrowserTabInfo;
  }

  async navigate(opts: NavigateOptions): Promise<BrowserTabInfo> {
    const params = compact({ ...opts });
    if (params.url !== undefined) this.assertUrlPolicy(params.url);
    this.assertPolicyAllowed("browser/navigate", { ...params });
    return (await this.rpc("browser/navigate", params)) as BrowserTabInfo;
  }

  async closeTab(tabId?: string): Promise<void> {
    const params = compact({ tabId });
    this.assertPolicyAllowed("browser/closeTab", { ...params });
    await this.rpc("browser/closeTab", params);
  }

  async snapshot(opts: SnapshotOptions = {}): Promise<SnapshotResult> {
    const params = compact({ ...opts });
    this.assertPolicyAllowed("browser/snapshot", { ...params });
    return (await this.rpc("browser/snapshot", params)) as SnapshotResult;
  }

  async screenshot(opts: ScreenshotOptions = {}): Promise<ScreenshotResult> {
    const params = compact({ ...opts });
    this.assertPolicyAllowed("browser/screenshot", { ...params });
    return (await this.rpc("browser/screenshot", params)) as ScreenshotResult;
  }

  async readMarkdown(opts: MarkdownOptions = {}): Promise<MarkdownResult> {
    const params = compact({ ...opts });
    this.assertPolicyAllowed("browser/readMarkdown", { ...params });
    return (await this.rpc("browser/readMarkdown", params)) as MarkdownResult;
  }

  async extractTable(opts: ExtractOptions = {}): Promise<ExtractResult> {
    const params = compact({ ...opts });
    this.assertPolicyAllowed("browser/extractTable", { ...params });
    return (await this.rpc("browser/extractTable", params)) as ExtractResult;
  }

  async click(refOrSelector: string, opts: { tabId?: string } = {}): Promise<void> {
    const params = compact({ refOrSelector, tabId: opts.tabId });
    this.assertPolicyAllowed("browser/click", { ref: refOrSelector, selector: refOrSelector, ...params });
    await this.rpc("browser/click", params);
  }

  async clickAt(x: number, y: number, opts: { tabId?: string } = {}): Promise<void> {
    const params = compact({ x, y, tabId: opts.tabId });
    this.assertPolicyAllowed("browser/clickAt", { x, y });
    await this.rpc("browser/clickAt", params);
  }

  async wheelAt(
    x: number,
    y: number,
    deltaX: number,
    deltaY: number,
    opts: { tabId?: string } = {},
  ): Promise<void> {
    const params = compact({ x, y, deltaX, deltaY, tabId: opts.tabId });
    this.assertPolicyAllowed("browser/wheelAt", { x, y });
    await this.rpc("browser/wheelAt", params);
  }

  async typeText(text: string, opts: { tabId?: string } = {}): Promise<void> {
    const params = compact({ text, tabId: opts.tabId });
    this.assertPolicyAllowed("browser/typeText", { text });
    await this.rpc("browser/typeText", params);
  }

  async type(refOrSelector: string, text: string, opts: TypeOptions = {}): Promise<void> {
    const params = compact({
      refOrSelector,
      text,
      tabId: opts.tabId,
      submit: opts.submit,
    });
    this.assertPolicyAllowed("browser/type", {
      ref: refOrSelector,
      selector: refOrSelector,
      text,
      submit: opts.submit,
    });
    await this.rpc("browser/type", params);
  }

  async select(refOrSelector: string, value: string, opts: SelectOptions = {}): Promise<void> {
    const params = compact({ refOrSelector, value, tabId: opts.tabId });
    this.assertPolicyAllowed("browser/select", {
      ref: refOrSelector,
      selector: refOrSelector,
      value,
    });
    await this.rpc("browser/select", params);
  }

  async scroll(opts: ScrollOptions): Promise<void> {
    const params = compact({ ...opts });
    this.assertPolicyAllowed("browser/scroll", {
      ref: opts.refOrSelector,
      selector: opts.refOrSelector,
    });
    await this.rpc("browser/scroll", params);
  }

  async pressKey(key: string, opts: PressKeyOptions = {}): Promise<void> {
    const params = compact({ key, tabId: opts.tabId });
    this.assertPolicyAllowed("browser/pressKey", { key });
    await this.rpc("browser/pressKey", params);
  }

  async wait(opts: WaitOptions): Promise<WaitResult> {
    const params = compact({ ...opts });
    this.assertPolicyAllowed("browser/wait", { ...params });
    return (await this.rpc("browser/wait", params)) as WaitResult;
  }

  async evalJs(expression: string, opts: EvalOptions = {}): Promise<unknown> {
    const params = compact({ expression, tabId: opts.tabId });
    this.assertPolicyAllowed("browser/evalJs", { expression });
    return this.rpc("browser/evalJs", params);
  }

  async requestTakeover(req: TakeoverRequest = {}): Promise<TakeoverEvent> {
    const params = compact({ reason: req.reason, message: req.message, tabId: req.tabId });
    this.assertPolicyAllowed("browser/requestTakeover", { ...params });
    return (await this.rpc("browser/requestTakeover", params)) as TakeoverEvent;
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    const error = new BridgeDisconnectedError("Browser driver is closed");
    this.rejectAllPending(error);
    const unsubscribeMessage = this.unsubscribeMessage;
    const unsubscribeDisconnect = this.unsubscribeDisconnect;
    this.unsubscribeMessage = null;
    this.unsubscribeDisconnect = null;
    for (const unsubscribe of [unsubscribeMessage, unsubscribeDisconnect]) {
      if (!unsubscribe) continue;
      try {
        unsubscribe();
      } catch {
        /* best-effort listener cleanup */
      }
    }
    this.closePromise = (async () => {
      try {
        await this.transport.close?.();
      } catch {
        /* best-effort transport shutdown */
      }
    })();
    return this.closePromise;
  }
}
