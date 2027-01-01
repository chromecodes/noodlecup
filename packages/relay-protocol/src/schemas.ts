/**
 * Zod schemas + types for the Noodlecup E2EE relay protocol (v1).
 *
 * Two wire layers, kept strictly separate:
 *  - Outer relay contract: what the dumb room-router relay parses/forwards.
 *    Contains zero secret material — only room routing + opaque payloads.
 *  - Inner contract: handshake messages and encrypted frames that only the
 *    two endpoints ever see (the relay forwards them as opaque blobs).
 *
 * Pairing links carry secret material (`hostPub`, `pairCode`, `sas`) strictly
 * in the `#fragment` so it never reaches relay/proxy access logs.
 */

import { z } from "zod";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToUtf8,
  utf8ToBytes,
} from "./encoding.js";

// ---------------------------------------------------------------------------
// Protocol constants
// ---------------------------------------------------------------------------

export const RELAY_PROTOCOL_VERSION = 1;
export const RELAY_CRYPTO_SUITE = "p256-hkdf-sha256-aes256gcm";
export type RelayCryptoSuite = typeof RELAY_CRYPTO_SUITE;

/** Static outer keepalive JSON frames (no `ts` so Cloudflare edge auto-response matches verbatim). */
export const RELAY_KEEPALIVE_PING_FRAME = '{"type":"ping"}';
export const RELAY_KEEPALIVE_PONG_FRAME = '{"type":"pong"}';

/** Built-in zero-knowledge Cloudflare Workers relay (users may override). */
export const DEFAULT_RELAY_URL = "wss://noodlecup-relay.noodlecup-relay.workers.dev/room";

export const RELAY_ROLE_VALUES = ["host", "client"] as const;
export const RelayRoleSchema = z.enum(RELAY_ROLE_VALUES);
export type RelayRole = z.infer<typeof RelayRoleSchema>;

export const RELAY_DIRECTION_VALUES = ["host->client", "client->host"] as const;
export const RelayDirectionSchema = z.enum(RELAY_DIRECTION_VALUES);
export type RelayDirection = z.infer<typeof RelayDirectionSchema>;

export const INNER_FRAME_KIND_VALUES = [
  "rpc-req",
  "rpc-res",
  "event",
  "chunk",
  "ping",
  "pong",
  "bye",
] as const;
export const InnerFrameKindSchema = z.enum(INNER_FRAME_KIND_VALUES);
export type InnerFrameKind = z.infer<typeof InnerFrameKindSchema>;

// ---------------------------------------------------------------------------
// Primitive field schemas
// ---------------------------------------------------------------------------

/** Unpadded base64url (our codecs never emit "="; decode tolerates it). */
export const Base64UrlSchema = z
  .string()
  .min(1)
  .max(4_194_304)
  .regex(/^[A-Za-z0-9_-]+$/, "must be unpadded base64url");
export type Base64Url = z.infer<typeof Base64UrlSchema>;

export const RoomIdSchema = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "room id must be URL-safe");
export type RoomId = z.infer<typeof RoomIdSchema>;

/** 192-bit one-time pairing secret, base64url-encoded (32 chars). */
export const PairCodeSchema = z
  .string()
  .min(32)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "pair code must be base64url");
export type PairCode = z.infer<typeof PairCodeSchema>;

/** 6-digit human-compared Short Authentication String. */
export const SasCodeSchema = z.string().regex(/^\d{6}$/, "SAS must be 6 digits");
export type SasCode = z.infer<typeof SasCodeSchema>;

export const DeviceIdSchema = z.string().min(1).max(128);
export type DeviceId = z.infer<typeof DeviceIdSchema>;

export const EpochSchema = z.number().int().min(0).max(0xffffffff);
export type Epoch = z.infer<typeof EpochSchema>;

/** Per-direction monotonic transport counter; u56 fits the 96-bit IV space. */
export const SeqSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);
export type Seq = z.infer<typeof SeqSchema>;

export const StreamIdSchema = z.string().min(1).max(256);
export type StreamId = z.infer<typeof StreamIdSchema>;

// ---------------------------------------------------------------------------
// Outer relay wire contract (room router ↔ endpoints)
// ---------------------------------------------------------------------------

export const JoinMessageSchema = z.object({
  type: z.literal("join"),
  room: RoomIdSchema,
  role: RelayRoleSchema,
  epoch: EpochSchema,
  deviceId: DeviceIdSchema.optional(),
});
export type JoinMessage = z.infer<typeof JoinMessageSchema>;

