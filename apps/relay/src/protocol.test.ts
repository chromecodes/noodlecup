import { describe, expect, it } from "vitest";
import {
  DownstreamMessageSchema,
  JoinMessageSchema,
  MAX_CLIENTS_PER_ROOM,
  MAX_FRAME_BYTES,
  MAX_JOIN_ATTEMPTS_PER_WINDOW,
  MAX_MESSAGES_PER_SECOND,
  PongMessageSchema,
  PingMessageSchema,
  RELAY_CLOSE_CODES,
  RelayFrameSchema,
  RoomIdSchema,
  peekRoomId,
  relayError,
} from "./protocol.js";

const ROOM_OK = "room0000000000000000000000000000";

describe("RoomIdSchema", () => {
  it("accepts 16-128 chars of the base64url alphabet", () => {
    expect(RoomIdSchema.safeParse("a".repeat(16)).success).toBe(true);
    expect(RoomIdSchema.safeParse("A-b_9".repeat(25) + "ab").success).toBe(true); // 127
    expect(RoomIdSchema.safeParse("a".repeat(128)).success).toBe(true);
  });

  it("rejects wrong lengths and characters", () => {
    expect(RoomIdSchema.safeParse("a".repeat(15)).success).toBe(false);
    expect(RoomIdSchema.safeParse("a".repeat(129)).success).toBe(false);
    expect(RoomIdSchema.safeParse("room/with/slashes-0123456").success).toBe(false);
    expect(RoomIdSchema.safeParse("room with spaces 0123456").success).toBe(false);
    expect(RoomIdSchema.safeParse("room+plus=signs012345").success).toBe(false);
    expect(RoomIdSchema.safeParse("").success).toBe(false);
  });
});

describe("JoinMessageSchema", () => {
  it("accepts host and client joins with optional deviceId", () => {
    expect(
      JoinMessageSchema.safeParse({ type: "join", room: ROOM_OK, role: "host", epoch: 3 }).success,
    ).toBe(true);
    expect(
      JoinMessageSchema.safeParse({
        type: "join",
        room: ROOM_OK,
        role: "client",
        epoch: 0,
        deviceId: "device-abc",
      }).success,
    ).toBe(true);
  });

  it("rejects bad roles, epochs, rooms, and unknown fields", () => {
    const base = { type: "join", room: ROOM_OK, role: "host", epoch: 1 };
    expect(JoinMessageSchema.safeParse({ ...base, role: "observer" }).success).toBe(false);
    expect(JoinMessageSchema.safeParse({ ...base, epoch: -1 }).success).toBe(false);
    expect(JoinMessageSchema.safeParse({ ...base, epoch: 1.5 }).success).toBe(false);
    expect(JoinMessageSchema.safeParse({ ...base, room: "short" }).success).toBe(false);
    expect(JoinMessageSchema.safeParse({ ...base, deviceId: "has space" }).success).toBe(false);
    expect(JoinMessageSchema.safeParse({ ...base, surprise: 1 }).success).toBe(false);
    expect(JoinMessageSchema.safeParse({ ...base, type: "leave" }).success).toBe(false);
  });
});

describe("RelayFrameSchema", () => {
  it("accepts a valid frame", () => {
    expect(
      RelayFrameSchema.safeParse({
        type: "relay",
        room: ROOM_OK,
        from: "client",
        to: "host",
        frameSeq: 0,
        payload: "opaque",
      }).success,
    ).toBe(true);
  });

  it("accepts string device targets and rejects empty targets", () => {
    expect(
      RelayFrameSchema.safeParse({
        type: "relay",
        room: ROOM_OK,
        from: "host",
        to: "device-1",
        frameSeq: 1,
        payload: "",
      }).success,
    ).toBe(true);
    expect(
      RelayFrameSchema.safeParse({
        type: "relay",
        room: ROOM_OK,
        from: "host",
        to: "",
        frameSeq: 1,
        payload: "",
      }).success,
    ).toBe(false);
  });

  it("rejects bad frameSeq, payload size, and unknown fields", () => {
    const base = { type: "relay", room: ROOM_OK, from: "host", to: "client", frameSeq: 1, payload: "p" };
    expect(RelayFrameSchema.safeParse({ ...base, frameSeq: -1 }).success).toBe(false);
    expect(RelayFrameSchema.safeParse({ ...base, frameSeq: 2.5 }).success).toBe(false);
    expect(
      RelayFrameSchema.safeParse({ ...base, payload: "x".repeat(MAX_FRAME_BYTES + 1) }).success,
    ).toBe(false);
    expect(RelayFrameSchema.safeParse({ ...base, from: "relay" }).success).toBe(false);
    expect(RelayFrameSchema.safeParse({ ...base, extra: true }).success).toBe(false);
  });
});

