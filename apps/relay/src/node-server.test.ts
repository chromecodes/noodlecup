import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import {
  CANARIES,
  CONFORMANCE_ROOM,
} from "./conformance.js";
import type { DownstreamMessage } from "./protocol.js";
import {
  createNodeRelayServer,
  type NodeRelayServer,
  type NodeRelayServerOptions,
} from "./node-server.js";
import type { RelayLogEvent } from "./room-router.js";

/** Real-`ws` end-to-end suite against `createNodeRelayServer` on an ephemeral port. */

const ROOM = "itest-room-00000000000000000000";

type AnyMessage = Record<string, unknown> & { type: string };

class WsClient {
  readonly ws: WebSocket;
  readonly inbox: AnyMessage[] = [];
  private readonly waiters: Array<{ resolve: (m: AnyMessage) => void }> = [];
  private readonly closeWaiters: Array<{
    resolve: (c: { code: number; reason: string }) => void;
  }> = [];
  closed: { code: number; reason: string } | null = null;

  private constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(data.toString("utf8")) as AnyMessage;
      const waiter = this.waiters.shift();
      if (waiter !== undefined) waiter.resolve(msg);
      else this.inbox.push(msg);
    });
    this.ws.on("close", (code, reason) => {
      this.closed = { code, reason: reason.toString("utf8") };
      for (const waiter of this.closeWaiters.splice(0)) waiter.resolve(this.closed);
    });
  }

  static async connect(url: string): Promise<WsClient> {
    const client = new WsClient(url);
    await new Promise<void>((resolve, reject) => {
      client.ws.once("open", () => resolve());
      client.ws.once("error", (err) => reject(err));
    });
    return client;
  }

  send(value: unknown): void {
    this.ws.send(JSON.stringify(value));
  }

  sendRaw(raw: string): void {
    this.ws.send(raw);
  }

  async next(timeoutMs = 2_000): Promise<AnyMessage> {
    const queued = this.inbox.shift();
    if (queued !== undefined) return queued;
    return new Promise<AnyMessage>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("timed out waiting for ws message")),
        timeoutMs,
      );
      this.waiters.push({
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  }

  async nextError(timeoutMs = 2_000): Promise<{ code: string; message: string }> {
    for (;;) {
      const msg = await this.next(timeoutMs);
      if (msg.type === "error") {
        return { code: String(msg.code), message: String(msg.message) };
      }
    }
  }

  async expectClose(timeoutMs = 2_000): Promise<{ code: number; reason: string }> {
    if (this.closed !== null) return this.closed;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("timed out waiting for ws close")),
        timeoutMs,
      );
      this.closeWaiters.push({
        resolve: (c) => {
          clearTimeout(timer);
          resolve(c);
        },
      });
    });
  }

  close(): void {
    this.ws.close();
  }
}

const activeServers: NodeRelayServer[] = [];
const activeClients: WsClient[] = [];

async function startServer(
  options: NodeRelayServerOptions = {},
): Promise<NodeRelayServer> {
  const server = await createNodeRelayServer({ port: 0, ...options });
  activeServers.push(server);
  return server;
}

async function connect(
  server: NodeRelayServer,
  path: string,
): Promise<WsClient> {
  const client = await WsClient.connect(
    `ws://${server.host}:${server.port}${path}`,
  );
  activeClients.push(client);
  return client;
}

async function joinHost(client: WsClient, room = ROOM, epoch = 1): Promise<void> {
  client.send({ type: "join", room, role: "host", epoch });
  const joined = await client.next();
  expect(joined).toMatchObject({ type: "joined", role: "host", room, epoch });
}

async function joinClient(
  client: WsClient,
  deviceId: string,
  room = ROOM,
  epoch = 1,
  opts: { peerPresent?: boolean } = {},
): Promise<void> {
  client.send({ type: "join", room, role: "client", epoch, deviceId });
  const joined = await client.next();
  expect(joined).toMatchObject({
    type: "joined",
    role: "client",
    room,
    epoch,
    peerPresent: opts.peerPresent ?? true,
  });
  // The join is always followed by an honest host-presence status.
  const status = await client.next();
  expect(status).toMatchObject({ type: "peer-status", role: "host", connected: opts.peerPresent ?? true });
}

