import { createServer, IncomingMessage, Server } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import {
  FRAME_BYTES_TRANSPORT_SLACK,
  MAX_CLIENTS_PER_ROOM,
  MAX_FRAME_BYTES,
  MAX_JOIN_ATTEMPTS_PER_WINDOW,
  MAX_MESSAGES_PER_SECOND,
  ROOM_ID_PATTERN,
  relayError,
  peekRoomId,
} from "./protocol.js";
import type { DownstreamMessage } from "./protocol.js";
import { RelayRoomRouter } from "./room-router.js";
import type {
  RelayLogger,
  RelaySink,
} from "./room-router.js";

/**
 * Self-hosted Node relay: an HTTP server with a metadata-only `/health`
 * endpoint plus a `ws` WebSocket upgrade handler. Each room's lifecycle is
 * delegated to the shared `RelayRoomRouter` core. Zero room ids, payloads,
 * or secrets appear in health output or logs.
 *
 * Upgrade paths:
 * - `/room/<roomId>` — path room is authoritative (parity with the Cloudflare
 *   DO adapter): a join for a different room is rejected.
 * - any other path — the room is learned from the first message's `join`.
 */

export interface NodeRelayServerOptions {
  host?: string; // default "127.0.0.1"
  port?: number; // default 8788; pass 0 for an ephemeral test port
  maxFrameBytes?: number; // default MAX_FRAME_BYTES
  maxClients?: number; // default MAX_CLIENTS_PER_ROOM
  maxMessagesPerSecond?: number; // default MAX_MESSAGES_PER_SECOND
  maxJoinAttemptsPerWindow?: number; // default MAX_JOIN_ATTEMPTS_PER_WINDOW
  logger?: RelayLogger;
}

export interface RelayHealth {
  ok: true;
  rooms: number;
  connections: number;
}

export interface NodeRelayServer {
  /** Actual listening port (resolved when port 0 was requested). */
  readonly port: number;
  readonly host: string;
  /** GET /health body — metadata only, zero room ids or payloads. */
  getHealth(): RelayHealth;
  /** Stop listening and close every socket. Resolves when teardown completes. */
  close(): Promise<void>;
}

interface AttachedSocket {
  connId: string;
  ws: WebSocket;
  router: RelayRoomRouter | null;
  roomId: string | null;
}

