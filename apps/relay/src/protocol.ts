import { z } from "zod";

/**
 * Outer wire contract for the noodlecup E2EE relay (blueprint §2.5 / Phase 1).
 *
 * Zero-knowledge guarantee: the relay only ever validates the OUTER routing
 * fields below. `payload` is an opaque string (ciphertext produced by the
 * end-to-end layer) and is forwarded verbatim — never parsed, logged, stored,
 * or echoed in errors. The relay holds no keys and cannot decrypt anything.
 */

// ---------------------------------------------------------------------------
// Limits (defaults; adapters may tighten but never loosen beyond these caps)
// ---------------------------------------------------------------------------

/** Maximum size of one incoming JSON text frame, envelope + payload, in bytes. */
export const MAX_FRAME_BYTES = 262_144; // 256 KiB

/** Slack above MAX_FRAME_BYTES tolerated at the transport layer so the relay can answer with a structured `frame_too_large` error instead of a bare protocol close. Messages beyond this are dropped by the transport itself. */
export const FRAME_BYTES_TRANSPORT_SLACK = 4_096;

/** Maximum joined client sockets per room (1 host ↔ N clients). */
export const MAX_CLIENTS_PER_ROOM = 8;

/** Join attempts allowed per socket within `JOIN_RATE_WINDOW_MS`. */
export const MAX_JOIN_ATTEMPTS_PER_WINDOW = 10;
export const JOIN_RATE_WINDOW_MS = 10_000;

/** Message types allowed per socket within `MESSAGE_RATE_WINDOW_MS`. */
export const MAX_MESSAGES_PER_SECOND = 30;
export const MESSAGE_RATE_WINDOW_MS = 1_000;

/**
 * Static outer keepalive JSON frames (no `ts` so Cloudflare edge
 * WebSocketRequestResponsePair matches verbatim without waking the DO).
 * Cross-ref: `RELAY_KEEPALIVE_PING_FRAME` / `RELAY_KEEPALIVE_PONG_FRAME` in
 * `packages/relay-protocol/src/schemas.ts`.
 */
export const RELAY_KEEPALIVE_PING_FRAME = '{"type":"ping"}';
export const RELAY_KEEPALIVE_PONG_FRAME = '{"type":"pong"}';

// ---------------------------------------------------------------------------
// Field-level validation
// ---------------------------------------------------------------------------

/** Room ids are random, opaque, URL-safe tokens: 16–128 chars of base64url alphabet. */
export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

/** Device / connection ids exchanged on the wire: printable ASCII, no whitespace. */
export const DEVICE_ID_PATTERN = /^[\x21-\x7E]{1,128}$/;

export const RoomIdSchema = z
  .string()
  .regex(ROOM_ID_PATTERN, "room id must be 16-128 chars of [A-Za-z0-9_-]");

export const DeviceIdSchema = z
  .string()
  .regex(DEVICE_ID_PATTERN, "deviceId must be 1-128 printable ASCII chars");

export const RoleSchema = z.enum(["host", "client"]);
export type RelayRole = z.infer<typeof RoleSchema>;

export const RelayErrorCodeSchema = z.enum([
  "invalid_message",
  "room_id_invalid",
  "not_joined",
  "frame_too_large",
  "rate_limited",
  "peer_offline",
  "epoch_mismatch",
  "host_already_present",
  "room_full",
]);
export type RelayErrorCode = z.infer<typeof RelayErrorCodeSchema>;

// ---------------------------------------------------------------------------
// Upstream messages (client/host → relay)
// ---------------------------------------------------------------------------

export const JoinMessageSchema = z.strictObject({
  type: z.literal("join"),
  room: RoomIdSchema,
  role: RoleSchema,
  epoch: z.number().int().nonnegative(),
  deviceId: DeviceIdSchema.optional(),
});
export type JoinMessage = z.infer<typeof JoinMessageSchema>;

/** `to` is "host", "client", or a specific target deviceId. */
export const RelayTargetSchema = z.union([
  z.literal("host"),
  z.literal("client"),
  DeviceIdSchema,
]);
export type RelayTarget = z.infer<typeof RelayTargetSchema>;

