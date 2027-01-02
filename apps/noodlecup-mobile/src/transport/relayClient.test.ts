import { describe, expect, it } from "vitest";
import {
  E2eeSession, buildHandshakeTranscript, bytesToBase64Url, base64UrlToBytes,
  computeKeyConfirmation, decodeOuterPayload, deriveEcdhSharedBits, deriveSessionKeys,
  encodeOuterPayload, exportIdentityPublicSpki, formatPairingLink, generateEphemeralEcdhKeyPair,
  generateIdentityKeyPair, generateNonce, generatePairCode, generateRoomId, importIdentityPublicSpki,
  sha256, signBytes, utf8ToBytes, verifyBytes, verifyKeyConfirmation,
  type HandshakeInit, type HandshakeResp,
} from "@noodlecup/relay-protocol";
import { RelayClient, backoffDelayMs, type WebSocketLike } from "./relayClient.js";
import {
  IDENTITY_PRIVATE_JWK_KEY,
  InMemorySecureStorage,
  PENDING_PAIR_CODE_KEY,
  createMemoryMetaStorage,
} from "./secureStorage.js";

/** Minimal fake host + relay speaking the outer/inner protocol (host side). */
class FakeSocket implements WebSocketLike {
  onopen: WebSocketLike["onopen"] = null;
  onmessage: WebSocketLike["onmessage"] = null;
  onclose: WebSocketLike["onclose"] = null;
  onerror: WebSocketLike["onerror"] = null;
  hostValue: FakeHost;
  closed = false;
  readonly sent: string[] = [];
  constructor(host: FakeHost) { this.hostValue = host; queueMicrotask(() => this.onopen?.()); }
  send(data: string): void { this.sent.push(data); void this.hostValue.handleFromClient(this, data); }
  deliver(data: string): void { this.onmessage?.({ data }); }
  close(): void { if (!this.closed) { this.closed = true; this.onclose?.(); } }
}

class FakeHost {
  hostIdentity: Awaited<ReturnType<typeof generateIdentityKeyPair>> | null = null;
  hostEph: Awaited<ReturnType<typeof generateEphemeralEcdhKeyPair>> | null = null;
  hostNonce: Uint8Array | null = null;
  session: E2eeSession | null = null;
  pairCode: string;
  room: string;
  epoch = 0;
  sawPairCodeInOuter = false;
  revoked = false;
  hostOnline = true;
  sendPeerStatusOnJoin = true;
  peerPresentOnJoin: boolean | null = null;
  ignoreInits = false;
  rejectInitCode: string | null = null;
  rejectConfirmCode: string | null = null;
  tamperConfirm = false;
  outerErrorOnJoin: { code: string; message?: string } | null = null;
  initCount = 0;
  confirmCount = 0;
  joinCount = 0;
  readonly joinEpochs: number[] = [];
  readonly sentHandshakePayloads: string[] = [];
  hostPubB64: string | null = null;
  private pairCodeForHandshake: string | null;
  private hostSendChain: Promise<void> = Promise.resolve();

  constructor(pairCode: string, room: string) {
    this.pairCode = pairCode;
    this.room = room;
    this.pairCodeForHandshake = pairCode || null;
  }

  setPairingSecret(pairCode: string): void {
    this.pairCode = pairCode;
    this.pairCodeForHandshake = pairCode;
  }

  sendPeerStatus(sock: FakeSocket, connected: boolean): void {
    sock.deliver(JSON.stringify({ type: "peer-status", room: this.room, role: "host", connected }));
  }

  setHostOnline(sock: FakeSocket, online: boolean): void {
    this.hostOnline = online;
    this.sendPeerStatus(sock, online);
  }

  deliverHostError(sock: FakeSocket, code: string): void {
    sock.deliver(JSON.stringify({
      type: "relay", room: this.room, from: "host", to: "client", frameSeq: 500,
      payload: JSON.stringify({ type: "error", code }),
    }));
  }

  sendOuterError(sock: FakeSocket, code: string, message = "relay error"): void {
    sock.deliver(JSON.stringify({ type: "error", code, message }));
  }

