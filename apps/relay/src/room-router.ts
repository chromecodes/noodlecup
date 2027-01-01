import {
  MAX_CLIENTS_PER_ROOM,
  MAX_FRAME_BYTES,
  MAX_JOIN_ATTEMPTS_PER_WINDOW,
  MAX_MESSAGES_PER_SECOND,
  JOIN_RATE_WINDOW_MS,
  MESSAGE_RATE_WINDOW_MS,
  RELAY_CLOSE_CODES,
  relayError,
  RoomIdSchema,
  UpstreamMessageSchema,
} from "./protocol.js";
import type {
  DownstreamMessage,
  ErrorMessage,
  JoinMessage,
  RelayFrame,
} from "./protocol.js";
import { SlidingWindowRateLimiter } from "./rate-limit.js";


/**
 * Pure, runtime-agnostic room state machine — the shared core of BOTH the
 * Node `ws` adapter (`node-server.ts`) and the Cloudflare Durable Object
 * adapter (`cloudflare-worker.ts`).
 *
 * Zero-knowledge invariants enforced here:
 * - `payload` strings are forwarded verbatim to their routed target and are
 *   NEVER logged, stored, echoed in errors, or included in snapshots.
 * - Error messages are static strings; nothing message-derived is ever
 *   reflected back except the routing envelope of a forwarded frame.
 * - `getSnapshot()` exposes metadata only.
 */

export interface RelaySink {
  /** Deliver one downstream message (the adapter serializes it). */
  send(msg: DownstreamMessage): void;
  /** Terminate the socket with a WebSocket close code + static reason. */
  close(code: number, reason: string): void;
}

export interface RelayLogEvent {
  event: string;
  connId?: string;
  role?: "host" | "client";
  /** Error code, static label, or count — never payload data. */
  detail?: string;
  count?: number;
}

export type RelayLogger = (event: RelayLogEvent) => void;

export interface RelayRoomRouterOptions {
  /** The single room this router serves. */
  roomId: string;
  /** Room epoch restored from durable storage after a runtime wake. */
  initialEpoch?: number | null;
  maxFrameBytes?: number;
  maxClients?: number;
  maxMessagesPerSecond?: number;
  maxJoinAttemptsPerWindow?: number;
  now?: () => number;
  logger?: RelayLogger;
}

/** Metadata-only state of one connection, as seen by adapters (never payload data). */
export interface RelayConnMeta {
  connId: string;
  role: "host" | "client" | null;
  deviceId?: string;
  epoch: number | null;
  joined: boolean;
}

/** Input for {@link RelayRoomRouter.restoreSession} — persisted connection metadata rebuilt after a runtime wake. */
export interface RestoredConnState {
  connId: string;
  sink: RelaySink;
  role: "host" | "client";
  deviceId?: string;
  epoch: number;
}

interface ConnState {
  connId: string;
  sink: RelaySink;
  role: "host" | "client" | null;
  deviceId?: string;
  /** Epoch this socket joined with (null until joined). */
  epoch: number | null;
  joined: boolean;
  /** Monotonic join order so duplicate deviceId sockets prefer the latest. */
  joinSeq: number;
}

export interface RelayRoomSnapshot {
  roomId: string;
  hostConnected: boolean;
  clientCount: number;
  /** Room epoch; null until the first join seeds it. */
  epoch: number | null;
  forwardedFrames: number;
  rejectedFrames: number;
}

export class RelayRoomRouter {
  readonly roomId: string;
  private readonly maxFrameBytes: number;
  private readonly maxClients: number;
  private readonly logger: RelayLogger | undefined;
  private readonly conns = new Map<string, ConnState>();
  private readonly messageLimiter: SlidingWindowRateLimiter;
  private readonly joinLimiter: SlidingWindowRateLimiter;
  private hostConnId: string | null = null;
  private epoch: number | null = null;
  private forwardedFrames = 0;
  private rejectedFrames = 0;
  private joinSeq = 0;

