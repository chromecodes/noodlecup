import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createRepositories, openDb, type Repositories } from "@noodlecup/db";
import { parsePairingLink } from "@noodlecup/relay-protocol";
import type { SecretStore } from "../secrets/store.js";
import { MobileAuthService, sha256Hex } from "./mobile-auth.js";
import { RelayBridge, type RelayTransport } from "./relay-bridge.js";
import { registerRelayRoutes } from "./relay-routes.js";

function memorySecretStore(): SecretStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    backend: () => "encrypted-file",
    get: async (ref) => values.get(ref) ?? null,
    set: async (ref, value) => {
      values.set(ref, value);
    },
    delete: async (ref) => {
      values.delete(ref);
    },
  };
}

function stubTransport(): RelayTransport {
  return {
    onOpen: null,
    onMessage: null,
    onClose: null,
    onError: null,
    send: () => undefined,
    close: () => undefined,
  };
}

interface Harness {
  app: FastifyInstance;
  bridge: RelayBridge;
  repos: Repositories;
  secretStore: ReturnType<typeof memorySecretStore>;
  deviceToken: string;
}

async function makeHarness(): Promise<Harness> {
  const db = openDb(":memory:");
  const repos = createRepositories(db);
  const mobileAuth = new MobileAuthService({ repos, mobileAuthEnabled: true });
  const secretStore = memorySecretStore();
  const bridge = new RelayBridge({
    db,
    secretStore,
    app: {
      inject: async () => ({ statusCode: 200, payload: "{}" }),
    },
    threadEvents: repos.threadEvents,
    createTransport: () => stubTransport(),
  });
  const app = Fastify();
  registerRelayRoutes(app, { bridge, mobileAuth, repos });
  await app.ready();

  const deviceToken = "relay-route-test-token";
  repos.pairedDevices.create({
    actorId: "local-user",
    name: "Route Test Device",
    tokenHash: sha256Hex(deviceToken),
  });
  return { app, bridge, repos, secretStore, deviceToken };
}

