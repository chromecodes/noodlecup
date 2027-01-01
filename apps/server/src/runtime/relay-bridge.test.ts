import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { openDb } from "@noodlecup/db";
import {
  E2eeSession,
  base64UrlToBytes,
  buildHandshakeTranscript,
  bytesToBase64Url,
  bytesToUtf8,
  computeKeyConfirmation,
  decodeOuterPayload,
  deriveEcdhSharedBits,
  deriveSessionKeys,
  encodeOuterPayload,
  exportIdentityPublicSpki,
  generateDeviceId,
  generateEphemeralEcdhKeyPair,
  generateIdentityKeyPair,
  generateNonce,
  importIdentityPublicSpki,
  parsePairingLink,
  sha256,
  signBytes,
  utf8ToBytes,
  verifyBytes,
  verifyKeyConfirmation,
  type HandshakeInit,
  type HandshakeResp,
} from "@noodlecup/relay-protocol";
import type { SecretStore } from "../secrets/store.js";
import {
  RelayBridge,
  isRelayRpcAllowed,
  type RelayInjectApp,
  type RelayTransport,
} from "./relay-bridge.js";

// ---------------------------------------------------------------------------
// In-memory fakes: dumb relay (forwards opaque payloads) + fake phone
// ---------------------------------------------------------------------------

class FakeEndpoint implements RelayTransport {
  onOpen: (() => void) | null = null;
  onMessage: ((data: string) => void) | null = null;
  onClose: (() => void) | null = null;
  onError: ((message: string) => void) | null = null;
  peer: FakeEndpoint | null = null;
  constructor(private readonly relay: FakeRelay) {}
  send(data: string): void {
    this.relay.route(this, data);
  }
  close(): void {
    this.onClose?.();
  }
  emitOpen(): void {
    this.onOpen?.();
  }
}

class FakeRelay {
  readonly bridgeSide = new FakeEndpoint(this);
  readonly phoneSide = new FakeEndpoint(this);
  /** Every raw string that crossed the relay (ciphertext + public handshake). */
  readonly transcript: string[] = [];

  constructor() {
    this.bridgeSide.peer = this.phoneSide;
    this.phoneSide.peer = this.bridgeSide;
  }

  route(from: FakeEndpoint, data: string): void {
    this.transcript.push(data);
    let parsed: unknown;
    try {
      parsed = JSON.parse(data) as unknown;
    } catch {
      from.peer?.onMessage?.(data);
      return;
    }
    const type =
      parsed && typeof parsed === "object" && "type" in parsed
        ? String((parsed as { type: unknown }).type)
        : "";
    if (type === "join") {
      const room = String((parsed as { room?: unknown }).room ?? "");
      const role = String((parsed as { role?: unknown }).role ?? "host");
      const epoch = Number((parsed as { epoch?: unknown }).epoch ?? 0);
      from.onMessage?.(
        JSON.stringify({ type: "joined", room, role, epoch, peerPresent: true }),
      );
      return;
    }
    from.peer?.onMessage?.(data);
  }
}

interface PhoneRpcResult {
  status: number;
  body: unknown;
}

class FakePhone {
  readonly identityPromise = generateIdentityKeyPair();
  deviceId = generateDeviceId();
  session: E2eeSession | null = null;
  handshakeError: string | null = null;
  readonly events: Array<Record<string, unknown>> = [];
  private readonly rpcWaiters = new Map<string, (r: PhoneRpcResult) => void>();
  private outerSeq = 0;
  private clientEph: Awaited<ReturnType<typeof generateEphemeralEcdhKeyPair>> | null = null;
  private clientNonce: Uint8Array | null = null;
  private readonly relay: FakeRelay;

  constructor(
    relay: FakeRelay,
    private readonly opts: {
      pinnedHostPubB64: string;
      pairCode?: string;
      identity?: Awaited<ReturnType<typeof generateIdentityKeyPair>>;
      deviceId?: string;
    },
  ) {
    this.relay = relay;
    if (opts.identity) {
      // Reuse an existing identity (reconnect test).
      void this.identityPromise.then(() => undefined);
    }
    if (opts.deviceId) this.deviceId = opts.deviceId;
    relay.phoneSide.onMessage = (data) => {
      void this.handleRaw(data).catch((err) => {
        this.handshakeError = err instanceof Error ? err.message : String(err);
      });
    };
  }

  private async identity(): Promise<Awaited<ReturnType<typeof generateIdentityKeyPair>>> {
    return this.opts.identity ?? this.identityPromise;
  }

