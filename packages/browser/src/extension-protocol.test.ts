import { describe, expect, it } from "vitest";
import {
  BRIDGE_DEFAULT_SERVER_URL,
  BRIDGE_DEFAULT_RPC_TIMEOUT_MS,
  BRIDGE_ERROR_CODES,
  BRIDGE_HELLO_METHOD,
  BRIDGE_METHOD_TOOL_NAMES,
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_RPC_METHODS,
  BridgeRpcError,
  createBridgeNotification,
  createRpcError,
  createRpcRequest,
  createRpcResponse,
  isBridgeEventMethod,
  isBridgeRpcMethod,
  isJsonRpcNotification,
  isJsonRpcRequest,
  isJsonRpcResponse,
  isLoopbackBridgeUrl,
  isLoopbackHost,
  validateBridgeHello,
} from "./extension-protocol.js";

describe("extension protocol constants", () => {
  it("maps all 19 BrowserDriver methods one-to-one with MCP tool names", () => {
    expect(BRIDGE_RPC_METHODS).toHaveLength(19);
    expect(new Set(BRIDGE_RPC_METHODS).size).toBe(19);
    expect(Object.keys(BRIDGE_METHOD_TOOL_NAMES).sort()).toEqual([...BRIDGE_RPC_METHODS].sort());
    expect(BRIDGE_RPC_METHODS).toContain("browser/tabs");
    expect(BRIDGE_RPC_METHODS).toContain("browser/evalJs");
    expect(BRIDGE_RPC_METHODS).toContain("browser/requestTakeover");
    expect(BRIDGE_RPC_METHODS).toContain("browser/clickAt");
    expect(BRIDGE_METHOD_TOOL_NAMES["browser/clickAt"]).toBe("browser_click_at");
    expect(BRIDGE_RPC_METHODS).toContain("browser/wheelAt");
    expect(BRIDGE_METHOD_TOOL_NAMES["browser/wheelAt"]).toBe("browser_wheel_at");
    expect(BRIDGE_RPC_METHODS).toContain("browser/typeText");
    expect(BRIDGE_METHOD_TOOL_NAMES["browser/typeText"]).toBe("browser_type_text");
    expect(BRIDGE_PROTOCOL_VERSION).toBe(1);
    expect(BRIDGE_DEFAULT_RPC_TIMEOUT_MS).toBe(15_000);
    expect(BRIDGE_DEFAULT_SERVER_URL).toBe("ws://127.0.0.1:4317/ws/browser-bridge");
    expect(BRIDGE_HELLO_METHOD).toBe("bridge/hello");
    expect(BRIDGE_ERROR_CODES.unauthorized).toBe(4001);
  });

  it("recognizes only the documented RPC and event methods", () => {
    for (const method of BRIDGE_RPC_METHODS) {
      expect(isBridgeRpcMethod(method)).toBe(true);
      expect(isBridgeEventMethod(method)).toBe(false);
    }
    expect(isBridgeRpcMethod("bridge/hello")).toBe(false);
    expect(isBridgeRpcMethod("browser/dumpCookies")).toBe(false);
    expect(isBridgeRpcMethod("browser/getCookies")).toBe(false);
    expect(isBridgeRpcMethod(null)).toBe(false);
    expect(isBridgeEventMethod("bridge/tab_updated")).toBe(true);
    expect(isBridgeEventMethod("bridge/paused")).toBe(true);
    expect(isBridgeEventMethod("bridge/ping")).toBe(true);
    expect(isBridgeEventMethod("bridge/hello")).toBe(false);
  });
});

describe("validateBridgeHello", () => {
  const valid = {
    protocolVersion: 1,
    token: "pairing-secret-token",
    extensionVersion: "0.1.0",
    userAgent: "Mozilla/5.0 Chrome/130",
  };

  it("accepts a valid hello payload", () => {
    const result = validateBridgeHello(valid);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.hello).toEqual(valid);
      expect(result.hello.token).toBe("pairing-secret-token");
    }
  });

  it("rejects invalid payloads without echoing the token", () => {
    const cases: unknown[] = [
      null,
      [],
      "hello",
      { ...valid, protocolVersion: 2 },
      { ...valid, protocolVersion: "1" },
      { ...valid, token: "" },
      { ...valid, token: "   " },
      { ...valid, token: 123 },
      { ...valid, extensionVersion: "" },
      { ...valid, userAgent: 42 },
    ];
    for (const candidate of cases) {
      const result = validateBridgeHello(candidate);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason.length).toBeGreaterThan(0);
        expect(result.reason).not.toContain("pairing-secret-token");
      }
    }
  });
});