afterEach(async () => {
  for (const client of activeClients.splice(0)) client.close();
  for (const server of activeServers.splice(0)) await server.close();
});

describe("Node relay server — real ws end-to-end", () => {
  it("routes opaque frames between a host and two clients", async () => {
    const server = await startServer();
    const host = await connect(server, `/room/${ROOM}`);
    const c1 = await connect(server, `/room/${ROOM}`);
    const c2 = await connect(server, `/room/${ROOM}`);

    await joinHost(host);
    await joinClient(c1, "device-a");
    await joinClient(c2, "device-b");

    // Host learns about both clients.
    const statusA = await host.next();
    expect(statusA).toMatchObject({ type: "peer-status", role: "client", deviceId: "device-a", connected: true });
    const statusB = await host.next();
    expect(statusB).toMatchObject({ type: "peer-status", role: "client", deviceId: "device-b", connected: true });

    // client → host, verbatim.
    c1.send({ type: "relay", room: ROOM, from: "client", to: "host", frameSeq: 1, payload: "ct-payload-1" });
    const relayed = await host.next();
    expect(relayed).toEqual({
      type: "relay",
      room: ROOM,
      from: "client",
      to: "host",
      frameSeq: 1,
      payload: "ct-payload-1",
    });

    // host → broadcast: both clients receive the identical frame.
    host.send({ type: "relay", room: ROOM, from: "host", to: "client", frameSeq: 2, payload: "ct-broadcast-2" });
    expect(await c1.next()).toMatchObject({ type: "relay", payload: "ct-broadcast-2", from: "host", to: "client" });
    expect(await c2.next()).toMatchObject({ type: "relay", payload: "ct-broadcast-2", from: "host", to: "client" });

    // host → unicast by deviceId.
    host.send({ type: "relay", room: ROOM, from: "host", to: "device-b", frameSeq: 3, payload: "ct-unicast-3" });
    expect(await c2.next()).toMatchObject({ type: "relay", payload: "ct-unicast-3", to: "device-b" });
    expect(c1.inbox.some((m) => m.type === "relay" && m.frameSeq === 3)).toBe(false);

    // ping/pong round-trip.
    host.send({ type: "ping", ts: 77 });
    expect(await host.next()).toEqual({ type: "pong", ts: 77 });
  });

  it("routes duplicate deviceId unicast to the latest socket and suppresses stale close", async () => {
    const server = await startServer();
    const host = await connect(server, `/room/${ROOM}`);
    const oldClient = await connect(server, `/room/${ROOM}`);
    const newClient = await connect(server, `/room/${ROOM}`);

    await joinHost(host);
    await joinClient(oldClient, "device-a");
    await joinClient(newClient, "device-a");
    expect(await host.next()).toMatchObject({
      type: "peer-status",
      role: "client",
      deviceId: "device-a",
      connected: true,
    });
    expect(await host.next()).toMatchObject({
      type: "peer-status",
      role: "client",
      deviceId: "device-a",
      connected: true,
    });

    host.send({ type: "relay", room: ROOM, from: "host", to: "device-a", frameSeq: 10, payload: "latest-frame" });
    expect(await newClient.next()).toMatchObject({ type: "relay", payload: "latest-frame" });
    expect(oldClient.inbox.some((m) => m.type === "relay" && m.payload === "latest-frame")).toBe(false);

    oldClient.close();
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(
      host.inbox.some(
        (m) => m.type === "peer-status" && m.role === "client" && m.connected === false,
      ),
    ).toBe(false);

    newClient.send({
      type: "relay",
      room: ROOM,
      from: "client",
      to: "host",
      frameSeq: 11,
      payload: "replacement-alive",
    });
    expect(await host.next()).toMatchObject({ type: "relay", payload: "replacement-alive" });

    newClient.close();
    expect(await host.next()).toMatchObject({
      type: "peer-status",
      role: "client",
      deviceId: "device-a",
      connected: false,
    });
  });

  it("/health exposes metadata only — no room ids, no payloads", async () => {
    const server = await startServer();
    const host = await connect(server, `/room/${ROOM}`);
    const c1 = await connect(server, `/room/${ROOM}`);
    await joinHost(host);
    await joinClient(c1, "device-a");
    const secretPayload = "canary-health-payload-9f2c";
    c1.send({ type: "relay", room: ROOM, from: "client", to: "host", frameSeq: 1, payload: secretPayload });
    await host.next();

    const res = await fetch(`http://${server.host}:${server.port}/health`);
    expect(res.status).toBe(200);
    const text = await res.text();
    const health = JSON.parse(text) as { ok: boolean; rooms: number; connections: number };
    expect(health).toEqual({ ok: true, rooms: 1, connections: 2 });
    expect(text).not.toContain(ROOM);
    expect(text).not.toContain(secretPayload);
    expect(text).not.toContain("device-a");

    const missing = await fetch(`http://${server.host}:${server.port}/other`);
    expect(missing.status).toBe(404);
  });

  it("rejects oversize frames with a structured error and keeps the socket usable", async () => {
    const server = await startServer({ maxFrameBytes: 1024 });
    const host = await connect(server, `/room/${ROOM}`);
    await joinHost(host);

    host.send({ type: "ping", junk: "x".repeat(2000) });
    const err = await host.nextError();
    expect(err.code).toBe("frame_too_large");
    expect(err.message).not.toContain("xxxxx");

    host.send({ type: "ping", ts: 5 });
    expect(await host.next()).toEqual({ type: "pong", ts: 5 });
  });

  it("enforces the per-socket message rate limit", async () => {
    const server = await startServer({ maxMessagesPerSecond: 4 });
    const host = await connect(server, `/room/${ROOM}`);
    await joinHost(host); // the join itself consumes one rate-limit slot

    for (let i = 0; i < 3; i++) host.send({ type: "ping", ts: i });
    expect(await host.next()).toMatchObject({ type: "pong", ts: 0 });
    expect(await host.next()).toMatchObject({ type: "pong", ts: 1 });
    expect(await host.next()).toMatchObject({ type: "pong", ts: 2 });

    host.send({ type: "ping", ts: 4 });
    expect(await host.nextError()).toMatchObject({ code: "rate_limited" });
  });

  it("routes unattached sockets: garbage → invalid_message, roomless JSON → not_joined", async () => {
    const server = await startServer();
    const client = await connect(server, "/room");

    client.sendRaw("this is not json");
    expect(await client.nextError()).toMatchObject({ code: "invalid_message" });

    client.send({ type: "ping", ts: 1 });
    expect(await client.nextError()).toMatchObject({ code: "not_joined" });

    // A proper join on the bare /room path (QR-style URL) works afterwards.
    await joinClient(client, "device-late", ROOM, 1, { peerPresent: false });
  });

  it("rejects joins that do not match the /room/<id> path room", async () => {
    const server = await startServer();
    const client = await connect(server, `/room/${ROOM}`);
    client.send({
      type: "join",
      room: "other-room-000000000000000000000",
      role: "host",
      epoch: 1,
    });
    const err = await client.nextError();
    expect(err.code).toBe("invalid_message");
    const closed = await client.expectClose();
    expect(closed.code).toBe(4000);
  });

  it("reaps empty rooms from /health after all sockets close", async () => {
    const server = await startServer();
    const host = await connect(server, `/room/${ROOM}`);
    await joinHost(host);
    host.close();
    await host.expectClose();
    await vi.waitFor(async () => {
      const res = await fetch(`http://${server.host}:${server.port}/health`);
      const health = (await res.json()) as { rooms: number; connections: number };
      expect(health).toEqual({ ok: true, rooms: 0, connections: 0 });
    });
  });

  it("closes cleanly for tests and graceful shutdown", async () => {
    const server = await startServer();
    const host = await connect(server, `/room/${ROOM}`);
    await joinHost(host);
    await server.close();
    await expect(WsClient.connect(`ws://${server.host}:${server.port}/room/${ROOM}`)).rejects.toThrow();
  });
});

