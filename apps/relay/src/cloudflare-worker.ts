import {
  RELAY_CLOSE_CODES,
  RELAY_KEEPALIVE_PING_FRAME,
  RELAY_KEEPALIVE_PONG_FRAME,
  RoomIdSchema,
} from "./protocol.js";
import { RelayRoomRouter } from "./room-router.js";
import type {
  RelayConnMeta,
  RelayLogger,
  RelaySink,
} from "./room-router.js";

/**
 * Cloudflare Workers + SQLite Durable Object adapter for the shared
 * {@link RelayRoomRouter} core, using the WebSocket Hibernation API.
 *
 * Zero-knowledge: only room membership METADATA (connId, role, deviceId,
 * epoch, joined) is persisted in DO storage / socket attachments so a
 * hibernated room can be rebuilt on wake. Message payloads are never
 * persisted, logged, or echoed anywhere.
 *
 * Typing note: minimal local interfaces stand in for
 * `@cloudflare/workers-types` so this package typechecks with plain `tsc`
 * (see README). The real CF runtime objects satisfy them structurally.
 */

// ---------------------------------------------------------------------------
// Minimal Durable Object runtime interfaces (structural, no workers-types)
// ---------------------------------------------------------------------------

export interface RelayDurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
}

export interface RelayDurableObjectWebSocket {
  send(message: string): void;
  close(code: number, reason: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export interface RelayDurableObjectState {
  storage: RelayDurableObjectStorage;
  getWebSockets(): RelayDurableObjectWebSocket[];
  acceptWebSocket(ws: RelayDurableObjectWebSocket): void;
  setWebSocketAutoResponse?(maybeReqResp?: unknown): void;
}

export interface RelayDurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

export interface RelayWorkerEnv {
  RELAY_ROOM: RelayDurableObjectNamespace;
}

interface WebSocketPairLike {
  0: RelayDurableObjectWebSocket;
  1: unknown;
}

// ---------------------------------------------------------------------------
// Persisted shapes (metadata only — never message content)
// ---------------------------------------------------------------------------

interface StoredRoomMeta {
  roomId: string;
  epoch: number | null;
}

export interface RelayRoomAttachment {
  connId: string;
  roomId: string;
  role: "host" | "client" | null;
  deviceId?: string;
  epoch: number | null;
  joined: boolean;
}

const ROOM_STORAGE_KEY = "room";

// ---------------------------------------------------------------------------
// Durable Object: one room per DO instance (idFromName(roomId))
// ---------------------------------------------------------------------------

export class RelayRoomDurableObject {
  private router: RelayRoomRouter | null = null;
  private ensurePromise: Promise<RelayRoomRouter | null> | null = null;
  private persistedEpoch: number | null | undefined = undefined;

  constructor(
    private readonly state: RelayDurableObjectState,
    private readonly env: unknown,
    private readonly logger?: RelayLogger,
  ) {
    // Register static edge ping/pong auto-response so idle keepalives are
    // answered by Cloudflare without waking this Durable Object.
    const reqRespPairCtor = (globalThis as {
      WebSocketRequestResponsePair?: new (request: string, response: string) => unknown;
    }).WebSocketRequestResponsePair;
    if (
      typeof this.state.setWebSocketAutoResponse === "function" &&
      typeof reqRespPairCtor === "function"
    ) {
      this.state.setWebSocketAutoResponse(
        new reqRespPairCtor(RELAY_KEEPALIVE_PING_FRAME, RELAY_KEEPALIVE_PONG_FRAME),
      );
    }
  }

  /** Handle the `/room/<roomId>` WebSocket upgrade for this room's DO. */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const match = /^\/room\/([^/?#]+)\/?$/.exec(url.pathname);
    const roomId = match === null ? null : decodeUriSafe(match[1] ?? "");
    if (roomId === null || !RoomIdSchema.safeParse(roomId).success) {
      return jsonResponse({ ok: false, error: "room_id_invalid" }, 400);
    }
    if ((request.headers.get("Upgrade") ?? "").toLowerCase() !== "websocket") {
      return jsonResponse({ ok: false, error: "expected_websocket_upgrade" }, 426);
    }
    const pairFactory = (globalThis as {
      WebSocketPair?: new () => WebSocketPairLike;
    }).WebSocketPair;
    if (pairFactory === undefined) {
      return jsonResponse({ ok: false, error: "websocket_pair_unavailable" }, 500);
    }

    const router = await this.ensureRouter(roomId);
    if (router === null) {
      return jsonResponse({ ok: false, error: "room_state_unavailable" }, 500);
    }

    const pair = new pairFactory();
    const server = pair[0]!;
    const connId = crypto.randomUUID();
    router.register(connId, this.sinkFor(server));
    this.state.acceptWebSocket(server);
    server.serializeAttachment({
      connId,
      roomId,
      role: null,
      epoch: null,
      joined: false,
    } satisfies RelayRoomAttachment);

    return upgradeResponse.create(pair[1]);
  }

  /** Hibernation wake path: rebuild the router from persisted metadata. */
  async webSocketMessage(
    ws: RelayDurableObjectWebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const router = await this.ensureRouter();
    const attachment = readAttachment(ws);
    if (
      router === null ||
      attachment === null ||
      typeof attachment.connId !== "string"
    ) {
      closeQuietly(ws, RELAY_CLOSE_CODES.INVALID_MESSAGE, "unknown connection state");
      return;
    }
    if (typeof message === "string") {
      router.handleMessage(attachment.connId, message);
    } else {
      router.handleBinaryMessage(attachment.connId);
    }
    const meta = router.getConnMeta(attachment.connId);
    if (meta === null) {
      // Router removed the connection (rejected, evicted, or closed).
      closeQuietly(ws, RELAY_CLOSE_CODES.INVALID_MESSAGE, "connection removed");
      return;
    }
    ws.serializeAttachment(attachmentFromMeta(router.roomId, meta));
    await this.syncRoomMeta(router);
  }

  async webSocketClose(
    ws: RelayDurableObjectWebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    const router = await this.ensureRouter();
    const attachment = readAttachment(ws);
    if (router === null || attachment === null || typeof attachment.connId !== "string") {
      return;
    }
    router.handleClose(attachment.connId);
    if (router.isEmpty()) {
      // Drop in-memory state; the room epoch stays in storage so a later
      // host reconnect cannot regress a revocation bump.
      this.router = null;
      this.persistedEpoch = undefined;
      this.log({ event: "room_idle", detail: "no sockets remain" });
    }
  }

  webSocketError(_ws: RelayDurableObjectWebSocket): void {
    // Error objects may contain arbitrary text — never logged.
    this.log({ event: "socket_error" });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async ensureRouter(roomIdHint?: string): Promise<RelayRoomRouter | null> {
    if (this.router !== null) return this.router;
    if (this.ensurePromise !== null) return this.ensurePromise;
    this.ensurePromise = this.buildRouter(roomIdHint)
      .then((router) => {
        this.router = router;
        this.ensurePromise = null;
        return router;
      })
      .catch((error: unknown) => {
        this.ensurePromise = null;
        throw error;
      });
    return this.ensurePromise;
  }

  private async buildRouter(roomIdHint?: string): Promise<RelayRoomRouter | null> {
    const stored = await this.state.storage.get<StoredRoomMeta>(ROOM_STORAGE_KEY);
    const sockets = this.collectAttachments();
    const roomId =
      typeof stored?.roomId === "string"
        ? stored.roomId
        : roomIdHint ?? sockets.roomId ?? null;
    if (roomId === null) return null;
    if (stored === undefined) {
      await this.state.storage.put(ROOM_STORAGE_KEY, {
        roomId,
        epoch: null,
      } satisfies StoredRoomMeta);
    }
    this.persistedEpoch = typeof stored?.epoch === "number" ? stored.epoch : null;

    const router = new RelayRoomRouter({
      roomId,
      initialEpoch: this.persistedEpoch,
      logger: this.logger,
      now: () => Date.now(),
    });

    for (const { ws, attachment } of sockets.sockets) {
      if (
        attachment !== null &&
        attachment.joined === true &&
        (attachment.role === "host" || attachment.role === "client") &&
        typeof attachment.connId === "string"
      ) {
        router.restoreSession({
          connId: attachment.connId,
          sink: this.sinkFor(ws),
          role: attachment.role,
          ...(typeof attachment.deviceId === "string"
            ? { deviceId: attachment.deviceId }
            : {}),
          epoch: typeof attachment.epoch === "number" ? attachment.epoch : 0,
        });
      } else if (attachment !== null && typeof attachment.connId === "string") {
        router.register(attachment.connId, this.sinkFor(ws));
      }
    }
    return router;
  }

  private collectAttachments(): {
    roomId: string | null;
    sockets: Array<{
      ws: RelayDurableObjectWebSocket;
      attachment: Partial<RelayRoomAttachment> | null;
    }>;
  } {
    let roomId: string | null = null;
    const sockets: Array<{
      ws: RelayDurableObjectWebSocket;
      attachment: Partial<RelayRoomAttachment> | null;
    }> = [];
    for (const ws of this.state.getWebSockets()) {
      const attachment = readAttachment(ws);
      if (attachment !== null && typeof attachment.roomId === "string" && roomId === null) {
        roomId = attachment.roomId;
      }
      sockets.push({ ws, attachment });
    }
    return { roomId, sockets };
  }

  private async syncRoomMeta(router: RelayRoomRouter): Promise<void> {
    const epoch = router.getSnapshot().epoch;
    if (this.persistedEpoch === epoch) return;
    await this.state.storage.put(ROOM_STORAGE_KEY, {
      roomId: router.roomId,
      epoch,
    } satisfies StoredRoomMeta);
    this.persistedEpoch = epoch;
  }

  private sinkFor(ws: RelayDurableObjectWebSocket): RelaySink {
    return {
      send: (msg) => {
        try {
          ws.send(JSON.stringify(msg));
        } catch {
          // Hibernated/closed socket; CF buffers sends on hibernating sockets.
        }
      },
      close: (code, reason) => closeQuietly(ws, code, reason),
    };
  }

  private log(event: Parameters<RelayLogger>[0]): void {
    this.logger?.(event);
  }
}

// Wrangler requires the exported class name to match the migration's
// class_name ("RelayRoom"); the descriptive name is kept in code.
export { RelayRoomDurableObject as RelayRoom };

// ---------------------------------------------------------------------------
// Worker entry: routes /health and /room/<roomId> upgrades
// ---------------------------------------------------------------------------

/**
 * WebSocket upgrade response seam. The Cloudflare Workers runtime accepts
 * `new Response(null, { status: 101, webSocket })`; the fetch-spec Response
 * constructor used by Node (tests) rejects status 101, so tests override
 * `create` with a plain-object response. Restore the original in afterEach.
 */
export const upgradeResponse = {
  create(webSocket: unknown): Response {
    return new Response(null, {
      status: 101,
      webSocket,
    } as ResponseInit & { webSocket: unknown });
  },
};

export const relayWorker = {
  async fetch(request: Request, env: RelayWorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return jsonResponse({ ok: true, service: "noodlecup-relay" });
    }
    const match = /^\/room\/([^/?#]+)\/?$/.exec(url.pathname);
    if (match === null) {
      return jsonResponse({ ok: false, error: "not_found" }, 404);
    }
    const roomId = decodeUriSafe(match[1] ?? "");
    if (!RoomIdSchema.safeParse(roomId).success) {
      return jsonResponse({ ok: false, error: "room_id_invalid" }, 400);
    }
    if ((request.headers.get("Upgrade") ?? "").toLowerCase() !== "websocket") {
      return jsonResponse({ ok: false, error: "expected_websocket_upgrade" }, 426);
    }
    const stub = env.RELAY_ROOM.get(env.RELAY_ROOM.idFromName(roomId));
    return stub.fetch(request);
  },
};

export default relayWorker;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readAttachment(
  ws: RelayDurableObjectWebSocket,
): Partial<RelayRoomAttachment> | null {
  try {
    const value: unknown = ws.deserializeAttachment();
    if (typeof value !== "object" || value === null) return null;
    return value as Partial<RelayRoomAttachment>;
  } catch {
    return null;
  }
}

function attachmentFromMeta(
  roomId: string,
  meta: RelayConnMeta,
): RelayRoomAttachment {
  return {
    connId: meta.connId,
    roomId,
    role: meta.role,
    ...(meta.deviceId !== undefined ? { deviceId: meta.deviceId } : {}),
    epoch: meta.epoch,
    joined: meta.joined,
  };
}

function closeQuietly(
  ws: RelayDurableObjectWebSocket,
  code: number,
  reason: string,
): void {
  try {
    ws.close(code, reason.slice(0, 120));
  } catch {
    // already closed
  }
}

function decodeUriSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