describe("JSON-RPC envelope helpers", () => {
  it("creates request, response, error and event envelopes", () => {
    expect(createRpcRequest("rpc-1", "browser/tabs", {})).toEqual({
      jsonrpc: "2.0",
      id: "rpc-1",
      method: "browser/tabs",
      params: {},
    });
    expect(createRpcRequest(7, "bridge/hello")).toEqual({
      jsonrpc: "2.0",
      id: 7,
      method: "bridge/hello",
    });
    expect(createRpcResponse("rpc-1", { ok: true })).toEqual({
      jsonrpc: "2.0",
      id: "rpc-1",
      result: { ok: true },
    });
    expect(createRpcError("rpc-1", 4001, "invalid_token")).toEqual({
      jsonrpc: "2.0",
      id: "rpc-1",
      error: { code: 4001, message: "invalid_token" },
    });
    expect(createRpcError(null, -32700, "parse_error", { detail: "bad json" })).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "parse_error", data: { detail: "bad json" } },
    });
    expect(createBridgeNotification("bridge/paused", { paused: true })).toEqual({
      jsonrpc: "2.0",
      method: "bridge/paused",
      params: { paused: true },
    });
  });

  it("detects envelope shapes", () => {
    expect(isJsonRpcRequest(createRpcRequest("1", "browser/tabs", {}))).toBe(true);
    expect(isJsonRpcRequest(createBridgeNotification("bridge/ping", {}))).toBe(false);
    expect(isJsonRpcNotification(createBridgeNotification("bridge/ping", {}))).toBe(true);
    expect(isJsonRpcNotification(createRpcRequest("1", "browser/tabs", {}))).toBe(false);
    expect(isJsonRpcResponse(createRpcResponse("1", 1))).toBe(true);
    expect(isJsonRpcResponse(createRpcError("1", -32603, "boom"))).toBe(true);
    expect(isJsonRpcResponse(createRpcRequest("1", "browser/tabs", {}))).toBe(false);
    expect(isJsonRpcResponse({ jsonrpc: "2.0", id: "1" })).toBe(false);
    expect(isJsonRpcResponse({ jsonrpc: "2.0", id: "1", result: 1, error: { code: 1, message: "x" } })).toBe(false);
    expect(isJsonRpcResponse({ jsonrpc: "2.0", id: "1", error: { code: "bad" } })).toBe(false);
  });

  it("Constructs BridgeRpcError with code and data", () => {
    const error = new BridgeRpcError(4002, "paused", { retry: false });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("BridgeRpcError");
    expect(error.code).toBe(4002);
    expect(error.data).toEqual({ retry: false });
  });
});

describe("loopback bridge URL validation", () => {
  it("accepts loopback ws/wss URLs only", () => {
    expect(isLoopbackBridgeUrl("ws://127.0.0.1:4317/ws/browser-bridge")).toBe(true);
    expect(isLoopbackBridgeUrl("ws://localhost:4317/ws/browser-bridge")).toBe(true);
    expect(isLoopbackBridgeUrl("wss://localhost:4317/ws/browser-bridge")).toBe(true);
    expect(isLoopbackBridgeUrl("ws://[::1]:4317/ws/browser-bridge")).toBe(true);
    expect(isLoopbackHost("LocalHost.")).toBe(true);
    expect(isLoopbackBridgeUrl("ws://example.com/ws/browser-bridge")).toBe(false);
    expect(isLoopbackBridgeUrl("wss://127.0.0.1.evil.example/ws")).toBe(false);
    expect(isLoopbackBridgeUrl("http://127.0.0.1:4317/ws/browser-bridge")).toBe(false);
    expect(isLoopbackBridgeUrl("ws://user:pass@127.0.0.1:4317/ws/browser-bridge")).toBe(false);
    expect(isLoopbackBridgeUrl("not a url")).toBe(false);
    expect(isLoopbackBridgeUrl("")).toBe(false);
  });
});
