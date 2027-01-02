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
import { SlidingWindowRateLimiter } from "../security/http-guards.js";
import { PairFailureGuard } from "./mobile-auth.js";
import {
  RELAY_HANDSHAKE_RATE_LIMIT,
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
  readonly hostErrors: Array<{ code: string; message?: string }> = [];
  readonly events: Array<Record<string, unknown>> = [];
  private readonly rpcWaiters = new Map<string, (r: PhoneRpcResult) => void>();
  private outerSeq = 0;
  private clientEph: Awaited<ReturnType<typeof generateEphemeralEcdhKeyPair>> | null = null;
  private clientNonce: Uint8Array | null = null;
  private pendingConfirm: {
    roomId: string;
    epoch: number;
    deviceId: string;
    sig: string;
    confirm: string;
  } | null = null;
  private readonly relay: FakeRelay;

  constructor(
    relay: FakeRelay,
    private readonly opts: {
      pinnedHostPubB64: string;
      pairCode?: string;
      identity?: Awaited<ReturnType<typeof generateIdentityKeyPair>>;
      deviceId?: string;
      autoConfirm?: boolean;
      tamperConfirm?: boolean;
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
    if (probe?.type === "error") {
      this.hostErrors.push({
        code: String(probe.code ?? ""),
        ...(typeof probe.message === "string" ? { message: probe.message } : {}),
      });
      this.session = null;
      return;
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
    this.pendingConfirm = {
      roomId: resp.roomId,
      epoch: resp.epoch,
      deviceId: this.deviceId,
      sig: bytesToBase64Url(sig),
      confirm,
    };
    if (this.opts.autoConfirm === false) return;
    this.sendStoredConfirm();
  }

  hasStoredConfirm(): boolean {
    return this.pendingConfirm !== null;
  }

  sendStoredConfirm(overrides: { tamperSig?: boolean; tamperConfirm?: boolean } = {}): void {
    const pending = this.pendingConfirm;
    if (!pending) throw new Error("phone has no stored handshake-confirm");
    this.sendPayload(
      JSON.stringify({
        type: "handshake-confirm",
        v: 1,
        suite: "p256-hkdf-sha256-aes256gcm",
        roomId: pending.roomId,
        epoch: pending.epoch,
        deviceId: pending.deviceId,
        sig: overrides.tamperSig || this.opts.tamperConfirm ? "AAAA" : pending.sig,
        confirm: overrides.tamperConfirm || this.opts.tamperConfirm ? "AAAA" : pending.confirm,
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

interface HarnessOptions {
  now?: () => number;
  rateLimiter?: SlidingWindowRateLimiter;
  failureGuard?: PairFailureGuard;
}

interface Harness {
  bridge: RelayBridge;
  relay: FakeRelay;
  secretStore: ReturnType<typeof memorySecretStore>;
  app: RelayInjectApp & { close: () => Promise<void> };
  events: Array<{ seq: number; threadId: string; type: string; payloadJson: string }>;
  now: () => number;
  rateLimiter: SlidingWindowRateLimiter;
  failureGuard: PairFailureGuard;
}

async function makeHarness(options: HarnessOptions = {}): Promise<Harness> {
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
  const now = options.now ?? Date.now;
  const rateLimiter = options.rateLimiter ?? new SlidingWindowRateLimiter();
  const failureGuard = options.failureGuard ?? new PairFailureGuard({ now });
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
    now,
    random: () => 0,
    rateLimiter,
    failureGuard,
  });
  await bridge.patchConfig({ enabled: true, relayUrl: "ws://127.0.0.1:4319/relay" });
  await bridge.start();
  return {
    bridge,
    relay,
    secretStore,
    app: fastify as never,
    events,
    now,
    rateLimiter,
    failureGuard,
  };
}

describe("relay bridge E2EE flow", () => {
  let harness: Harness | null = null;

  afterEach(async () => {
    harness?.bridge.stop();
    await harness?.app.close().catch(() => undefined);
    harness = null;
  });

  it("allowlist is exactly the blueprint §3 + full thread module surface", () => {
    // Existing routes
    expect(isRelayRpcAllowed("GET", "/api/profiles")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/profiles/p1/discover")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/threads/t1/subagents")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/threads/t1/permissions/all")).toBe(true);
    expect(isRelayRpcAllowed("PUT", "/api/threads/t1/ratings")).toBe(true);
    expect(isRelayRpcAllowed("DELETE", "/api/tts/synthesize?job_id=x")).toBe(true);
    // New thread metadata, context, checkpoints
    expect(isRelayRpcAllowed("GET", "/api/threads/t1")).toBe(true);
    expect(isRelayRpcAllowed("PATCH", "/api/threads/t1")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/threads/t1/regenerate-title")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/threads/t1/stats")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/threads/t1/context")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/threads/t1/compact")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/threads/t1/reset-context")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/threads/t1/checkpoints")).toBe(true);
    // Attachments
    expect(isRelayRpcAllowed("GET", "/api/threads/t1/attachments")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/threads/t1/attachments")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/threads/t1/attachments/att1")).toBe(true);
    // Prompts, skills, queue
    expect(isRelayRpcAllowed("GET", "/api/prompts")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/prompts")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/skills?projectId=proj1")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/threads/t1/queue")).toBe(true);
    expect(isRelayRpcAllowed("DELETE", "/api/threads/t1/queue/q1")).toBe(true);
    // Browser right panel
    expect(isRelayRpcAllowed("GET", "/api/browser/tabs?session=t1")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/browser/open")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/browser/navigate")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/browser/close")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/browser/console-logs?session=t1")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/browser/network-errors?session=t1")).toBe(true);
    // Terminal right panel
    expect(isRelayRpcAllowed("GET", "/api/terminals")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/terminals")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/terminals/term1")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/terminals/term1/input")).toBe(true);
    expect(isRelayRpcAllowed("POST", "/api/terminals/term1/resize")).toBe(true);
    expect(isRelayRpcAllowed("DELETE", "/api/terminals/term1")).toBe(true);
    // Files right panel
    expect(isRelayRpcAllowed("GET", "/api/projects/proj1/files?q=foo")).toBe(true);
    expect(isRelayRpcAllowed("GET", "/api/projects/proj1/file?path=README.md")).toBe(true);
    // Admin / secret / profile-write / destructive routes remain blocked
    expect(isRelayRpcAllowed("POST", "/api/secrets/expose")).toBe(false);
    expect(isRelayRpcAllowed("GET", "/api/relay/status")).toBe(false);
    expect(isRelayRpcAllowed("DELETE", "/api/threads/t1")).toBe(false);
    expect(isRelayRpcAllowed("GET", "/api/profiles/p1")).toBe(false);
    expect(isRelayRpcAllowed("POST", "/api/profiles")).toBe(false);
    expect(isRelayRpcAllowed("PATCH", "/api/profiles/p1")).toBe(false);
    expect(isRelayRpcAllowed("DELETE", "/api/profiles/p1")).toBe(false);
    expect(isRelayRpcAllowed("POST", "/api/profiles/p1/secret")).toBe(false);
    expect(isRelayRpcAllowed("DELETE", "/api/prompts/pr1")).toBe(false);
    expect(isRelayRpcAllowed("PATCH", "/api/prompts/pr1")).toBe(false);
    expect(isRelayRpcAllowed("POST", "/api/projects/proj1/git/push")).toBe(false);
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
    await phone.connect(parsed.room, parsed.epoch);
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

    // sinceSeq replay: phone holds seq 1, receives 2 and 3 (batched in event-batch) + sync-complete.
    const beforeSync = phone.events.length;
    await phone.sync("t1", 1);
    await vi.waitFor(
      () =>
        expect(phone.events.slice(beforeSync).some((e) => e.type === "sync-complete")).toBe(true),
      { timeout: 3000, interval: 10 },
    );
    const replayed = phone.events.slice(beforeSync).flatMap((e) => {
      if (e.type === "event" && e.record && typeof e.record === "object") {
        return [(e.record as { seq: number }).seq];
      }
      if (e.type === "event-batch" && Array.isArray(e.events)) {
        return (e.events as Array<{ seq: number }>).map((r) => r.seq);
      }
      return [];
    });
    expect(replayed).toEqual([2, 3]);

    // Initial open (sinceSeq: 0) emits only sync-complete (never bursts old history).
    const beforeZeroSync = phone.events.length;
    await phone.sync("t1", 0);
    await vi.waitFor(
      () => expect(phone.events.length).toBeGreaterThan(beforeZeroSync),
      { timeout: 3000, interval: 10 },
    );
    const zeroSyncFrames = phone.events.slice(beforeZeroSync);
    expect(zeroSyncFrames.map((e) => e.type)).toEqual(["sync-complete"]);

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
    expect(reconnected.hostErrors.map((e) => e.code)).toContain("revoked");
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
    await phone.connect(parsed.room, parsed.epoch);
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
    await impostor.connect(parsed.room, parsed.epoch);
    await vi.waitFor(() => expect(impostor.handshakeError).not.toBeNull(), {
      timeout: 3000,
      interval: 10,
    });
    expect(impostor.session).toBeNull();
    expect(bridge.getStatus().activeSessionCount).toBe(0);
    expect(bridge.repo.getDevice(impostor.deviceId)).toBeNull();
  });

  it("pairing link carries config epoch and fresh QR clears poisoned guards and pending handshake", async () => {
    let clock = 100_000;
    const now = () => clock;
    const rateLimiter = new SlidingWindowRateLimiter();
    const failureGuard = new PairFailureGuard({
      maxFailures: 2, windowMs: 60_000, lockoutMs: 60_000, now,
    });
    harness = await makeHarness({ now, rateLimiter, failureGuard });
    const { bridge, relay } = harness;
    const epoch = bridge.repo.bumpEpoch(now());
    expect(epoch).toBe(1);

    const first = await bridge.createPairing("First");
    const parsedFirst = parsePairingLink(first.link);
    expect(parsedFirst.epoch).toBe(1);
    const phone = new FakePhone(relay, {
      pinnedHostPubB64: parsedFirst.hostPub,
      pairCode: parsedFirst.pairCode,
      autoConfirm: false,
    });
    await phone.connect(parsedFirst.room, parsedFirst.epoch);
    await vi.waitFor(() => expect(phone.hasStoredConfirm()).toBe(true), {
      timeout: 3000, interval: 10,
    });
    const deviceId = phone.deviceId;

    // Poison host lockout + handshake limiter and leave an unrelated bucket hit.
    failureGuard.recordFailure(deviceId);
    failureGuard.recordFailure(deviceId);
    expect(failureGuard.checkLocked(deviceId).locked).toBe(true);
    // The initial handshake already consumed one slot; start from a known empty bucket.
    rateLimiter.resetPrefix(`relay-handshake:${deviceId}`);
    for (let i = 0; i < RELAY_HANDSHAKE_RATE_LIMIT.limit; i += 1) {
      expect(rateLimiter.consume(
        `relay-handshake:${deviceId}`, RELAY_HANDSHAKE_RATE_LIMIT, now(),
      ).allowed).toBe(true);
    }
    expect(rateLimiter.consume(
      `relay-handshake:${deviceId}`, RELAY_HANDSHAKE_RATE_LIMIT, now(),
    ).allowed).toBe(false);
    expect(rateLimiter.consume(
      "mobile-pair:203.0.113.7", { limit: 1, windowMs: 60_000 }, now(),
    ).allowed).toBe(true);

    const fresh = await bridge.createPairing("Fresh");
    const parsedFresh = parsePairingLink(fresh.link);
    expect(parsedFresh.epoch).toBe(1);
    expect(new URL(fresh.link).searchParams.get("epoch")).toBe("1");
    expect(failureGuard.checkLocked(deviceId).locked).toBe(false);
    expect(rateLimiter.consume(
      `relay-handshake:${deviceId}`, RELAY_HANDSHAKE_RATE_LIMIT, now(),
    ).allowed).toBe(true);
    expect(rateLimiter.consume(
      "mobile-pair:203.0.113.7", { limit: 1, windowMs: 60_000 }, now(),
    ).allowed).toBe(false);

    // Stale confirm from the previous QR cannot complete a cleared pending handshake.
    phone.sendStoredConfirm();
    await vi.waitFor(() => expect(phone.hostErrors.map((e) => e.code)).toContain("handshake_rejected"), {
      timeout: 3000, interval: 10,
    });
    expect(bridge.getStatus().activeSessionCount).toBe(0);
    expect(bridge.repo.getDevice(deviceId)).toBeNull();

    // The same device pairs cleanly with the fresh QR despite the poisoned state.
    const freshPhone = new FakePhone(relay, {
      pinnedHostPubB64: parsedFresh.hostPub,
      pairCode: parsedFresh.pairCode,
      identity: await phone.identityPromise,
      deviceId,
    });
    await freshPhone.connect(parsedFresh.room, parsedFresh.epoch);
    await vi.waitFor(() => expect(bridge.getStatus().activeSessionCount).toBe(1), {
      timeout: 3000, interval: 10,
    });
    expect(bridge.repo.getDevice(deviceId)?.revokedAt).toBeNull();
  });

  it("revoked same-device re-pairs with a fresh QR at the new epoch and clears revokedAt", async () => {
    harness = await makeHarness();
    const { bridge, relay } = harness;
    const first = await bridge.createPairing("Phone");
    const parsed = parsePairingLink(first.link);
    const phone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: parsed.pairCode,
    });
    await phone.connect(parsed.room, parsed.epoch);
    await vi.waitFor(() => expect(bridge.getStatus().activeSessionCount).toBe(1), {
      timeout: 3000, interval: 10,
    });
    const deviceId = phone.deviceId;
    const profile = await phone.rpc("GET", "/api/profiles");
    expect(profile.status).toBe(200);

    const revoked = bridge.revokeDevice(deviceId);
    expect(revoked.revoked).toBe(true);
    expect(revoked.epoch).toBe(1);
    expect(bridge.repo.getDevice(deviceId)?.revokedAt).not.toBeNull();

    // Pinned reconnect without a fresh QR receives a static cleartext revoked error.
    const oldPhone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      identity: await phone.identityPromise,
      deviceId,
    });
    await oldPhone.connect(parsed.room, revoked.epoch);
    await vi.waitFor(() => expect(oldPhone.hostErrors.map((e) => e.code)).toContain("revoked"), {
      timeout: 3000, interval: 10,
    });
    expect(oldPhone.session).toBeNull();
    expect(bridge.getStatus().activeSessionCount).toBe(0);

    const fresh = await bridge.createPairing("Phone again");
    const parsedFresh = parsePairingLink(fresh.link);
    expect(parsedFresh.epoch).toBe(1);
    const repaired = new FakePhone(relay, {
      pinnedHostPubB64: parsedFresh.hostPub,
      pairCode: parsedFresh.pairCode,
      identity: await phone.identityPromise,
      deviceId,
    });
    await repaired.connect(parsedFresh.room, parsedFresh.epoch);
    await vi.waitFor(() => expect(bridge.getStatus().activeSessionCount).toBe(1), {
      timeout: 3000, interval: 10,
    });
    const row = bridge.repo.getDevice(deviceId);
    expect(row).not.toBeNull();
    expect(row!.revokedAt).toBeNull();
    expect(row!.epoch).toBe(1);
    const rpc = await repaired.rpc("GET", "/api/profiles");
    expect(rpc.status).toBe(200);
  });

  it("stale epoch handshake gets static epoch_mismatch without poisoning the failure guard", async () => {
    const clock = 500_000;
    const now = () => clock;
    const failureGuard = new PairFailureGuard({
      maxFailures: 1, windowMs: 60_000, lockoutMs: 60_000, now,
    });
    harness = await makeHarness({ now, failureGuard });
    const { bridge, relay } = harness;
    const pairing = await bridge.createPairing("Phone");
    const parsed = parsePairingLink(pairing.link);
    expect(bridge.repo.bumpEpoch(now())).toBe(1);

    const stalePhone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: parsed.pairCode,
    });
    await stalePhone.connect(parsed.room, 0);
    await vi.waitFor(() => expect(stalePhone.hostErrors.map((e) => e.code)).toContain("epoch_mismatch"), {
      timeout: 3000, interval: 10,
    });
    expect(failureGuard.checkLocked(stalePhone.deviceId).locked).toBe(false);
    expect(bridge.getStatus().activeSessionCount).toBe(0);

    const goodPhone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: parsed.pairCode,
      identity: await stalePhone.identityPromise,
      deviceId: stalePhone.deviceId,
    });
    await goodPhone.connect(parsed.room, 1);
    await vi.waitFor(() => expect(bridge.getStatus().activeSessionCount).toBe(1), {
      timeout: 3000, interval: 10,
    });
  });

  it("host replies static rate_limited when the relay handshake limiter is exhausted", async () => {
    const clock = 700_000;
    const now = () => clock;
    const rateLimiter = new SlidingWindowRateLimiter();
    harness = await makeHarness({ now, rateLimiter });
    const { bridge, relay } = harness;
    const pairing = await bridge.createPairing("Phone");
    const parsed = parsePairingLink(pairing.link);
    const phone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: parsed.pairCode,
    });
    for (let i = 0; i < RELAY_HANDSHAKE_RATE_LIMIT.limit; i += 1) {
      rateLimiter.consume(`relay-handshake:${phone.deviceId}`, RELAY_HANDSHAKE_RATE_LIMIT, now());
    }
    await phone.connect(parsed.room, parsed.epoch);
    await vi.waitFor(() => expect(phone.hostErrors.map((e) => e.code)).toContain("rate_limited"), {
      timeout: 3000, interval: 10,
    });
    expect(bridge.getStatus().activeSessionCount).toBe(0);
  });

  it("host replies static pairing_locked when the failure guard is locked", async () => {
    const clock = 800_000;
    const now = () => clock;
    const failureGuard = new PairFailureGuard({
      maxFailures: 1, windowMs: 60_000, lockoutMs: 60_000, now,
    });
    harness = await makeHarness({ now, failureGuard });
    const { bridge, relay } = harness;
    const pairing = await bridge.createPairing("Phone");
    const parsed = parsePairingLink(pairing.link);
    const phone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: parsed.pairCode,
    });
    failureGuard.recordFailure(phone.deviceId);
    expect(failureGuard.checkLocked(phone.deviceId).locked).toBe(true);
    await phone.connect(parsed.room, parsed.epoch);
    await vi.waitFor(() => expect(phone.hostErrors.map((e) => e.code)).toContain("pairing_locked"), {
      timeout: 3000, interval: 10,
    });
    expect(bridge.getStatus().activeSessionCount).toBe(0);
  });

  it("host replies static pairing_rejected when no pairing is pending", async () => {
    harness = await makeHarness();
    const { bridge, relay } = harness;
    const hostPub = await bridge.getHostPublicKeyB64();
    const status = bridge.getStatus();
    const phone = new FakePhone(relay, { pinnedHostPubB64: hostPub });
    await phone.connect(status.roomId, status.epoch);
    await vi.waitFor(() => expect(phone.hostErrors.map((e) => e.code)).toContain("pairing_rejected"), {
      timeout: 3000, interval: 10,
    });
    expect(bridge.getStatus().activeSessionCount).toBe(0);
  });

  it("host replies static handshake_rejected when confirm verification fails", async () => {
    harness = await makeHarness();
    const { bridge, relay } = harness;
    const pairing = await bridge.createPairing("Phone");
    const parsed = parsePairingLink(pairing.link);
    const phone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: parsed.pairCode,
      tamperConfirm: true,
    });
    await phone.connect(parsed.room, parsed.epoch);
    await vi.waitFor(() => expect(phone.hostErrors.map((e) => e.code)).toContain("handshake_rejected"), {
      timeout: 3000, interval: 10,
    });
    expect(bridge.getStatus().activeSessionCount).toBe(0);
    expect(bridge.repo.getDevice(phone.deviceId)).toBeNull();
  });

  it("host replies static pairing_rejected when the pairing token is expired at confirm", async () => {
    let clock = 1_000_000;
    const now = () => clock;
    harness = await makeHarness({ now });
    const { bridge, relay } = harness;
    const pairing = await bridge.createPairing("Phone");
    const parsed = parsePairingLink(pairing.link);
    const phone = new FakePhone(relay, {
      pinnedHostPubB64: parsed.hostPub,
      pairCode: parsed.pairCode,
      autoConfirm: false,
    });
    await phone.connect(parsed.room, parsed.epoch);
    await vi.waitFor(() => expect(phone.hasStoredConfirm()).toBe(true), {
      timeout: 3000, interval: 10,
    });
    clock = pairing.expiresAt + 1;
    phone.sendStoredConfirm();
    await vi.waitFor(() => expect(phone.hostErrors.map((e) => e.code)).toContain("pairing_rejected"), {
      timeout: 3000, interval: 10,
    });
    expect(bridge.getStatus().activeSessionCount).toBe(0);
    expect(bridge.repo.getDevice(phone.deviceId)).toBeNull();
  });

  it("records bounded static lastError for outer relay errors without reflecting message text", async () => {
    harness = await makeHarness();
    const { bridge } = harness;
    const canary = `CANARY-${"x".repeat(400)}`;
    await bridge.handleRawMessage(JSON.stringify({
      type: "error", code: "epoch_mismatch", message: canary,
    }));
    const first = bridge.getStatus().lastError;
    expect(first).toBeTruthy();
    expect(first).not.toContain("CANARY");
    expect(first!.length).toBeLessThanOrEqual(256);

    await bridge.handleRawMessage(JSON.stringify({
      type: "error", code: "some_unknown_code", message: "ANOTHER-CANARY-MESSAGE",
    }));
    const second = bridge.getStatus().lastError;
    expect(second).toBeTruthy();
    expect(second).not.toContain("ANOTHER-CANARY");
    expect(second!.length).toBeLessThanOrEqual(256);
  });
});