  private sendPayload(payload: string): void {
    this.relay.phoneSide.send(
      JSON.stringify({
        type: "relay",
        room: this.roomId,
        from: "client",
        to: "host",
        frameSeq: this.outerSeq++,
        payload,
      }),
    );
  }

  private roomId = "";

  async connect(roomId: string, epoch: number): Promise<void> {
    this.roomId = roomId;
    const identity = await this.identity();
    this.clientEph = await generateEphemeralEcdhKeyPair();
    this.clientNonce = generateNonce();
    const init: HandshakeInit = {
      type: "handshake-init",
      v: 1,
      suite: "p256-hkdf-sha256-aes256gcm",
      roomId,
      epoch,
      role: "client",
      senderPub: bytesToBase64Url(await exportIdentityPublicSpki(identity.publicKey)),
      ephPub: bytesToBase64Url(this.clientEph.publicKeyRaw),
      nonce: bytesToBase64Url(this.clientNonce),
      deviceId: this.deviceId,
    };
    this.sendPayload(JSON.stringify(init));
  }

  private async handleRaw(data: string): Promise<void> {
    let outer: Record<string, unknown>;
    try {
      outer = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    if (outer.type !== "relay" || typeof outer.payload !== "string") return;
    const payload = outer.payload;
    let probe: Record<string, unknown> | null = null;
    try {
      probe = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      probe = null;
    }
    if (probe?.type === "handshake-resp") {
      await this.handleResp(probe as unknown as HandshakeResp);
      return;
    }
    if (!this.session) return;
    const frame = decodeOuterPayload(payload);
    const opened = await this.session.openFrame(frame);
    const inner = JSON.parse(bytesToUtf8(opened.plaintext)) as Record<string, unknown>;
    if (inner.type === "rpc-res") {
      const cid = String(inner.correlationId);
      const waiter = this.rpcWaiters.get(cid);
      if (waiter) {
        this.rpcWaiters.delete(cid);
        waiter({ status: Number(inner.status), body: inner.body });
      }
    } else {
      this.events.push(inner);
    }
  }

  private async handleResp(resp: HandshakeResp): Promise<void> {
    const identity = await this.identity();
    if (!this.clientEph || !this.clientNonce) return;
    if (resp.senderPub !== this.opts.pinnedHostPubB64) {
      this.handshakeError = "host pub mismatch";
      return;
    }
    const transcript = buildHandshakeTranscript({
      roomId: resp.roomId,
      epoch: resp.epoch,
      hostEphPub: base64UrlToBytes(resp.ephPub),
      clientEphPub: this.clientEph.publicKeyRaw,
      hostNonce: base64UrlToBytes(resp.nonce),
      clientNonce: this.clientNonce,
    });
    const pinned = await importIdentityPublicSpki(base64UrlToBytes(resp.senderPub));
    const sigOk = await verifyBytes(pinned, base64UrlToBytes(resp.sig), transcript);
    if (!sigOk) {
      this.handshakeError = "bad host signature";
      return;
    }
    const transcriptHash = await sha256(transcript);
    const shared = await deriveEcdhSharedBits(this.clientEph.privateKey, base64UrlToBytes(resp.ephPub));
    const keys = await deriveSessionKeys({
      sharedBits: shared,
      transcriptHash,
      ...(this.opts.pairCode ? { pairCode: this.opts.pairCode } : {}),
    });
    const confirmOk = await verifyKeyConfirmation(keys.confirm, transcriptHash, "host", resp.confirm);
    if (!confirmOk) {
      this.handshakeError = "bad host confirmation (wrong pairCode?)";
      return;
    }
    const sig = await signBytes(identity.privateKey, transcript);
    const confirm = await computeKeyConfirmation(keys.confirm, transcriptHash, "client");
    this.session = new E2eeSession({ role: "client", epoch: resp.epoch, keys });
    this.sendPayload(
      JSON.stringify({
        type: "handshake-confirm",
        v: 1,
        suite: "p256-hkdf-sha256-aes256gcm",
        roomId: resp.roomId,
        epoch: resp.epoch,
        deviceId: this.deviceId,
        sig: bytesToBase64Url(sig),
        confirm,
      }),
    );
  }

  async rpc(method: string, path: string, body?: unknown): Promise<PhoneRpcResult> {
    if (!this.session) throw new Error("phone has no session");
    const correlationId = `rpc-${this.outerSeq++}-${Date.now()}`;
    const result = new Promise<PhoneRpcResult>((resolve) => {
      this.rpcWaiters.set(correlationId, resolve);
    });
    const frame = await this.session.sealFrame({
      streamId: correlationId,
      kind: "rpc-req",
      plaintext: utf8ToBytes(
        JSON.stringify({ type: "rpc-req", correlationId, method, path, body }),
      ),
    });
    this.sendPayload(encodeOuterPayload(frame));
    return result;
  }

  async sync(threadId: string, sinceSeq: number): Promise<void> {
    if (!this.session) throw new Error("phone has no session");
    const frame = await this.session.sealFrame({
      streamId: threadId,
      kind: "rpc-req",
      plaintext: utf8ToBytes(JSON.stringify({ type: "sync", threadId, sinceSeq })),
    });
    this.sendPayload(encodeOuterPayload(frame));
  }
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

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

interface Harness {
  bridge: RelayBridge;
  relay: FakeRelay;
  secretStore: ReturnType<typeof memorySecretStore>;
  app: RelayInjectApp & { close: () => Promise<void> };
  events: Array<{ seq: number; threadId: string; type: string; payloadJson: string }>;
}

async function makeHarness(): Promise<Harness> {
  const fastify = Fastify();
  fastify.get("/api/profiles", async () => [{ id: "p1", name: "canary-profile" }]);
  fastify.get("/api/threads/:id/subagents", async (req) => ({
    parent: (req.params as { id: string }).id,
    subagents: [],
  }));
  fastify.post("/api/secrets/expose", async () => ({ leaked: true }));
  await fastify.ready();

  const events = [1, 2, 3].map((seq) => ({
    seq,
    threadId: "t1",
    type: "assistant_delta",
    payloadJson: JSON.stringify({ text: `canary-event-${seq}` }),
  }));

  const relay = new FakeRelay();
  const secretStore = memorySecretStore();
  const db = openDb(":memory:");
  const bridge = new RelayBridge({
    db,
    secretStore,
    app: fastify as unknown as RelayInjectApp,
    threadEvents: {
      listAfterSeq: (_threadId, afterSeq = 0, limit = 1000) =>
        events.filter((e) => e.seq > afterSeq).slice(0, limit) as never,
      maxSeq: () => 3,
    },
    createTransport: () => {
      const t = relay.bridgeSide;
      queueMicrotask(() => t.emitOpen());
      return t;
    },
    random: () => 0,
  });
  await bridge.patchConfig({ enabled: true, relayUrl: "ws://127.0.0.1:4319/relay" });
  await bridge.start();
  return {
    bridge,
    relay,
    secretStore,
    app: fastify as never,
    events,
  };
}

describe("relay bridge E2EE flow", () => {
  let harness: Harness | null = null;

  afterEach(async () => {
    harness?.bridge.stop();
    await harness?.app.close().catch(() => undefined);
    harness = null;
  });

  it("allowlist is exactly the blueprint §3 surface", () => {
    expect(isRelayRpcAllowed("GET", "/api/profiles")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/profiles/p1/discover")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/threads/t1/subagents")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/threads/t1/permissions/all")).toBe(true);
    expect(isRelayRpcAllowed("PUT", "/api/threads/t1/ratings")).toBe(true);
    expect(isRelayRpcAllowed("DELETE", "/api/tts/synthesize?job_id=x")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/secrets/expose")).toBe(false);
    expect(isRelayRpcAllowed("GET", "/api/relay/status")).toBe(false);
    expect(isRelayRpcAllowed("DELETE", "/api/threads/t1")).toBe(false);
    expect(isRelayRpcAllowed("GET", "/api/profiles/p1")).toBe(false);
  });

  it("pairs via QR fragment, dispatches allowlisted RPC, blocks others, replays sync, revokes", async () => {
    harness = await makeHarness();
    const { bridge, relay, secretStore } = harness;

    const pairing = await bridge.createPairing("Test phone");
    const parsed = parsePairingLink(pairing.link);
    // Secret hygiene: pairCode only in fragment, never in query.
    expect(pairing.link.split("#")[0]).not.toContain("pairCode");
    expect(pairing.link.split("#")[1]).toContain("pairCode=");

    const phone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: parsed.pairCode,
    });
    await phone.connect(parsed.room, 0);
    await vi.waitFor(() => expect(phone.session).not.toBeNull(), { timeout: 3000, interval: 10 });
    await vi.waitFor(() => expect(bridge.getStatus().activeSessionCount).toBe(1), {
      timeout: 3000,
      interval: 10,
    });

    const device = bridge.repo.getDevice(phone.deviceId);
    expect(device).not.toBeNull();
    expect(device!.revokedAt).toBeNull();
    expect(device!.label).toBe("Test phone");
    expect(bridge.getStatus().sas).toMatch(/^\d{6}$/);

    // Allowlisted RPC round-trips through app.inject.
    const profiles = await phone.rpc("GET", "/api/profiles");
    expect(profiles.status).toBe(200);
    expect(profiles.body).toEqual([{ id: "p1", name: "canary-profile" }]);

    // Non-allowlisted path is blocked host-side with 403 (handler never runs).
    const blocked = await phone.rpc("POST", "/api/secrets/expose", {});
    expect(blocked.status).toBe(403);

    // Live event fan-out (immediate kind flushes the coalescer).
    bridge.publishThreadEvent({
      threadId: "t1",
      seq: 4,
      type: "permission_request",
      payloadJson: JSON.stringify({ text: "canary-permission" }),
    });
    await vi.waitFor(
      () =>
        expect(
          phone.events.some(
            (e) =>
              e.type === "event-batch" &&
              JSON.stringify(e).includes("canary-permission"),
          ),
        ).toBe(true),
      { timeout: 3000, interval: 10 },
    );

    // sinceSeq replay: phone holds seq 1, receives 2 and 3 + sync-complete.
    await phone.sync("t1", 1);
    await vi.waitFor(
      () =>
        expect(phone.events.some((e) => e.type === "sync-complete")).toBe(true),
      { timeout: 3000, interval: 10 },
    );
    const replayed = phone.events
      .filter((e) => e.type === "event")
      .map((e) => (e.record as { seq: number }).seq);
    expect(replayed).toEqual([2, 3]);

    // Zero-knowledge: relay transcript never contains plaintext canaries,
    // the stored private key, or the pairCode.
    const relayView = relay.transcript.join("\n");
    expect(relayView).not.toContain("canary-profile");
    expect(relayView).not.toContain("canary-event-2");
    expect(relayView).not.toContain("canary-permission");
    expect(relayView).not.toContain(parsed.pairCode);
    const storedSecret = [...secretStore.values.values()][0] ?? "";
    expect(storedSecret.length).toBeGreaterThan(0);
    const privateJwk = JSON.parse(storedSecret) as { privateJwk: { d?: string } };
    expect(privateJwk.privateJwk.d).toBeTruthy();
    expect(relayView).not.toContain(privateJwk.privateJwk.d!);
    expect(JSON.stringify(bridge.getStatus())).not.toContain(privateJwk.privateJwk.d!);
    expect(JSON.stringify(bridge.listDevicesPublic())).not.toContain("devicePubJwk");

    // Revoke: epoch bumps, sessions drop, next handshake is rejected.
    const epochBefore = bridge.getStatus().epoch;
    const outcome = bridge.revokeDevice(phone.deviceId);
    expect(outcome.revoked).toBe(true);
    expect(outcome.epoch).toBe(epochBefore + 1);
    expect(bridge.getStatus().activeSessionCount).toBe(0);
    expect(bridge.repo.getDevice(phone.deviceId)?.revokedAt).not.toBeNull();

    const reconnected = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      identity: await phone.identityPromise,
      deviceId: phone.deviceId,
    });
    await reconnected.connect(parsed.room, outcome.epoch);
    await new Promise((r) => setTimeout(r, 150));
    expect(reconnected.session).toBeNull();
    expect(bridge.getStatus().activeSessionCount).toBe(0);
  });

