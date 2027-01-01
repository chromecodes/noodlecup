import { describe, expect, it } from "vitest";
import {
  DEFAULT_RELAY_URL,
  RELAY_CRYPTO_SUITE,
  RELAY_PROTOCOL_VERSION,
  EncryptedFrameSchema,
  InnerPayloadSchema,
  RelayOuterMessageSchema,
  assertSecureRelayUrl,
  decodeOuterPayload,
  encodeOuterPayload,
  formatPairingLink,
  parsePairingLink,
  resolveRelayRoomUrl,
  type EncryptedFrame,
} from "./schemas.js";
import { bytesToBase64Url, utf8ToBytes } from "./encoding.js";

const VALID_FRAME: EncryptedFrame = {
  v: RELAY_PROTOCOL_VERSION,
  direction: "host->client",
  epoch: 0,
  seq: 42,
  streamId: "chat-7f3",
  kind: "event",
  ts: 1700000000000,
  ct: bytesToBase64Url(utf8ToBytes("not-really-ciphertext")),
};

describe("outer relay messages", () => {
  it("parses every message kind", () => {
    const messages = [
      { type: "join", room: "roomid-roomid-123", role: "host", epoch: 0 },
      { type: "join", room: "roomid-roomid-123", role: "client", epoch: 3, deviceId: "dev-1" },
      { type: "joined", room: "roomid-roomid-123", role: "client", epoch: 0, peerPresent: true },
      { type: "peer-status", room: "roomid-roomid-123", role: "host", connected: false },
      {
        type: "relay",
        room: "roomid-roomid-123",
        from: "client",
        to: "host",
        frameSeq: 7,
        payload: "cGF5bG9hZA",
      },
      { type: "relay", room: "roomid-roomid-123", from: "host", to: "device-9", frameSeq: 8, payload: "x" },
      { type: "ping" },
      { type: "ping", ts: 123 },
      { type: "pong" },
      { type: "error", code: "room_full", message: "room already has two members" },
    ] as const;
    for (const message of messages) {
      expect(() => RelayOuterMessageSchema.parse(message)).not.toThrow();
    }
  });

  it("rejects malformed outer messages", () => {
    expect(() =>
      RelayOuterMessageSchema.parse({ type: "join", room: "short", role: "host", epoch: 0 }),
    ).toThrow();
    expect(() =>
      RelayOuterMessageSchema.parse({ type: "join", room: "roomid-roomid-123", role: "peer", epoch: 0 }),
    ).toThrow();
    expect(() =>
      RelayOuterMessageSchema.parse({
        type: "joined",
        room: "roomid-roomid-123",
        role: "host",
        epoch: -1,
        peerPresent: true,
      }),
    ).toThrow();
    expect(() =>
      RelayOuterMessageSchema.parse({
        type: "relay",
        room: "roomid-roomid-123",
        from: "host",
        to: "client",
        frameSeq: 1.5,
        payload: "x",
      }),
    ).toThrow();
    expect(() => RelayOuterMessageSchema.parse({ type: "ping", extra: true })).not.toThrow(); // unknown keys stripped
    expect(() => RelayOuterMessageSchema.parse({ type: "nonsense" })).toThrow();
    expect(() => RelayOuterMessageSchema.parse({ type: "error", code: "", message: "m" })).toThrow();
  });

  it("rejects out-of-range epochs (u32 guard)", () => {
    expect(() =>
      RelayOuterMessageSchema.parse({
        type: "join",
        room: "roomid-roomid-123",
        role: "host",
        epoch: 0x1_0000_0000,
      }),
    ).toThrow();
  });
});

describe("inner encrypted frames", () => {
  it("accepts a valid frame", () => {
    expect(() => EncryptedFrameSchema.parse(VALID_FRAME)).not.toThrow();
  });

  it("rejects bad seq / kind / direction / ct", () => {
    expect(() => EncryptedFrameSchema.parse({ ...VALID_FRAME, seq: -1 })).toThrow();
    expect(() => EncryptedFrameSchema.parse({ ...VALID_FRAME, seq: 1.5 })).toThrow();
    expect(() => EncryptedFrameSchema.parse({ ...VALID_FRAME, kind: "blob" })).toThrow();
    expect(() => EncryptedFrameSchema.parse({ ...VALID_FRAME, direction: "host->host" })).toThrow();
    expect(() => EncryptedFrameSchema.parse({ ...VALID_FRAME, ct: "" })).toThrow();
    expect(() => EncryptedFrameSchema.parse({ ...VALID_FRAME, ct: "not+base64/url" })).toThrow();
    expect(() => EncryptedFrameSchema.parse({ ...VALID_FRAME, ts: -5 })).toThrow();
  });
});

