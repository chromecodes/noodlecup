/**
 * Pure WebSocket state machine for the Noodlecup browser extension bridge.
 * Zero browser globals are referenced unless the default socket factory is
 * actually invoked, so the whole client is testable offline with a fake socket.
 */

import {
  BRIDGE_AUTH_ERROR_CODE,
  BRIDGE_ERROR_CODES,
  BRIDGE_HELLO_METHOD,
  BRIDGE_PROTOCOL_VERSION,
  BridgeRpcError,
  createRpcError,
  createRpcRequest,
  createRpcResponse,
  isBridgeRpcMethod,
  isJsonRpcResponse,
  isLoopbackBridgeUrl,
  type BridgeHelloResult,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./protocol.js";

export const DEFAULT_INITIAL_BACKOFF_MS = 1000;
export const DEFAULT_MAX_BACKOFF_MS = 30_000;
export const DEFAULT_BACKOFF_FACTOR = 2;
export const DEFAULT_JITTER_RATIO = 0.2;
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export type BridgeClientState =
  | "idle"
  | "connecting"
  | "handshaking"
  | "connected"
  | "reconnecting"
  | "auth_rejected"
  | "paused";

export interface BridgeStateDetail {
  attempts?: number;
  nextRetryMs?: number;
  sessionId?: string;
  lastError?: string;
}

export interface BridgeSocketHandlers {
  onOpen(): void;
  onMessage(data: string): void;
  onClose(event: { code?: number; reason?: string }): void;
  onError?(error?: unknown): void;
}

export interface BridgeSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type BridgeSocketFactory = (url: string, handlers: BridgeSocketHandlers) => BridgeSocket;

export interface BridgeClientOptions {
  url: string;
  token: string;
  extensionVersion: string;
  userAgent?: string;
  rpcHandler?: (method: string, params: unknown) => unknown | Promise<unknown>;
  onStateChange?: (state: BridgeClientState, detail: BridgeStateDetail) => void;
  onEvent?: (method: string, params: unknown) => void;
  createSocket?: BridgeSocketFactory;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  backoffFactor?: number;
  jitterRatio?: number;
  random?: () => number;
  requestTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  maxReconnectAttempts?: number;
}

export class BridgeClientError extends Error {
  constructor(
    message: string,
    public readonly code?: number,
  ) {
    super(message);
    this.name = "BridgeClientError";
  }
}

interface PendingRequest {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Default factory using the browser WebSocket global. */
export function createBrowserWebSocket(url: string, handlers: BridgeSocketHandlers): BridgeSocket {
  const socket = new WebSocket(url);
  socket.addEventListener("open", () => handlers.onOpen());
  socket.addEventListener("message", (event) => {
    handlers.onMessage(typeof event.data === "string" ? event.data : "");
  });
  socket.addEventListener("close", (event) => {
    handlers.onClose({ code: event.code, reason: event.reason });
  });
  socket.addEventListener("error", () => handlers.onError?.());
  return {
    send: (data: string) => socket.send(data),
    close: (code?: number, reason?: string) => socket.close(code, reason),
  };
}

export class BridgeClient {
  private state: BridgeClientState = "idle";
  private paused = false;
  private socket: BridgeSocket | null = null;
  private socketGeneration = 0;
  private helloId: JsonRpcId | null = null;
  private helloTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionId: string | null = null;
  private readonly pending = new Map<JsonRpcId, PendingRequest>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private nextRetryMs: number | null = null;
  private rpcSeq = 0;
  private wanted = false;
  private authRejected = false;
  private lastErrorText: string | undefined;
  private lastDetail: BridgeStateDetail = {};

  constructor(private readonly options: BridgeClientOptions) {}

  get currentState(): BridgeClientState {
    return this.state;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get currentSessionId(): string | null {
    return this.sessionId;
  }

  get pendingRequestCount(): number {
    return this.pending.size;
  }

  get lastError(): string | undefined {
    return this.lastErrorText;
  }

  get retryDelayMs(): number | null {
    return this.nextRetryMs;
  }

  get reconnectAttempt(): number {
    return this.reconnectAttempts;
  }

  private configValid(): boolean {
    return (
      typeof this.options.token === "string" &&
      this.options.token.trim().length > 0 &&
      isLoopbackBridgeUrl(this.options.url)
    );
  }

  private redact(text: string): string {
    const token = this.options.token;
    if (!token) return text;
    return text.split(token).join("[redacted]");
  }

  private errorText(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message) return this.redact(error.message);
    if (typeof error === "string" && error.length > 0) return this.redact(error);
    return fallback;
  }

  private updateState(next: BridgeClientState, detail: BridgeStateDetail = {}): void {
    this.state = next;
    const merged: BridgeStateDetail = { ...detail };
    if (this.sessionId) merged.sessionId = this.sessionId;
    if (merged.lastError !== undefined) merged.lastError = this.redact(merged.lastError);
    if (this.nextRetryMs !== null && merged.nextRetryMs === undefined) merged.nextRetryMs = this.nextRetryMs;
    this.lastDetail = merged;
    try {
      this.options.onStateChange?.(next, merged);
    } catch {
      /* UI listener errors must not break the state machine */
    }
  }

  get stateDetail(): BridgeStateDetail {
    return { ...this.lastDetail };
  }

  /** Explicitly start a connection. Refuses without a token or with non-loopback URL. */
  connect(): boolean {
    if (this.paused) return false;
    if (this.state === "connected" || this.state === "connecting" || this.state === "handshaking") {
      return true;
    }
    if (typeof this.options.token !== "string" || this.options.token.trim().length === 0) {
      this.lastErrorText = "Pairing token is required";
      this.updateState("idle", { lastError: this.lastErrorText });
      return false;
    }
    if (!isLoopbackBridgeUrl(this.options.url)) {
      this.lastErrorText = "Server URL must be a loopback ws:// or wss:// URL";
      this.updateState("idle", { lastError: this.lastErrorText });
      return false;
    }
    this.authRejected = false;
    this.wanted = true;
    this.reconnectAttempts = 0;
    this.nextRetryMs = null;
    this.lastErrorText = undefined;
    this.clearReconnectTimer();
    this.openSocket();
    return true;
  }

  /** Stop reconnecting and close the socket; safe to call repeatedly. */
  disconnect(): void {
    this.wanted = false;
    this.authRejected = false;
    this.clearReconnectTimer();
    this.reconnectAttempts = 0;
    this.nextRetryMs = null;
    this.sessionId = null;
    this.teardownSocket(true, "client_disconnect");
    if (!this.paused) {
      this.updateState("idle", { lastError: this.lastErrorText });
    }
  }

  /** Global pause / kill-switch. Closes the socket and cancels all pending work. */
  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      this.wanted = false;
      this.clearReconnectTimer();
      this.sessionId = null;
      this.teardownSocket(true, "paused");
      this.updateState("paused");
    } else {
      this.authRejected = false;
      this.reconnectAttempts = 0;
      this.nextRetryMs = null;
      this.updateState("idle", this.lastErrorText ? { lastError: this.lastErrorText } : {});
    }
  }

  private openSocket(): void {
    if (this.paused || !this.wanted || this.authRejected || !this.configValid()) return;
    const generation = ++this.socketGeneration;
    this.helloId = null;
    this.clearHelloTimer();
    this.nextRetryMs = null;
    this.updateState(this.reconnectAttempts > 0 ? "reconnecting" : "connecting", {
      attempts: this.reconnectAttempts,
    });
    const factory = this.options.createSocket ?? createBrowserWebSocket;
    let socket: BridgeSocket;
    try {
      socket = factory(this.options.url, {
        onOpen: () => this.handleOpen(generation),
        onMessage: (data) => this.handleMessage(generation, data),
        onClose: (event) => this.handleClose(generation, event),
        onError: (error) => this.handleSocketError(generation, error),
      });
    } catch (error) {
      this.lastErrorText = this.errorText(error, "Failed to open bridge socket");
      this.scheduleReconnect(this.lastErrorText);
      return;
    }
    this.socket = socket;
  }

  private handleOpen(generation: number): void {
    if (generation !== this.socketGeneration || this.paused || !this.wanted) return;
    this.updateState("handshaking");
    const id = `hello-${++this.rpcSeq}`;
    this.helloId = id;
    const request = createRpcRequest(id, BRIDGE_HELLO_METHOD, {
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      token: this.options.token,
      extensionVersion: this.options.extensionVersion,
      userAgent: this.options.userAgent ?? "",
    });
    try {
      this.socket?.send(JSON.stringify(request));
    } catch (error) {
      this.lastErrorText = this.errorText(error, "Failed to send bridge/hello");
      this.dropSocket(generation, true, "handshake_send_failed");
      this.scheduleReconnect(this.lastErrorText);
      return;
    }
    const timeoutMs =
      this.options.handshakeTimeoutMs ?? this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.helloTimer = setTimeout(() => {
      if (generation !== this.socketGeneration || this.helloId !== id) return;
      this.helloId = null;
      this.lastErrorText = "Bridge handshake timed out";
      this.dropSocket(generation, true, "handshake_timeout");
      this.scheduleReconnect(this.lastErrorText);
    }, timeoutMs);
  }

  private handleSocketError(generation: number, error: unknown): void {
    if (generation !== this.socketGeneration) return;
    this.lastErrorText = this.errorText(error, "Bridge socket error");
  }

  private handleClose(generation: number, event: { code?: number; reason?: string }): void {
    if (generation !== this.socketGeneration) return;
    this.socket = null;
    this.socketGeneration += 1;
    this.helloId = null;
    this.clearHelloTimer();
    this.rejectAllPending(new BridgeClientError("Bridge disconnected"));
    const reason = event.reason || "socket_closed";
    if (this.paused || !this.wanted) return;
    if (event.code === BRIDGE_AUTH_ERROR_CODE) {
      this.handleAuthRejected(reason);
      return;
    }
    this.lastErrorText = this.redact(reason);
    this.scheduleReconnect(reason);
  }

  private handleAuthRejected(reason: string): void {
    this.authRejected = true;
    this.wanted = false;
    this.clearReconnectTimer();
    this.reconnectAttempts = 0;
    this.nextRetryMs = null;
    this.sessionId = null;
    this.teardownSocket(true, "auth_rejected");
    this.lastErrorText = this.redact(reason || "invalid_token");
    this.updateState("auth_rejected", { lastError: this.lastErrorText });
  }

  private dropSocket(generation: number, closeSocket: boolean, reason: string): void {
    if (generation !== this.socketGeneration) return;
    this.teardownSocket(closeSocket, reason);
  }

  private teardownSocket(closeSocket: boolean, reason: string): void {
    const socket = this.socket;
    this.socket = null;
    this.socketGeneration += 1;
    this.helloId = null;
    this.clearHelloTimer();
    this.rejectAllPending(new BridgeClientError("Bridge disconnected"));
    if (closeSocket && socket) {
      try {
        socket.close(1000, reason);
      } catch {
        /* best-effort close */
      }
    }
  }

  private clearHelloTimer(): void {
    if (this.helloTimer) {
      clearTimeout(this.helloTimer);
      this.helloTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(reason: string): void {
    if (this.paused || !this.wanted || this.authRejected || !this.configValid()) return;
    const maxAttempts = this.options.maxReconnectAttempts ?? Number.POSITIVE_INFINITY;
    if (this.reconnectAttempts >= maxAttempts) {
      this.nextRetryMs = null;
      this.lastErrorText = this.redact(reason);
      this.updateState("idle", {
        attempts: this.reconnectAttempts,
        lastError: this.lastErrorText,
      });
      return;
    }
    this.clearReconnectTimer();
    const initial = this.options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
    const max = this.options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    const factor = this.options.backoffFactor ?? DEFAULT_BACKOFF_FACTOR;
    const jitterRatio = Math.min(1, Math.max(0, this.options.jitterRatio ?? DEFAULT_JITTER_RATIO));
    const random = this.options.random ?? Math.random;
    const raw = Math.min(max, initial * factor ** this.reconnectAttempts);
    const jittered = raw * (1 - jitterRatio + random() * jitterRatio);
    const delay = Math.max(0, Math.round(jittered));
    this.reconnectAttempts += 1;
    this.nextRetryMs = delay;
    this.lastErrorText = this.redact(reason);
    this.updateState("reconnecting", {
      attempts: this.reconnectAttempts,
      nextRetryMs: delay,
      lastError: this.lastErrorText,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.nextRetryMs = null;
      this.openSocket();
    }, delay);
  }

  private handleMessage(generation: number, data: string): void {
    if (generation !== this.socketGeneration) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data) as unknown;
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const message = parsed as Record<string, unknown>;
    if (message.jsonrpc !== "2.0") return;

    if (isJsonRpcResponse(parsed)) {
      if (this.helloId !== null && parsed.id === this.helloId) {
        this.handleHelloResponse(generation, parsed);
        return;
      }
      const pending = this.pending.get(parsed.id as JsonRpcId);
      if (!pending) return;
      this.pending.delete(parsed.id as JsonRpcId);
      clearTimeout(pending.timer);
      if ("error" in parsed) {
        pending.reject(
          new BridgeRpcError(parsed.error.code, this.redact(parsed.error.message), parsed.error.data),
        );
      } else {
        pending.resolve(parsed.result);
      }
      return;
    }

    if (typeof message.method !== "string") return;
    const hasId = typeof message.id === "string" || typeof message.id === "number";
    if (hasId) {
      void this.handleInboundRequest(generation, message.id as JsonRpcId, message.method, message.params);
      return;
    }
    try {
      this.options.onEvent?.(message.method, message.params);
    } catch {
      /* event listener errors are swallowed */
    }
  }

  private handleHelloResponse(generation: number, response: JsonRpcResponse): void {
    if (generation !== this.socketGeneration) return;
    this.helloId = null;
    this.clearHelloTimer();
    if ("error" in response) {
      const message = this.redact(response.error.message || "handshake_failed");
      if (response.error.code === BRIDGE_AUTH_ERROR_CODE || response.error.code === BRIDGE_ERROR_CODES.unauthorized) {
        this.handleAuthRejected(message);
        return;
      }
      this.lastErrorText = message;
      this.dropSocket(generation, true, "handshake_rejected");
      this.scheduleReconnect(message);
      return;
    }
    const result = response.result as Partial<BridgeHelloResult> | null;
    if (
      !result ||
      typeof result !== "object" ||
      result.accepted !== true ||
      typeof result.sessionId !== "string" ||
      result.sessionId.length === 0
    ) {
      this.lastErrorText = "Bridge rejected the handshake";
      this.dropSocket(generation, true, "handshake_rejected");
      this.scheduleReconnect(this.lastErrorText);
      return;
    }
    this.sessionId = result.sessionId;
    this.reconnectAttempts = 0;
    this.nextRetryMs = null;
    this.lastErrorText = undefined;
    this.updateState("connected", { sessionId: result.sessionId });
  }

  private async handleInboundRequest(
    generation: number,
    id: JsonRpcId,
    method: string,
    params: unknown,
  ): Promise<void> {
    if (generation !== this.socketGeneration) return;
    if (method === BRIDGE_HELLO_METHOD) {
      this.sendResponse(generation, createRpcError(id, BRIDGE_ERROR_CODES.invalidRequest, "unexpected bridge/hello"));
      return;
    }
    if (!isBridgeRpcMethod(method)) {
      this.sendResponse(generation, createRpcError(id, BRIDGE_ERROR_CODES.methodNotFound, `Unknown method: ${method}`));
      return;
    }
    if (this.paused) {
      this.sendResponse(generation, createRpcError(id, BRIDGE_ERROR_CODES.paused, "bridge_paused"));
      return;
    }
    const handler = this.options.rpcHandler;
    if (!handler) {
      this.sendResponse(generation, createRpcError(id, BRIDGE_ERROR_CODES.internalError, "No RPC handler registered"));
      return;
    }
    try {
      const result = await handler(method, params);
      if (generation !== this.socketGeneration) return;
      this.sendResponse(generation, createRpcResponse(id, result === undefined ? null : result));
    } catch (error) {
      if (generation !== this.socketGeneration) return;
      const code =
        error instanceof BridgeRpcError
          ? error.code
          : typeof (error as { code?: unknown })?.code === "number"
            ? (error as { code: number }).code
            : BRIDGE_ERROR_CODES.internalError;
      const message = this.errorText(error, "RPC handler failed");
      this.sendResponse(generation, createRpcError(id, code, message));
    }
  }

  private sendResponse(generation: number, message: JsonRpcMessage): void {
    if (generation !== this.socketGeneration || !this.socket) return;
    try {
      this.socket.send(JSON.stringify(message));
    } catch {
      /* transport failures surface through onClose */
    }
  }

  /** Send a JSON-RPC request to the bridge and await its response. */
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown> {
    if (this.state !== "connected" || !this.socket) {
      return Promise.reject(new BridgeClientError("Bridge is not connected"));
    }
    const socket = this.socket;
    const generation = this.socketGeneration;
    const id = `rpc-${++this.rpcSeq}`;
    const request: JsonRpcRequest = createRpcRequest(id, method, params);
    const timeout = timeoutMs ?? this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        reject(new BridgeClientError(`RPC timed out after ${timeout}ms: ${method}`));
      }, timeout);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        if (generation !== this.socketGeneration || socket !== this.socket) {
          throw new BridgeClientError("Bridge disconnected");
        }
        socket.send(JSON.stringify(request));
      } catch (error) {
        const entry = this.pending.get(id);
        if (entry) {
          this.pending.delete(id);
          clearTimeout(entry.timer);
        }
        reject(new BridgeClientError(this.errorText(error, "Failed to send RPC request")));
      }
    });
  }

  /** Send a JSON-RPC notification/event to the bridge. */
  sendEvent(method: string, params?: unknown): boolean {
    if (!this.socket || (this.state !== "connected" && this.state !== "handshaking")) return false;
    const message: JsonRpcMessage =
      params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params };
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private rejectAllPending(error: Error): void {
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }
}
