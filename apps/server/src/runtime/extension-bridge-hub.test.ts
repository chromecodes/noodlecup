import { describe, it, expect } from "vitest";
import {
  EXTENSION_AUTH_CLOSE_CODE,
  EXTENSION_PAIRING_TTL_SEC,
  ExtensionBridgeHub,
  isLoopbackRemoteAddress,
  type HubSocket,
} from "./extension-bridge-hub.js";
import {
  BRIDGE_ERROR_CODES,
  BRIDGE_HELLO_METHOD,
  BRIDGE_PROTOCOL_VERSION,
} from "@noodlecup/browser";

/** In-memory HubSocket: records sends/closes, lets tests feed messages. */
class FakeHubSocket implements HubSocket {
  readonly sent: string[] = [];
  readonly closedWith: Array<{ code?: number; reason?: string }> = [];
  closed = false;
  private readonly messageHandlers = new Set<(data: string) => void>();
  private readonly closeHandlers = new Set<(reason?: string) => void>();

  send(data: string): void {
    if (this.closed) throw new Error("socket closed");
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.closedWith.push({ code, reason });
    if (this.closed) return;
    this.closed = true;
    for (const handler of [...this.closeHandlers]) {
      try {
        handler(reason ?? `socket_closed:${code ?? 1000}`);
      } catch {
        /* ignore */
      }
    }
    this.messageHandlers.clear();
    this.closeHandlers.clear();
  }
  onMessage(handler: (data: string) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }
  onClose(handler: (reason?: string) => void): () => void {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  // ---- test helpers ----
  feed(payload: unknown): void {
    const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
    for (const handler of [...this.messageHandlers]) handler(raw);
  }
  /** Last sent message parsed as JSON (throws when absent). */
  lastJson(): Record<string, unknown> {
    const last = this.sent.at(-1);
    if (last === undefined) throw new Error("no message sent");
    return JSON.parse(last) as Record<string, unknown>;
  }
}

function helloParams(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    token: "test-token",
    extensionVersion: "0.4.2",
    userAgent: "noodlecup-test/0.4.2",
    ...overrides,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("isLoopbackRemoteAddress", () => {
  it("accepts IPv4 loopback, ::1 and IPv4-mapped loopback only", () => {
    expect(isLoopbackRemoteAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackRemoteAddress("127.8.9.10")).toBe(true);
    expect(isLoopbackRemoteAddress("::1")).toBe(true);
    expect(isLoopbackRemoteAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackRemoteAddress("192.168.1.2")).toBe(false);
    expect(isLoopbackRemoteAddress("10.0.0.1")).toBe(false);
    expect(isLoopbackRemoteAddress("::")).toBe(false);
    expect(isLoopbackRemoteAddress(undefined)).toBe(false);
    expect(isLoopbackRemoteAddress(null)).toBe(false);
  });
});

describe("ExtensionBridgeHub pairing tokens", () => {
  it("issues CSPRNG tokens, verifies once (constant-time digest compare), then expires", () => {
    let now = 1_000_000;
    const hub = new ExtensionBridgeHub({ now: () => now, refreshTabCountOnConnect: false });

    const token = hub.createPairingToken();
    expect(typeof token).toBe("string");
    expect(token.length).toBeGreaterThanOrEqual(24);
    expect(/^[A-Za-z0-9_-]+$/.test(token)).toBe(true); // base64url
    expect(hub.hasPendingToken()).toBe(true);

    // Wrong token: rejected but NOT consumed (single-use semantics intact).
    expect(hub.verifyAndConsume("definitely-not-the-token")).toBe(false);
    expect(hub.hasPendingToken()).toBe(true);
    // Empty / non-string input never matches.
    expect(hub.verifyAndConsume("")).toBe(false);

    // Correct token verifies exactly once.
    expect(hub.verifyAndConsume(token)).toBe(true);
    expect(hub.hasPendingToken()).toBe(false);
    expect(hub.verifyAndConsume(token)).toBe(false);
  });

  it("rejects expired tokens (TTL = 300s) and revocation", () => {
    let now = 5_000_000;
    const hub = new ExtensionBridgeHub({ now: () => now, refreshTabCountOnConnect: false });
    expect(EXTENSION_PAIRING_TTL_SEC).toBe(300);

    const token = hub.createPairingToken();
    now += EXTENSION_PAIRING_TTL_SEC * 1000 - 1; // 1ms before expiry
    expect(hub.hasPendingToken()).toBe(true);
    expect(hub.verifyAndConsume(token)).toBe(true);

    const second = hub.createPairingToken();
    now += EXTENSION_PAIRING_TTL_SEC * 1000; // exactly at the second token's expiry
    expect(hub.hasPendingToken()).toBe(false);
    expect(hub.verifyAndConsume(second)).toBe(false);

    const third = hub.createPairingToken();
    hub.revokePairingToken();
    expect(hub.hasPendingToken()).toBe(false);
    expect(hub.verifyAndConsume(third)).toBe(false);
  });

  it("a fresh token replaces the previous pending one", () => {
    const hub = new ExtensionBridgeHub({ refreshTabCountOnConnect: false });
    const first = hub.createPairingToken();
    const second = hub.createPairingToken();
    expect(hub.verifyAndConsume(first)).toBe(false);
    expect(hub.verifyAndConsume(second)).toBe(true);
  });
});

describe("ExtensionBridgeHub socket handshake", () => {
  it("rejects non-loopback remotes unless explicitly allowed", () => {
    const hub = new ExtensionBridgeHub({ refreshTabCountOnConnect: false });
    const socket = new FakeHubSocket();
    hub.attachSocket(socket, { remoteAddress: "203.0.113.9" });
    expect(socket.closedWith[0]).toMatchObject({ code: 1008, reason: "loopback_only" });

    const open = new ExtensionBridgeHub({ allowNonLoopback: true, refreshTabCountOnConnect: false });
    const remoteSocket = new FakeHubSocket();
    open.attachSocket(remoteSocket, { remoteAddress: "203.0.113.9" });
    expect(remoteSocket.closedWith).toHaveLength(0); // waits for hello instead
  });

  it("closes unauthenticated sockets: garbage, wrong method, bad hello, bad token", () => {
    const hub = new ExtensionBridgeHub({ refreshTabCountOnConnect: false });

    // Garbage JSON before auth → 4001.
    const garbage = new FakeHubSocket();
    hub.attachSocket(garbage, { remoteAddress: "127.0.0.1" });
    garbage.feed("{not json");
    expect(garbage.closedWith[0]).toMatchObject({ code: EXTENSION_AUTH_CLOSE_CODE });
    expect(EXTENSION_AUTH_CLOSE_CODE).toBe(BRIDGE_ERROR_CODES.unauthorized);

    // Wrong RPC method → 1008 expected_hello.
    const wrongMethod = new FakeHubSocket();
    hub.attachSocket(wrongMethod, { remoteAddress: "127.0.0.1" });
    wrongMethod.feed({ jsonrpc: "2.0", id: 1, method: "browser/tabs", params: {} });
    expect(wrongMethod.closedWith[0]).toMatchObject({ code: 1008, reason: "expected_hello" });

    // Unsupported protocolVersion → invalid_hello (1008) + RPC error first.
    const badVersion = new FakeHubSocket();
    hub.attachSocket(badVersion, { remoteAddress: "127.0.0.1" });
    badVersion.feed({
      jsonrpc: "2.0",
      id: 7,
      method: BRIDGE_HELLO_METHOD,
      params: helloParams({ protocolVersion: 99 }),
    });
    expect(badVersion.sent[0]).toContain(String(BRIDGE_ERROR_CODES.invalidRequest));
    expect(badVersion.closedWith[0]).toMatchObject({ code: 1008, reason: "invalid_hello" });

    // Missing pairing token → 4001 (token-shaped validation failure).
    const missingToken = new FakeHubSocket();
    hub.attachSocket(missingToken, { remoteAddress: "127.0.0.1" });
    missingToken.feed({ jsonrpc: "2.0", id: 8, method: BRIDGE_HELLO_METHOD, params: helloParams({ token: "" }) });
    expect(missingToken.closedWith[0]).toMatchObject({ code: EXTENSION_AUTH_CLOSE_CODE });

    // Well-formed hello but no token issued → 4001.
    hub.createPairingToken(); // one pending token, but wrong value below
    const wrongToken = new FakeHubSocket();
    hub.attachSocket(wrongToken, { remoteAddress: "127.0.0.1" });
    wrongToken.feed({ jsonrpc: "2.0", id: 9, method: BRIDGE_HELLO_METHOD, params: helloParams({ token: "nope" }) });
    expect(wrongToken.closedWith[0]).toMatchObject({ code: EXTENSION_AUTH_CLOSE_CODE });
    // The failed attempt must not consume the pending token.
    expect(hub.hasPendingToken()).toBe(true);
  });

  it("accepts a valid hello, exposes the driver, and tears down on disconnect", async () => {
    const hub = new ExtensionBridgeHub({ refreshTabCountOnConnect: false });
    const driverChanges: Array<unknown> = [];
    hub.onDriverChange((driver) => driverChanges.push(driver));
    const statuses: Array<Record<string, unknown>> = [];
    hub.onStatusChange((status) => statuses.push(status as unknown as Record<string, unknown>));

    const token = hub.createPairingToken();
    const socket = new FakeHubSocket();
    hub.attachSocket(socket, { remoteAddress: "127.0.0.1" });
    socket.feed({ jsonrpc: "2.0", id: 1, method: BRIDGE_HELLO_METHOD, params: helloParams({ token }) });

    // Accepted response first; token consumed; driver live.
    const accepted = socket.lastJson();
    expect(accepted).toMatchObject({ jsonrpc: "2.0", id: 1 });
    expect((accepted.result as Record<string, unknown>)?.accepted).toBe(true);
    expect(typeof (accepted.result as Record<string, unknown>)?.sessionId).toBe("string");
    expect(hub.hasPendingToken()).toBe(false);
    expect(hub.getDriver()).not.toBeNull();
    expect(hub.getStatus()).toMatchObject({
      connected: true,
      paused: false,
      extensionVersion: "0.4.2",
      hasPendingToken: false,
    });
    expect(hub.getStatus().connectedAt).toBeTypeOf("number");
    expect(driverChanges.at(-1)).not.toBeNull();

    // Socket close underneath → active connection cleared + listener notified.
    socket.close(1006, "abnormal");
    await sleep(10);
    expect(hub.getDriver()).toBeNull();
    expect(hub.getStatus().connected).toBe(false);
    expect(driverChanges.at(-1)).toBeNull();
    expect(statuses.some((s) => s.connected === false)).toBe(true);
  });

  it("refreshes the tab count over the bridge RPC after connecting", async () => {
    const hub = new ExtensionBridgeHub(); // default: refreshTabCountOnConnect
    const token = hub.createPairingToken();
    const socket = new FakeHubSocket();
    hub.attachSocket(socket, { remoteAddress: "127.0.0.1" });
    socket.feed({ jsonrpc: "2.0", id: 1, method: BRIDGE_HELLO_METHOD, params: helloParams({ token }) });

    // The hub asked the extension for tabs — answer with one tab.
    const tabsRequest = socket.sent
      .map((raw) => JSON.parse(raw) as Record<string, unknown>)
      .find((msg) => msg.method === "browser/tabs");
    expect(tabsRequest).toBeDefined();
    socket.feed({
      jsonrpc: "2.0",
      id: tabsRequest!.id,
      result: [{ id: "t1", url: "https://example.com/", title: "Example", active: true }],
    });

    await sleep(20);
    expect(hub.getStatus().activeTabCount).toBe(1);
    await hub.close();
  });

  it("disconnect() revokes the pending token and cleanly replaces/closes drivers", async () => {
    const hub = new ExtensionBridgeHub({ refreshTabCountOnConnect: false });
    const token = hub.createPairingToken();
    const socket = new FakeHubSocket();
    hub.attachSocket(socket, { remoteAddress: "127.0.0.1" });
    socket.feed({ jsonrpc: "2.0", id: 1, method: BRIDGE_HELLO_METHOD, params: helloParams({ token }) });
    expect(hub.getDriver()).not.toBeNull();

    await hub.disconnect();
    expect(hub.getDriver()).toBeNull();
    expect(hub.getStatus()).toMatchObject({ connected: false, hasPendingToken: false });
    // The old socket was closed cleanly by the driver shutdown.
    expect(socket.closedWith.at(-1)).toMatchObject({ code: 1000, reason: "bridge_closed" });

    // A second connection replaces the first cleanly.
    const token2 = hub.createPairingToken();
    const socket2 = new FakeHubSocket();
    hub.attachSocket(socket2, { remoteAddress: "127.0.0.1" });
    socket2.feed({ jsonrpc: "2.0", id: 1, method: BRIDGE_HELLO_METHOD, params: helloParams({ token: token2 }) });
    expect(hub.getStatus().connected).toBe(true);
    await hub.close();
    expect(hub.getDriver()).toBeNull();
  });
});
