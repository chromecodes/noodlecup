import { describe, expect, it, vi } from "vitest";
import {
  BridgeDisconnectedError,
  BridgeTimeoutError,
  ExtensionBridgeDriver,
  type BridgeTransport,
} from "./extension-driver.js";
import {
  BRIDGE_ERROR_CODES,
  BridgeRpcError,
  createRpcError,
  createRpcRequest,
  createRpcResponse,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcRequest,
} from "./extension-protocol.js";
import { BrowserPolicyError } from "./policy.js";
import type { BrowserTabInfo } from "./types.js";

type AutoResponder = (
  request: JsonRpcRequest,
) => { result: unknown } | { error: { code: number; message: string; data?: unknown } } | undefined;

class FakeTransport implements BridgeTransport {
  readonly sent: JsonRpcMessage[] = [];
  readonly messageHandlers = new Set<(message: unknown) => void>();
  readonly disconnectHandlers = new Set<(reason?: unknown) => void>();
  closed = false;
  autoRespond: AutoResponder | undefined;

  send = vi.fn((message: JsonRpcMessage) => {
    this.sent.push(message);
    if (this.autoRespond && "id" in message && "method" in message) {
      const outcome = this.autoRespond(message);
      if (outcome && "result" in outcome) {
        this.emitMessage(createRpcResponse(message.id, outcome.result));
      } else if (outcome && "error" in outcome) {
        this.emitMessage(createRpcError(message.id, outcome.error.code, outcome.error.message, outcome.error.data));
      }
    }
  });

