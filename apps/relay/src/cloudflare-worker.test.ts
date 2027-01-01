import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CANARIES,
  CONFORMANCE_ROOM,
} from "./conformance.js";
import type { DownstreamMessage } from "./protocol.js";
import { RELAY_CLOSE_CODES } from "./protocol.js";
import {
  relayWorker,
  RelayRoomDurableObject,
  upgradeResponse,
  type RelayDurableObjectState,
  type RelayDurableObjectWebSocket,
  type RelayWorkerEnv,
} from "./cloudflare-worker.js";
import type { RelayLogEvent } from "./room-router.js";

/**
 * Cloudflare adapter suite against a minimal fake Durable Object state and
 * fake WebSocket pair stubs. This verifies the DO wiring, storage metadata
 * persistence, and hibernation wake-rebuild — it does NOT deploy to live
 * Cloudflare (see README "not yet live-deployed" note).
 */

type AnyMessage = Record<string, unknown> & { type: string };

class FakePairWebSocket implements RelayDurableObjectWebSocket {
  readonly sent: AnyMessage[] = [];
  readonly closed: Array<{ code: number; reason: string }> = [];
  attachment: unknown = null;

  send(message: string): void {
    this.sent.push(JSON.parse(message) as AnyMessage);
  }

  close(code: number, reason: string): void {
    // Real WebSockets ignore (or throw on) a second close; mirror that so a
    // router close followed by the DO's defensive close records only one.
    if (this.closed.length > 0) return;
    this.closed.push({ code, reason });
  }

  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }

  lastError(): AnyMessage | undefined {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      const msg = this.sent[i];
      if (msg?.type === "error") return msg;
    }
    return undefined;
  }
}

class FakeDurableObjectState implements RelayDurableObjectState {
  readonly storageMap = new Map<string, unknown>();
  readonly websockets: FakePairWebSocket[] = [];

  readonly storage = {
    get: async <T>(key: string): Promise<T | undefined> =>
      this.storageMap.get(key) as T | undefined,
    put: async <T>(key: string, value: T): Promise<void> => {
      this.storageMap.set(key, value);
    },
    delete: async (key: string): Promise<boolean> => this.storageMap.delete(key),
  };

  getWebSockets(): RelayDurableObjectWebSocket[] {
    return [...this.websockets];
  }

  acceptWebSocket(ws: RelayDurableObjectWebSocket): void {
    this.websockets.push(ws as FakePairWebSocket);
  }
}

interface FakeRoom {
  state: FakeDurableObjectState;
  dobj: RelayRoomDurableObject;
  env: RelayWorkerEnv;
  /** Server-side sockets created by upgrades, in creation order. */
  pairSockets: FakePairWebSocket[];
  loggerEvents: RelayLogEvent[];
}

function makeRoom(): FakeRoom {
  const state = new FakeDurableObjectState();
  const loggerEvents: RelayLogEvent[] = [];
  const dobj = new RelayRoomDurableObject(state, {}, (e) => loggerEvents.push(e));
  const pairSockets: FakePairWebSocket[] = [];
  const env: RelayWorkerEnv = {
    RELAY_ROOM: {
      idFromName: (name: string) => ({ name }),
      get: () => ({
        fetch: (request: Request) => dobj.fetch(request),
      }),
    },
  };
  return { state, dobj, env, pairSockets, loggerEvents };
}

async function upgrade(room: FakeRoom, path = `/room/${CONFORMANCE_ROOM}`): Promise<FakePairWebSocket> {
  const before = room.pairSockets.length;
  const request = new Request(`https://relay.example.test${path}`, {
    headers: { upgrade: "websocket" },
  });
  const response = await room.dobj.fetch(request);
  expect(response.status).toBe(101);
  expect(room.state.websockets.length).toBe(before + 1);
  const server = room.pairSockets[before]!;
  expect(server.attachment).toMatchObject({ roomId: path.slice("/room/".length), joined: false });
  return server;
}

function sendMessage(
  room: FakeRoom,
  ws: FakePairWebSocket,
  message: string | ArrayBuffer,
): Promise<void> {
  return room.dobj.webSocketMessage(ws, message);
}

const originalUpgradeResponse = upgradeResponse.create;

// Node's fetch-spec Response constructor rejects status 101; substitute a
// plain-object response so DO.fetch upgrade paths are testable here.
beforeEach(() => {
  upgradeResponse.create = ((webSocket: unknown) =>
    ({ status: 101, webSocket }) as unknown as Response) as typeof upgradeResponse.create;
});