describe("Node relay server — zero-knowledge canary (integration)", () => {
  it("never leaks canary payloads into health, logs, or relay-generated messages", async () => {
    const loggerEvents: RelayLogEvent[] = [];
    const server = await startServer({ logger: (e) => loggerEvents.push(e) });
    const host = await connect(server, `/room/${ROOM}`);
    const c1 = await connect(server, `/room/${ROOM}`);
    await joinHost(host);
    await joinClient(c1, "device-a");
    // Drain the host's honest client-presence receipt from c1's join.
    expect(await host.next()).toMatchObject({ type: "peer-status", role: "client", deviceId: "device-a", connected: true });

    /** Legitimately forwarded frames (payload rides to its recipient by design). */
    const legitPayloads = new Set<string>();
    const pushFrame = (from: "host" | "client", to: string, seq: number, payload: string) => {
      legitPayloads.add(
        JSON.stringify({ type: "relay", room: ROOM, from, to, frameSeq: seq, payload }),
      );
    };

    pushFrame("client", "host", 1, CANARIES[0]!);
    c1.send({ type: "relay", room: ROOM, from: "client", to: "host", frameSeq: 1, payload: CANARIES[0] });
    expect(await host.next()).toMatchObject({ type: "relay", payload: CANARIES[0] });

    pushFrame("host", "client", 2, `wrap${CANARIES[1]}wrap`);
    host.send({ type: "relay", room: ROOM, from: "host", to: "client", frameSeq: 2, payload: `wrap${CANARIES[1]}wrap` });
    expect(await c1.next()).toMatchObject({ type: "relay", payload: `wrap${CANARIES[1]}wrap` });

    // Induce structured errors that could accidentally reflect content.
    c1.send({ type: "relay", room: ROOM, from: "host", to: "host", frameSeq: 3, payload: CANARIES[2] });
    expect(await c1.nextError()).toMatchObject({ code: "invalid_message" });
    c1.send({ type: "relay", room: ROOM, from: "client", to: "device-missing", frameSeq: 4, payload: CANARIES[2] });
    expect(await c1.nextError()).toMatchObject({ code: "invalid_message" });
    host.sendRaw("not json");
    expect(await host.nextError()).toMatchObject({ code: "invalid_message" });

    // Health: metadata only.
    const res = await fetch(`http://${server.host}:${server.port}/health`);
    const healthText = await res.text();
    expect(JSON.parse(healthText)).toEqual({ ok: true, rooms: 1, connections: 2 });

    // Scan every relay-generated surface.
    const surfaces: Array<{ name: string; text: string }> = [
      { name: "health", text: healthText },
      { name: "logger", text: JSON.stringify(loggerEvents) },
    ];
    for (const [name, client] of [["host", host], ["c1", c1]] as const) {
      for (const msg of client.inbox) {
        const text = JSON.stringify(msg);
        if (msg.type === "relay" && legitPayloads.has(text)) continue;
        surfaces.push({ name: `inbox:${name}`, text });
      }
    }
    for (const canary of CANARIES) {
      for (const { name, text } of surfaces) {
        expect(text.includes(canary), `${name} leaked ${canary}`).toBe(false);
      }
      expect(healthText.includes(canary)).toBe(false);
      expect(JSON.stringify(loggerEvents).includes(canary)).toBe(false);
      // Logger must also never echo room ids or device ids beyond routing needs.
    }
    expect(healthText).not.toContain(ROOM);
    expect(legitPayloads.size).toBe(2);
  });
});
