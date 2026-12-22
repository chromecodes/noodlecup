import { describe, expect, it, vi } from "vitest";
import {
  BridgeClient,
  BridgeClientError,
  type BridgeClientOptions,
  type BridgeClientState,
  type BridgeSocket,
  type BridgeSocketFactory,
  type BridgeSocketHandlers,
  type BridgeStateDetail,
} from "./bridge-client.js";
import {
  BRIDGE_ERROR_CODES,
  BRIDGE_HELLO_METHOD,
  BRIDGE_PROTOCOL_VERSION,
  BridgeRpcError,
  createRpcError,
  createRpcRequest,
  createRpcResponse,
  type JsonRpcMessage,
} from "./protocol.js";

const TOKEN = "super-secret-pairing-token";
const URL = "ws://127.0.0.1:4317/ws/browser-bridge";

class FakeSocket implements BridgeSocket {
  readonly sent: Array<Record<string, any>> = [];
  closed = false;
  closeCode: number | undefined;
  closeReason: string | undefined;

  constructor(
    readonly url: string,
    readonly handlers: BridgeSocketHandlers,
  ) {}

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, any>);
  }

  close(code?: number, reason?: string): void {
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
  }

  open(): void {
    this.handlers.onOpen();
  }

  receive(message: JsonRpcMessage | string): void {
    this.handlers.onMessage(typeof message === "string" ? message : JSON.stringify(message));
  }

  serverClose(code = 1006, reason = ""): void {
    this.handlers.onClose({ code, reason });
  }

  lastSent(): Record<string, any> {
    const last = this.sent.at(-1);
    if (!last) throw new Error("no message sent");
    return last;
  }
}

function setup(
  overrides: Partial<BridgeClientOptions> = {},
  rpcHandler?: BridgeClientOptions["rpcHandler"],
): {
  client: BridgeClient;
  sockets: FakeSocket[];
  states: Array<{ state: BridgeClientState; detail: BridgeStateDetail }>;
} {
  const sockets: FakeSocket[] = [];
  const states: Array<{ state: BridgeClientState; detail: BridgeStateDetail }> = [];
  const createSocket: BridgeSocketFactory = (url, handlers) => {
    const socket = new FakeSocket(url, handlers);
    sockets.push(socket);
    return socket;
  };
  const options: BridgeClientOptions = {
    url: URL,
    token: TOKEN,
    extensionVersion: "0.1.0",
    userAgent: "Vitest/1.0",
    createSocket,
    onStateChange: (state, detail) => states.push({ state, detail }),
    initialBackoffMs: 100,
    maxBackoffMs: 350,
    backoffFactor: 2,
    jitterRatio: 0,
    random: () => 0,
    requestTimeoutMs: 500,
    ...(rpcHandler ? { rpcHandler } : {}),
    ...overrides,
  };
  const client = new BridgeClient(options);
  return { client, sockets, states };
}