  it("reconnects with pinned keys and no pairCode after a successful pairing", async () => {
    harness = await makeHarness();
    const { bridge, relay } = harness;
    const pairing = await bridge.createPairing("Phone");
    const parsed = parsePairingLink(pairing.link);

    const phone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: parsed.pairCode,
    });
    await phone.connect(parsed.room, 0);
    await vi.waitFor(() => expect(bridge.getStatus().activeSessionCount).toBe(1), {
      timeout: 3000,
      interval: 10,
    });

    const again = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      identity: await phone.identityPromise,
      deviceId: phone.deviceId,
    });
    await again.connect(parsed.room, bridge.getStatus().epoch);
    await vi.waitFor(() => expect(again.session).not.toBeNull(), {
      timeout: 3000,
      interval: 10,
    });
    const res = await again.rpc("GET", "/api/threads/t1/subagents");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ parent: "t1", subagents: [] });
  });

  it("rejects pairing when the phone presents the wrong pairCode", async () => {
    harness = await makeHarness();
    const { bridge, relay } = harness;
    const pairing = await bridge.createPairing("Phone");
    const parsed = parsePairingLink(pairing.link);

    const impostor = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    });
    await impostor.connect(parsed.room, 0);
    await vi.waitFor(() => expect(impostor.handshakeError).not.toBeNull(), {
      timeout: 3000,
      interval: 10,
    });
    expect(impostor.session).toBeNull();
    expect(bridge.getStatus().activeSessionCount).toBe(0);
    expect(bridge.repo.getDevice(impostor.deviceId)).toBeNull();
  });
});
