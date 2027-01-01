import {
  createNodeRelayServer,
} from "./node-server.js";

/**
 * Relay CLI. Configuration via environment only:
 * - RELAY_HOST (default 127.0.0.1) — bind address
 * - RELAY_PORT (default 8788)      — listen port
 *
 * Startup output contains bind metadata only: no room ids, no payloads,
 * no secrets.
 */

const host = process.env.RELAY_HOST ?? "127.0.0.1";
const portRaw = process.env.RELAY_PORT ?? "8788";
const port = Number.parseInt(portRaw, 10);

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`[relay] invalid RELAY_PORT: ${JSON.stringify(portRaw)}`);
  process.exit(1);
}

const server = await createNodeRelayServer({ host, port });

console.log(`[relay] listening on ${server.host}:${server.port}`);
console.log("[relay] health: http://" + `${server.host}:${server.port}/health`);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[relay] ${signal} received; closing sockets and stopping`);
  await server.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