  constructor(options: RelayRoomRouterOptions) {
    if (!RoomIdSchema.safeParse(options.roomId).success) {
      throw new Error("RelayRoomRouter roomId fails ROOM_ID_PATTERN");
    }
    this.roomId = options.roomId;
    this.epoch = options.initialEpoch ?? null;
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
    this.maxClients = options.maxClients ?? MAX_CLIENTS_PER_ROOM;
    this.logger = options.logger;
    const now = options.now ?? Date.now;
    this.messageLimiter = new SlidingWindowRateLimiter({
      windowMs: MESSAGE_RATE_WINDOW_MS,
      maxEvents: options.maxMessagesPerSecond ?? MAX_MESSAGES_PER_SECOND,
      now,
    });
    this.joinLimiter = new SlidingWindowRateLimiter({
      windowMs: JOIN_RATE_WINDOW_MS,
      maxEvents: options.maxJoinAttemptsPerWindow ?? MAX_JOIN_ATTEMPTS_PER_WINDOW,
      now,
    });
  }

  // -------------------------------------------------------------------------
  // Adapter-facing lifecycle
  // -------------------------------------------------------------------------

  /** Attach an open (not yet joined) socket. Adapters generate unique connIds. */
  register(connId: string, sink: RelaySink): void {
    this.conns.set(connId, {
      connId,
      sink,
      role: null,
      epoch: null,
      joined: false,
      joinSeq: 0,
    });
    this.log({ event: "conn_registered", connId });
  }

  /**
   * Handle one incoming JSON text frame. Enforces, in order: byte-size cap,
   * per-socket message rate, JSON validity, room-id shape, wire schema, then
   * the room state machine. All failures produce structured static errors.
   */
  handleMessage(connId: string, raw: string): void {
    const conn = this.conns.get(connId);
    if (conn === undefined) {
      // Unknown socket (already closed) — nothing routable, nothing to leak.
      this.log({ event: "message_for_unknown_conn", connId });
      return;
    }

    if (byteLengthOf(raw) > this.maxFrameBytes) {
      this.reject(
        conn,
        relayError("frame_too_large", "frame exceeds the maximum frame size"),
      );
      return;
    }

    if (!this.messageLimiter.tryConsume(connId)) {
      this.reject(
        conn,
        relayError("rate_limited", "message rate limit exceeded; slow down"),
      );
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.reject(
        conn,
        relayError("invalid_message", "message is not valid JSON text"),
      );
      return;
    }

    if (isRoomShapedMessage(parsed)) {
      const room = (parsed as { room?: unknown }).room;
      if (typeof room !== "string" || !RoomIdSchema.safeParse(room).success) {
        this.reject(
          conn,
          relayError(
            "room_id_invalid",
            "room id must be 16-128 chars of [A-Za-z0-9_-]",
          ),
        );
        return;
      }
    }

    const validated = UpstreamMessageSchema.safeParse(parsed);
    if (!validated.success) {
      this.reject(
        conn,
        relayError(
          "invalid_message",
          "message does not match the relay wire contract",
        ),
      );
      return;
    }

    const msg = validated.data;
    switch (msg.type) {
      case "join":
        this.handleJoin(conn, msg);
        return;
      case "relay":
        this.handleRelay(conn, msg);
        return;
      case "ping": {
        const pong: DownstreamMessage = {
          type: "pong",
          ...(msg.ts !== undefined ? { ts: msg.ts } : {}),
        };
        conn.sink.send(pong);
        return;
      }
    }
  }

  /**
   * Restore a previously-joined connection after a runtime wake (Cloudflare
   * WebSocket hibernation). Only persisted METADATA is replayed — message
   * payloads are never persisted anywhere, so nothing else can be restored.
   */
  restoreSession(conn: RestoredConnState): void {
    const existing = this.conns.get(conn.connId);
    if (existing !== undefined && existing.joined) return; // already live
    this.conns.set(conn.connId, {
      connId: conn.connId,
      sink: conn.sink,
      role: conn.role,
      ...(conn.deviceId !== undefined ? { deviceId: conn.deviceId } : {}),
      epoch: conn.epoch,
      joined: true,
      joinSeq: ++this.joinSeq,
    });
    if (conn.role === "host") this.hostConnId = conn.connId;
    this.log({ event: "session_restored", connId: conn.connId, role: conn.role });
  }