export const RelayFrameSchema = z.strictObject({
  type: z.literal("relay"),
  room: RoomIdSchema,
  from: RoleSchema,
  to: RelayTargetSchema,
  frameSeq: z.number().int().nonnegative(),
  /** Opaque ciphertext. Forwarded verbatim; never inspected. */
  payload: z.string().max(MAX_FRAME_BYTES),
});
export type RelayFrame = z.infer<typeof RelayFrameSchema>;

export const PingMessageSchema = z.strictObject({
  type: z.literal("ping"),
  ts: z.number().optional(),
});
export type PingMessage = z.infer<typeof PingMessageSchema>;

export const UpstreamMessageSchema = z.discriminatedUnion("type", [
  JoinMessageSchema,
  RelayFrameSchema,
  PingMessageSchema,
]);
export type UpstreamMessage = z.infer<typeof UpstreamMessageSchema>;

// ---------------------------------------------------------------------------
// Downstream messages (relay → client/host)
// ---------------------------------------------------------------------------

export const JoinedMessageSchema = z.strictObject({
  type: z.literal("joined"),
  room: RoomIdSchema,
  role: RoleSchema,
  epoch: z.number().int().nonnegative(),
  peerPresent: z.boolean(),
});
export type JoinedMessage = z.infer<typeof JoinedMessageSchema>;

export const PeerStatusMessageSchema = z.strictObject({
  type: z.literal("peer-status"),
  room: RoomIdSchema,
  role: RoleSchema,
  deviceId: DeviceIdSchema.optional(),
  connected: z.boolean(),
});
export type PeerStatusMessage = z.infer<typeof PeerStatusMessageSchema>;

export const PongMessageSchema = z.strictObject({
  type: z.literal("pong"),
  ts: z.number().optional(),
});
export type PongMessage = z.infer<typeof PongMessageSchema>;

export const ErrorMessageSchema = z.strictObject({
  type: z.literal("error"),
  code: RelayErrorCodeSchema,
  /**
   * Static, human-readable description. NEVER contains message payloads,
   * canary-prone content, or anything echoing back what a peer sent.
   */
  message: z.string().max(512),
});
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;

export const DownstreamMessageSchema = z.discriminatedUnion("type", [
  JoinedMessageSchema,
  PeerStatusMessageSchema,
  RelayFrameSchema,
  PongMessageSchema,
  ErrorMessageSchema,
]);
export type DownstreamMessage = z.infer<typeof DownstreamMessageSchema>;

// ---------------------------------------------------------------------------
// WebSocket close codes (4000–4999 application range)
// ---------------------------------------------------------------------------

export const RELAY_CLOSE_CODES = {
  /** Generic protocol violation. */
  INVALID_MESSAGE: 4000,
  /** Socket's epoch is stale — revoked or outdated device. */
  EPOCH_MISMATCH: 4001,
  /** Another host already owns the room. */
  HOST_ALREADY_PRESENT: 4002,
  /** Client capacity reached. */
  ROOM_FULL: 4003,
  /** Room id fails validation. */
  ROOM_ID_INVALID: 4004,
  /** Rate limit exceeded. */
  RATE_LIMITED: 4005,
  /** Internal relay fault. */
  INTERNAL: 4006,
} as const;

// ---------------------------------------------------------------------------
// Helpers shared by adapters
// ---------------------------------------------------------------------------

/**
 * Cheap, side-effect-free room-id extraction used by adapters that must route
 * a socket BEFORE its first message is fully validated (the Node adapter
 * learns the room from the first `join`; the Cloudflare DO knows it from the
 * URL). Returns null for anything that is not a valid room id — no error
 * details leak, nothing is parsed beyond one JSON.parse of the envelope.
 */
export function peekRoomId(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const room = (parsed as { room?: unknown }).room;
    if (typeof room !== "string" || !ROOM_ID_PATTERN.test(room)) return null;
    return room;
  } catch {
    return null;
  }
}

/** Static error factory — messages are constant strings, never data-derived. */
export function relayError(code: RelayErrorCode, message: string): ErrorMessage {
  return { type: "error", code, message };
}
