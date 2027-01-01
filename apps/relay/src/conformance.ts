import { describe, expect, it, beforeEach } from "vitest";
import { RELAY_CLOSE_CODES } from "./protocol.js";
import type { DownstreamMessage, ErrorMessage } from "./protocol.js";
import { RelayRoomRouter } from "./room-router.js";
import type {
  RelayConnMeta,
  RelayLogEvent,
  RelayRoomSnapshot,
  RelaySink,
} from "./room-router.js";

/**
 * Shared conformance suite for `RelayRoomRouter` — the one behavioral
 * contract both the Node `ws` adapter and the Cloudflare Durable Object
 * adapter (and any future adapter) must satisfy. Adapters plug in a fixture
 * factory; the assertions here are adapter-agnostic.
 */

export const CONFORMANCE_ROOM = "room0000000000000000000000000000";

/** Canary strings that must NEVER appear in any relay-generated surface. */
export const CANARIES = [
  "CANARY-PLAINTEXT-NOTE-3f9d2a",
  "CANARY-SECRET-BEARER-TOKEN-xyz",
  "CANARY-THREAD-TITLE-hushhush",
] as const;

export class FakeSocket implements RelaySink {
  readonly sent: DownstreamMessage[] = [];
  readonly closed: Array<{ code: number; reason: string }> = [];

  send(msg: DownstreamMessage): void {
    this.sent.push(msg);
  }

  close(code: number, reason: string): void {
    this.closed.push({ code, reason });
  }

  lastError(): ErrorMessage | undefined {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      const msg = this.sent[i];
      if (msg?.type === "error") return msg;
    }
    return undefined;
  }
}

export interface RouterFixture {
  router: RelayRoomRouter;
  loggerEvents: RelayLogEvent[];
  clock: { now: number };
  open(connId: string): FakeSocket;
  raw(connId: string, value: unknown): void;
  rawString(connId: string, raw: string): void;
  joinHost(connId: string, epoch?: number): void;
  joinClient(connId: string, epoch?: number, deviceId?: string): void;
  relay(
    connId: string,
    from: "host" | "client",
    to: string,
    frameSeq: number,
    payload: string,
  ): void;
  close(connId: string): void;
  socket(connId: string): FakeSocket;
  meta(connId: string): RelayConnMeta | null;
  snapshot(): RelayRoomSnapshot;
  advance(ms: number): void;
}

export interface RouterFixtureOverrides {
  maxFrameBytes?: number;
  maxClients?: number;
  maxMessagesPerSecond?: number;
  maxJoinAttemptsPerWindow?: number;
}

export function createPureRouterFixture(
  overrides: RouterFixtureOverrides = {},
): RouterFixture {
  const loggerEvents: RelayLogEvent[] = [];
  const clock = { now: 1_000_000 };
  const router = new RelayRoomRouter({
    roomId: CONFORMANCE_ROOM,
    maxFrameBytes: overrides.maxFrameBytes ?? 1024,
    maxClients: overrides.maxClients,
    maxMessagesPerSecond: overrides.maxMessagesPerSecond,
    maxJoinAttemptsPerWindow: overrides.maxJoinAttemptsPerWindow,
    logger: (event) => loggerEvents.push(event),
    now: () => clock.now,
  });
  const sockets = new Map<string, FakeSocket>();

  return {
    router,
    loggerEvents,
    clock,
    open(connId: string) {
      const socket = new FakeSocket();
      sockets.set(connId, socket);
      router.register(connId, socket);
      return socket;
    },
    raw(connId: string, value: unknown) {
      router.handleMessage(connId, JSON.stringify(value));
    },
    rawString(connId: string, raw: string) {
      router.handleMessage(connId, raw);
    },
    joinHost(connId: string, epoch = 1) {
      this.raw(connId, { type: "join", room: CONFORMANCE_ROOM, role: "host", epoch });
    },
    joinClient(connId: string, epoch = 1, deviceId?: string) {
      this.raw(connId, {
        type: "join",
        room: CONFORMANCE_ROOM,
        role: "client",
        epoch,
        ...(deviceId !== undefined ? { deviceId } : {}),
      });
    },
    relay(connId, from, to, frameSeq, payload) {
      this.raw(connId, {
        type: "relay",
        room: CONFORMANCE_ROOM,
        from,
        to,
        frameSeq,
        payload,
      });
    },
    close(connId: string) {
      router.handleClose(connId);
    },
    socket(connId: string) {
      const socket = sockets.get(connId);
      if (socket === undefined) throw new Error(`unknown fixture socket ${connId}`);
      return socket;
    },
    meta(connId: string) {
      return router.getConnMeta(connId);
    },
    snapshot() {
      return router.getSnapshot();
    },
    advance(ms: number) {
      clock.now += ms;
    },
  };
}