  /** Metadata for one connection (joined or not), or null when unknown. */
  getConnMeta(connId: string): RelayConnMeta | null {
    const conn = this.conns.get(connId);
    if (conn === undefined) return null;
    return {
      connId,
      role: conn.role,
      ...(conn.deviceId !== undefined ? { deviceId: conn.deviceId } : {}),
      epoch: conn.epoch,
      joined: conn.joined,
    };
  }

  /**
   * Handle one incoming BINARY frame: the contract is JSON text only. Counted
   * like any other rejected message; no bytes are ever inspected or echoed.
   */
  handleBinaryMessage(connId: string): void {
    const conn = this.conns.get(connId);
    if (conn === undefined) return;
    if (!this.messageLimiter.tryConsume(connId)) {
      this.reject(
        conn,
        relayError("rate_limited", "message rate limit exceeded; slow down"),
      );
      return;
    }
    this.reject(
      conn,
      relayError("invalid_message", "binary frames are not accepted; send JSON text"),
    );
  }

  /** Socket closed: clean up membership and broadcast honest peer-status. */
  handleClose(connId: string): void {
    const conn = this.conns.get(connId);
    if (conn === undefined) return;
    this.conns.delete(connId);
    if (conn.joined && conn.role === "host") {
      this.hostConnId = null;
      this.broadcastToClients({
        type: "peer-status",
        room: this.roomId,
        role: "host",
        connected: false,
      });
    } else if (conn.joined && conn.role === "client") {
      // A stale duplicate socket closing must not mark a still-joined
      // replacement socket for the same device as offline.
      const sameDeviceStillJoined =
        conn.deviceId !== undefined &&
        this.joinedClients().some((c) => c.deviceId === conn.deviceId);
      if (!sameDeviceStillJoined) {
        const host = this.hostConnId !== null ? this.conns.get(this.hostConnId) : undefined;
        host?.sink.send({
          type: "peer-status",
          room: this.roomId,
          role: "client",
          ...(conn.deviceId !== undefined ? { deviceId: conn.deviceId } : {}),
          connected: false,
        });
      }
    }
    this.log({ event: "left", connId, role: conn.role ?? undefined });
  }

  /** Tear the room down (server shutdown): close every socket, drop state. */
  destroy(reason = "server shutting down"): void {
    for (const conn of this.conns.values()) {
      conn.sink.close(1001, reason);
    }
    this.conns.clear();
    this.hostConnId = null;
    this.log({ event: "destroyed" });
  }

  // -------------------------------------------------------------------------
  // Introspection — metadata only, zero payload material
  // -------------------------------------------------------------------------

  getSnapshot(): RelayRoomSnapshot {
    return {
      roomId: this.roomId,
      hostConnected: this.hostConnId !== null,
      clientCount: this.joinedClientCount(),
      epoch: this.epoch,
      forwardedFrames: this.forwardedFrames,
      rejectedFrames: this.rejectedFrames,
    };
  }

  /** Open sockets (joined or not) — used by adapters for /health counts. */
  connectionCount(): number {
    return this.conns.size;
  }

  /** True when no sockets remain (adapters reap empty rooms). */
  isEmpty(): boolean {
    return this.conns.size === 0;
  }

  // -------------------------------------------------------------------------
  // Join
  // -------------------------------------------------------------------------

  private handleJoin(conn: ConnState, msg: JoinMessage): void {
    if (conn.joined) {
      this.reject(
        conn,
        relayError("invalid_message", "socket has already joined a room"),
      );
      return;
    }
    if (!this.joinLimiter.tryConsume(conn.connId)) {
      this.reject(
        conn,
        relayError("rate_limited", "join attempt rate limit exceeded"),
      );
      return;
    }
    if (msg.room !== this.roomId) {
      this.reject(
        conn,
        relayError(
          "invalid_message",
          "join room does not match this connection's assigned room",
        ),
        { closeCode: RELAY_CLOSE_CODES.INVALID_MESSAGE },
      );
      return;
    }
    if (
      msg.role === "client" &&
      (msg.deviceId === "host" || msg.deviceId === "client")
    ) {
      this.reject(
        conn,
        relayError(
          "invalid_message",
          "deviceId 'host' and 'client' are reserved",
        ),
      );
      return;
    }

    if (msg.role === "host") this.joinHost(conn, msg.epoch);
    else this.joinClient(conn, msg.epoch, msg.deviceId);
  }