  async handleFromClient(sock: FakeSocket, data: string): Promise<void> {
    if (this.pairCode && data.includes(this.pairCode)) this.sawPairCodeInOuter = true;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(data) as Record<string, unknown>; } catch { return; }
    if (msg.type === "join") {
      this.joinCount += 1;
      this.joinEpochs.push(Number(msg.epoch ?? 0));
      if (this.outerErrorOnJoin) {
        sock.deliver(JSON.stringify({
          type: "error", code: this.outerErrorOnJoin.code,
          message: this.outerErrorOnJoin.message ?? "error",
        }));
        return;
      }
      const peerPresent = this.peerPresentOnJoin ?? this.hostOnline;
      sock.deliver(JSON.stringify({ type: "joined", room: this.room, role: "client", epoch: this.epoch, peerPresent }));
      if (this.sendPeerStatusOnJoin) this.sendPeerStatus(sock, this.hostOnline);
      return;
    }
    if (msg.type !== "relay") return;
    const payload = String(msg.payload ?? "");
    let probe: Record<string, unknown> | null = null;
    try { probe = JSON.parse(payload) as Record<string, unknown>; } catch { probe = null; }
    if (probe?.type === "handshake-init") {
      this.session = null;
      await this.respondInit(sock, probe as unknown as HandshakeInit);
      return;
    }
    if (probe?.type === "handshake-confirm") {
      this.confirmCount += 1;
      if (this.rejectConfirmCode) {
        this.session = null;
        this.deliverHostError(sock, this.rejectConfirmCode);
      }
      return;
    }
    if (!this.session) return;
    try {
      const frame = decodeOuterPayload(payload);
      const opened = await this.session.openFrame(frame);
      const text = new TextDecoder().decode(opened.plaintext);
      const p = JSON.parse(text) as Record<string, unknown>;
      if (opened.header.kind === "ping") {
        const f = await this.session.sealFrame({ streamId: opened.header.streamId, kind: "pong", plaintext: utf8ToBytes(JSON.stringify({ type: "pong" })) });
        sock.deliver(JSON.stringify({ type: "relay", room: this.room, from: "host", to: "client", frameSeq: 1, payload: encodeOuterPayload(f) }));
        return;
      }
      if (p.type === "revoke") { this.revoked = true; return; }
      if (p.type === "rpc-req") {
        const correlationId = String(p.correlationId);
        const path = String(p.path);
        const sendTask = this.hostSendChain.then(async () => {
          if (!this.session) return;
          const res = await this.session.sealFrame({ streamId: `rpc:${correlationId}`, kind: "rpc-res", plaintext: utf8ToBytes(JSON.stringify({ type: "rpc-res", correlationId, status: 200, body: { ok: true, path } })) });
          sock.deliver(JSON.stringify({ type: "relay", room: this.room, from: "host", to: "client", frameSeq: 2, payload: encodeOuterPayload(res) }));
          // Push one event so sinceSeq tracking is exercised.
          if (path.startsWith("/api/threads")) {
            const ev = await this.session.sealFrame({ streamId: "thread:t1", kind: "event", plaintext: utf8ToBytes(JSON.stringify({ type: "event", threadId: "t1", seq: 7, text: "hello" })) });
            sock.deliver(JSON.stringify({ type: "relay", room: this.room, from: "host", to: "client", frameSeq: 3, payload: encodeOuterPayload(ev) }));
          }
        });
        this.hostSendChain = sendTask.catch(() => undefined);
        await sendTask;
      }
    } catch { /* drop tampered frames */ }
  }

  async respondInit(sock: FakeSocket, init: HandshakeInit): Promise<void> {
    this.initCount += 1;
    if (this.ignoreInits) return;
    if (this.rejectInitCode) {
      this.deliverHostError(sock, this.rejectInitCode);
      return;
    }
    if (this.hostIdentity === null) this.hostIdentity = await generateIdentityKeyPair();
    if (this.hostPubB64 === null) {
      this.hostPubB64 = bytesToBase64Url(await exportIdentityPublicSpki(this.hostIdentity.publicKey));
    }
    this.hostEph = await generateEphemeralEcdhKeyPair();
    this.hostNonce = generateNonce();
    const transcript = buildHandshakeTranscript({
      roomId: init.roomId, epoch: init.epoch,
      hostEphPub: this.hostEph.publicKeyRaw, clientEphPub: base64UrlToBytes(init.ephPub),
      hostNonce: this.hostNonce, clientNonce: base64UrlToBytes(init.nonce),
    });
    const hash = await sha256(transcript);
    const shared = await deriveEcdhSharedBits(this.hostEph.privateKey, base64UrlToBytes(init.ephPub));
    const pairCode = this.pairCodeForHandshake;
    const keys = await deriveSessionKeys({
      sharedBits: shared, transcriptHash: hash, ...(pairCode ? { pairCode } : {}),
    });
    const confirm = this.tamperConfirm
      ? "AAAA"
      : await computeKeyConfirmation(keys.confirm, hash, "host");
    const resp: HandshakeResp = {
      type: "handshake-resp", v: 1, suite: "p256-hkdf-sha256-aes256gcm", roomId: init.roomId, epoch: init.epoch, role: "host",
      senderPub: this.hostPubB64,
      ephPub: bytesToBase64Url(this.hostEph.publicKeyRaw), nonce: bytesToBase64Url(this.hostNonce),
      sig: bytesToBase64Url(await signBytes(this.hostIdentity.privateKey, transcript)),
      confirm,
    };
    this.pairCodeForHandshake = null;
    this.session = new E2eeSession({ role: "host", epoch: init.epoch, keys });
    const payload = JSON.stringify(resp);
    this.sentHandshakePayloads.push(payload);
    sock.deliver(JSON.stringify({ type: "relay", room: this.room, from: "host", to: "client", frameSeq: 1, payload }));
  }

  async revoke(sock: FakeSocket): Promise<void> {
    sock.deliver(JSON.stringify({ type: "error", code: "revoked", message: "device revoked" }));
  }
}

interface ScheduledTimer { id: number; cb: () => void; ms: number; cleared: boolean }

class TimerHarness {
  readonly timers: ScheduledTimer[] = [];
  private seq = 0;
  readonly setTimer = (cb: () => void, ms: number): unknown => {
    const timer: ScheduledTimer = { id: ++this.seq, cb, ms, cleared: false };
    this.timers.push(timer);
    return timer.id;
  };
  readonly clearTimer = (handle: unknown): void => {
    const timer = this.timers.find((t) => t.id === handle);
    if (timer) timer.cleared = true;
  };
  find(ms: number): ScheduledTimer[] {
    return this.timers.filter((t) => !t.cleared && t.ms === ms);
  }
  active(): ScheduledTimer[] {
    return this.timers.filter((t) => !t.cleared);
  }
  fireNext(ms: number): boolean {
    const timer = this.find(ms)[0];
    if (!timer) return false;
    timer.cleared = true;
    timer.cb();
    return true;
  }
}

const pause = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await pause(5);
  }
}

async function makePinnedHost(options: { hostOnline?: boolean; epoch?: number } = {}) {
  const pairCode = generatePairCode();
  const room = generateRoomId();
  const hostIdentity = await generateIdentityKeyPair();
  const hostPub = bytesToBase64Url(await exportIdentityPublicSpki(hostIdentity.publicKey));
  const host = new FakeHost(pairCode, room);
  host.hostIdentity = hostIdentity;
  host.hostPubB64 = hostPub;
  host.hostOnline = options.hostOnline ?? true;
  host.epoch = options.epoch ?? 0;
  return { host, room, pairCode, hostPub, hostIdentity };
}