describe("relay bridge keepalive watchdog", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function makeWatchdogBridge(keepaliveIntervalMs: number, keepaliveTimeoutMs: number) {
    const fastify = Fastify();
    await fastify.ready();
    const sent: string[] = [];
    let closedCount = 0;
    let createCount = 0;
    let currentTransport: RelayTransport | null = null;
    const db = openDb(":memory:");
    const bridge = new RelayBridge({
      db,
      secretStore: memorySecretStore(),
      app: fastify as unknown as RelayInjectApp,
      threadEvents: { listAfterSeq: () => [], maxSeq: () => 0 },
      keepaliveIntervalMs,
      keepaliveTimeoutMs,
      random: () => 0,
      createTransport: () => {
        createCount += 1;
        const t: RelayTransport = {
          onOpen: null,
          onMessage: null,
          onClose: null,
          onError: null,
          send: (data: string) => {
            sent.push(data);
          },
          close: () => {
            closedCount += 1;
            t.onClose?.();
          },
        };
        currentTransport = t;
        return t;
      },
    });
    await bridge.patchConfig({ enabled: true, relayUrl: "ws://127.0.0.1:4319/relay" });
    await bridge.start();
    const status = bridge.getStatus();
    currentTransport!.onOpen?.();
    await bridge.handleRawMessage(
      JSON.stringify({
        type: "joined",
        room: status.roomId,
        role: "host",
        epoch: status.epoch,
        peerPresent: false,
      }),
    );
    return {
      bridge,
      fastify,
      sent,
      getClosedCount: () => closedCount,
      getCreateCount: () => createCount,
      getCurrentTransport: () => currentTransport,
    };
  }

  it("sends exact static ping after keepaliveIntervalMs and stays connected on pong", async () => {
    vi.useFakeTimers();
    const ctx = await makeWatchdogBridge(1000, 300);
    try {
      expect(ctx.bridge.getStatus().state).toBe("connected");
      await vi.advanceTimersByTimeAsync(1000);
      expect(ctx.sent).toContain('{"type":"ping"}');

      await ctx.bridge.handleRawMessage('{"type":"pong"}');
      await vi.advanceTimersByTimeAsync(500);
      expect(ctx.bridge.getStatus().state).toBe("connected");
      expect(ctx.getClosedCount()).toBe(0);
    } finally {
      ctx.bridge.stop();
      await ctx.fastify.close();
    }
  });

  it("terminates zombie socket and schedules reconnect when no frame arrives before timeout", async () => {
    vi.useFakeTimers();
    const ctx = await makeWatchdogBridge(1000, 300);
    try {
      expect(ctx.bridge.getStatus().state).toBe("connected");
      await vi.advanceTimersByTimeAsync(1000);
      expect(ctx.sent).toContain('{"type":"ping"}');

      // Advance past keepaliveTimeoutMs without any inbound message.
      await vi.advanceTimersByTimeAsync(300);
      expect(ctx.getClosedCount()).toBe(1);
      expect(ctx.bridge.getStatus().state).toBe("disconnected");
      expect(ctx.bridge.getStatus().lastError).toBe("relay keepalive timed out");

      // Reconnect backoff (500ms with random=0) dials a fresh transport.
      await vi.advanceTimersByTimeAsync(500);
      expect(ctx.getCreateCount()).toBe(2);
    } finally {
      ctx.bridge.stop();
      await ctx.fastify.close();
    }
  });

  it("stops keepalive timers cleanly on stop()", async () => {
    vi.useFakeTimers();
    const ctx = await makeWatchdogBridge(1000, 300);
    try {
      const sentBeforeStop = ctx.sent.length;
      ctx.bridge.stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(ctx.sent.length).toBe(sentBeforeStop);
      expect(ctx.getClosedCount()).toBe(1);
    } finally {
      await ctx.fastify.close();
    }
  });
});