  onMessage(handler: (message: unknown) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onDisconnect(handler: (reason?: unknown) => void): () => void {
    this.disconnectHandlers.add(handler);
    return () => this.disconnectHandlers.delete(handler);
  }

  close = vi.fn(async () => {
    this.closed = true;
  });

  emitMessage(message: unknown): void {
    for (const handler of [...this.messageHandlers]) handler(message);
  }

  emitDisconnect(reason?: unknown): void {
    for (const handler of [...this.disconnectHandlers]) handler(reason);
  }

  respond(id: JsonRpcId, result: unknown): void {
    this.emitMessage(createRpcResponse(id, result));
  }

  lastRequest(): JsonRpcRequest {
    const last = this.sent.at(-1);
    if (!last || !("method" in last) || !("id" in last)) throw new Error("no request sent");
    return last as JsonRpcRequest;
  }
}

function tab(overrides: Partial<BrowserTabInfo> = {}): BrowserTabInfo {
  return { id: "tab-1", url: "https://example.com/", title: "Example", active: true, ...overrides };
}

function makeDriver(
  transport = new FakeTransport(),
  options: ConstructorParameters<typeof ExtensionBridgeDriver>[1] = {},
): { driver: ExtensionBridgeDriver; transport: FakeTransport } {
  return { transport, driver: new ExtensionBridgeDriver(transport, options) };
}

describe("ExtensionBridgeDriver RPC mapping", () => {
  it("dispatches all 19 BrowserDriver methods 1:1 over JSON-RPC", async () => {
    const transport = new FakeTransport();
    transport.autoRespond = (request) => {
      switch (request.method) {
        case "browser/tabs":
          return { result: [tab()] };
        case "browser/snapshot":
          return { result: { tab: tab(), nodes: [], text: "" } };
        case "browser/screenshot":
          return { result: { data: "aGVsbG8=", mimeType: "image/png" } };
        case "browser/readMarkdown":
          return { result: { url: "https://example.com/", title: "Example", markdown: "# Hi" } };
        case "browser/extractTable":
          return { result: { tables: [], lists: [], links: [], csv: "", json: "{}" } };
        case "browser/wait":
          return { result: { matched: true } };
        case "browser/evalJs":
          return { result: 42 };
        case "browser/requestTakeover":
          return { result: { reason: "manual", message: "help", requestedAt: 10 } };
        case "browser/open":
        case "browser/navigate":
          return { result: tab() };
        default:
          return { result: null };
      }
    };
    const { driver } = makeDriver(transport, {
      policy: { allowEvalJs: true },
      createId: (() => {
        let n = 0;
        return () => `id-${++n}`;
      })(),
    });

    expect(await driver.tabs()).toEqual([tab()]);
    expect(await driver.open("https://example.com/", { newTab: true })).toEqual(tab());
    expect(await driver.navigate({ url: "https://example.com/next", back: false })).toEqual(tab());
    await driver.closeTab("tab-1");
    expect((await driver.snapshot({ maxNodes: 10, maxDepth: 3 })).nodes).toEqual([]);
    expect((await driver.screenshot({ fullPage: true })).mimeType).toBe("image/png");
    expect((await driver.readMarkdown({ tabId: "tab-1" })).markdown).toBe("# Hi");
    expect((await driver.extractTable({ selector: "table" })).csv).toBe("");
    await driver.click("e1", { tabId: "tab-1" });
    await driver.clickAt(120.5, 240.25, { tabId: "tab-1" });
    await driver.type("e2", "hello", { submit: true, tabId: "tab-1" });
    await driver.typeText("focused text", { tabId: "tab-1" });
    await driver.select("e3", "blue", { tabId: "tab-1" });
    await driver.scroll({ deltaY: 400, refOrSelector: undefined });
    await driver.wheelAt(10.5, 20.25, 0, 120, { tabId: "tab-1" });
    await driver.pressKey("Enter", { tabId: "tab-1" });
    expect(await driver.wait({ selector: ".done", timeoutMs: 100 })).toEqual({ matched: true });
    expect(await driver.evalJs("1 + 41", { tabId: "tab-1" })).toBe(42);
    expect(await driver.requestTakeover({ reason: "captcha", message: "finish it" })).toEqual({
      reason: "manual",
      message: "help",
      requestedAt: 10,
    });

    const methods = transport.sent.map((message) => ("method" in message ? message.method : "response"));
    expect(methods).toEqual([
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
    ]);
    expect(transport.sent[0]).toEqual({ jsonrpc: "2.0", id: "id-1", method: "browser/tabs", params: {} });
    expect(transport.sent[9]).toMatchObject({
      method: "browser/clickAt",
      params: { x: 120.5, y: 240.25, tabId: "tab-1" },
    });
    expect(transport.sent[11]).toMatchObject({
      method: "browser/typeText",
      params: { text: "focused text", tabId: "tab-1" },
    });
    expect(transport.sent[14]).toMatchObject({
      method: "browser/wheelAt",
      params: { x: 10.5, y: 20.25, deltaX: 0, deltaY: 120, tabId: "tab-1" },
    });
    expect(transport.lastRequest().params).toEqual({ reason: "captcha", message: "finish it" });
    expect(driver.pendingCount).toBe(0);
    await driver.close();
  });

  it("rejects RPC error responses with BridgeRpcError", async () => {
    const transport = new FakeTransport();
    transport.autoRespond = () => ({ error: { code: -32603, message: "tab crashed", data: { tabId: "1" } } });
    const { driver } = makeDriver(transport);
    const error = await driver.tabs().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(BridgeRpcError);
    expect((error as BridgeRpcError).code).toBe(-32603);
    expect((error as BridgeRpcError).message).toBe("tab crashed");
    expect((error as BridgeRpcError).data).toEqual({ tabId: "1" });
    await driver.close();
  });
});

describe("ExtensionBridgeDriver policy enforcement", () => {
  it("blocks unsafe URLs before sending any RPC", async () => {
    const { driver, transport } = makeDriver(new FakeTransport(), {
      policy: { deniedDomains: ["blocked.example"] },
    });

    const fileError = await driver.open("file:///etc/passwd").catch((err: unknown) => err);
    expect(fileError).toBeInstanceOf(BrowserPolicyError);
    expect((fileError as BrowserPolicyError).code).toBe("blocked_scheme");

    const metadataError = await driver.open("http://169.254.169.254/latest/meta-data/").catch((err: unknown) => err);
    expect(metadataError).toBeInstanceOf(BrowserPolicyError);
    expect((metadataError as BrowserPolicyError).code).toBe("blocked_ssrf");

    const loopbackError = await driver.open("http://localhost:3000/").catch((err: unknown) => err);
    expect(loopbackError).toBeInstanceOf(BrowserPolicyError);
    expect((loopbackError as BrowserPolicyError).code).toBe("blocked_loopback");

    const navError = await driver.navigate({ url: "https://blocked.example/x" }).catch((err: unknown) => err);
    expect(navError).toBeInstanceOf(BrowserPolicyError);
    expect((navError as BrowserPolicyError).code).toBe("blocked_domain");

    expect(transport.sent).toHaveLength(0);
    await driver.close();
  });

  it("honors loopback/private opt-ins and allow lists", async () => {
    const transport = new FakeTransport();
    transport.autoRespond = () => ({ result: tab() });
    const { driver } = makeDriver(transport, {
      policy: { allowedDomains: ["example.com", "localhost"], allowLoopback: true },
    });
    await driver.open("https://sub.example.com/");
    await driver.open("http://localhost:3000/");
    const denied = await driver.open("https://other.example.org/").catch((err: unknown) => err);
    expect(denied).toBeInstanceOf(BrowserPolicyError);
    expect((denied as BrowserPolicyError).code).toBe("blocked_domain");
    expect(transport.sent).toHaveLength(2);
    await driver.close();
  });

  it("gates evalJs unless allowed by policy", async () => {
    const transport = new FakeTransport();
    transport.autoRespond = () => ({ result: "ok" });
    const blocked = makeDriver(transport);
    const error = await blocked.driver.evalJs("document.title").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/eval/i);
    expect(transport.sent).toHaveLength(0);
    await blocked.driver.close();

    const allowedTransport = new FakeTransport();
    allowedTransport.autoRespond = () => ({ result: "ok" });
    const allowed = makeDriver(allowedTransport, { policy: { allowEvalJs: true } });
    expect(await allowed.driver.evalJs("1 + 1", { tabId: "tab-1" })).toBe("ok");
    expect(allowedTransport.lastRequest()).toMatchObject({
      method: "browser/evalJs",
      params: { expression: "1 + 1", tabId: "tab-1" },
    });
    await allowed.driver.close();
  });

  it("allows confirmation-style interactions through the driver while marking risk upstream", async () => {
    const transport = new FakeTransport();
    transport.autoRespond = () => ({ result: null });
    const { driver } = makeDriver(transport, { policy: { permissionMode: "prompt" } });
    await driver.click("#delete-account");
    expect(transport.lastRequest().method).toBe("browser/click");
    await driver.close();
  });
});