function pairingLinkFor(fixture: { host: FakeHost; room: string; hostPub: string; pairCode: string }, epoch = fixture.host.epoch): string {
  return formatPairingLink({
    relay: "ws://127.0.0.1:4317/room",
    room: fixture.room,
    hostPub: fixture.hostPub,
    pairCode: fixture.pairCode,
    sas: "123456",
    epoch,
  });
}

function createTestClient(
  host: FakeHost,
  options: {
    secure?: InMemorySecureStorage;
    meta?: ReturnType<typeof createMemoryMetaStorage>;
    timers?: TimerHarness;
    connectTimeoutMs?: number;
    keepaliveIntervalMs?: number;
    keepaliveTimeoutMs?: number;
  } = {},
) {
  const sockets: FakeSocket[] = [];
  const secure = options.secure ?? new InMemorySecureStorage();
  const meta = options.meta ?? createMemoryMetaStorage();
  const timers = options.timers ?? new TimerHarness();
  const client = new RelayClient({
    secureStorage: secure,
    metaStorage: meta,
    webSocketFactory: () => {
      const socket = new FakeSocket(host);
      sockets.push(socket);
      return socket;
    },
    random: () => 0.5,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    ...(options.connectTimeoutMs !== undefined ? { connectTimeoutMs: options.connectTimeoutMs } : {}),
    ...(options.keepaliveIntervalMs !== undefined ? { keepaliveIntervalMs: options.keepaliveIntervalMs } : {}),
    ...(options.keepaliveTimeoutMs !== undefined ? { keepaliveTimeoutMs: options.keepaliveTimeoutMs } : {}),
  });
  return { client, sockets, secure, meta, timers };
}

