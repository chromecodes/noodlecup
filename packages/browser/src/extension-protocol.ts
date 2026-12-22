/**
 * Shared JSON-RPC 2.0 wire protocol for the optional Noodlecup browser
 * extension bridge. Clean-room implementation with zero runtime dependencies.
 *
 * Both `ExtensionBridgeDriver` (server side) and `apps/extension` import these
 * constants, validators and envelope helpers so the two sides cannot drift.
 */

import type {
  BrowserTabInfo,
  ExtractOptions,
  MarkdownOptions,
  NavigateOptions,
  ScreenshotOptions,
  ScrollOptions,
  SnapshotOptions,
  TakeoverRequest,
  WaitOptions,
} from "./types.js";

export const BRIDGE_PROTOCOL_VERSION = 1;
export const BRIDGE_HELLO_METHOD = "bridge/hello";
export const BRIDGE_DEFAULT_PORT = 4317;
export const BRIDGE_WS_PATH = "/ws/browser-bridge";
export const BRIDGE_DEFAULT_SERVER_URL = `ws://127.0.0.1:${BRIDGE_DEFAULT_PORT}${BRIDGE_WS_PATH}`;
export const BRIDGE_DEFAULT_RPC_TIMEOUT_MS = 15_000;

/** 1:1 mapping with `BrowserDriver` methods (excluding local `close()`). */
export const BRIDGE_RPC_METHODS = [
  "browser/tabs",
  "browser/open",
  "browser/navigate",
  "browser/closeTab",
  "browser/snapshot",
  "browser/screenshot",
  "browser/readMarkdown",
  "browser/extractTable",
  "browser/click",
  "browser/clickAt",
  "browser/type",
  "browser/typeText",
  "browser/select",
  "browser/scroll",
  "browser/wheelAt",
  "browser/pressKey",
  "browser/wait",
  "browser/evalJs",
  "browser/requestTakeover",
] as const;

export type BridgeRpcMethod = (typeof BRIDGE_RPC_METHODS)[number];

/** MCP policy tool names corresponding to each bridge RPC method. */
export const BRIDGE_METHOD_TOOL_NAMES: Readonly<Record<BridgeRpcMethod, string>> = Object.freeze({
  "browser/tabs": "browser_tabs_list",
  "browser/open": "browser_open",
  "browser/navigate": "browser_navigate",
  "browser/closeTab": "browser_close",
  "browser/snapshot": "browser_snapshot",
  "browser/screenshot": "browser_screenshot",
  "browser/readMarkdown": "browser_read_markdown",
  "browser/extractTable": "browser_extract_table",
  "browser/click": "browser_click",
  "browser/clickAt": "browser_click_at",
  "browser/type": "browser_type",
  "browser/typeText": "browser_type_text",
  "browser/select": "browser_select",
  "browser/scroll": "browser_scroll",
  "browser/wheelAt": "browser_wheel_at",
  "browser/pressKey": "browser_press_key",
  "browser/wait": "browser_wait",
  "browser/evalJs": "browser_eval_js",
  "browser/requestTakeover": "browser_request_takeover",
});

export const BRIDGE_EVENT_METHODS = ["bridge/tab_updated", "bridge/paused", "bridge/ping"] as const;
export type BridgeEventMethod = (typeof BRIDGE_EVENT_METHODS)[number];

export interface BridgeEmptyParams {}
export interface BridgeOpenParams {
  url: string;
  newTab?: boolean;
}
export interface BridgeCloseTabParams {
  tabId?: string;
}
export interface BridgeRefParams {
  refOrSelector: string;
  tabId?: string;
}
export interface BridgeClickAtParams {
  x: number;
  y: number;
  tabId?: string;
}
export interface BridgeTypeParams extends BridgeRefParams {
  text: string;
  submit?: boolean;
}
export interface BridgeTypeTextParams {
  text: string;
  tabId?: string;
}
export interface BridgeWheelAtParams {
  x: number;
  y: number;
  deltaX?: number;
  deltaY?: number;
  tabId?: string;
}
export interface BridgeSelectParams extends BridgeRefParams {
  value: string;
}
export interface BridgePressKeyParams {
  key: string;
  tabId?: string;
}
export interface BridgeEvalJsParams {
  expression: string;
  tabId?: string;
}

export interface BridgeMethodParamsMap {
  "browser/tabs": BridgeEmptyParams;
  "browser/open": BridgeOpenParams;
  "browser/navigate": NavigateOptions;
  "browser/closeTab": BridgeCloseTabParams;
  "browser/snapshot": SnapshotOptions;
  "browser/screenshot": ScreenshotOptions;
  "browser/readMarkdown": MarkdownOptions;
  "browser/extractTable": ExtractOptions;
  "browser/click": BridgeRefParams;
  "browser/clickAt": BridgeClickAtParams;
  "browser/type": BridgeTypeParams;
  "browser/typeText": BridgeTypeTextParams;
  "browser/select": BridgeSelectParams;
  "browser/scroll": ScrollOptions;
  "browser/wheelAt": BridgeWheelAtParams;
  "browser/pressKey": BridgePressKeyParams;
  "browser/wait": WaitOptions;
  "browser/evalJs": BridgeEvalJsParams;
  "browser/requestTakeover": TakeoverRequest;
}

export interface BridgeEventParamsMap {
  "bridge/tab_updated": BrowserTabInfo;
  "bridge/paused": { paused: boolean };
  "bridge/ping": { timestamp?: number };
}