describe("ExtensionBridgeDriver lifecycle", () => {
  it("times out pending RPCs and ignores late responses", async () => {
    vi.useFakeTimers();
    try {
      const { driver, transport } = makeDriver(new FakeTransport(), { timeoutMs: 50 });
      const pending = driver.tabs();
      const assertion = expect(pending).rejects.toBeInstanceOf(BridgeTimeoutError);
      await vi.advanceTimersByTimeAsync(50);
      await assertion;
      expect(driver.pendingCount).toBe(0);
      const request = transport.lastRequest();
      transport.respond(request.id, []);
      await Promise.resolve();
      expect(driver.pendingCount).toBe(0);
      await driver.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the default 15s timeout when unconfigured", async () => {
    vi.useFakeTimers();
    try {
      const { driver } = makeDriver();
      const pending = driver.tabs();
      const assertion = expect(pending).rejects.toBeInstanceOf(BridgeTimeoutError);
      await vi.advanceTimersByTimeAsync(14_999);
      let settled = false;
      void pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await Promise.resolve();
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await assertion;
      await driver.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects all pending and future RPCs on disconnect", async () => {
    const onDisconnect = vi.fn();
    const { driver, transport } = makeDriver(new FakeTransport(), { onDisconnect });
    const first = driver.tabs();
    const second = driver.open("https://example.com/");
    waitForPendingCount(driver, 2);
    transport.emitDisconnect(new Error("socket closed"));
    for (const promise of [first, second]) {
      const error = await promise.catch((err: unknown) => err);
      expect(error).toBeInstanceOf(BridgeDisconnectedError);
      expect((error as Error).message).toContain("socket closed");
    }
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(driver.isDisconnected).toBe(true);
    await expect(driver.tabs()).rejects.toBeInstanceOf(BridgeDisconnectedError);
    await driver.close();
  });

  it("handles events, pause kill-switch and ping requests", async () => {
    const onTabUpdated = vi.fn();
    const onPausedChange = vi.fn();
    const onEvent = vi.fn();
    const { driver, transport } = makeDriver(new FakeTransport(), {
      onTabUpdated,
      onPausedChange,
      onEvent,
    });

    transport.emitMessage({ jsonrpc: "2.0", method: "bridge/tab_updated", params: tab({ title: "Updated" }) });
    expect(onTabUpdated).toHaveBeenCalledWith(tab({ title: "Updated" }));
    expect(onEvent).toHaveBeenCalledWith("bridge/tab_updated", tab({ title: "Updated" }));

    transport.emitMessage({ jsonrpc: "2.0", id: "ping-1", method: "bridge/ping", params: { timestamp: 1 } });
    expect(transport.sent.at(-1)).toEqual(createRpcResponse("ping-1", { pong: true }));

    const inFlight = driver.tabs();
    const pausedAssertion = expect(inFlight).rejects.toMatchObject({ code: BRIDGE_ERROR_CODES.paused });
    transport.emitMessage({ jsonrpc: "2.0", method: "bridge/paused", params: { paused: true } });
    await pausedAssertion;
    expect(driver.isPaused).toBe(true);
    expect(onPausedChange).toHaveBeenLastCalledWith(true);
    await expect(driver.tabs()).rejects.toMatchObject({ code: BRIDGE_ERROR_CODES.paused });

    transport.emitMessage({ jsonrpc: "2.0", method: "bridge/paused", params: { paused: false } });
    expect(driver.isPaused).toBe(false);
    expect(onPausedChange).toHaveBeenLastCalledWith(false);

    transport.emitMessage(createRpcRequest("unknown-1", "browser/dumpCookies", {}));
    expect(transport.sent.at(-1)).toMatchObject({
      id: "unknown-1",
      error: { code: BRIDGE_ERROR_CODES.methodNotFound },
    });
    await driver.close();
  });

  it("rejects hello requests and replies method-not-found to unknown extension requests", async () => {
    const { driver, transport } = makeDriver();
    transport.emitMessage(createRpcRequest("hello-1", "bridge/hello", { protocolVersion: 1 }));
    expect(transport.sent.at(-1)).toMatchObject({
      id: "hello-1",
      error: { code: BRIDGE_ERROR_CODES.invalidRequest },
    });
    await driver.close();
  });

  it("cleans up listeners and rejects pending RPCs on close", async () => {
    const { driver, transport } = makeDriver();
    const pending = driver.tabs();
    const closePromise = driver.close();
    await expect(pending).rejects.toBeInstanceOf(BridgeDisconnectedError);
    await closePromise;
    expect(driver.isClosed).toBe(true);
    expect(transport.closed).toBe(true);
    expect(transport.messageHandlers.size).toBe(0);
    expect(transport.disconnectHandlers.size).toBe(0);
    expect(transport.close).toHaveBeenCalledTimes(1);
    await driver.close();
    expect(transport.close).toHaveBeenCalledTimes(1);
    await expect(driver.tabs()).rejects.toBeInstanceOf(BridgeDisconnectedError);
  });
});

function waitForPendingCount(driver: ExtensionBridgeDriver, expected: number): void {
  if (driver.pendingCount !== expected) {
    throw new Error(`expected ${expected} pending RPCs, found ${driver.pendingCount}`);
  }
}