describe("relay desktop-loopback routes", () => {
  let harness: Harness | null = null;

  afterEach(async () => {
    harness?.bridge.stop();
    await harness?.app.close().catch(() => undefined);
    harness = null;
  });

  it("enforces desktop loopback (remote + device-token callers get 403)", async () => {
    harness = await makeHarness();
    const { app, deviceToken } = harness;

    const loopback = await app.inject({ method: "GET", url: "/api/relay/status" });
    expect(loopback.statusCode).toBe(200);
    const status = loopback.json() as Record<string, unknown>;
    expect(status.enabled).toBe(false);
    expect(status.state).toBe("disabled");
    expect(typeof status.relayUrl).toBe("string");
    expect(status.relayUrl).toBe(status.defaultRelayUrl);
    expect(status.isCustomRelay).toBe(false);
    expect(typeof status.roomId).toBe("string");

    const remote = await app.inject({
      method: "GET",
      url: "/api/relay/status",
      headers: { "tailscale-user-login": "someone@example.com" },
    });
    expect(remote.statusCode).toBe(403);

    const deviceCaller = await app.inject({
      method: "GET",
      url: "/api/relay/status",
      headers: { authorization: `Bearer ${deviceToken}` },
    });
    expect(deviceCaller.statusCode).toBe(403);
  });

  it("validates relay URLs (wss or loopback ws only)", async () => {
    harness = await makeHarness();
    const { app } = harness;

    const insecure = await app.inject({
      method: "PATCH",
      url: "/api/relay/config",
      payload: { relayUrl: "ws://relay.example.com/room" },
    });
    expect(insecure.statusCode).toBe(400);

    const wss = await app.inject({
      method: "PATCH",
      url: "/api/relay/config",
      payload: { relayUrl: "wss://relay.example.com/room", enabled: true },
    });
    expect(wss.statusCode).toBe(200);
    expect((wss.json() as { relayUrl: string }).relayUrl).toBe("wss://relay.example.com/room");

    const loopbackWs = await app.inject({
      method: "PATCH",
      url: "/api/relay/config",
      payload: { relayUrl: "ws://127.0.0.1:4319/relay" },
    });
    expect(loopbackWs.statusCode).toBe(200);

    const rotate = await app.inject({
      method: "PATCH",
      url: "/api/relay/config",
      payload: { rotateRoom: true },
    });
    expect(rotate.statusCode).toBe(200);
    expect(Number((rotate.json() as { epoch: number }).epoch)).toBeGreaterThanOrEqual(1);
  });

  it("pairing link keeps secrets in the fragment and leaks no private key", async () => {
    harness = await makeHarness();
    const { app, bridge, secretStore } = harness;
    await app.inject({
      method: "PATCH",
      url: "/api/relay/config",
      payload: { relayUrl: "wss://relay.example.com/room" },
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/relay/pair",
      payload: { label: "My phone" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { link: string; sas: string; expiresAt: number };
    const parsed = parsePairingLink(body.link);
    expect(parsed.room).toBe(bridge.getConfig().roomId);
    expect(body.sas).toMatch(/^\d{6}$/);
    const [queryPart, fragmentPart] = body.link.split("#");
    expect(queryPart).not.toContain("pairCode");
    expect(queryPart).not.toContain("hostPub");
    expect(fragmentPart).toContain("pairCode=");

    const stored = [...secretStore.values.values()][0] ?? "";
    const privateJwk = JSON.parse(stored) as { privateJwk: { d?: string } };
    expect(privateJwk.privateJwk.d).toBeTruthy();
    expect(res.payload).not.toContain(privateJwk.privateJwk.d!);
    expect(res.payload).not.toContain("devicePubJwk");
  });

  it("pairs using the built-in default relay and resets custom overrides", async () => {
    harness = await makeHarness();
    const pairDefault = await harness.app.inject({ method: "POST", url: "/api/relay/pair", payload: {} });
    expect(pairDefault.statusCode).toBe(200);
    const defaultBody = pairDefault.json() as { link: string; roomId: string };
    const parsedDefault = parsePairingLink(defaultBody.link);
    expect(parsedDefault.relay).toContain(`/room/${defaultBody.roomId}`);

    const custom = await harness.app.inject({
      method: "PATCH",
      url: "/api/relay/config",
      payload: { relayUrl: "wss://custom.example.com/room" },
    });
    expect(custom.statusCode).toBe(200);
    expect((custom.json() as { isCustomRelay: boolean; relayUrl: string }).isCustomRelay).toBe(true);

    const reset = await harness.app.inject({
      method: "PATCH",
      url: "/api/relay/config",
      payload: { relayUrl: null },
    });
    expect(reset.statusCode).toBe(200);
    const resetBody = reset.json() as { isCustomRelay: boolean; relayUrl: string; defaultRelayUrl: string };
    expect(resetBody.isCustomRelay).toBe(false);
    expect(resetBody.relayUrl).toBe(resetBody.defaultRelayUrl);
  });

  it("lists public device metadata only and revokes with epoch bump", async () => {
    harness = await makeHarness();
    const { app, bridge, deviceToken } = harness;
    bridge.repo.upsertDevice({
      id: "relay-dev-1",
      label: "Phone",
      devicePubJwk: '{"kty":"EC","crv":"P-256","x":"abc","y":"def"}',
      epoch: 0,
      scopes: ["chat"],
    });

    const list = await app.inject({ method: "GET", url: "/api/relay/devices" });
    expect(list.statusCode).toBe(200);
    expect(list.payload).not.toContain("devicePubJwk");
    expect(list.payload).not.toContain('"abc"');
    const devices = list.json() as Array<{ id: string; label: string }>;
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ id: "relay-dev-1", label: "Phone" });

    const epochBefore = bridge.getConfig().epoch;
    const deviceCaller = await app.inject({
      method: "DELETE",
      url: "/api/relay/devices/relay-dev-1",
      headers: { authorization: `Bearer ${deviceToken}` },
    });
    expect(deviceCaller.statusCode).toBe(403);
    expect(bridge.repo.getDevice("relay-dev-1")?.revokedAt).toBeNull();

    const revoked = await app.inject({ method: "DELETE", url: "/api/relay/devices/relay-dev-1" });
    expect(revoked.statusCode).toBe(200);
    const body = revoked.json() as { revoked: boolean; epoch: number };
    expect(body.revoked).toBe(true);
    expect(body.epoch).toBe(epochBefore + 1);
    expect(bridge.repo.getDevice("relay-dev-1")?.revokedAt).not.toBeNull();

    const again = await app.inject({ method: "DELETE", url: "/api/relay/devices/relay-dev-1" });
    expect((again.json() as { revoked: boolean }).revoked).toBe(false);

    const missing = await app.inject({ method: "DELETE", url: "/api/relay/devices/nope" });
    expect(missing.statusCode).toBe(404);
  });
});