/** Assert none of the canaries leak into any of the given surfaces. */
export function expectNoCanaryLeak(
  surfaces: Array<{ name: string; text: string }>,
  expectedEchoes: string[] = [],
): void {
  for (const { name, text } of surfaces) {
    for (const canary of CANARIES) {
      if (expectedEchoes.includes(text)) continue;
      expect(text.includes(canary), `${name} leaked canary ${canary}`).toBe(false);
    }
  }
}

/**
 * The full conformance suite. Run against the pure router here and against
 * adapter-wrapped routers in adapter test files.
 */
export function runRoomRouterConformance(
  createFixture: (overrides?: RouterFixtureOverrides) => RouterFixture,
): void {
  let f: RouterFixture;

  beforeEach(() => {
    f = createFixture();
  });

  describe("join order & presence", () => {
    it("host joining first learns no peer is present", () => {
      const host = f.open("h1");
      f.joinHost("h1", 1);
      expect(host.sent).toEqual([
        { type: "joined", room: CONFORMANCE_ROOM, role: "host", epoch: 1, peerPresent: false },
      ]);
    });

    it("client joining later gets peerPresent=true and host gets peer-status", () => {
      const host = f.open("h1");
      const client = f.open("c1");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      expect(client.sent[0]).toEqual({
        type: "joined",
        room: CONFORMANCE_ROOM,
        role: "client",
        epoch: 1,
        peerPresent: true,
      });
      expect(client.sent[1]).toEqual({
        type: "peer-status",
        room: CONFORMANCE_ROOM,
        role: "host",
        connected: true,
      });
      expect(host.sent.some((m) => m.type === "peer-status" && m.role === "client" && m.connected)).toBe(true);
    });

    it("client joining before host seeds the epoch and learns host is absent", () => {
      const client = f.open("c1");
      f.joinClient("c1", 4, "device-a");
      expect(client.sent[0]).toEqual({
        type: "joined",
        room: CONFORMANCE_ROOM,
        role: "client",
        epoch: 4,
        peerPresent: false,
      });
      expect(client.sent[1]).toEqual({
        type: "peer-status",
        room: CONFORMANCE_ROOM,
        role: "host",
        connected: false,
      });
      expect(f.snapshot().epoch).toBe(4);
    });

    it("a second host is rejected with host_already_present and closed", () => {
      f.open("h1");
      f.joinHost("h1", 1);
      const h2 = f.open("h2");
      f.joinHost("h2", 1);
      expect(h2.lastError()?.code).toBe("host_already_present");
      expect(h2.closed).toEqual([
        { code: RELAY_CLOSE_CODES.HOST_ALREADY_PRESENT, reason: "host_already_present" },
      ]);
      expect(f.snapshot().hostConnected).toBe(true);
    });

    it("joining twice on one socket is rejected without closing", () => {
      const host = f.open("h1");
      f.joinHost("h1", 1);
      f.joinHost("h1", 1);
      expect(host.lastError()?.code).toBe("invalid_message");
      expect(host.closed).toEqual([]);
    });

    it("clients may not claim the reserved deviceId 'host' or 'client'", () => {
      const c1 = f.open("c1");
      f.joinClient("c1", 1, "host");
      expect(c1.lastError()?.code).toBe("invalid_message");
      const c2 = f.open("c2");
      f.joinClient("c2", 1, "client");
      expect(c2.lastError()?.code).toBe("invalid_message");
    });
  });

  describe("opaque relay forwarding", () => {
    it("client→host frames reach only the host, verbatim", () => {
      const host = f.open("h1");
      const c1 = f.open("c1");
      const c2 = f.open("c2");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.joinClient("c2", 1, "device-b");
      host.sent.length = 0;
      c1.sent.length = 0;
      c2.sent.length = 0;

      const payload = "opaque-ciphertext-blob-1";
      f.relay("c1", "client", "host", 7, payload);

      expect(host.sent).toEqual([
        {
          type: "relay",
          room: CONFORMANCE_ROOM,
          from: "client",
          to: "host",
          frameSeq: 7,
          payload,
        },
      ]);
      expect(c1.sent).toEqual([]);
      expect(c2.sent).toEqual([]);
      expect(f.snapshot().forwardedFrames).toBe(1);
    });

    it("host→client with to:'client' broadcasts to every joined client", () => {
      f.open("h1");
      const c1 = f.open("c1");
      const c2 = f.open("c2");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.joinClient("c2", 1, "device-b");

      const frame = {
        type: "relay" as const,
        room: CONFORMANCE_ROOM,
        from: "host" as const,
        to: "client",
        frameSeq: 12,
        payload: "opaque-broadcast-2",
      };
      c1.sent.length = 0;
      c2.sent.length = 0;
      f.raw("h1", frame);

      expect(c1.sent).toEqual([frame]);
      expect(c2.sent).toEqual([frame]);
      expect(f.snapshot().forwardedFrames).toBe(2);
    });

    it("host→client with a deviceId unicasts to that client only", () => {
      f.open("h1");
      const c1 = f.open("c1");
      const c2 = f.open("c2");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.joinClient("c2", 1, "device-b");

      f.relay("h1", "host", "device-b", 3, "unicast-3");
      expect(c2.sent.some((m) => m.type === "relay" && m.payload === "unicast-3")).toBe(true);
      expect(c1.sent.some((m) => m.type === "relay")).toBe(false);
      expect(f.snapshot().forwardedFrames).toBe(1);
    });

    it("duplicate deviceId unicast routes to the latest socket and stale close suppresses offline", () => {
      const host = f.open("h1");
      const oldClient = f.open("c1");
      const newClient = f.open("c2");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.joinClient("c2", 1, "device-a");
      host.sent.length = 0;
      oldClient.sent.length = 0;
      newClient.sent.length = 0;

      const latestFrame = {
        type: "relay" as const,
        room: CONFORMANCE_ROOM,
        from: "host" as const,
        to: "device-a",
        frameSeq: 7,
        payload: "latest-device-socket",
      };
      f.raw("h1", latestFrame);
      expect(newClient.sent).toEqual([latestFrame]);
      expect(oldClient.sent.some((m) => m.type === "relay")).toBe(false);

      // The stale socket closing must not tell the host the device is offline.
      host.sent.length = 0;
      f.close("c1");
      expect(
        host.sent.some(
          (m) => m.type === "peer-status" && m.role === "client" && m.connected === false,
        ),
      ).toBe(false);

      // The replacement socket still receives unicast traffic.
      f.relay("h1", "host", "device-a", 8, "still-connected");
      expect(
        newClient.sent.some((m) => m.type === "relay" && m.payload === "still-connected"),
      ).toBe(true);

      // Final close does broadcast offline honestly.
      host.sent.length = 0;
      f.close("c2");
      expect(host.sent).toEqual([
        {
          type: "peer-status",
          room: CONFORMANCE_ROOM,
          role: "client",
          deviceId: "device-a",
          connected: false,
        },
      ]);
    });

    it("host→client to an unknown deviceId answers peer_offline to the host", () => {
      f.open("h1");
      const c1 = f.open("c1");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");

      f.relay("h1", "host", "device-unknown", 5, "lost-4");
      const host = f.socket("h1");
      expect(host.lastError()?.code).toBe("peer_offline");
      expect(c1.sent.some((m) => m.type === "relay")).toBe(false);
      expect(f.snapshot().rejectedFrames).toBe(1);
    });

    it("client→host with no host connected answers peer_offline", () => {
      const c1 = f.open("c1");
      f.joinClient("c1", 1, "device-a");
      f.relay("c1", "client", "host", 1, "dropped-5");
      expect(c1.lastError()?.code).toBe("peer_offline");
      expect(f.snapshot().forwardedFrames).toBe(0);
    });

    it("host→client broadcast with zero clients answers peer_offline", () => {
      const h1 = f.open("h1");
      f.joinHost("h1", 1);
      f.relay("h1", "host", "client", 1, "void-6");
      expect(h1.lastError()?.code).toBe("peer_offline");
    });

    it("a spoofed from role is rejected", () => {
      f.open("h1");
      const c1 = f.open("c1");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");

      f.relay("c1", "host", "host", 1, "spoof-7");
      expect(c1.lastError()?.code).toBe("invalid_message");
      expect(f.socket("h1").sent.some((m) => m.type === "relay")).toBe(false);
    });

    it("clients may only send to the host", () => {
      f.open("h1");
      const c1 = f.open("c1");
      const c2 = f.open("c2");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.joinClient("c2", 1, "device-b");

      f.relay("c1", "client", "client", 1, "client-to-client-8");
      expect(c1.lastError()?.code).toBe("invalid_message");
      expect(c2.sent.some((m) => m.type === "relay")).toBe(false);
    });

    it("the host cannot relay to itself", () => {
      const h1 = f.open("h1");
      f.joinHost("h1", 1);
      f.relay("h1", "host", "host", 1, "self-9");
      expect(h1.lastError()?.code).toBe("invalid_message");
    });

    it("relay frames before joining answer not_joined", () => {
      const c1 = f.open("c1");
      f.relay("c1", "client", "host", 1, "early-10");
      expect(c1.lastError()?.code).toBe("not_joined");
    });

    it("relay frames for a different room are rejected", () => {
      f.open("h1");
      const h = f.socket("h1");
      f.joinHost("h1", 1);
      f.raw("h1", {
        type: "relay",
        room: "other-room-000000000000000000",
        from: "host",
        to: "client",
        frameSeq: 1,
        payload: "wrong-room-11",
      });
      expect(h.lastError()?.code).toBe("invalid_message");
    });
  });

  describe("epoch enforcement", () => {
    it("a host rejoining with a strictly higher epoch evicts stale clients", () => {
      const c1 = f.open("c1");
      f.joinClient("c1", 1, "device-a");
      const h2 = f.open("h2");
      f.joinHost("h2", 3);

      expect(c1.lastError()?.code).toBe("epoch_mismatch");
      expect(c1.closed).toEqual([
        { code: RELAY_CLOSE_CODES.EPOCH_MISMATCH, reason: "epoch_mismatch" },
      ]);
      expect(h2.sent[0]).toMatchObject({ type: "joined", role: "host", epoch: 3 });
      expect(f.snapshot()).toMatchObject({ epoch: 3, clientCount: 0, hostConnected: true });
    });

    it("a host joining with an older epoch than the room is rejected", () => {
      f.open("h1");
      f.joinHost("h1", 5);
      f.close("h1");
      const h2 = f.open("h2");
      f.joinHost("h2", 3);
      expect(h2.lastError()?.code).toBe("epoch_mismatch");
      expect(h2.closed).toEqual([
        { code: RELAY_CLOSE_CODES.EPOCH_MISMATCH, reason: "epoch_mismatch" },
      ]);
      expect(f.snapshot().epoch).toBe(5);
    });

    it("clients must match the room epoch exactly", () => {
      f.open("h1");
      f.joinHost("h1", 5);
      const stale = f.open("c1");
      f.joinClient("c1", 4, "device-a");
      expect(stale.lastError()?.code).toBe("epoch_mismatch");
      expect(stale.closed.length).toBe(1);

      const future = f.open("c2");
      f.joinClient("c2", 6, "device-b");
      expect(future.lastError()?.code).toBe("epoch_mismatch");

      const current = f.open("c3");
      f.joinClient("c3", 5, "device-c");
      expect(current.sent[0]).toMatchObject({ type: "joined", epoch: 5, peerPresent: true });
      expect(f.snapshot().clientCount).toBe(1);
    });

    it("equal-epoch host rejoin after a gap keeps clients connected", () => {
      const c1 = f.open("c1");
      f.joinClient("c1", 2, "device-a");
      const h1 = f.open("h1");
      f.joinHost("h1", 2);
      expect(h1.sent[0]).toMatchObject({ type: "joined", epoch: 2, peerPresent: true });
      expect(c1.closed).toEqual([]);
      expect(f.snapshot()).toMatchObject({ epoch: 2, clientCount: 1, hostConnected: true });
    });
  });

  describe("limits", () => {
    it("rejects frames above the byte cap with frame_too_large", () => {
      const c1 = f.open("c1");
      const bigPayload = "x".repeat(2000);
      f.raw("c1", { type: "ping", ts: 1, junk: bigPayload });
      expect(c1.lastError()?.code).toBe("frame_too_large");
      // The oversize body must not be echoed back anywhere.
      expect(c1.lastError()?.message).not.toContain("xxxxx");
    });

    it("enforces the per-socket message rate", () => {
      const c1 = f.open("c1");
      for (let i = 0; i < 30; i++) {
        f.raw("c1", { type: "ping", ts: i });
      }
      expect(c1.sent.filter((m) => m.type === "pong")).toHaveLength(30);
      f.raw("c1", { type: "ping", ts: 31 });
      expect(c1.lastError()?.code).toBe("rate_limited");
      // A different socket is unaffected.
      const c2 = f.open("c2");
      f.raw("c2", { type: "ping", ts: 1 });
      expect(c2.lastError()?.code).toBeUndefined();
    });

    it("enforces the join-attempt rate", () => {
      const c1 = f.open("c1");
      // Ten rejected-but-consumed join attempts (reserved deviceId).
      for (let i = 0; i < 10; i++) {
        f.raw("c1", {
          type: "join",
          room: CONFORMANCE_ROOM,
          role: "client",
          epoch: 1,
          deviceId: "host",
        });
      }
      // A well-formed join within the same window is now rate-limited.
      f.raw("c1", {
        type: "join",
        room: CONFORMANCE_ROOM,
        role: "client",
        epoch: 1,
        deviceId: "device-11",
      });
      expect(c1.lastError()?.code).toBe("rate_limited");
    });

    it("rejects the ninth client with room_full", () => {
      const fixture = createFixture();
      fixture.open("h1");
      fixture.joinHost("h1", 1);
      for (let i = 0; i < 8; i++) {
        const c = fixture.open(`c${i}`);
        fixture.joinClient(`c${i}`, 1, `device-${i}`);
        expect(c.sent[0]).toMatchObject({ type: "joined" });
      }
      const c9 = fixture.open("c9");
      fixture.joinClient("c9", 1, "device-9");
      expect(c9.lastError()?.code).toBe("room_full");
      expect(c9.closed).toEqual([{ code: RELAY_CLOSE_CODES.ROOM_FULL, reason: "room_full" }]);
      expect(fixture.snapshot().clientCount).toBe(8);
    });
  });

  describe("malformed input", () => {
    it("rejects non-JSON messages", () => {
      const c1 = f.open("c1");
      f.rawString("c1", "not json at all");
      expect(c1.lastError()?.code).toBe("invalid_message");
    });

    it("rejects messages violating the wire schema", () => {
      const c1 = f.open("c1");
      f.raw("c1", { type: "relay", room: CONFORMANCE_ROOM, from: "client", to: "host" });
      expect(c1.lastError()?.code).toBe("invalid_message");
      f.raw("c1", { type: "join", room: CONFORMANCE_ROOM, role: "host", epoch: -1 });
      expect(c1.lastError()?.code).toBe("invalid_message");
      f.raw("c1", { type: "join", room: CONFORMANCE_ROOM, role: "host", epoch: 1, extra: true });
      expect(c1.lastError()?.code).toBe("invalid_message");
    });

    it("rejects invalid room ids distinctly", () => {
      const c1 = f.open("c1");
      f.raw("c1", { type: "join", room: "short", role: "host", epoch: 1 });
      expect(c1.lastError()?.code).toBe("room_id_invalid");
    });

    it("ignores messages for unknown connections", () => {
      expect(() => f.rawString("ghost", JSON.stringify({ type: "ping" }))).not.toThrow();
    });

    it("rejects binary frames explicitly", () => {
      const c1 = f.open("c1");
      f.router.handleBinaryMessage("c1");
      expect(c1.lastError()?.code).toBe("invalid_message");
    });
  });

  describe("ping/pong", () => {
    it("echoes ts metadata back", () => {
      const c1 = f.open("c1");
      f.raw("c1", { type: "ping", ts: 1234 });
      expect(c1.sent).toEqual([{ type: "pong", ts: 1234 }]);
      f.raw("c1", { type: "ping" });
      expect(c1.sent).toEqual([
        { type: "pong", ts: 1234 },
        { type: "pong" },
      ]);
    });
  });

  describe("disconnect cleanup", () => {
    it("broadcasts honest peer-status on client and host departure", () => {
      const host = f.open("h1");
      const c1 = f.open("c1");
      f.open("c2");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.joinClient("c2", 1, "device-b");
      host.sent.length = 0;

      f.close("c2");
      expect(host.sent).toEqual([
        {
          type: "peer-status",
          room: CONFORMANCE_ROOM,
          role: "client",
          deviceId: "device-b",
          connected: false,
        },
      ]);

      f.close("h1");
      expect(c1.sent.some((m) => m.type === "peer-status" && m.role === "host" && !m.connected)).toBe(true);
      expect(f.snapshot()).toMatchObject({ hostConnected: false, clientCount: 1 });
    });

    it("a host close followed by rejoin restores presence honestly", () => {
      const host = f.open("h1");
      const c1 = f.open("c1");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.close("h1");
      expect(c1.sent.some((m) => m.type === "peer-status" && m.role === "host" && !m.connected)).toBe(true);

      const h2 = f.open("h2");
      f.joinHost("h2", 1);
      expect(c1.sent.some((m) => m.type === "peer-status" && m.role === "host" && m.connected)).toBe(true);
      expect(host.closed).toEqual([]);
      expect(f.snapshot().hostConnected).toBe(true);
    });

    it("never double-broadcasts leave status after an error close", () => {
      const host = f.open("h1");
      const c1 = f.open("c1");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");

      // Second host rejection closes c-side socket h2; its later handleClose
      // must be a no-op.
      f.open("h2");
      f.joinHost("h2", 1);
      f.close("h2");
      const hostStatuses = host.sent.filter((m) => m.type === "peer-status");
      expect(hostStatuses).toHaveLength(1);
      expect(hostStatuses[0]).toMatchObject({ role: "client", connected: true });
      void c1;
    });
  });

  describe("destroy", () => {
    it("closes every socket and clears membership", () => {
      const h1 = f.open("h1");
      const c1 = f.open("c1");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.router.destroy("test shutdown");
      expect(h1.closed).toEqual([{ code: 1001, reason: "test shutdown" }]);
      expect(c1.closed).toEqual([{ code: 1001, reason: "test shutdown" }]);
      expect(f.router.isEmpty()).toBe(true);
      expect(f.snapshot()).toMatchObject({ hostConnected: false, clientCount: 0 });
    });
  });

  describe("snapshot metadata", () => {
    it("exposes exactly the six metadata fields and honest counts", () => {
      const snapshot = f.snapshot();
      expect(Object.keys(snapshot).sort()).toEqual(
        ["clientCount", "epoch", "forwardedFrames", "hostConnected", "rejectedFrames", "roomId"].sort(),
      );
      expect(snapshot).toEqual({
        roomId: CONFORMANCE_ROOM,
        hostConnected: false,
        clientCount: 0,
        epoch: null,
        forwardedFrames: 0,
        rejectedFrames: 0,
      });
    });

    it("counts forwarded and rejected frames honestly", () => {
      f.open("h1");
      f.open("c1");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.relay("c1", "client", "host", 1, "count-1");
      f.relay("c1", "client", "host", 2, "count-2");
      f.relay("c1", "host", "host", 3, "spoof-3");
      expect(f.snapshot()).toMatchObject({ forwardedFrames: 2, rejectedFrames: 1 });
    });
  });

  describe("zero-knowledge canary (router level)", () => {
    it("never leaks canary payloads through errors, logs, or snapshots", () => {
      const host = f.open("h1");
      const c1 = f.open("c1");
      const c2 = f.open("c2");
      f.joinHost("h1", 1);
      f.joinClient("c1", 1, "device-a");
      f.joinClient("c2", 1, "device-b");

      /** [payload, targetConnId] — legitimate echoes, excluded from the scan. */
      const expectedEchoes: string[] = [];
      const payloads = [
        CANARIES[0],
        `AEAD-HEADER${CANARIES[1]}TAIL`,
        JSON.stringify({ note: CANARIES[2], tokens: 999 }),
      ];
      payloads.forEach((payload, i) => {
        // i=0,1 broadcast to all clients; i=2 unicast to device-b.
        const target = i === 2 ? "device-b" : "client";
        f.relay("c1", "client", "host", i, payload);
        f.relay("h1", "host", target, i, payload);
        expectedEchoes.push(
          JSON.stringify({
            type: "relay",
            room: CONFORMANCE_ROOM,
            from: "client",
            to: "host",
            frameSeq: i,
            payload,
          }),
        );
        expectedEchoes.push(
          JSON.stringify({
            type: "relay",
            room: CONFORMANCE_ROOM,
            from: "host",
            to: target,
            frameSeq: i,
            payload,
          }),
        );
      });

      // Induce errors and closes that could accidentally reflect content.
      f.raw("c1", { type: "relay", room: CONFORMANCE_ROOM, from: "host", to: "host", frameSeq: 99, payload: CANARIES[0] });
      f.rawString("c1", "not json");
      f.raw("c1", { type: "relay", room: CONFORMANCE_ROOM, from: "client", to: "device-missing", frameSeq: 98, payload: CANARIES[1] });
      const bigPayload = CANARIES[2].repeat(100);
      f.rawString("c1", JSON.stringify({ type: "ping", junk: bigPayload }));

      // Collect every surface the relay generates.
      const surfaces: Array<{ name: string; text: string }> = [];
      for (const [connId, socket] of [["h1", host], ["c1", c1], ["c2", c2]] as const) {
        for (const [i, msg] of socket.sent.entries()) {
          const text = JSON.stringify(msg);
          const isLegitEcho = msg.type === "relay" && expectedEchoes.includes(text);
          if (!isLegitEcho) surfaces.push({ name: `socket:${connId}#${i}`, text });
        }
        for (const c of socket.closed) {
          surfaces.push({ name: `close:${connId}`, text: JSON.stringify(c) });
        }
      }
      for (const [i, event] of f.loggerEvents.entries()) {
        surfaces.push({ name: `logger#${i}`, text: JSON.stringify(event) });
      }
      surfaces.push({ name: "snapshot", text: JSON.stringify(f.snapshot()) });

      expectNoCanaryLeak(surfaces);
      // Sanity: the echo list itself must contain canaries (traffic flowed).
      expect(expectedEchoes.length).toBeGreaterThan(0);
      expect(expectedEchoes.some((t) => t.includes(CANARIES[0]!))).toBe(true);
    });
  });
}