export const JoinedMessageSchema = z.object({
  type: z.literal("joined"),
  room: RoomIdSchema,
  role: RelayRoleSchema,
  epoch: EpochSchema,
  peerPresent: z.boolean(),
});
export type JoinedMessage = z.infer<typeof JoinedMessageSchema>;

export const PeerStatusMessageSchema = z.object({
  type: z.literal("peer-status"),
  room: RoomIdSchema,
  role: RelayRoleSchema,
  connected: z.boolean(),
});
export type PeerStatusMessage = z.infer<typeof PeerStatusMessageSchema>;

/** `to` is the peer role or a specific device id; `payload` is opaque. */
export const RelayMessageSchema = z.object({
  type: z.literal("relay"),
  room: RoomIdSchema,
  from: RelayRoleSchema,
  to: z.union([RelayRoleSchema, z.string().min(1)]),
  frameSeq: SeqSchema,
  payload: z.string().min(1).max(4_194_304),
});
export type RelayMessage = z.infer<typeof RelayMessageSchema>;

export const PingMessageSchema = z.object({
  type: z.literal("ping"),
  ts: z.number().optional(),
});
export type PingMessage = z.infer<typeof PingMessageSchema>;

export const PongMessageSchema = z.object({
  type: z.literal("pong"),
  ts: z.number().optional(),
});
export type PongMessage = z.infer<typeof PongMessageSchema>;

export const RelayErrorMessageSchema = z.object({
  type: z.literal("error"),
  code: z.string().min(1).max(64),
  message: z.string().min(1).max(1024),
});
export type RelayErrorMessage = z.infer<typeof RelayErrorMessageSchema>;

export const RelayOuterMessageSchema = z.discriminatedUnion("type", [
  JoinMessageSchema,
  JoinedMessageSchema,
  PeerStatusMessageSchema,
  RelayMessageSchema,
  PingMessageSchema,
  PongMessageSchema,
  RelayErrorMessageSchema,
]);
export type RelayOuterMessage = z.infer<typeof RelayOuterMessageSchema>;

// ---------------------------------------------------------------------------
// Inner handshake messages (public values only — the relay may see them)
// ---------------------------------------------------------------------------

const handshakeBase = {
  v: z.literal(RELAY_PROTOCOL_VERSION),
  suite: z.literal(RELAY_CRYPTO_SUITE),
  roomId: RoomIdSchema,
  epoch: EpochSchema,
};

export const HandshakeInitSchema = z.object({
  ...handshakeBase,
  type: z.literal("handshake-init"),
  role: z.literal("client"),
  /** Sender's long-lived ECDSA P-256 identity public key (SPKI, base64url). */
  senderPub: Base64UrlSchema,
  /** Ephemeral ECDH P-256 public key (raw 65-byte point, base64url). */
  ephPub: Base64UrlSchema,
  /** Fresh random 16-byte nonce. */
  nonce: Base64UrlSchema,
  deviceId: DeviceIdSchema,
});
export type HandshakeInit = z.infer<typeof HandshakeInitSchema>;

export const HandshakeRespSchema = z.object({
  ...handshakeBase,
  type: z.literal("handshake-resp"),
  role: z.literal("host"),
  senderPub: Base64UrlSchema,
  ephPub: Base64UrlSchema,
  nonce: Base64UrlSchema,
  /** ECDSA P-256 signature over the handshake transcript. */
  sig: Base64UrlSchema,
  /** Key-confirmation MAC (mixes `pairCode` at initial pairing). */
  confirm: Base64UrlSchema,
});
export type HandshakeResp = z.infer<typeof HandshakeRespSchema>;

export const HandshakeConfirmSchema = z.object({
  ...handshakeBase,
  type: z.literal("handshake-confirm"),
  deviceId: DeviceIdSchema,
  /** ECDSA P-256 signature over the handshake transcript. */
  sig: Base64UrlSchema,
  /** Key-confirmation MAC (mixes `pairCode` at initial pairing). */
  confirm: Base64UrlSchema,
});
export type HandshakeConfirm = z.infer<typeof HandshakeConfirmSchema>;

export const HandshakeMessageSchema = z.discriminatedUnion("type", [
  HandshakeInitSchema,
  HandshakeRespSchema,
  HandshakeConfirmSchema,
]);
export type HandshakeMessage = z.infer<typeof HandshakeMessageSchema>;

// ---------------------------------------------------------------------------
// Inner encrypted frame (the only thing that crosses the relay is `ct`)
// ---------------------------------------------------------------------------