describe("RelayBridge send serialization", () => {
  it("serializes concurrent sealAndSend calls so outbound seq is strictly ascending", async () => {
    const db = openDb(":memory:");
    const secretStore = memorySecretStore();
    const fastify = Fastify();
    fastify.post("/api/threads/:id/messages", async () => ({ ok: true }));
    fastify.get("/api/threads", async () => []);
    await fastify.ready();

    const relay = new FakeRelay();
    const bridge = new RelayBridge({
      db,
      secretStore,
      app: fastify as unknown as RelayInjectApp,
      threadEvents: { listAfterSeq: () => [], maxSeq: () => 0 },
      createTransport: () => relay.bridgeSide,
    });

    try {
      await bridge.patchConfig({ enabled: true, relayUrl: "ws://127.0.0.1:4319/relay" });
      await bridge.start();
      relay.bridgeSide.emitOpen();
      const pairing = await bridge.createPairing("Nord");
      const link = parsePairingLink(pairing.link);
      const phone = new FakePhone(relay, {
        pinnedHostPubB64: link.hostPub,
        pairCode: link.pairCode,
      });
      await phone.connect(link.room, link.epoch);
      await vi.waitFor(() => expect(bridge.getStatus().activeSessionCount).toBe(1));

      const bridgeSendSeqs: number[] = [];
      const origRoute = relay.route.bind(relay);
      relay.route = (from, data) => {
        if (from === relay.bridgeSide) {
          try {
            const outer = JSON.parse(data) as { type?: string; payload?: string };
            if (outer.type === "relay" && typeof outer.payload === "string") {
              const frame = decodeOuterPayload(outer.payload);
              bridgeSendSeqs.push(frame.seq);
            }
          } catch { /* ignore cleartext */ }
        }
        origRoute(from, data);
      };

      // Fire overlapping RPC + live thread events from the host side.
      const rpc1 = phone.rpc("POST", "/api/threads/t1/messages", { text: "x".repeat(3000) });
      bridge.publishThreadEvent({ threadId: "t1", type: "assistant_delta", seq: 1, text: "hi" });
      bridge.publishThreadEvent({ threadId: "t1", type: "assistant_delta", seq: 2, text: "there" });
      const r1 = await rpc1;
      const r2 = await phone.rpc("GET", "/api/threads");

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      await vi.waitFor(() => expect(bridgeSendSeqs.length).toBeGreaterThanOrEqual(2));
      for (let i = 1; i < bridgeSendSeqs.length; i += 1) {
        expect(bridgeSendSeqs[i]!).toBeGreaterThan(bridgeSendSeqs[i - 1]!);
      }
    } finally {
      bridge.stop();
      await fastify.close();
    }
  });
});