describe("inner application payloads", () => {
  it("parses rpc-req / rpc-res / sync / resync-required / revoke", () => {
    const payloads = [
      { type: "rpc-req", correlationId: "c1", method: "GET", path: "/api/threads" },
      { type: "rpc-req", correlationId: "c2", method: "POST", path: "/api/threads/t1/messages", body: { text: "hi" } },
      { type: "rpc-res", correlationId: "c1", status: 200, body: { ok: true } },
      { type: "sync", threadId: "t1", sinceSeq: 41 },
      { type: "resync-required", threadId: "t1", hostOldestSeq: 100, hostLatestSeq: 250 },
      { type: "revoke", deviceId: "dev-1", reason: "stolen phone" },
    ] as const;
    for (const payload of payloads) {
      expect(() => InnerPayloadSchema.parse(payload)).not.toThrow();
    }
  });

  it("rejects malformed inner payloads", () => {
    expect(() =>
      InnerPayloadSchema.parse({ type: "rpc-req", correlationId: "c1", method: "get", path: "/x" }),
    ).toThrow();
    expect(() =>
      InnerPayloadSchema.parse({ type: "rpc-req", correlationId: "c1", method: "GET", path: "api/x" }),
    ).toThrow();
    expect(() => InnerPayloadSchema.parse({ type: "rpc-res", correlationId: "c1", status: 99 })).toThrow();
    expect(() => InnerPayloadSchema.parse({ type: "sync", threadId: "t1", sinceSeq: -1 })).toThrow();
    expect(() => InnerPayloadSchema.parse({ type: "mystery" })).toThrow();
  });
});