describe("RelayClient (mock WS host)", () => {
  it("pair -> handshake -> RPC -> sinceSeq event, pairCode never on wire", async () => {
    const pairCode = generatePairCode();
    const room = generateRoomId();
    const host = new FakeHost(pairCode, room);
    // Capture the host public key the host will actually pin by intercepting creation:
    let pinnedHostPub = "";
    const orig = host.respondInit.bind(host);
    host.respondInit = async (sock, init) => {
      await orig(sock, init);
      pinnedHostPub = (host as unknown as { hostPubB64: string }).hostPubB64;
    };
    const secure = new InMemorySecureStorage();
    const meta = createMemoryMetaStorage();
    let sockRef: FakeSocket | null = null;
    const client = new RelayClient({
      secureStorage: secure, metaStorage: meta,
      webSocketFactory: () => { sockRef = new FakeSocket(host); return sockRef; },
      random: () => 0.5,
    });
    const hostIdentity = await generateIdentityKeyPair();
    host.hostIdentity = hostIdentity;
    const hostPub = bytesToBase64Url(await exportIdentityPublicSpki(hostIdentity.publicKey));
    let isFirstHandshake = true;
    host.respondInit = async (sock, init) => {
      const hsPairCode = isFirstHandshake ? pairCode : undefined;
      isFirstHandshake = false;
      host.hostEph = await generateEphemeralEcdhKeyPair();
      host.hostNonce = generateNonce();
      const transcript = buildHandshakeTranscript({ roomId: init.roomId, epoch: init.epoch, hostEphPub: host.hostEph.publicKeyRaw, clientEphPub: base64UrlToBytes(init.ephPub), hostNonce: host.hostNonce, clientNonce: base64UrlToBytes(init.nonce) });
      const hash = await sha256(transcript);
      const shared = await deriveEcdhSharedBits(host.hostEph.privateKey, base64UrlToBytes(init.ephPub));
      const keys = await deriveSessionKeys({ sharedBits: shared, transcriptHash: hash, ...(hsPairCode ? { pairCode: hsPairCode } : {}) });
      const resp: HandshakeResp = { type: "handshake-resp", v: 1, suite: "p256-hkdf-sha256-aes256gcm", roomId: init.roomId, epoch: init.epoch, role: "host", senderPub: hostPub, ephPub: bytesToBase64Url(host.hostEph.publicKeyRaw), nonce: bytesToBase64Url(host.hostNonce), sig: bytesToBase64Url(await signBytes(hostIdentity.privateKey, transcript)), confirm: await computeKeyConfirmation(keys.confirm, hash, "host") };
      host.session = new E2eeSession({ role: "host", epoch: init.epoch, keys });
      sock.deliver(JSON.stringify({ type: "relay", room, from: "host", to: "client", frameSeq: 1, payload: JSON.stringify(resp) }));
    };
    void pinnedHostPub;

    const link = formatPairingLink({ relay: "ws://127.0.0.1:4317/room", room, hostPub, pairCode, sas: "123456", epoch: 0 });
    const events: Array<{ kind: string; seq?: number }> = [];
    client.onEvent((e) => events.push({ kind: e.kind, ...(e.seq !== undefined ? { seq: e.seq } : {}) }));
    await client.pair(link);
    expect(client.state).toBe("connected");
    expect(client.paired).toBe(true);
    expect(client.sas).toMatch(/^\d{6}$/);
    expect(host.sawPairCodeInOuter).toBe(false);
    expect(await secure.keys()).not.toContain("noodlecup-mobile:pending-pair-code");

    const rpc = await client.request("GET", "/api/threads");
    expect(rpc.status).toBe(200);
    await new Promise((r) => setTimeout(r, 10));
    expect(events.some((e) => e.seq === 7)).toBe(true);
    expect(client.lastSeqForThread("t1")).toBe(7);

    const rtt = await client.pingRtt();
    expect(typeof rtt === "number" || rtt === null).toBe(true);

    // Offline queue: non-idempotent kinds rejected.
    expect(() => client.enqueueOfflineAction("permission-decision", {})).toThrow(/not idempotent/);
    expect(() => client.enqueueOfflineAction("note-draft", { method: "POST", path: "/api/notes", body: {} })).not.toThrow();

    // Revoke from host side.
    const states: string[] = [];
    client.onStatus((s) => states.push(s));
    await host.revoke(sockRef as unknown as FakeSocket);
    expect(client.state).toBe("revoked");
    expect(states).toContain("revoked");
    client.disconnect();
  });

  it("backoff grows and caps near 30s", () => {
    expect(backoffDelayMs(0, () => 0.5)).toBe(500);
    expect(backoffDelayMs(10, () => 0.5)).toBeLessThanOrEqual(37_500);
  });

  it("unpairAndRevoke wipes identity", async () => {
    const client = new RelayClient({ secureStorage: new InMemorySecureStorage(), metaStorage: createMemoryMetaStorage(), random: () => 0.5 });
    await client.unpairAndRevoke();
    expect(client.state).toBe("unpaired");
    expect(client.diagnostics().paired).toBe(false);
  });

  it("reconnects after full restart using persisted identity without exportKey error", async () => {
    const pairCode = generatePairCode();
    const room = generateRoomId();
    const hostIdentity = await generateIdentityKeyPair();
    const hostPub = bytesToBase64Url(await exportIdentityPublicSpki(hostIdentity.publicKey));
    const host = new FakeHost(pairCode, room);
    host.hostIdentity = hostIdentity;
    let isFirstHandshake = true;
    host.respondInit = async (sock, init) => {
      const hsPairCode = isFirstHandshake ? pairCode : undefined;
      isFirstHandshake = false;
      host.hostEph = await generateEphemeralEcdhKeyPair();
      host.hostNonce = generateNonce();
      const transcript = buildHandshakeTranscript({ roomId: init.roomId, epoch: init.epoch, hostEphPub: host.hostEph.publicKeyRaw, clientEphPub: base64UrlToBytes(init.ephPub), hostNonce: host.hostNonce, clientNonce: base64UrlToBytes(init.nonce) });
      const hash = await sha256(transcript);
      const shared = await deriveEcdhSharedBits(host.hostEph.privateKey, base64UrlToBytes(init.ephPub));
      const keys = await deriveSessionKeys({ sharedBits: shared, transcriptHash: hash, ...(hsPairCode ? { pairCode: hsPairCode } : {}) });
      const resp: HandshakeResp = { type: "handshake-resp", v: 1, suite: "p256-hkdf-sha256-aes256gcm", roomId: init.roomId, epoch: init.epoch, role: "host", senderPub: hostPub, ephPub: bytesToBase64Url(host.hostEph.publicKeyRaw), nonce: bytesToBase64Url(host.hostNonce), sig: bytesToBase64Url(await signBytes(hostIdentity.privateKey, transcript)), confirm: await computeKeyConfirmation(keys.confirm, hash, "host") };
      host.session = new E2eeSession({ role: "host", epoch: init.epoch, keys });
      sock.deliver(JSON.stringify({ type: "relay", room, from: "host", to: "client", frameSeq: 1, payload: JSON.stringify(resp) }));
    };

    const secure = new InMemorySecureStorage();
    const meta = createMemoryMetaStorage();
    const link = formatPairingLink({ relay: "ws://127.0.0.1:4317/room", room, hostPub, pairCode, sas: "123456", epoch: 0 });

    // Session 1: fresh pair.
    const first = new RelayClient({
      secureStorage: secure, metaStorage: meta,
      webSocketFactory: () => new FakeSocket(host),
      random: () => 0.5,
    });
    await first.pair(link);
    expect(first.state).toBe("connected");
    first.disconnect();
    host.session = null;

    // Session 2: brand-new RelayClient instance simulating full app kill + restart.
    const restarted = new RelayClient({
      secureStorage: secure, metaStorage: meta,
      webSocketFactory: () => new FakeSocket(host),
      random: () => 0.5,
    });
    expect(restarted.isPaired).toBe(true);
    await restarted.connect();
    expect(restarted.state).toBe("connected");
    restarted.disconnect();
  });

  it("handshake helpers sanity (host sig verify path used by client)", async () => {
    const a = await generateIdentityKeyPair();
    const pub = await importIdentityPublicSpki(await exportIdentityPublicSpki(a.publicKey));
    const sig = await signBytes(a.privateKey, utf8ToBytes("x"));
    expect(await verifyBytes(pub, sig, utf8ToBytes("x"))).toBe(true);
  });

  it("re-pair resets runtime state, adopts link epoch, closes old socket, ignores stale callbacks", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const timers = new TimerHarness();
    const { client, sockets, secure, meta } = createTestClient(fixture.host, { timers });

    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    expect(client.epoch).toBe(0);
    const deviceId = client.deviceId;
    const identityBefore = await secure.get(IDENTITY_PRIVATE_JWK_KEY);
    expect(deviceId).toBeTruthy();
    expect(identityBefore).toBeTruthy();

    const oldSocket = sockets[0]!;
    expect(oldSocket.closed).toBe(false);

    const pairCode2 = generatePairCode();
    fixture.host.epoch = 1;
    fixture.host.setPairingSecret(pairCode2);
    const link2 = pairingLinkFor({ ...fixture, pairCode: pairCode2 }, 1);

    await client.pair(link2);
    expect(sockets.length).toBe(2);
    expect(oldSocket.closed).toBe(true);
    expect(client.state).toBe("connected");
    expect(client.paired).toBe(true);
    expect(client.epoch).toBe(1);
    expect(meta.get("noodlecup-mobile:epoch")).toBe("1");
    expect(fixture.host.joinEpochs).toEqual([0, 1]);
    expect(fixture.host.initCount).toBe(2);
    expect(client.deviceId).toBe(deviceId);
    expect(await secure.get(IDENTITY_PRIVATE_JWK_KEY)).toBe(identityBefore);

    // Late callbacks from the detached socket must never mutate the new connection.
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));
    oldSocket.onclose?.();
    oldSocket.deliver(JSON.stringify({
      type: "relay", room: fixture.room, from: "host", to: "client", frameSeq: 99,
      payload: JSON.stringify({ type: "error", code: "revoked" }),
    }));
    await pause();
    expect(client.state).toBe("connected");
    expect(client.paired).toBe(true);
    expect(statuses).not.toContain("revoked");
    expect(statuses).not.toContain("reconnecting");
    expect(timers.find(500)).toHaveLength(0);
  });

  it("re-pair cancels a pending reconnect timer from the previous pairing", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const timers = new TimerHarness();
    const { client, sockets } = createTestClient(fixture.host, { timers });
    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");

    sockets[0]!.close();
    expect(client.state).toBe("reconnecting");
    const reconnectTimers = timers.find(500);
    expect(reconnectTimers).toHaveLength(1);
    const oldTimer = reconnectTimers[0]!;

    const pairCode2 = generatePairCode();
    fixture.host.epoch = 1;
    fixture.host.setPairingSecret(pairCode2);
    await client.pair(pairingLinkFor({ ...fixture, pairCode: pairCode2 }, 1));

    expect(oldTimer.cleared).toBe(true);
    expect(timers.find(500)).toHaveLength(0);
    expect(sockets.length).toBe(2);
    expect(client.state).toBe("connected");
    expect(client.epoch).toBe(1);
  });

  it("duplicate joined + peer-status starts exactly one handshake and never revokes", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const { client } = createTestClient(fixture.host);
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));
    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    expect(client.paired).toBe(true);
    expect(fixture.host.initCount).toBe(1);
    expect(fixture.host.confirmCount).toBe(1);
    expect(statuses).not.toContain("revoked");
    expect(statuses).not.toContain("error");
  });

  it("host offline waits for peer-status connected before handshaking", async () => {
    const fixture = await makePinnedHost({ hostOnline: false, epoch: 0 });
    const { client, sockets } = createTestClient(fixture.host);
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));
    let settled: "pending" | "resolved" | "rejected" = "pending";
    let pairError: unknown = null;
    const pairPromise = client.pair(pairingLinkFor(fixture, 0)).then(
      () => { settled = "resolved"; },
      (e) => { settled = "rejected"; pairError = e; },
    );

    await waitFor(() => fixture.host.joinCount === 1);
    await pause();
    expect(fixture.host.initCount).toBe(0);
    expect(client.state).toBe("host_offline");
    expect(settled).toBe("pending");

    const socket = sockets[0]!;
    fixture.host.setHostOnline(socket, true);
    await pairPromise;
    expect(settled).toBe("resolved");
    expect(pairError).toBeNull();
    expect(client.state).toBe("connected");
    expect(fixture.host.initCount).toBe(1);

    fixture.host.sendPeerStatus(socket, true);
    await pause();
    expect(fixture.host.initCount).toBe(1);
    expect(statuses).not.toContain("revoked");
  });

  it("handshake verification failure fails cleanly without revocation or reconnect loop", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    fixture.host.tamperConfirm = true;
    const timers = new TimerHarness();
    const { client, sockets, secure, meta } = createTestClient(fixture.host, { timers });
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));

    let error: unknown = null;
    try {
      await client.pair(pairingLinkFor(fixture, 0));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect(client.state).toBe("error");
    expect(client.paired).toBe(false);
    expect(meta.get("noodlecup-mobile:paired")).toBeNull();
    expect(meta.get("noodlecup-mobile:room")).toBeNull();
    expect(meta.get("noodlecup-mobile:host-pub")).toBeNull();
    expect(meta.get("noodlecup-mobile:sas")).toBeNull();
    expect(meta.get("noodlecup-mobile:epoch")).toBeNull();
    expect(meta.get("noodlecup-mobile:device-id")).toBe(client.deviceId);
    expect(statuses).toContain("error");
    expect(statuses).not.toContain("revoked");
    expect(client.lastError).toBeTruthy();
    expect(client.lastError).not.toContain(fixture.pairCode);
    expect(await secure.get(PENDING_PAIR_CODE_KEY)).toBeNull();
    expect(await secure.get(IDENTITY_PRIVATE_JWK_KEY)).toBeTruthy();
    expect(timers.active().filter((t) => t.ms === 500 || t.ms === 1234)).toHaveLength(0);
    expect(sockets[0]!.closed).toBe(true);
    await pause();
    expect(sockets.length).toBe(1);
  });

  it("unpaired handshake timeout rejects pairing promptly and stops timers", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    fixture.host.ignoreInits = true;
    const timers = new TimerHarness();
    const { client, sockets, meta } = createTestClient(fixture.host, { timers, connectTimeoutMs: 1234 });
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));

    let error: unknown = null;
    const pairPromise = client.pair(pairingLinkFor(fixture, 0)).catch((e) => { error = e; });
    await waitFor(() => fixture.host.initCount >= 1);
    expect(timers.find(1234)).toHaveLength(1);

    expect(timers.fireNext(1234)).toBe(true);
    await pairPromise;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/timed out|timeout/i);
    expect(client.state).toBe("error");
    expect(client.paired).toBe(false);
    expect(meta.get("noodlecup-mobile:paired")).toBeNull();
    expect(statuses).not.toContain("revoked");
    expect(client.lastError).toMatch(/timed out|timeout/i);
    expect(timers.active().filter((t) => t.ms === 1234 || t.ms === 500)).toHaveLength(0);
    expect(sockets[0]!.closed).toBe(true);
    await pause();
    expect(sockets.length).toBe(1);
  });

  it("paired reconnect timeout is transient: keeps pairing and reschedules backoff", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const timers = new TimerHarness();
    const { client, sockets, meta } = createTestClient(fixture.host, { timers, connectTimeoutMs: 7000 });
    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    expect(client.paired).toBe(true);

    fixture.host.ignoreInits = true;
    sockets[0]!.close();
    expect(client.state).toBe("reconnecting");
    expect(client.paired).toBe(true);
    expect(timers.find(500)).toHaveLength(1);
    expect(timers.fireNext(500)).toBe(true);

    await waitFor(() => sockets.length === 2 && fixture.host.joinCount === 2);
    const secondSocket = sockets[1]!;
    expect(client.paired).toBe(true);
    expect(meta.get("noodlecup-mobile:paired")).toBe("1");
    expect(fixture.host.initCount).toBe(2);
    expect(timers.find(7000)).toHaveLength(1);

    expect(timers.fireNext(7000)).toBe(true);
    expect(secondSocket.closed).toBe(true);
    expect(client.paired).toBe(true);
    expect(meta.get("noodlecup-mobile:paired")).toBe("1");
    expect(client.state).toBe("reconnecting");
    expect(timers.find(1000)).toHaveLength(1);
    expect(timers.find(7000)).toHaveLength(0);
    expect(timers.find(500)).toHaveLength(0);

    fixture.host.ignoreInits = false;
    expect(timers.fireNext(1000)).toBe(true);
    await waitFor(() => sockets.length === 3 && client.state === "connected");
    expect(client.paired).toBe(true);
    expect(fixture.host.initCount).toBe(3);
  });

  it("cleartext epoch_mismatch during handshake fails promptly without revocation", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    fixture.host.rejectInitCode = "epoch_mismatch";
    const timers = new TimerHarness();
    const { client, sockets, meta } = createTestClient(fixture.host, { timers, connectTimeoutMs: 1234 });
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));

    let error: unknown = null;
    try {
      await client.pair(pairingLinkFor(fixture, 0));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect(client.state).toBe("error");
    expect(client.paired).toBe(false);
    expect(meta.get("noodlecup-mobile:paired")).toBeNull();
    expect(statuses).toContain("error");
    expect(statuses).not.toContain("revoked");
    expect(client.lastError).toMatch(/epoch/i);
    expect(client.lastError).not.toContain(fixture.pairCode);
    expect(timers.active().filter((t) => t.ms === 1234 || t.ms === 500)).toHaveLength(0);
    expect(sockets[0]!.closed).toBe(true);
    expect(fixture.host.initCount).toBe(1);
  });

  it("cleartext pairing_rejected after optimistic session clears session and pairing meta", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    fixture.host.rejectConfirmCode = "pairing_rejected";
    const timers = new TimerHarness();
    const { client, sockets, secure, meta } = createTestClient(fixture.host, { timers, connectTimeoutMs: 1234 });
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));

    let error: unknown = null;
    let settled: "pending" | "resolved" | "rejected" = "pending";
    const pairPromise = client.pair(pairingLinkFor(fixture, 0)).then(
      () => { settled = "resolved"; },
      (e) => { settled = "rejected"; error = e; },
    );
    await pause(80);
    await pairPromise;
    expect(fixture.host.confirmCount).toBe(1);
    expect(settled).toBe("rejected");
    expect(error).toBeInstanceOf(Error);
    expect(client.state).toBe("error");
    expect(client.paired).toBe(false);
    expect(meta.get("noodlecup-mobile:paired")).toBeNull();
    expect(meta.get("noodlecup-mobile:room")).toBeNull();
    expect(statuses).toContain("error");
    expect(statuses).not.toContain("revoked");
    expect(client.lastError).toMatch(/pair/i);
    expect(client.lastError).not.toContain(fixture.pairCode);
    expect(await secure.get(PENDING_PAIR_CODE_KEY)).toBeNull();
    expect(await secure.get(IDENTITY_PRIVATE_JWK_KEY)).toBeTruthy();
    expect(timers.active().filter((t) => t.ms === 1234 || t.ms === 500)).toHaveLength(0);
    expect(sockets[0]!.closed).toBe(true);
    await expect(client.request("GET", "/api/threads")).rejects.toThrow();
    expect(await client.pingRtt()).toBeNull();
  });

  it("outer relay epoch_mismatch rejects an in-flight pairing and stops reconnect", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    fixture.host.ignoreInits = true;
    const timers = new TimerHarness();
    const { client, sockets, meta } = createTestClient(fixture.host, { timers, connectTimeoutMs: 1234 });
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));

    let settled: "pending" | "resolved" | "rejected" = "pending";
    const pairPromise = client.pair(pairingLinkFor(fixture, 0)).then(
      () => { settled = "resolved"; },
      () => { settled = "rejected"; },
    );
    await waitFor(() => fixture.host.joinCount === 1 && fixture.host.initCount >= 1);
    const socket = sockets[0]!;
    socket.deliver(JSON.stringify({ type: "error", code: "epoch_mismatch", message: "stale epoch" }));
    socket.close();
    await pairPromise;

    expect(settled).toBe("rejected");
    expect(client.state).toBe("error");
    expect(client.paired).toBe(false);
    expect(meta.get("noodlecup-mobile:paired")).toBeNull();
    expect(meta.get("noodlecup-mobile:room")).toBeNull();
    expect(statuses).toContain("error");
    expect(statuses).not.toContain("revoked");
    expect(client.lastError).toMatch(/epoch/i);
    expect(timers.active().filter((t) => t.ms === 1234 || t.ms === 500)).toHaveLength(0);
    expect(socket.closed).toBe(true);
    await pause();
    expect(sockets.length).toBe(1);
  });

  it("background epoch eviction clears pairing metadata, exposes lastError, and stops reconnects", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const timers = new TimerHarness();
    const { client, sockets, secure, meta } = createTestClient(fixture.host, { timers });
    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    const deviceId = client.deviceId;
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));

    const socket = sockets[0]!;
    socket.deliver(JSON.stringify({
      type: "error", code: "epoch_mismatch", message: "this connection's epoch is stale",
    }));
    socket.close();
    await waitFor(() => client.state === "error");
    expect(client.paired).toBe(false);
    expect(meta.get("noodlecup-mobile:paired")).toBeNull();
    expect(meta.get("noodlecup-mobile:relay")).toBeNull();
    expect(meta.get("noodlecup-mobile:room")).toBeNull();
    expect(meta.get("noodlecup-mobile:host-pub")).toBeNull();
    expect(meta.get("noodlecup-mobile:sas")).toBeNull();
    expect(meta.get("noodlecup-mobile:epoch")).toBeNull();
    expect(meta.get("noodlecup-mobile:device-id")).toBe(deviceId);
    expect(client.deviceId).toBe(deviceId);
    expect(await secure.get(IDENTITY_PRIVATE_JWK_KEY)).toBeTruthy();
    expect(client.lastError).toMatch(/epoch/i);
    expect(statuses).not.toContain("revoked");
    expect(timers.find(500)).toHaveLength(0);
    await pause();
    expect(sockets.length).toBe(1);
  });

  it("explicit revoked clears pairing state and timers without wiping identity", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const timers = new TimerHarness();
    const { client, sockets, secure, meta } = createTestClient(fixture.host, { timers });
    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    const deviceId = client.deviceId;
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));

    const socket = sockets[0]!;
    socket.deliver(JSON.stringify({
      type: "relay", room: fixture.room, from: "host", to: "client", frameSeq: 77,
      payload: JSON.stringify({ type: "error", code: "revoked" }),
    }));
    await waitFor(() => client.state === "revoked");
    expect(client.paired).toBe(false);
    expect(meta.get("noodlecup-mobile:paired")).toBeNull();
    expect(await secure.get(PENDING_PAIR_CODE_KEY)).toBeNull();
    expect(await secure.get(IDENTITY_PRIVATE_JWK_KEY)).toBeTruthy();
    expect(client.deviceId).toBe(deviceId);
    expect(statuses).toContain("revoked");
    expect(timers.active().filter((t) => t.ms === 500 || t.ms === 1234)).toHaveLength(0);
    socket.close();
    await pause();
    expect(timers.find(500)).toHaveLength(0);
    expect(sockets.length).toBe(1);
  });

  it("host offline clears optimistic session, ignores duplicate handshake-resp, and handshakes once on return", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const timers = new TimerHarness();
    const { client, sockets } = createTestClient(fixture.host, { timers });
    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    expect(fixture.host.initCount).toBe(1);
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));
    const socket = sockets[0]!;
    const duplicateResp = fixture.host.sentHandshakePayloads[0]!;

    fixture.host.setHostOnline(socket, false);
    await waitFor(() => client.state === "host_offline");
    expect(client.paired).toBe(true);

    socket.deliver(JSON.stringify({
      type: "relay", room: fixture.room, from: "host", to: "client", frameSeq: 55,
      payload: duplicateResp,
    }));
    await pause();
    expect(client.state).toBe("host_offline");
    expect(client.paired).toBe(true);
    expect(statuses).not.toContain("revoked");
    expect(statuses).not.toContain("error");

    fixture.host.setHostOnline(socket, true);
    await waitFor(() => client.state === "connected");
    expect(client.paired).toBe(true);
    expect(fixture.host.initCount).toBe(2);
    expect(fixture.host.confirmCount).toBe(2);
    expect(statuses).not.toContain("revoked");
  });

  it("sends static keepalive ping, stays connected on pong, and reconnects on timeout without revoking", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const timers = new TimerHarness();
    const { client, sockets, meta } = createTestClient(fixture.host, {
      timers,
      keepaliveIntervalMs: 4000,
      keepaliveTimeoutMs: 1200,
    });
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));

    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    const firstSocket = sockets[0]!;
    expect(timers.find(4000)).toHaveLength(1);

    // First keepalive tick sends exact static ping frame.
    expect(timers.fireNext(4000)).toBe(true);
    expect(firstSocket.sent).toContain('{"type":"ping"}');
    expect(timers.find(1200)).toHaveLength(1);

    // Inbound pong cancels timeout and schedules next keepalive interval.
    firstSocket.deliver('{"type":"pong"}');
    expect(timers.find(1200)).toHaveLength(0);
    expect(client.state).toBe("connected");
    expect(timers.find(4000)).toHaveLength(1);

    // Next ping times out -> transient reconnect (paired preserved, never revoked).
    expect(timers.fireNext(4000)).toBe(true);
    expect(timers.find(1200)).toHaveLength(1);
    expect(timers.fireNext(1200)).toBe(true);
    expect(firstSocket.closed).toBe(true);
    expect(client.paired).toBe(true);
    expect(meta.get("noodlecup-mobile:paired")).toBe("1");
    expect(client.state).toBe("reconnecting");
    expect(statuses).not.toContain("revoked");
    expect(timers.find(500)).toHaveLength(1);

    // Reconnect succeeds cleanly.
    expect(timers.fireNext(500)).toBe(true);
    await waitFor(() => sockets.length === 2 && client.state === "connected");
    expect(client.paired).toBe(true);
    client.disconnect();
  });

  it("clears keepalive timers cleanly on disconnect() and unpairAndRevoke()", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const timers = new TimerHarness();
    const { client } = createTestClient(fixture.host, {
      timers,
      keepaliveIntervalMs: 4000,
      keepaliveTimeoutMs: 1200,
    });

    await client.pair(pairingLinkFor(fixture, 0));
    expect(timers.find(4000)).toHaveLength(1);
    client.disconnect();
    expect(timers.find(4000)).toHaveLength(0);
    expect(timers.find(1200)).toHaveLength(0);

    await client.connect();
    expect(client.state).toBe("connected");
    expect(timers.find(4000)).toHaveLength(1);
    await client.unpairAndRevoke();
    expect(timers.find(4000)).toHaveLength(0);
    expect(timers.find(1200)).toHaveLength(0);
    expect(client.state).toBe("unpaired");
  });

  it("serializes concurrent sealPayload calls so E2EE seq arrives strictly ascending", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const { client, sockets } = createTestClient(fixture.host);
    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    const sock = sockets[0]!;
    const hostSession = fixture.host.session!;
    expect(hostSession).not.toBeNull();

    // Capture every encrypted frame seq sent after handshake in wire order.
    const wireSeqs: number[] = [];
    const origSend = sock.send.bind(sock);
    sock.send = (data: string) => {
      try {
        const outer = JSON.parse(data) as { type?: string; payload?: string };
        if (outer.type === "relay" && typeof outer.payload === "string") {
          const frame = decodeOuterPayload(outer.payload);
          wireSeqs.push(frame.seq);
        }
      } catch { /* ignore cleartext */ }
      origSend(data);
    };

    // Simulate ThreadDetailView send + subscribeThread + load() overlapping.
    const p1 = client.request("POST", "/api/threads/t1/messages", { text: "a".repeat(4000) });
    const p2 = client.subscribeThread("t1");
    const p3 = client.request("GET", "/api/threads");
    const p4 = client.request("GET", "/api/threads/t1/events?afterSeq=0&limit=200");

    await Promise.all([p1, p2, p3, p4]);
    expect(wireSeqs.length).toBe(4);
    for (let i = 1; i < wireSeqs.length; i += 1) {
      expect(wireSeqs[i]!).toBe(wireSeqs[i - 1]! + 1);
    }

    client.disconnect();
  });

  it("isolates throwing event listeners and keeps pairing on transient rate_limited/frame_too_large errors", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const { client, sockets } = createTestClient(fixture.host);
    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    const sock = sockets[0]!;

    client.onEvent(() => { throw new Error("boom in UI listener"); });

    // Deliver a valid encrypted event — throwing listener must not fail the connection.
    const hostSession = fixture.host.session!;
    const frame = await hostSession.sealFrame({
      streamId: "t1",
      kind: "event",
      plaintext: utf8ToBytes(JSON.stringify({ type: "thread_event", threadId: "t1", seq: 1 })),
    });
    sock.deliver(JSON.stringify({
      type: "relay", room: fixture.room, from: "host", to: "client", frameSeq: 900,
      payload: encodeOuterPayload(frame),
    }));
    await waitFor(() => true);
    await new Promise((r) => setTimeout(r, 10));
    expect(client.state).toBe("connected");
    expect(client.paired).toBe(true);

    // Transient outer-relay limits preserve pairing and stay connected.
    sock.deliver(JSON.stringify({ type: "error", code: "rate_limited", message: "slow down" }));
    sock.deliver(JSON.stringify({ type: "error", code: "frame_too_large", message: "too big" }));
    await new Promise((r) => setTimeout(r, 10));
    expect(client.state).toBe("connected");
    expect(client.paired).toBe(true);
    expect(client.lastError).toMatch(/too large/i);

    client.disconnect();
  });

  it("unwraps event-batch and event replay frames and advances lastSeqForThread", async () => {
    const fixture = await makePinnedHost({ epoch: 0 });
    const { client, sockets } = createTestClient(fixture.host);
    await client.pair(pairingLinkFor(fixture, 0));
    expect(client.state).toBe("connected");
    const sock = sockets[0]!;
    const hostSession = fixture.host.session!;

    const received: Array<{ kind: string; threadId?: string; seq?: number; payload: unknown }> = [];
    client.onEvent((e) => {
      received.push({ kind: e.kind, threadId: e.threadId, seq: e.seq, payload: e.payload });
    });

    const rec1 = { id: "e1", threadId: "t-batch", seq: 2, type: "user_message", payloadJson: JSON.stringify({ type: "user_message", text: "hi" }), createdAt: 100 };
    const rec2 = { id: "e2", threadId: "t-batch", seq: 3, type: "assistant_delta", payloadJson: JSON.stringify({ type: "assistant_delta", text: "hello" }), createdAt: 101 };
    const batchFrame = await hostSession.sealFrame({
      streamId: "t-batch",
      kind: "event",
      plaintext: utf8ToBytes(JSON.stringify({ type: "event-batch", events: [rec1, rec2, "ignore-non-object"] })),
    });
    sock.deliver(JSON.stringify({
      type: "relay", room: fixture.room, from: "host", to: "client", frameSeq: 901,
      payload: encodeOuterPayload(batchFrame),
    }));

    const rec3 = { id: "e3", threadId: "t-batch", seq: 4, type: "status", payloadJson: JSON.stringify({ type: "status", status: "idle" }), createdAt: 102 };
    const replayFrame = await hostSession.sealFrame({
      streamId: "dev1",
      kind: "event",
      plaintext: utf8ToBytes(JSON.stringify({ type: "event", record: rec3 })),
    });
    sock.deliver(JSON.stringify({
      type: "relay", room: fixture.room, from: "host", to: "client", frameSeq: 902,
      payload: encodeOuterPayload(replayFrame),
    }));

    await waitFor(() => received.length === 3);
    expect(received.map((r) => [r.kind, r.threadId, r.seq])).toEqual([
      ["user_message", "t-batch", 2],
      ["assistant_delta", "t-batch", 3],
      ["status", "t-batch", 4],
    ]);
    expect(received[0]!.payload).toEqual(rec1);
    expect(received[2]!.payload).toEqual(rec3);
    expect(client.lastSeqForThread("t-batch")).toBe(4);

    client.disconnect();
  });
});
