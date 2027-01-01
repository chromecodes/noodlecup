/**
 * @noodlecup/relay — zero-knowledge WebSocket relay.
 *
 * The relay forwards opaque ciphertext frames between room members and can
 * never decrypt, log, or store message content. See README.md for the wire
 * contract and deployment guides.
 *
 * Cloudflare Workers deploy via `src/cloudflare-worker.ts` directly
 * (wrangler `main`); this barrel targets Node consumers (host bridge tests,
 * self-hosted deployments).
 */

export * from "./protocol.js";
export * from "./rate-limit.js";
export {
  RelayRoomRouter,
  type RelaySink,
  type RelayLogEvent,
  type RelayLogger,
  type RelayRoomRouterOptions,
  type RelayRoomSnapshot,
  type RelayConnMeta,
  type RestoredConnState,
} from "./room-router.js";
export {
  createNodeRelayServer,
  type NodeRelayServer,
  type NodeRelayServerOptions,
  type RelayHealth,
} from "./node-server.js";
export {
  relayWorker,
  RelayRoomDurableObject,
  type RelayDurableObjectState,
  type RelayDurableObjectStorage,
  type RelayDurableObjectWebSocket,
  type RelayDurableObjectNamespace,
  type RelayWorkerEnv,
  type RelayRoomAttachment,
} from "./cloudflare-worker.js";