function connectAndHandshake(
  client: BridgeClient,
  sockets: FakeSocket[],
  sessionId = "session-1",
): { socket: FakeSocket; helloId: string | number } {
  expect(client.connect()).toBe(true);
  const socket = sockets.at(-1);
  if (!socket) throw new Error("no socket created");
  socket.open();
  expect(client.currentState).toBe("handshaking");
  const hello = socket.sent[0];
  if (!hello) throw new Error("hello not sent");
  expect(hello).toMatchObject({
    jsonrpc: "2.0",
    method: BRIDGE_HELLO_METHOD,
    params: {
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      token: TOKEN,
      extensionVersion: "0.1.0",
      userAgent: "Vitest/1.0",
    },
  });
  socket.receive(createRpcResponse(hello.id as string | number, { accepted: true, sessionId }));
  expect(client.currentState).toBe("connected");
  return { socket, helloId: hello.id as string | number };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("BridgeClient connection & handshake", () => {
  it("refuses to auto-connect without a pairing token or with a non-loopback URL", () => {
    const { client, sockets } = setup({ token: "" });
    expect(client.connect()).toBe(false);
    expect(sockets).toHaveLength(0);
    expect(client.currentState).toBe("idle");
    expect(client.lastError).toMatch(/token/i);
    expect(client.lastError).not.toContain(TOKEN);

    const remote = setup({ url: "ws://evil.example/ws/browser-bridge" });
    expect(remote.client.connect()).toBe(false);
    expect(remote.sockets).toHaveLength(0);
    expect(remote.client.lastError).toMatch(/loopback/i);
    expect(remote.client.lastError).not.toContain(TOKEN);
  });

  it("performs the explicit bridge/hello handshake and becomes connected", () => {
    const { client, sockets, states } = setup();
    expect(client.connect()).toBe(true);
    expect(client.currentState).toBe("connecting");
    expect(sockets).toHaveLength(1);
    const socket = sockets[0]!;
    expect(socket.url).toBe(URL);
    socket.open();
    expect(client.currentState).toBe("handshaking");
    const hello = socket.sent[0]!;
    expect(hello.method).toBe(BRIDGE_HELLO_METHOD);
    expect(hello.params).toEqual({
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      token: TOKEN,
      extensionVersion: "0.1.0",
      userAgent: "Vitest/1.0",
    });
    socket.receive(createRpcResponse(hello.id as string, { accepted: true, sessionId: "sess-42" }));
    expect(client.currentState).toBe("connected");
    expect(client.currentSessionId).toBe("sess-42");
    expect(client.reconnectAttempt).toBe(0);
    expect(states.map((entry) => entry.state)).toEqual(["connecting", "handshaking", "connected"]);
    expect(states.at(-1)?.detail.sessionId).toBe("sess-42");
  });

  it("stops permanently on auth rejection (4001) without retrying and never leaks the token", () => {
    vi.useFakeTimers();
    try {
      const { client, sockets, states } = setup();
      expect(client.connect()).toBe(true);
      const socket = sockets[0]!;
      socket.open();
      const hello = socket.sent[0]!;
      socket.receive(createRpcError(hello.id as string, BRIDGE_ERROR_CODES.unauthorized, `invalid_token: ${TOKEN}`));
      expect(client.currentState).toBe("auth_rejected");
      expect(socket.closed).toBe(true);
      expect(client.currentSessionId).toBeNull();
      expect(client.lastError).toContain("[redacted]");
      expect(client.lastError).not.toContain(TOKEN);
      expect(JSON.stringify(states)).not.toContain(TOKEN);
      for (const delay of [100, 1000, 10_000]) {
        vi.advanceTimersByTime(delay);
      }
      expect(sockets).toHaveLength(1);
      expect(client.currentState).toBe("auth_rejected");
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a socket close with code 4001 as auth rejection too", () => {
    vi.useFakeTimers();
    try {
      const { client, sockets } = setup();
      const { socket } = connectAndHandshake(client, sockets);
      socket.serverClose(4001, "invalid_token");
      expect(client.currentState).toBe("auth_rejected");
      vi.advanceTimersByTime(5000);
      expect(sockets).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("BridgeClient reconnect backoff", () => {
  it("reconnects with capped exponential backoff and resets after success", () => {
    vi.useFakeTimers();
    try {
      const { client, sockets } = setup({ initialBackoffMs: 100, maxBackoffMs: 350, backoffFactor: 2, jitterRatio: 0 });
      expect(client.connect()).toBe(true);
      expect(sockets).toHaveLength(1);
      sockets[0]!.open();
      sockets[0]!.serverClose(1006, "net_down");
      expect(client.currentState).toBe("reconnecting");
      expect(client.retryDelayMs).toBe(100);

      vi.advanceTimersByTime(99);
      expect(sockets).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(2);
      expect(client.currentState).toBe("reconnecting");
      sockets[1]!.open();
      expect(client.currentState).toBe("handshaking");
      sockets[1]!.serverClose(1006, "net_down");
      expect(client.retryDelayMs).toBe(200);

      vi.advanceTimersByTime(200);
      expect(sockets).toHaveLength(3);
      sockets[2]!.open();
      sockets[2]!.serverClose(1006, "net_down");
      expect(client.retryDelayMs).toBe(350);

      vi.advanceTimersByTime(350);
      expect(sockets).toHaveLength(4);
      sockets[3]!.open();
      const hello = sockets[3]!.sent[0]!;
      sockets[3]!.receive(createRpcResponse(hello.id as string, { accepted: true, sessionId: "sess-re" }));
      expect(client.currentState).toBe("connected");
      expect(client.retryDelayMs).toBeNull();
      expect(client.reconnectAttempt).toBe(0);

      sockets[3]!.serverClose(1006, "net_down");
      expect(client.retryDelayMs).toBe(100);
      expect(client.reconnectAttempt).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up after maxReconnectAttempts with an idle state and allows a manual retry", () => {
    vi.useFakeTimers();
    try {
      const { client, sockets } = setup({
        initialBackoffMs: 100,
        maxBackoffMs: 1000,
        maxReconnectAttempts: 2,
      });
      expect(client.connect()).toBe(true);
      sockets[0]!.open();
      sockets[0]!.serverClose(1006, "net_down");
      expect(client.retryDelayMs).toBe(100);
      vi.advanceTimersByTime(100);
      expect(sockets).toHaveLength(2);
      sockets[1]!.open();
      sockets[1]!.serverClose(1006, "net_down");
      expect(client.retryDelayMs).toBe(200);
      vi.advanceTimersByTime(200);
      expect(sockets).toHaveLength(3);
      sockets[2]!.open();
      sockets[2]!.serverClose(1006, "net_down");
      expect(client.currentState).toBe("idle");
      expect(client.lastError).toContain("net_down");
      expect(client.retryDelayMs).toBeNull();
      vi.advanceTimersByTime(60_000);
      expect(sockets).toHaveLength(3);

      expect(client.connect()).toBe(true);
      expect(sockets).toHaveLength(4);
      expect(client.currentState).toBe("connecting");
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels pending RPCs on disconnect and handles RPC success/error/timeout", async () => {
    vi.useFakeTimers();
    try {
      const { client, sockets } = setup({ requestTimeoutMs: 100 });
      const { socket } = connectAndHandshake(client, sockets);

      const success = client.request("browser/tabs", {});
      const successMessage = socket.lastSent();
      expect(successMessage.method).toBe("browser/tabs");
      expect(client.pendingRequestCount).toBe(1);
      socket.receive(createRpcResponse(successMessage.id as string, [{ id: "1" }]));
      expect(await success).toEqual([{ id: "1" }]);
      expect(client.pendingRequestCount).toBe(0);

      const rpcError = client.request("browser/snapshot", {});
      const errorMessage = socket.lastSent();
      socket.receive(createRpcError(errorMessage.id as string, -32603, `boom ${TOKEN}`));
      const caught = await rpcError.catch((err: unknown) => err);
      expect(caught).toBeInstanceOf(BridgeRpcError);
      expect((caught as BridgeRpcError).code).toBe(-32603);
      expect((caught as Error).message).not.toContain(TOKEN);
      expect((caught as Error).message).toContain("[redacted]");

      const timedOut = client.request("browser/wait", {});
      const timeoutAssertion = expect(timedOut).rejects.toBeInstanceOf(BridgeClientError);
      vi.advanceTimersByTime(100);
      await timeoutAssertion;
      expect(client.pendingRequestCount).toBe(0);

      const pending = client.request("browser/tabs", {});
      const pendingAssertion = expect(pending).rejects.toThrow(/disconnected/i);
      expect(client.pendingRequestCount).toBe(1);
      socket.serverClose(1006, "socket_dropped");
      await pendingAssertion;
      expect(client.pendingRequestCount).toBe(0);
      expect(client.currentState).toBe("reconnecting");
      await expect(client.request("browser/tabs", {})).rejects.toBeInstanceOf(BridgeClientError);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("BridgeClient inbound RPC dispatch & events", () => {
  it("dispatches inbound BrowserDriver RPC requests and sends JSON-RPC responses", async () => {
    const handler = vi.fn(async (method: string, params: unknown) => {
      if (method === "browser/tabs") return [{ id: "1", url: "https://example.com", title: "E", active: true }];
      if (method === "browser/closeTab") return undefined;
      if (method === "browser/click") throw new BridgeRpcError(BRIDGE_ERROR_CODES.invalidParams, "bad selector");
      if (method === "browser/type") throw new Error(`failed with ${TOKEN}`);
      return { method, params };
    });
    const events = vi.fn();
    const second = setup({ rpcHandler: handler, onEvent: events });
    const { socket } = connectAndHandshake(second.client, second.sockets);

    socket.receive(createRpcRequest("in-1", "browser/tabs", {}));
    await flush();
    expect(socket.lastSent()).toEqual(
      createRpcResponse("in-1", [{ id: "1", url: "https://example.com", title: "E", active: true }]),
    );

    socket.receive(createRpcRequest("in-2", "browser/closeTab", { tabId: "1" }));
    await flush();
    expect(socket.lastSent()).toEqual(createRpcResponse("in-2", null));

    socket.receive(createRpcRequest("in-3", "browser/click", { refOrSelector: "e1" }));
    await flush();
    expect(socket.lastSent()).toEqual(createRpcError("in-3", BRIDGE_ERROR_CODES.invalidParams, "bad selector"));

    socket.receive(createRpcRequest("in-4", "browser/type", { refOrSelector: "e1", text: "x" }));
    await flush();
    const errorResponse = socket.lastSent();
    expect(errorResponse.id).toBe("in-4");
    expect(errorResponse.error.code).toBe(BRIDGE_ERROR_CODES.internalError);
    expect(errorResponse.error.message).toContain("[redacted]");
    expect(errorResponse.error.message).not.toContain(TOKEN);

    socket.receive(createRpcRequest("in-5", "browser/dumpCookies", {}));
    await flush();
    expect(socket.lastSent()).toMatchObject({
      id: "in-5",
      error: { code: BRIDGE_ERROR_CODES.methodNotFound },
    });
    expect(handler).not.toHaveBeenCalledWith("browser/dumpCookies", expect.anything());

    socket.receive({ jsonrpc: "2.0", method: "bridge/ping", params: { timestamp: 5 } });
    expect(events).toHaveBeenCalledWith("bridge/ping", { timestamp: 5 });
    expect(second.client.sendEvent("bridge/paused", { paused: true })).toBe(true);
    expect(socket.lastSent()).toEqual({ jsonrpc: "2.0", method: "bridge/paused", params: { paused: true } });
  });

  it("rejects outbound requests while disconnected", async () => {
    const { client } = setup();
    await expect(client.request("browser/tabs", {})).rejects.toBeInstanceOf(BridgeClientError);
  });
});

describe("BridgeClient pause kill-switch & disconnect", () => {
  it("pause closes the socket, rejects pending RPCs, blocks connect and stops reconnects", async () => {
    vi.useFakeTimers();
    try {
      const { client, sockets } = setup();
      const { socket } = connectAndHandshake(client, sockets);
      const pending = client.request("browser/tabs", {});
      const pendingAssertion = expect(pending).rejects.toThrow(/disconnected/i);
      client.setPaused(true);
      await pendingAssertion;
      expect(client.currentState).toBe("paused");
      expect(client.isPaused).toBe(true);
      expect(socket.closed).toBe(true);
      expect(client.pendingRequestCount).toBe(0);
      expect(client.connect()).toBe(false);
      vi.advanceTimersByTime(10_000);
      expect(sockets).toHaveLength(1);
      expect(client.currentState).toBe("paused");

      client.setPaused(false);
      expect(client.currentState).toBe("idle");
      expect(client.isPaused).toBe(false);
      expect(client.connect()).toBe(true);
      expect(sockets).toHaveLength(2);
      expect(client.currentState).toBe("connecting");
    } finally {
      vi.useRealTimers();
    }
  });

  it("explicit disconnect closes the socket and does not schedule reconnects", async () => {
    vi.useFakeTimers();
    try {
      const { client, sockets } = setup();
      const { socket } = connectAndHandshake(client, sockets);
      const pending = client.request("browser/tabs", {});
      const pendingAssertion = expect(pending).rejects.toThrow(/disconnected/i);
      client.disconnect();
      await pendingAssertion;
      expect(socket.closed).toBe(true);
      expect(client.currentState).toBe("idle");
      expect(client.currentSessionId).toBeNull();
      vi.advanceTimersByTime(10_000);
      expect(sockets).toHaveLength(1);
      expect(client.currentState).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });
});