  private joinHost(conn: ConnState, epoch: number): void {
    if (this.hostConnId !== null) {
      this.reject(
        conn,
        relayError(
          "host_already_present",
          "a host is already connected to this room",
        ),
        { closeCode: RELAY_CLOSE_CODES.HOST_ALREADY_PRESENT },
      );
      return;
    }
    if (this.epoch !== null && epoch < this.epoch) {
      this.reject(
        conn,
        relayError(
          "epoch_mismatch",
          "host epoch is older than the room epoch; re-pair required",
        ),
        { closeCode: RELAY_CLOSE_CODES.EPOCH_MISMATCH },
      );
      return;
    }
    if (this.epoch !== null && epoch > this.epoch) {
      this.epoch = epoch;
      this.evictStaleClients(epoch);
      this.log({ event: "epoch_bumped", detail: "host_rejoined" });
    } else if (this.epoch === null) {
      this.epoch = epoch;
    }

    this.hostConnId = conn.connId;
    conn.role = "host";
    conn.epoch = epoch;
    conn.joined = true;
    conn.joinSeq = ++this.joinSeq;
    conn.sink.send({
      type: "joined",
      room: this.roomId,
      role: "host",
      epoch: this.epoch,
      peerPresent: this.joinedClientCount() > 0,
    });
    this.broadcastToClients({
      type: "peer-status",
      room: this.roomId,
      role: "host",
      connected: true,
    });
    this.log({ event: "joined", connId: conn.connId, role: "host" });
  }

  private joinClient(conn: ConnState, epoch: number, deviceId?: string): void {
    if (this.joinedClientCount() >= this.maxClients) {
      this.reject(
        conn,
        relayError("room_full", "room client capacity is full"),
        { closeCode: RELAY_CLOSE_CODES.ROOM_FULL },
      );
      return;
    }
    if (this.epoch !== null && epoch !== this.epoch) {
      this.reject(
        conn,
        relayError(
          "epoch_mismatch",
          epoch < this.epoch
            ? "client epoch is stale; device revoked or out of date"
            : "client epoch is newer than the room epoch; host must rejoin",
        ),
        { closeCode: RELAY_CLOSE_CODES.EPOCH_MISMATCH },
      );
      return;
    }
    if (this.epoch === null) {
      // First joiner seeds the room epoch; a later host join with a higher
      // epoch bumps it and evicts this socket if it was stale.
      this.epoch = epoch;
    }

    conn.role = "client";
    conn.epoch = epoch;
    conn.joined = true;
    conn.joinSeq = ++this.joinSeq;
    if (deviceId !== undefined) conn.deviceId = deviceId;

    conn.sink.send({
      type: "joined",
      room: this.roomId,
      role: "client",
      epoch: this.epoch,
      peerPresent: this.hostConnId !== null,
    });
    conn.sink.send({
      type: "peer-status",
      room: this.roomId,
      role: "host",
      connected: this.hostConnId !== null,
    });
    const host = this.hostConnId !== null ? this.conns.get(this.hostConnId) : undefined;
    host?.sink.send({
      type: "peer-status",
      room: this.roomId,
      role: "client",
      ...(deviceId !== undefined ? { deviceId } : {}),
      connected: true,
    });
    this.log({ event: "joined", connId: conn.connId, role: "client" });
  }

