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
import { InMemorySecureStorage, createMemoryMetaStorage } from "./secureStorage.js";

/** Minimal fake host + relay speaking the outer/inner protocol (host side). */
class FakeSocket implements WebSocketLike {
  onopen: WebSocketLike["onopen"] = null;
  onmessage: WebSocketLike["onmessage"] = null;
  onclose: WebSocketLike["onclose"] = null;
  onerror: WebSocketLike["onerror"] = null;
  hostValue: FakeHost;
  closed = false;
  constructor(host: FakeHost) { this.hostValue = host; queueMicrotask(() => this.onopen?.()); }
  send(data: string): void { void this.hostValue.handleFromClient(this, data); }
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
  constructor(pairCode: string, room: string) { this.pairCode = pairCode; this.room = room; }

  async handleFromClient(sock: FakeSocket, data: string): Promise<void> {
    if (this.pairCode && data.includes(this.pairCode)) this.sawPairCodeInOuter = true;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(data) as Record<string, unknown>; } catch { return; }
    if (msg.type === "join") { sock.deliver(JSON.stringify({ type: "joined", room: this.room, role: "client", epoch: this.epoch, peerPresent: true })); return; }
    if (msg.type !== "relay") return;
    const payload = String(msg.payload ?? "");
    if (!this.session) {
      let hs: Record<string, unknown> | null = null;
      try { hs = JSON.parse(payload) as Record<string, unknown>; } catch { return; }
      if (hs?.type === "handshake-init") { await this.respondInit(sock, hs as unknown as HandshakeInit); return; }
      if (hs?.type === "handshake-confirm") {
        // Session already created at resp time (keys mirror client's).
        return;
      }
      return;
    }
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
        const res = await this.session.sealFrame({ streamId: `rpc:${correlationId}`, kind: "rpc-res", plaintext: utf8ToBytes(JSON.stringify({ type: "rpc-res", correlationId, status: 200, body: { ok: true, path: p.path } })) });
        sock.deliver(JSON.stringify({ type: "relay", room: this.room, from: "host", to: "client", frameSeq: 2, payload: encodeOuterPayload(res) }));
        // Push one event so sinceSeq tracking is exercised.
        if (String(p.path).startsWith("/api/threads")) {
          const ev = await this.session.sealFrame({ streamId: "thread:t1", kind: "event", plaintext: utf8ToBytes(JSON.stringify({ type: "event", threadId: "t1", seq: 7, text: "hello" })) });
          sock.deliver(JSON.stringify({ type: "relay", room: this.room, from: "host", to: "client", frameSeq: 3, payload: encodeOuterPayload(ev) }));
        }
      }
    } catch { /* drop tampered frames */ }
  }

  async respondInit(sock: FakeSocket, init: HandshakeInit): Promise<void> {
    this.hostIdentity = await generateIdentityKeyPair();
    this.hostEph = await generateEphemeralEcdhKeyPair();
    this.hostNonce = generateNonce();
    const transcript = buildHandshakeTranscript({
      roomId: init.roomId, epoch: init.epoch,
      hostEphPub: this.hostEph.publicKeyRaw, clientEphPub: base64UrlToBytes(init.ephPub),
      hostNonce: this.hostNonce, clientNonce: base64UrlToBytes(init.nonce),
    });
    const hash = await sha256(transcript);
    const shared = await deriveEcdhSharedBits(this.hostEph.privateKey, base64UrlToBytes(init.ephPub));
    const keys = await deriveSessionKeys({ sharedBits: shared, transcriptHash: hash, pairCode: this.pairCode });
    const resp: HandshakeResp = {
      type: "handshake-resp", v: 1, suite: "p256-hkdf-sha256-aes256gcm", roomId: init.roomId, epoch: init.epoch, role: "host",
      senderPub: bytesToBase64Url(await exportIdentityPublicSpki(this.hostIdentity.publicKey)),
      ephPub: bytesToBase64Url(this.hostEph.publicKeyRaw), nonce: bytesToBase64Url(this.hostNonce),
      sig: bytesToBase64Url(await signBytes(this.hostIdentity.privateKey, transcript)),
      confirm: await computeKeyConfirmation(keys.confirm, hash, "host"),
    };
    // stash pinned host pub + session for the test assertions
    (this as unknown as { hostPubB64: string }).hostPubB64 = resp.senderPub;
    this.session = new E2eeSession({ role: "host", epoch: init.epoch, keys });
    sock.deliver(JSON.stringify({ type: "relay", room: this.room, from: "host", to: "client", frameSeq: 1, payload: JSON.stringify(resp) }));
  }

  async revoke(sock: FakeSocket): Promise<void> {
    sock.deliver(JSON.stringify({ type: "error", code: "revoked", message: "device revoked" }));
  }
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
    host.respondInit = async (sock, init) => {
      host.hostEph = await generateEphemeralEcdhKeyPair();
      host.hostNonce = generateNonce();
      const transcript = buildHandshakeTranscript({ roomId: init.roomId, epoch: init.epoch, hostEphPub: host.hostEph.publicKeyRaw, clientEphPub: base64UrlToBytes(init.ephPub), hostNonce: host.hostNonce, clientNonce: base64UrlToBytes(init.nonce) });
      const hash = await sha256(transcript);
      const shared = await deriveEcdhSharedBits(host.hostEph.privateKey, base64UrlToBytes(init.ephPub));
      const keys = await deriveSessionKeys({ sharedBits: shared, transcriptHash: hash, pairCode });
      const resp: HandshakeResp = { type: "handshake-resp", v: 1, suite: "p256-hkdf-sha256-aes256gcm", roomId: init.roomId, epoch: init.epoch, role: "host", senderPub: hostPub, ephPub: bytesToBase64Url(host.hostEph.publicKeyRaw), nonce: bytesToBase64Url(host.hostNonce), sig: bytesToBase64Url(await signBytes(hostIdentity.privateKey, transcript)), confirm: await computeKeyConfirmation(keys.confirm, hash, "host") };
      host.session = new E2eeSession({ role: "host", epoch: init.epoch, keys });
      sock.deliver(JSON.stringify({ type: "relay", room, from: "host", to: "client", frameSeq: 1, payload: JSON.stringify(resp) }));
    };
    void pinnedHostPub;

    const link = formatPairingLink({ relay: "ws://127.0.0.1:4317/room", room, hostPub, pairCode, sas: "123456" });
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

  it("handshake helpers sanity (host sig verify path used by client)", async () => {
    const a = await generateIdentityKeyPair();
    const pub = await importIdentityPublicSpki(await exportIdentityPublicSpki(a.publicKey));
    const sig = await signBytes(a.privateKey, utf8ToBytes("x"));
    expect(await verifyBytes(pub, sig, utf8ToBytes("x"))).toBe(true);
  });
});