describe("pairing link", () => {
  const payload = {
    relay: "wss://relay.example.workers.dev/room",
    room: "roomid-roomid-123",
    hostPub: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" + "A".repeat(24),
    pairCode: "0123456789abcdefghijklmnopqrstuvwxyz01",
    sas: "482913",
    epoch: 3,
  };

  it("formats and parses round-trip", () => {
    const link = formatPairingLink(payload);
    expect(link.startsWith("noodlecup-mobile://pair?")).toBe(true);
    const query = new URL(link).searchParams;
    expect(query.get("epoch")).toBe("3");
    const parsed = parsePairingLink(link);
    expect(parsed).toEqual(payload);
  });

  it("defaults legacy links without epoch to 0", () => {
    const legacy =
      `noodlecup-mobile://pair?relay=${encodeURIComponent(payload.relay)}&room=${payload.room}` +
      `#hostPub=${payload.hostPub}&pairCode=${payload.pairCode}&sas=${payload.sas}`;
    expect(parsePairingLink(legacy).epoch).toBe(0);
  });

  it("rejects malformed or out-of-range epoch values", () => {
    const base = `noodlecup-mobile://pair?relay=${encodeURIComponent(payload.relay)}&room=${payload.room}`;
    const fragment = `#hostPub=${payload.hostPub}&pairCode=${payload.pairCode}&sas=${payload.sas}`;
    for (const bad of ["", "abc", "-1", "1.5", "4294967296"]) {
      expect(() => parsePairingLink(`${base}&epoch=${encodeURIComponent(bad)}${fragment}`)).toThrow();
    }
    expect(() => formatPairingLink({ ...payload, epoch: -1 })).toThrow();
    expect(() => formatPairingLink({ ...payload, epoch: 1.5 })).toThrow();
  });

  it("keeps secret material out of the query string", () => {
    const link = formatPairingLink(payload);
    const [queryPart] = link.split("#");
    expect(queryPart).not.toContain("hostPub");
    expect(queryPart).not.toContain("pairCode");
    expect(queryPart).not.toContain("482913");
    expect(queryPart?.includes(encodeURIComponent(payload.pairCode))).toBe(false);
    expect(new URL(link).searchParams.get("epoch")).toBe("3");
  });

  it("rejects pairing secrets smuggled into the query string", () => {
    const base = "noodlecup-mobile://pair?relay=wss%3A%2F%2Frelay.example%2Froom&room=roomid-roomid-123";
    expect(() =>
      parsePairingLink(`${base}&pairCode=0123456789abcdefghijklmnopqrstuvwxyz01#hostPub=${payload.hostPub}&sas=482913`),
    ).toThrow(/must live in the #fragment/);
    expect(() => parsePairingLink(`${base}&sas=482913#hostPub=${payload.hostPub}&pairCode=${payload.pairCode}`)).toThrow(
      /must live in the #fragment/,
    );
  });

  it("rejects missing fragment fields", () => {
    const base = "noodlecup-mobile://pair?relay=wss%3A%2F%2Frelay.example%2Froom&room=roomid-roomid-123";
    expect(() => parsePairingLink(base)).toThrow(/missing the #fragment/);
    expect(() => parsePairingLink(`${base}#hostPub=${payload.hostPub}&pairCode=${payload.pairCode}`)).toThrow(
      /missing sas/,
    );
    expect(() => parsePairingLink(`${base}#pairCode=${payload.pairCode}&sas=482913`)).toThrow(/missing hostPub/);
  });

  it("rejects non-loopback ws:// relay URLs", () => {
    // formatPairingLink is fail-fast: an insecure relay never becomes a link.
    expect(() => formatPairingLink({ ...payload, relay: "ws://relay.example.com/room" })).toThrow(
      /only allowed for loopback/,
    );
    // parse rejects the same hand-built link.
    const insecureLink =
      "noodlecup-mobile://pair?relay=ws%3A%2F%2Frelay.example.com%2Froom&room=roomid-roomid-123" +
      `#hostPub=${payload.hostPub}&pairCode=${payload.pairCode}&sas=482913`;
    expect(() => parsePairingLink(insecureLink)).toThrow(/only allowed for loopback/);
    expect(() => assertSecureRelayUrl("ws://192.168.1.10:8080")).toThrow(/loopback/);
    expect(() => assertSecureRelayUrl("ws://localhost:8080")).not.toThrow();
    expect(() => assertSecureRelayUrl("ws://127.0.0.1:8080")).not.toThrow();
    expect(() => assertSecureRelayUrl("ws://[::1]:8080")).not.toThrow();
  });

  it("requires the wss:// scheme in production shapes", () => {
    expect(() => assertSecureRelayUrl("http://relay.example.com")).toThrow(/wss:/);
    expect(() => assertSecureRelayUrl("ftp://relay.example.com")).toThrow(/wss:/);
    expect(() => assertSecureRelayUrl("not a url")).toThrow(/not a valid URL/);
    expect(() => assertSecureRelayUrl("wss://relay.example.com/room")).not.toThrow();
  });

  it("rejects wrong protocol, wrong host and malformed values", () => {
    expect(() => parsePairingLink("https://pair?relay=wss%3A%2F%2Fr.example&room=roomid-roomid-123#sas=123456")).toThrow(
      /protocol/,
    );
    expect(() =>
      parsePairingLink(
        "noodlecup-mobile://scan?relay=wss%3A%2F%2Fr.example&room=roomid-roomid-123#hostPub=abc&pairCode=def&sas=123456",
      ),
    ).toThrow(/noodlecup-mobile:\/\/pair/);
    expect(() =>
      parsePairingLink("not a url at all"),
    ).toThrow();
    // formatPairingLink is fail-fast for malformed payloads…
    expect(() => formatPairingLink({ ...payload, sas: "12345" })).toThrow();
    expect(() => formatPairingLink({ ...payload, room: "xx" })).toThrow();
    expect(() => formatPairingLink({ ...payload, pairCode: "short" })).toThrow();
    // …and parse rejects hand-built links carrying the same values.
    const base = "noodlecup-mobile://pair?relay=wss%3A%2F%2Fr.example&room=roomid-roomid-123";
    const fragment = (sas: string) =>
      `#hostPub=${payload.hostPub}&pairCode=${payload.pairCode}&sas=${sas}`;
    expect(() => parsePairingLink(`${base}${fragment("12345")}`)).toThrow();
    expect(() =>
      parsePairingLink(`${base.replace("room=roomid-roomid-123", "room=xx")}${fragment("482913")}`),
    ).toThrow();
    expect(() =>
      parsePairingLink(`${base}${`#hostPub=${payload.hostPub}&pairCode=short&sas=482913`}`),
    ).toThrow();
  });
});

describe("outer payload codec", () => {
  it("round-trips an encrypted frame as an opaque payload string", () => {
    const payload = encodeOuterPayload(VALID_FRAME);
    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeOuterPayload(payload)).toEqual(VALID_FRAME);
  });

  it("rejects corrupt outer payloads", () => {
    expect(() => decodeOuterPayload("!!!not-base64url!!!")).toThrow();
    expect(() => decodeOuterPayload(bytesToBase64Url(utf8ToBytes("{not json")))).toThrow();
    expect(() =>
      decodeOuterPayload(bytesToBase64Url(utf8ToBytes(JSON.stringify({ type: "nonsense" })))),
    ).toThrow();
  });
});

describe("protocol constants", () => {
  it("pins the suite id, version, and secure default relay URL", () => {
    expect(RELAY_PROTOCOL_VERSION).toBe(1);
    expect(RELAY_CRYPTO_SUITE).toBe("p256-hkdf-sha256-aes256gcm");
    expect(assertSecureRelayUrl(DEFAULT_RELAY_URL).protocol).toBe("wss:");
  });
});

describe("resolveRelayRoomUrl", () => {
  it("appends roomId to bare /room URLs idempotently", () => {
    const resolved = resolveRelayRoomUrl(DEFAULT_RELAY_URL, "room_1234567890abcdef");
    expect(resolved).toBe(
      "wss://noodlecup-relay.noodlecup-relay.workers.dev/room/room_1234567890abcdef",
    );
    expect(resolveRelayRoomUrl(resolved, "room_1234567890abcdef")).toBe(resolved);
    expect(
      resolveRelayRoomUrl("wss://relay.example.com/room/?foo=1", "room_1234567890abcdef"),
    ).toBe("wss://relay.example.com/room/room_1234567890abcdef?foo=1");
  });

  it("leaves custom scoped paths untouched", () => {
    expect(resolveRelayRoomUrl("ws://127.0.0.1:4319/relay", "room_1234567890abcdef")).toBe(
      "ws://127.0.0.1:4319/relay",
    );
    expect(
      resolveRelayRoomUrl("wss://relay.example.com/room/custom_room_1234", "other_room_12345678"),
    ).toBe("wss://relay.example.com/room/custom_room_1234");
  });
});