export const BRIDGE_ERROR_CODES = Object.freeze({
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  /** Invalid or missing pairing token (JSON-RPC application error range). */
  unauthorized: 4001,
  /** Bridge is paused by the user's global kill-switch. */
  paused: 4002,
});

/** Alias used by pairing handshake validation code. */
export const BRIDGE_AUTH_ERROR_CODE = BRIDGE_ERROR_CODES.unauthorized;

export type JsonRpcId = string | number;

export interface JsonRpcRequest<P = unknown> {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: P;
}

export interface JsonRpcNotification<P = unknown> {
  jsonrpc: "2.0";
  method: string;
  params?: P;
}

export interface JsonRpcSuccess<R = unknown> {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  result: R;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse<R = unknown> = JsonRpcSuccess<R> | JsonRpcFailure;
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

export interface BridgeHelloParams {
  protocolVersion: number;
  token: string;
  extensionVersion: string;
  userAgent: string;
}

export interface BridgeHelloResult {
  accepted: boolean;
  sessionId: string;
}

export type BridgeHelloValidation =
  | { ok: true; hello: BridgeHelloParams }
  | { ok: false; reason: string };

export class BridgeRpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly data?: unknown,
  ) {
    super(message);
    this.name = "BridgeRpcError";
  }
}

const RPC_METHOD_SET: ReadonlySet<string> = new Set<string>(BRIDGE_RPC_METHODS);
const EVENT_METHOD_SET: ReadonlySet<string> = new Set<string>(BRIDGE_EVENT_METHODS);

export function isBridgeRpcMethod(value: unknown): value is BridgeRpcMethod {
  return typeof value === "string" && RPC_METHOD_SET.has(value);
}

export function isBridgeEventMethod(value: unknown): value is BridgeEventMethod {
  return typeof value === "string" && EVENT_METHOD_SET.has(value);
}

/** True when the hostname is a loopback address permitted for the local bridge. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/**
 * Loopback-only server URL check shared by the popup, extension client and
 * server integration. Only ws:// / wss:// URLs targeting loopback are allowed;
 * credentials in URLs and wildcard/remote hosts are rejected.
 */
export function isLoopbackBridgeUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== "string" || rawUrl.trim() !== rawUrl || rawUrl.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return false;
  if (parsed.username || parsed.password) return false;
  return isLoopbackHost(parsed.hostname);
}

/**
 * Validate the `bridge/hello` params object. Never echoes the supplied token
 * back in an error reason.
 */
export function validateBridgeHello(input: unknown): BridgeHelloValidation {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, reason: "hello params must be an object" };
  }
  const candidate = input as Record<string, unknown>;
  if (candidate.protocolVersion !== BRIDGE_PROTOCOL_VERSION) {
    return { ok: false, reason: `unsupported protocolVersion (expected ${BRIDGE_PROTOCOL_VERSION})` };
  }
  if (typeof candidate.token !== "string" || candidate.token.trim().length === 0) {
    return { ok: false, reason: "missing pairing token" };
  }
  if (typeof candidate.extensionVersion !== "string" || candidate.extensionVersion.trim().length === 0) {
    return { ok: false, reason: "missing extensionVersion" };
  }
  if (typeof candidate.userAgent !== "string") {
    return { ok: false, reason: "missing userAgent" };
  }
  return {
    ok: true,
    hello: {
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      token: candidate.token,
      extensionVersion: candidate.extensionVersion,
      userAgent: candidate.userAgent,
    },
  };
}

export function createRpcRequest<P = unknown>(
  id: JsonRpcId,
  method: string,
  params?: P,
): JsonRpcRequest<P> {
  return params === undefined
    ? { jsonrpc: "2.0", id, method }
    : { jsonrpc: "2.0", id, method, params };
}

export function createRpcResponse<R = unknown>(id: JsonRpcId | null, result: R): JsonRpcSuccess<R> {
  return { jsonrpc: "2.0", id, result };
}

export function createRpcError(
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcFailure {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

export function createBridgeNotification<M extends BridgeEventMethod>(
  method: M,
  params?: BridgeEventParamsMap[M],
): JsonRpcNotification<BridgeEventParamsMap[M]> {
  return params === undefined
    ? { jsonrpc: "2.0", method }
    : { jsonrpc: "2.0", method, params };
}

export function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
  if (typeof value !== "object" || value === null) return false;
  const msg = value as Record<string, unknown>;
  return (
    msg.jsonrpc === "2.0" &&
    (typeof msg.id === "string" || typeof msg.id === "number") &&
    typeof msg.method === "string"
  );
}

export function isJsonRpcNotification(value: unknown): value is JsonRpcNotification {
  if (typeof value !== "object" || value === null) return false;
  const msg = value as Record<string, unknown>;
  return msg.jsonrpc === "2.0" && msg.id === undefined && typeof msg.method === "string";
}

export function isJsonRpcResponse(value: unknown): value is JsonRpcResponse {
  if (typeof value !== "object" || value === null) return false;
  const msg = value as Record<string, unknown>;
  if (msg.jsonrpc !== "2.0") return false;
  if (typeof msg.method === "string") return false;
  if (!(typeof msg.id === "string" || typeof msg.id === "number" || msg.id === null)) return false;
  const hasResult = Object.prototype.hasOwnProperty.call(msg, "result");
  const hasError = Object.prototype.hasOwnProperty.call(msg, "error");
  if (hasResult === hasError) return false;
  if (hasError) {
    const error = msg.error as Record<string, unknown> | null;
    return (
      typeof error === "object" &&
      error !== null &&
      typeof error.code === "number" &&
      typeof error.message === "string"
    );
  }
  return true;
}