export function createNodeRelayServer(
  options: NodeRelayServerOptions = {},
): Promise<NodeRelayServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 8788;
  const maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
  const maxClients = options.maxClients ?? MAX_CLIENTS_PER_ROOM;
  const maxMessagesPerSecond =
    options.maxMessagesPerSecond ?? MAX_MESSAGES_PER_SECOND;
  const maxJoinAttemptsPerWindow =
    options.maxJoinAttemptsPerWindow ?? MAX_JOIN_ATTEMPTS_PER_WINDOW;
  const logger = options.logger;

  /** roomId → router. Reaped as soon as a room's last socket closes. */
  const routers = new Map<string, RelayRoomRouter>();
  /** Every open socket, attached or not (drives /health connections count). */
  const sockets = new Set<AttachedSocket>();

  function makeRouter(roomId: string): RelayRoomRouter {
    return new RelayRoomRouter({
      roomId,
      maxFrameBytes,
      maxClients,
      maxMessagesPerSecond,
      maxJoinAttemptsPerWindow,
      logger,
      now: Date.now,
    });
  }

  function roomRouter(roomId: string): RelayRoomRouter {
    let router = routers.get(roomId);
    if (router === undefined) {
      router = makeRouter(roomId);
      routers.set(roomId, router);
    }
    return router;
  }

  function sinkFor(ws: WebSocket): RelaySink {
    return {
      send: (msg: DownstreamMessage) => {
        try {
          ws.send(JSON.stringify(msg));
        } catch {
          // Socket is closing/closed; the close handler cleans up membership.
        }
      },
      close: (code: number, reason: string) => {
        try {
          ws.close(code, reason.slice(0, 120));
        } catch {
          try {
            ws.terminate();
          } catch {
            // already gone
          }
        }
      },
    };
  }

  function sendRawError(ws: WebSocket, code: "invalid_message" | "not_joined", message: string): void {
    try {
      ws.send(JSON.stringify(relayError(code, message)));
    } catch {
      // socket gone
    }
  }

  function reapIfEmpty(roomId: string, router: RelayRoomRouter): void {
    if (!router.isEmpty()) return;
    router.destroy();
    routers.delete(roomId);
    logger?.({ event: "room_reaped", detail: roomId });
  }

  function onConnection(ws: WebSocket, req: IncomingMessage): void {
    const attached: AttachedSocket = {
      connId: randomUUID(),
      ws,
      router: null,
      roomId: null,
    };
    sockets.add(attached);
    logger?.({ event: "conn_open", connId: attached.connId });

    const pathRoom = extractPathRoom(req.url);
    if (pathRoom !== null) {
      // Path room is authoritative; register immediately so the router stays
      // alive until this socket closes, even if it sends nothing.
      const router = roomRouter(pathRoom);
      router.register(attached.connId, sinkFor(ws));
      attached.router = router;
      attached.roomId = pathRoom;
    }

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        if (attached.router !== null) {
          attached.router.handleBinaryMessage(attached.connId);
        } else {
          sendRawError(
            ws,
            "invalid_message",
            "binary frames are not accepted; send JSON text",
          );
        }
        return;
      }
      const raw = data.toString("utf8");
      if (attached.router === null) {
        const roomId = peekRoomId(raw);
        if (roomId === null) {
          const parses = isJsonParsable(raw);
          sendRawError(
            ws,
            parses ? "not_joined" : "invalid_message",
            parses
              ? "join a room before sending other messages"
              : "message is not valid JSON text",
          );
          return;
        }
        const router = roomRouter(roomId);
        router.register(attached.connId, sinkFor(ws));
        attached.router = router;
        attached.roomId = roomId;
      }
      attached.router.handleMessage(attached.connId, raw);
    });

    ws.on("close", () => {
      sockets.delete(attached);
      if (attached.router !== null && attached.roomId !== null) {
        attached.router.handleClose(attached.connId);
        reapIfEmpty(attached.roomId, attached.router);
      }
      logger?.({ event: "conn_close", connId: attached.connId });
    });

    ws.on("error", () => {
      // A close event always follows; nothing payload-derived is logged.
      logger?.({ event: "conn_error", connId: attached.connId });
    });
  }

  const server: Server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      const body = JSON.stringify({
        ok: true,
        rooms: routers.size,
        connections: sockets.size,
      } satisfies RelayHealth);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "not_found" }));
  });

  const wss = new WebSocketServer({
    noServer: true,
    // Transport-level backstop: messages above this are dropped by `ws`
    // itself (close 1009). Near-miss oversize frames reach the router and
    // get a structured `frame_too_large` error instead.
    maxPayload: maxFrameBytes + FRAME_BYTES_TRANSPORT_SLACK,
  });

  server.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      onConnection(ws, req);
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort =
        typeof address === "object" && address !== null ? address.port : port;
      resolve({
        port: actualPort,
        host,
        getHealth(): RelayHealth {
          return {
            ok: true,
            rooms: routers.size,
            connections: sockets.size,
          };
        },
        close(): Promise<void> {
          return new Promise((resolveClose) => {
            for (const router of routers.values()) router.destroy();
            routers.clear();
            for (const attached of sockets) {
              try {
                attached.ws.terminate();
              } catch {
                // already gone
              }
            }
            sockets.clear();
            wss.close();
            server.closeAllConnections();
            server.close(() => resolveClose());
          });
        },
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractPathRoom(url: string | undefined): string | null {
  if (url === undefined) return null;
  const match = /^\/room\/([^/?#]+)/.exec(url);
  if (match === null) return null;
  const candidate = decodeURIComponentSafely(match[1] ?? "");
  return ROOM_ID_PATTERN.test(candidate) ? candidate : null;
}

function decodeURIComponentSafely(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isJsonParsable(raw: string): boolean {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}