describe("Ping/Pong schemas", () => {
  it("accepts optional ts and rejects unknown fields", () => {
    expect(PingMessageSchema.safeParse({ type: "ping" }).success).toBe(true);
    expect(PingMessageSchema.safeParse({ type: "ping", ts: 42 }).success).toBe(true);
    expect(PingMessageSchema.safeParse({ type: "ping", ts: "x" }).success).toBe(false);
    expect(PingMessageSchema.safeParse({ type: "ping", extra: 1 }).success).toBe(false);
    expect(PongMessageSchema.safeParse({ type: "pong", ts: 42 }).success).toBe(true);
  });
});

describe("DownstreamMessageSchema", () => {
  it("validates every relay→peer message kind", () => {
    const joined = { type: "joined", room: ROOM_OK, role: "host", epoch: 1, peerPresent: false };
    const status = { type: "peer-status", room: ROOM_OK, role: "client", connected: true };
    const statusWithDevice = { ...status, deviceId: "device-1" };
    const relay = { type: "relay", room: ROOM_OK, from: "client", to: "host", frameSeq: 1, payload: "p" };
    const pong = { type: "pong" };
    const error = { type: "error", code: "not_joined", message: "static" };
    for (const msg of [joined, status, statusWithDevice, relay, pong, error]) {
      expect(DownstreamMessageSchema.safeParse(msg).success, JSON.stringify(msg)).toBe(true);
    }
    expect(
      DownstreamMessageSchema.safeParse({ type: "error", code: "made_up_code", message: "m" }).success,
    ).toBe(false);
    expect(
      DownstreamMessageSchema.safeParse({ type: "peer-status", room: ROOM_OK, role: "client", connected: "yes" })
        .success,
    ).toBe(false);
  });
});

describe("relayError factory", () => {
  it("produces static structured errors", () => {
    expect(relayError("rate_limited", "slow down")).toEqual({
      type: "error",
      code: "rate_limited",
      message: "slow down",
    });
  });
});

describe("peekRoomId", () => {
  it("extracts a valid room id from an envelope", () => {
    expect(peekRoomId(JSON.stringify({ type: "join", room: ROOM_OK, role: "host", epoch: 1 }))).toBe(ROOM_OK);
    expect(peekRoomId(JSON.stringify({ hello: "world", room: ROOM_OK }))).toBe(ROOM_OK);
  });

  it("returns null for garbage without throwing", () => {
    expect(peekRoomId("not json")).toBeNull();
    expect(peekRoomId("42")).toBeNull();
    expect(peekRoomId(JSON.stringify({ room: 42 }))).toBeNull();
    expect(peekRoomId(JSON.stringify({ room: "short" }))).toBeNull();
    expect(peekRoomId(JSON.stringify({}))).toBeNull();
  });
});

describe("limits & close codes", () => {
  it("keeps documented defaults", () => {
    expect(MAX_FRAME_BYTES).toBe(262_144);
    expect(MAX_CLIENTS_PER_ROOM).toBe(8);
    expect(MAX_JOIN_ATTEMPTS_PER_WINDOW).toBeGreaterThan(0);
    expect(MAX_MESSAGES_PER_SECOND).toBeGreaterThan(0);
  });

  it("uses only the application close-code range", () => {
    for (const code of Object.values(RELAY_CLOSE_CODES)) {
      if (code >= 4000) {
        expect(code).toBeLessThanOrEqual(4999);
      }
    }
    expect(RELAY_CLOSE_CODES.EPOCH_MISMATCH).toBe(4001);
  });
});