  /** Revocation path: host rejoined with a strictly higher epoch; drop every client that joined with an older one. */
  private evictStaleClients(newEpoch: number): void {
    for (const conn of this.conns.values()) {
      if (!conn.joined || conn.role !== "client") continue;
      if (conn.epoch !== null && conn.epoch < newEpoch) {
        conn.sink.send(
          relayError(
            "epoch_mismatch",
            "this connection's epoch is stale; re-pair required",
          ),
        );
        conn.sink.close(RELAY_CLOSE_CODES.EPOCH_MISMATCH, "epoch_mismatch");
        this.conns.delete(conn.connId);
        this.log({ event: "epoch_evicted", connId: conn.connId });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Relay (opaque forwarding)
  // -------------------------------------------------------------------------

  private handleRelay(conn: ConnState, msg: RelayFrame): void {
    if (!conn.joined) {
      this.reject(
        conn,
        relayError("not_joined", "join the room before sending relay frames"),
      );
      return;
    }
    if (msg.room !== this.roomId) {
      this.reject(
        conn,
        relayError("invalid_message", "relay room does not match the joined room"),
      );
      return;
    }
    if (msg.from !== conn.role) {
      this.reject(
        conn,
        relayError(
          "invalid_message",
          "from role does not match this connection's joined role",
        ),
      );
      return;
    }
    if (conn.role === "client" && msg.to !== "host") {
      this.reject(
        conn,
        relayError(
          "invalid_message",
          "clients may only send relay frames to the host",
        ),
      );
      return;
    }
    if (conn.role === "host" && msg.to === "host") {
      this.reject(
        conn,
        relayError("invalid_message", "host cannot relay frames to itself"),
      );
      return;
    }

    // Forward the validated envelope verbatim — payload untouched; strict
    // schema parsing already stripped any unknown fields.
    const frame: RelayFrame = msg;
    let targets = 0;
    if (conn.role === "client") {
      const host = this.hostConnId !== null ? this.conns.get(this.hostConnId) : undefined;
      if (host === undefined) {
        this.reject(
          conn,
          relayError("peer_offline", "host is not connected; frame dropped"),
        );
        return;
      }
      host.sink.send(frame);
      targets = 1;
    } else if (msg.to === "client") {
      for (const target of this.joinedClients()) {
        target.sink.send(frame);
        targets++;
      }
      if (targets === 0) {
        this.reject(
          conn,
          relayError("peer_offline", "no clients are connected; frame dropped"),
        );
        return;
      }
    } else {
      let target: ConnState | undefined;
      for (const candidate of this.joinedClients()) {
        if (candidate.deviceId !== msg.to) continue;
        if (target === undefined || candidate.joinSeq > target.joinSeq) target = candidate;
      }
      if (target === undefined) {
        this.reject(
          conn,
          relayError(
            "peer_offline",
            "no client with the requested deviceId is connected; frame dropped",
          ),
        );
        return;
      }
      target.sink.send(frame);
      targets = 1;
    }

    this.forwardedFrames += targets;
    this.log({
      event: "forwarded",
      connId: conn.connId,
      role: conn.role,
      count: targets,
    });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private reject(
    conn: ConnState,
    error: ErrorMessage,
    opts?: { closeCode?: number },
  ): void {
    this.rejectedFrames++;
    conn.sink.send(error);
    if (opts?.closeCode !== undefined) {
      conn.sink.close(opts.closeCode, error.code);
      this.conns.delete(conn.connId);
    }
    this.log({ event: "rejected", connId: conn.connId, detail: error.code });
  }

  private joinedClients(): ConnState[] {
    const clients: ConnState[] = [];
    for (const conn of this.conns.values()) {
      if (conn.joined && conn.role === "client") clients.push(conn);
    }
    return clients;
  }

  private joinedClientCount(): number {
    let count = 0;
    for (const conn of this.conns.values()) {
      if (conn.joined && conn.role === "client") count++;
    }
    return count;
  }

  private broadcastToClients(msg: DownstreamMessage): void {
    for (const target of this.joinedClients()) {
      target.sink.send(msg);
    }
  }

  private log(event: RelayLogEvent): void {
    this.logger?.(event);
  }
}

// ---------------------------------------------------------------------------
// Module-level helpers (no router state)
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();

function byteLengthOf(raw: string): number {
  return textEncoder.encode(raw).length;
}

function isRoomShapedMessage(parsed: unknown): boolean {
  if (typeof parsed !== "object" || parsed === null) return false;
  const type = (parsed as { type?: unknown }).type;
  return type === "join" || type === "relay";
}