afterEach(() => {
  upgradeResponse.create = originalUpgradeResponse;
  delete (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
  delete (globalThis as { WebSocketRequestResponsePair?: unknown }).WebSocketRequestResponsePair;
});

describe("Cloudflare relay worker (fake DO state)", () => {
  it("answers /health with service metadata only", async () => {
    const { env } = makeRoom();
    const res = await relayWorker.fetch(
      new Request("https://relay.example.test/health"),
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "noodlecup-relay" });
  });

  it("404s unknown paths, 400s invalid room ids, 426s non-upgrade requests", async () => {
    const { env } = makeRoom();
    expect(
      (await relayWorker.fetch(new Request("https://relay.example.test/other"), env)).status,
    ).toBe(404);
    expect(
      (await relayWorker.fetch(new Request("https://relay.example.test/room/short"), env)).status,
    ).toBe(400);
    expect(
      (
        await relayWorker.fetch(
          new Request(`https://relay.example.test/room/${CONFORMANCE_ROOM}`),
          env,
        )
      ).status,
    ).toBe(426);
  });

  it("upgrades /room/<id> to a hibernating WebSocket registered in DO state", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
      constructor() {
        const server = new FakePairWebSocket();
        room.pairSockets.push(server);
        Object.assign(this, { 0: server, 1: { kind: "client-stub" } });
      }
    };
    const room = makeRoom();
    const server = await upgrade(room);
    expect(server.attachment).toMatchObject({ joined: false });
    // Room metadata persisted for hibernation rebuild.
    expect(room.state.storageMap.get("room")).toEqual({ roomId: CONFORMANCE_ROOM, epoch: null });
  });

  it("routes joins, presence, and opaque frames through the shared core", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
      constructor() {
        const server = new FakePairWebSocket();
        room.pairSockets.push(server);
        Object.assign(this, { 0: server, 1: { kind: "client-stub" } });
      }
    };
    const room = makeRoom();
    const host = await upgrade(room);
    const client = await upgrade(room);

    await sendMessage(room, host, JSON.stringify({ type: "join", room: CONFORMANCE_ROOM, role: "host", epoch: 1 }));
    expect(host.sent[0]).toMatchObject({ type: "joined", role: "host", epoch: 1, peerPresent: false });

    await sendMessage(room, client, JSON.stringify({
      type: "join", room: CONFORMANCE_ROOM, role: "client", epoch: 1, deviceId: "device-a",
    }));
    expect(client.sent[0]).toMatchObject({ type: "joined", role: "client", peerPresent: true });
    expect(host.sent.some((m) => m.type === "peer-status" && m.role === "client" && m.connected)).toBe(true);

    // Attachments now carry restored metadata (joined, role, epoch).
    expect(host.attachment).toMatchObject({ joined: true, role: "host", epoch: 1 });
    expect(client.attachment).toMatchObject({ joined: true, role: "client", deviceId: "device-a" });

    // Room epoch persisted.
    expect(room.state.storageMap.get("room")).toEqual({ roomId: CONFORMANCE_ROOM, epoch: 1 });

    // client → host, verbatim.
    await sendMessage(room, client, JSON.stringify({
      type: "relay", room: CONFORMANCE_ROOM, from: "client", to: "host", frameSeq: 4, payload: "cf-opaque-1",
    }));
    const relayed = host.sent.find((m) => m.type === "relay");
    expect(relayed).toEqual({
      type: "relay", room: CONFORMANCE_ROOM, from: "client", to: "host", frameSeq: 4, payload: "cf-opaque-1",
    });

    // host → client.
    await sendMessage(room, host, JSON.stringify({
      type: "relay", room: CONFORMANCE_ROOM, from: "host", to: "client", frameSeq: 5, payload: "cf-opaque-2",
    }));
    expect(client.sent.find((m) => m.type === "relay")).toMatchObject({ payload: "cf-opaque-2" });
  });

  it("rejects joins whose room does not match the DO's room", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
      constructor() {
        const server = new FakePairWebSocket();
        room.pairSockets.push(server);
        Object.assign(this, { 0: server, 1: { kind: "client-stub" } });
      }
    };
    const room = makeRoom();
    const host = await upgrade(room, `/room/${CONFORMANCE_ROOM}`);
    await sendMessage(room, host, JSON.stringify({
      type: "join", room: "other-room-000000000000000000000", role: "host", epoch: 1,
    }));
    expect(host.lastError()).toMatchObject({ code: "invalid_message" });
    expect(host.closed).toEqual([
      { code: RELAY_CLOSE_CODES.INVALID_MESSAGE, reason: "invalid_message" },
    ]);
  });

  it("rebuilds room membership and epoch from persisted metadata after a wake", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
      constructor() {
        const server = new FakePairWebSocket();
        room.pairSockets.push(server);
        Object.assign(this, { 0: server, 1: { kind: "client-stub" } });
      }
    };
    const room = makeRoom();
    const host = await upgrade(room);
    const client = await upgrade(room);
    await sendMessage(room, host, JSON.stringify({ type: "join", room: CONFORMANCE_ROOM, role: "host", epoch: 6 }));
    await sendMessage(room, client, JSON.stringify({
      type: "join", room: CONFORMANCE_ROOM, role: "client", epoch: 6, deviceId: "device-a",
    }));

    // Simulate isolate eviction: a brand-new DO over the SAME state.
    const woken = new RelayRoomDurableObject(room.state, {}, (e) => room.loggerEvents.push(e));
    const wokenEnv: RelayWorkerEnv = {
      RELAY_ROOM: {
        idFromName: (name: string) => ({ name }),
        get: () => ({ fetch: (request: Request) => woken.fetch(request) }),
      },
    };
    expect(
      (await relayWorker.fetch(new Request("https://relay.example.test/health"), wokenEnv)).status,
    ).toBe(200);

    // The woken DO routes the client's frame to the still-hibernating host.
    await woken.webSocketMessage(client, JSON.stringify({
      type: "relay", room: CONFORMANCE_ROOM, from: "client", to: "host", frameSeq: 9, payload: "post-wake-1",
    }));
    const hostSaw = (host as FakePairWebSocket).sent.find((m) => m.type === "relay" && m.frameSeq === 9);
    expect(hostSaw).toMatchObject({ payload: "post-wake-1" });

    // Restored epoch blocks stale clients on the woken router.
    const stale = await upgradeWith(room, woken);
    await woken.webSocketMessage(stale, JSON.stringify({
      type: "join", room: CONFORMANCE_ROOM, role: "client", epoch: 2, deviceId: "device-stale",
    }));
    expect(stale.lastError()).toMatchObject({ code: "epoch_mismatch" });
    expect(stale.closed).toEqual([
      { code: RELAY_CLOSE_CODES.EPOCH_MISMATCH, reason: "epoch_mismatch" },
    ]);

    function upgradeWith(r: FakeRoom, target: RelayRoomDurableObject): Promise<FakePairWebSocket> {
      const before = r.pairSockets.length;
      const request = new Request(`https://relay.example.test/room/${CONFORMANCE_ROOM}`, {
        headers: { upgrade: "websocket" },
      });
      return target.fetch(request).then((response) => {
        expect(response.status).toBe(101);
        return r.pairSockets[before]!;
      });
    }
  });

  it("broadcasts honest peer-status when a hibernated socket closes", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
      constructor() {
        const server = new FakePairWebSocket();
        room.pairSockets.push(server);
        Object.assign(this, { 0: server, 1: { kind: "client-stub" } });
      }
    };
    const room = makeRoom();
    const host = await upgrade(room);
    const client = await upgrade(room);
    await sendMessage(room, host, JSON.stringify({ type: "join", room: CONFORMANCE_ROOM, role: "host", epoch: 1 }));
    await sendMessage(room, client, JSON.stringify({
      type: "join", room: CONFORMANCE_ROOM, role: "client", epoch: 1, deviceId: "device-a",
    }));

    await room.dobj.webSocketClose(client, 1000, "client went away", true);
    const status = host.sent.filter((m) => m.type === "peer-status").at(-1);
    expect(status).toMatchObject({ role: "client", deviceId: "device-a", connected: false });
  });

  it("never persists or logs canary payloads (DO surfaces)", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
      constructor() {
        const server = new FakePairWebSocket();
        room.pairSockets.push(server);
        Object.assign(this, { 0: server, 1: { kind: "client-stub" } });
      }
    };
    const room = makeRoom();
    const host = await upgrade(room);
    const client = await upgrade(room);
    await sendMessage(room, host, JSON.stringify({ type: "join", room: CONFORMANCE_ROOM, role: "host", epoch: 1 }));
    await sendMessage(room, client, JSON.stringify({
      type: "join", room: CONFORMANCE_ROOM, role: "client", epoch: 1, deviceId: "device-a",
    }));

    // Canary traffic in both directions.
    await sendMessage(room, client, JSON.stringify({
      type: "relay", room: CONFORMANCE_ROOM, from: "client", to: "host", frameSeq: 1, payload: CANARIES[0],
    }));
    await sendMessage(room, host, JSON.stringify({
      type: "relay", room: CONFORMANCE_ROOM, from: "host", to: "client", frameSeq: 2, payload: CANARIES[1],
    }));
    // Error-inducing traffic carrying canaries.
    await sendMessage(room, client, "not json at all");
    await sendMessage(room, client, JSON.stringify({
      type: "relay", room: CONFORMANCE_ROOM, from: "host", to: "host", frameSeq: 3, payload: CANARIES[2],
    }));
    await sendMessage(room, client, new ArrayBuffer(8));

    // Every surface the relay generates: storage, logger, DO-generated
    // messages (joined/peer-status/error), close reasons.
    const storageText = JSON.stringify([...room.state.storageMap.entries()]);
    const loggerText = JSON.stringify(room.loggerEvents);
    const generatedSurfaces = [storageText, loggerText];
    for (const ws of [host, client]) {
      for (const msg of ws.sent) {
        if (msg.type === "relay") continue; // legit echo to its recipient
        generatedSurfaces.push(JSON.stringify(msg));
      }
      for (const c of ws.closed) generatedSurfaces.push(JSON.stringify(c));
    }
    for (const canary of CANARIES) {
      for (const surface of generatedSurfaces) {
        expect(surface.includes(canary), `DO surface leaked ${canary}: ${surface.slice(0, 200)}`).toBe(false);
      }
    }
    // Storage holds metadata only.
    expect(storageText).not.toContain("payload");
    // Sanity: canary traffic actually flowed to its recipients.
    expect((host.sent as AnyMessage[]).some((m) => m.type === "relay" && m.payload === CANARIES[0])).toBe(true);
    expect((client.sent as AnyMessage[]).some((m) => m.type === "relay" && m.payload === CANARIES[1])).toBe(true);
  });

  it("uses the upgradeResponse seam for the 101 (Node tests override it)", async () => {
    const created: Array<{ status: number; webSocket: unknown }> = [];
    upgradeResponse.create = ((webSocket: unknown) => {
      const response = { status: 101, webSocket };
      created.push(response);
      return response as unknown as Response;
    }) as typeof upgradeResponse.create;

    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
      constructor() {
        const server = new FakePairWebSocket();
        room.pairSockets.push(server);
        Object.assign(this, { 0: server, 1: { kind: "client-stub" } });
      }
    };
    const room = makeRoom();
    await upgrade(room);
    expect(created).toHaveLength(1);
    expect(created[0]!.webSocket).toMatchObject({ kind: "client-stub" });
  });

  it("registers static ping/pong auto-response pair when runtime supports it", () => {
    const pairs: Array<{ req: string; res: string }> = [];
    (globalThis as { WebSocketRequestResponsePair?: unknown }).WebSocketRequestResponsePair = class {
      constructor(public readonly req: string, public readonly res: string) {
        pairs.push({ req, res });
      }
    };
    const recorded: unknown[] = [];
    const state = new FakeDurableObjectState() as FakeDurableObjectState & {
      setWebSocketAutoResponse(pair: unknown): void;
    };
    state.setWebSocketAutoResponse = (pair: unknown) => {
      recorded.push(pair);
    };
    new RelayRoomDurableObject(state, {});
    expect(pairs).toEqual([{ req: '{"type":"ping"}', res: '{"type":"pong"}' }]);
    expect(recorded).toHaveLength(1);
  });

  it("handles static ping without ts cleanly", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = class {
      constructor() {
        const server = new FakePairWebSocket();
        room.pairSockets.push(server);
        Object.assign(this, { 0: server, 1: { kind: "client-stub" } });
      }
    };
    const room = makeRoom();
    const host = await upgrade(room);
    await sendMessage(room, host, JSON.stringify({ type: "join", room: CONFORMANCE_ROOM, role: "host", epoch: 1 }));
    await sendMessage(room, host, '{"type":"ping"}');
    const pong = host.sent.find((m) => m.type === "pong");
    expect(pong).toEqual({ type: "pong" });
  });
});