export const EncryptedFrameHeaderSchema = z.object({
  v: z.literal(RELAY_PROTOCOL_VERSION),
  direction: RelayDirectionSchema,
  epoch: EpochSchema,
  seq: SeqSchema,
  streamId: StreamIdSchema,
  kind: InnerFrameKindSchema,
  ts: z.number().int().min(0),
});
export type EncryptedFrameHeader = z.infer<typeof EncryptedFrameHeaderSchema>;

export const EncryptedFrameSchema = EncryptedFrameHeaderSchema.extend({
  /** base64url AES-256-GCM ciphertext including the 16-byte tag. */
  ct: Base64UrlSchema,
});
export type EncryptedFrame = z.infer<typeof EncryptedFrameSchema>;

// ---------------------------------------------------------------------------
// Inner application payloads (plaintext inside encrypted frames)
// ---------------------------------------------------------------------------

export const RpcRequestPayloadSchema = z.object({
  type: z.literal("rpc-req"),
  correlationId: z.string().min(1).max(128),
  method: z.string().regex(/^[A-Z]{3,10}$/, "HTTP verb expected"),
  path: z.string().min(1).max(2048).regex(/^\//, "path must start with /"),
  body: z.unknown().optional(),
});
export type RpcRequestPayload = z.infer<typeof RpcRequestPayloadSchema>;

export const RpcResponsePayloadSchema = z.object({
  type: z.literal("rpc-res"),
  correlationId: z.string().min(1).max(128),
  status: z.number().int().min(100).max(599),
  body: z.unknown().optional(),
});
export type RpcResponsePayload = z.infer<typeof RpcResponsePayloadSchema>;

export const SyncRequestPayloadSchema = z.object({
  type: z.literal("sync"),
  threadId: z.string().min(1).max(256),
  sinceSeq: z.number().int().min(0),
});
export type SyncRequestPayload = z.infer<typeof SyncRequestPayloadSchema>;

export const ResyncRequiredPayloadSchema = z.object({
  type: z.literal("resync-required"),
  threadId: z.string().min(1).max(256),
  hostOldestSeq: z.number().int().min(0),
  hostLatestSeq: z.number().int().min(0),
});
export type ResyncRequiredPayload = z.infer<typeof ResyncRequiredPayloadSchema>;

export const RevokeRequestPayloadSchema = z.object({
  type: z.literal("revoke"),
  deviceId: DeviceIdSchema,
  reason: z.string().max(512).optional(),
});
export type RevokeRequestPayload = z.infer<typeof RevokeRequestPayloadSchema>;

export const InnerPayloadSchema = z.discriminatedUnion("type", [
  RpcRequestPayloadSchema,
  RpcResponsePayloadSchema,
  SyncRequestPayloadSchema,
  ResyncRequiredPayloadSchema,
  RevokeRequestPayloadSchema,
]);
export type InnerPayload = z.infer<typeof InnerPayloadSchema>;

// ---------------------------------------------------------------------------
// Pairing link (secret material strictly in #fragment)
// ---------------------------------------------------------------------------

export const PAIRING_URL_PROTOCOL = "noodlecup-mobile:";
export const PAIRING_URL_HOST = "pair";

/** Keys that must NEVER appear in the query string — fragment only. */
export const SECRET_FRAGMENT_KEYS = ["hostPub", "pairCode", "sas"] as const;

export const PairingLinkPayloadSchema = z.object({
  relay: z.string().min(1).max(2048),
  room: RoomIdSchema,
  /** Non-secret room epoch carried in the query; legacy links default to 0. */
  epoch: EpochSchema.default(0),
  hostPub: Base64UrlSchema,
  pairCode: PairCodeSchema,
  sas: SasCodeSchema,
});
export type PairingLinkPayload = z.infer<typeof PairingLinkPayloadSchema>;

/** Error thrown for any malformed or unsafe pairing link. */
export class PairingLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PairingLinkError";
  }
}

/**
 * Validate a relay endpoint URL: `wss://` always; `ws://` only for loopback
 * hosts (127.0.0.1 / localhost / [::1]) so local dev and tests work without
 * weakening production hygiene.
 */
export function assertSecureRelayUrl(relayUrl: string): URL {
  let url: URL;
  try {
    url = new URL(relayUrl);
  } catch {
    throw new PairingLinkError(`relay URL is not a valid URL: ${JSON.stringify(relayUrl)}`);
  }
  if (url.protocol === "wss:") return url;
  if (url.protocol === "ws:") {
    const host = url.hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") {
      return url;
    }
    throw new PairingLinkError("insecure ws:// relay is only allowed for loopback hosts");
  }
  throw new PairingLinkError(`relay must use wss:// (got "${url.protocol}")`);
}

/**
 * Resolve the concrete WebSocket dial URL for a room. Cloudflare Workers route
 * `/room/<roomId>` to a per-room Durable Object, so bare `/room` (or `/room/`)
 * base URLs get `/<encodeURIComponent(roomId)>` appended. Already-scoped URLs
 * (e.g. `/room/<id>` or `/relay`) are returned unchanged (idempotent).
 */
export function resolveRelayRoomUrl(relayUrl: string, roomId: string): string {
  const url = assertSecureRelayUrl(relayUrl);
  if (/^\/room\/?$/.test(url.pathname)) {
    url.pathname = `/room/${encodeURIComponent(roomId)}`;
  }
  return url.toString();
}

/**
 * Parse a `noodlecup-mobile://pair?...#...` link. Secret material is accepted
 * only from the fragment; any pairing secret found in the query string is a
 * hard error (leak hygiene, §2.3).
 */
export function parsePairingLink(link: string): PairingLinkPayload {
  const trimmed = link.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new PairingLinkError("pairing link is not a valid URL");
  }
  if (url.protocol !== PAIRING_URL_PROTOCOL) {
    throw new PairingLinkError(`unexpected pairing link protocol "${url.protocol}"`);
  }
  if (url.host !== PAIRING_URL_HOST || (url.pathname !== "/" && url.pathname !== "")) {
    throw new PairingLinkError("pairing link must target noodlecup-mobile://pair");
  }
  for (const key of SECRET_FRAGMENT_KEYS) {
    if (url.searchParams.has(key)) {
      throw new PairingLinkError(
        `pairing secret "${key}" must live in the #fragment, never the query string`,
      );
    }
  }
  const relay = url.searchParams.get("relay");
  const room = url.searchParams.get("room");
  if (!relay) throw new PairingLinkError("pairing link is missing the relay parameter");
  if (!room) throw new PairingLinkError("pairing link is missing the room parameter");
  const epochRaw = url.searchParams.get("epoch");
  let epoch: number | undefined;
  if (epochRaw !== null) {
    if (!/^\d+$/.test(epochRaw)) {
      throw new PairingLinkError("pairing link epoch must be a non-negative integer");
    }
    epoch = Number(epochRaw);
  }
  if (!url.hash || url.hash.length < 2) {
    throw new PairingLinkError("pairing link is missing the #fragment with secret material");
  }
  const fragment = new URLSearchParams(url.hash.slice(1));
  const hostPub = fragment.get("hostPub");
  const pairCode = fragment.get("pairCode");
  const sas = fragment.get("sas");
  if (!hostPub) throw new PairingLinkError("fragment is missing hostPub");
  if (!pairCode) throw new PairingLinkError("fragment is missing pairCode");
  if (!sas) throw new PairingLinkError("fragment is missing sas");
  assertSecureRelayUrl(relay);
  const parsed = PairingLinkPayloadSchema.safeParse({
    relay,
    room,
    ...(epoch !== undefined ? { epoch } : {}),
    hostPub,
    pairCode,
    sas,
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? "unknown validation failure";
    throw new PairingLinkError(`pairing payload failed validation: ${issue}`);
  }
  return parsed.data;
}

/** Build a canonical pairing link; always places secrets in the fragment. */
export function formatPairingLink(payload: PairingLinkPayload): string {
  const validated = PairingLinkPayloadSchema.parse(payload);
  assertSecureRelayUrl(validated.relay);
  const query = new URLSearchParams({
    relay: validated.relay,
    room: validated.room,
    epoch: String(validated.epoch),
  });
  const fragment = new URLSearchParams({
    hostPub: validated.hostPub,
    pairCode: validated.pairCode,
    sas: validated.sas,
  });
  return `${PAIRING_URL_PROTOCOL}//${PAIRING_URL_HOST}?${query.toString()}#${fragment.toString()}`;
}

// ---------------------------------------------------------------------------
// Outer payload codec: EncryptedFrame ⇄ opaque base64url relay payload
// ---------------------------------------------------------------------------

/** Encode an encrypted frame as the opaque outer relay `payload` string. */
export function encodeOuterPayload(frame: EncryptedFrame): string {
  return bytesToBase64Url(utf8ToBytes(JSON.stringify(frame)));
}

/** Decode + validate an opaque outer relay `payload` string. */
export function decodeOuterPayload(payload: string): EncryptedFrame {
  let json: string;
  try {
    json = bytesToUtf8(base64UrlToBytes(payload));
  } catch (error) {
    throw new Error(`outer payload is not valid base64url: ${String(error)}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new Error(`outer payload is not valid JSON: ${String(error)}`);
  }
  return EncryptedFrameSchema.parse(value);
}
