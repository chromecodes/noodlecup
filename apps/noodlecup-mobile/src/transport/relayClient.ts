/**
 * E2EE WebSocket relay client for Noodlecup Mobile, built on
 * `@noodlecup/relay-protocol` (P-256 ECDH + HKDF + AES-256-GCM, signed
 * transcript, key confirmation incl. one-time pairCode at first pairing).
 * Pair once via QR, then reconnect forever (until revoked) with exponential
 * backoff + jitter and `sinceSeq` resume. The relay only ever sees opaque
 * ciphertext (handshake public values excepted).
 */
import {
  E2eeSession,
  OutboundQueue,
  StreamCoalescer,
  RELAY_CRYPTO_SUITE,
  RELAY_PROTOCOL_VERSION,
  buildHandshakeTranscript,
  bytesToBase64Url,
  base64UrlToBytes,
  computeKeyConfirmation,
  decodeOuterPayload,
  deriveEcdhSharedBits,
  deriveSasCode,
  deriveSessionKeys,
  encodeOuterPayload,
  evaluateResumeCursor,
  exportIdentityPrivateJwk,
  exportIdentityPublicSpki,
  generateDeviceId,
  generateEphemeralEcdhKeyPair,
  generateIdentityKeyPair,
  generateNonce,
  importIdentityPrivateJwk,
  importIdentityPublicSpki,
  parsePairingLink,
  sha256,
  signBytes,
  utf8ToBytes,
  verifyBytes,
  verifyKeyConfirmation,
  type IdentityKeyPair,
  type PairingLinkPayload,
  type ResumeDecision,
} from "@noodlecup/relay-protocol";
import {
  IDENTITY_PRIVATE_JWK_KEY,
  PENDING_PAIR_CODE_KEY,
  createLocalMetaStorage,
  createMemoryMetaStorage,
  type MetaStorageAdapter,
  type SecureStorageAdapter,
  InMemorySecureStorage,
} from "./secureStorage.js";

export type RelayConnectionState =
  | "unpaired" | "connecting" | "handshaking" | "connected"
  | "reconnecting" | "host_offline" | "revoked" | "error";

export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type WebSocketFactory = (url: string) => WebSocketLike;

export interface RelayRpcResponse { status: number; body: unknown }
export interface RelayEvent {
  kind: string;
  streamId: string;
  threadId?: string;
  seq?: number;
  payload: unknown;
  raw: unknown;
}

export interface RelayClientOptions {
  secureStorage?: SecureStorageAdapter;
  metaStorage?: MetaStorageAdapter;
  webSocketFactory?: WebSocketFactory;
  /** Injectable random for backoff jitter (tests). */
  random?: () => number;
  /** Injectable timers (tests). */
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  requestTimeoutMs?: number;
}

const META = {
  deviceId: "noodlecup-mobile:device-id",
  relay: "noodlecup-mobile:relay",
  room: "noodlecup-mobile:room",
  hostPub: "noodlecup-mobile:host-pub",
  identityPub: "noodlecup-mobile:identity-pub",
  paired: "noodlecup-mobile:paired",
  sas: "noodlecup-mobile:sas",
  epoch: "noodlecup-mobile:epoch",
} as const;

/** Exponential backoff with jitter, capped at 30s (blueprint §2.5). */
export function backoffDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, 500 * 2 ** Math.max(0, attempt));
  const jitter = base * 0.25 * (random() * 2 - 1);
  return Math.max(100, Math.round(base + jitter));
}

interface PendingRpc { resolve: (r: RelayRpcResponse) => void; reject: (e: Error) => void; timer: unknown }
interface HandshakeState {
  eph: Awaited<ReturnType<typeof generateEphemeralEcdhKeyPair>>;
  clientNonce: Uint8Array;
  epoch: number;
}

export class RelayClient {
  state: RelayConnectionState = "unpaired";
  epoch = 0;
  lastTransportSeq = -1;
  lastRttMs: number | null = null;
  reconnectCount = 0;
  sas: string | null = null;
  deviceId: string | null = null;
  relayUrl: string | null = null;
  roomId: string | null = null;
  paired = false;

  private readonly secure: SecureStorageAdapter;
  private readonly meta: MetaStorageAdapter;
  private readonly wsFactory: WebSocketFactory;
  private readonly random: () => number;
  private readonly setTimer: (cb: () => void, ms: number) => unknown;
  private readonly clearTimerFn: (h: unknown) => void;
  private readonly requestTimeoutMs: number;

  private ws: WebSocketLike | null = null;
  private session: E2eeSession | null = null;
  private identity: IdentityKeyPair | null = null;
  private handshake: HandshakeState | null = null;
  private frameSeq = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: unknown = null;
  private manualClose = false;
  private pendingPairCode: string | null = null;
  private hostPubBase64Url: string | null = null;
  private readonly pendingRpc = new Map<string, PendingRpc>();
  private readonly statusListeners = new Set<(s: RelayConnectionState) => void>();
  private readonly eventListeners = new Set<(e: RelayEvent) => void>();
  private readonly threadSeq = new Map<string, number>();
  readonly outboundQueue = new OutboundQueue();
  private readonly coalescer: StreamCoalescer;
  private pingInFlight: { startedAt: number; resolve: (ms: number | null) => void } | null = null;
  private connectPromise: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(options: RelayClientOptions = {}) {
    this.secure = options.secureStorage ?? new InMemorySecureStorage();
    this.meta = options.metaStorage ?? (typeof localStorage !== "undefined" ? createLocalMetaStorage() : createMemoryMetaStorage());
    this.wsFactory = options.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
    this.random = options.random ?? Math.random;
    this.setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimerFn = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.coalescer = new StreamCoalescer({
      clock: {
        now: () => Date.now(),
        setTimer: (cb, ms) => setTimeout(cb, ms),
        clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      },
      onFlush: (batches) => {
        for (const b of batches) {
          const text = b.items.map((i) => new TextDecoder().decode(i.payload)).join("");
          this.emitEvent({ kind: "chunk", streamId: b.streamId, payload: text, raw: text });
        }
      },
    });
    this.restoreMeta();
  }

  private restoreMeta(): void {
    this.deviceId = this.meta.get(META.deviceId);
    this.relayUrl = this.meta.get(META.relay);
    this.roomId = this.meta.get(META.room);
    this.hostPubBase64Url = this.meta.get(META.hostPub);
    this.sas = this.meta.get(META.sas);
    const ep = this.meta.get(META.epoch);
    this.epoch = ep ? Number(ep) || 0 : 0;
    this.paired = this.meta.get(META.paired) === "1";
    if (this.paired) this.state = "connecting";
  }

  get isPaired(): boolean { return this.paired; }
  get sinceSeq(): number { return Math.max(0, ...this.threadSeq.values()); }
  lastSeqForThread(threadId: string): number { return this.threadSeq.get(threadId) ?? 0; }

  onStatus(cb: (s: RelayConnectionState) => void): () => void {
    this.statusListeners.add(cb);
    return () => { this.statusListeners.delete(cb); };
  }
  onEvent(cb: (e: RelayEvent) => void): () => void {
    this.eventListeners.add(cb);
    return () => { this.eventListeners.delete(cb); };
  }
  private setState(s: RelayConnectionState): void {
    this.state = s;
    for (const cb of this.statusListeners) cb(s);
  }
  private emitEvent(e: RelayEvent): void {
    if (e.threadId && typeof e.seq === "number") {
      const prev = this.threadSeq.get(e.threadId) ?? 0;
      if (e.seq > prev) this.threadSeq.set(e.threadId, e.seq);
    }
    for (const cb of this.eventListeners) cb(e);
  }

  /** Pair once from a QR pairing link. Secret fragment material only. */
  async pair(link: string): Promise<void> {
    const payload = parsePairingLink(link);
    await this.applyPairing(payload, payload.pairCode);
  }

  private async applyPairing(payload: PairingLinkPayload, pairCode: string | null): Promise<void> {
    this.hostPubBase64Url = payload.hostPub;
    this.relayUrl = payload.relay;
    this.roomId = payload.room;
    this.sas = payload.sas;
    this.pendingPairCode = pairCode;
    if (pairCode) await this.secure.set(PENDING_PAIR_CODE_KEY, pairCode);
    this.meta.set(META.hostPub, payload.hostPub);
    this.meta.set(META.relay, payload.relay);
    this.meta.set(META.room, payload.room);
    this.meta.set(META.sas, payload.sas);
    await this.ensureIdentity();
    await this.openSocket(false);
  }

  /** Reconnect using persisted (non-secret) pairing metadata. Zero re-scan. */
  async connect(): Promise<void> {
    if (!this.paired && !this.pendingPairCode) throw new Error("not paired — scan a pairing QR first");
    await this.ensureIdentity();
    await this.openSocket(false);
  }

  private async ensureIdentity(): Promise<IdentityKeyPair> {
    if (this.identity) return this.identity;
    const existing = await this.secure.get(IDENTITY_PRIVATE_JWK_KEY);
    if (existing) {
      const jwk = JSON.parse(existing) as Parameters<typeof importIdentityPrivateJwk>[0];
      const privateKey = await importIdentityPrivateJwk(jwk);
      // Public key re-derived from stored SPKI (public, kept in meta).
      const pubB64 = this.meta.get(META.identityPub);
      if (!pubB64) throw new Error("identity public key missing from metadata");
      const publicKey = await importIdentityPublicSpki(base64UrlToBytes(pubB64));
      this.identity = { publicKey, privateKey };
    } else {
      this.identity = await generateIdentityKeyPair();
      const jwk = await exportIdentityPrivateJwk(this.identity.privateKey);
      await this.secure.set(IDENTITY_PRIVATE_JWK_KEY, JSON.stringify(jwk));
      const pub = await exportIdentityPublicSpki(this.identity.publicKey);
      this.meta.set(META.identityPub, bytesToBase64Url(pub));
    }
    if (!this.deviceId) {
      this.deviceId = generateDeviceId();
      this.meta.set(META.deviceId, this.deviceId);
    }
    return this.identity;
  }

  private openSocket(isReconnect: boolean): Promise<void> {
    if (!this.relayUrl || !this.roomId || !this.deviceId || !this.hostPubBase64Url) {
      return Promise.reject(new Error("missing pairing metadata"));
    }
    this.manualClose = false;
    this.setState(isReconnect ? "reconnecting" : "connecting");
    return new Promise<void>((resolve, reject) => {
      this.connectPromise = { resolve, reject };
      let ws: WebSocketLike;
      try { ws = this.wsFactory(this.relayUrl as string); } catch (e) { reject(e as Error); return; }
      this.ws = ws;
      ws.onopen = () => { void this.afterOpen(ws); };
      ws.onmessage = (ev) => { void this.onMessage(ev.data); };
      ws.onclose = () => { this.onSocketClose(); };
      ws.onerror = () => { this.setState(this.paired ? "error" : "error"); };
    });
  }

  private async afterOpen(ws: WebSocketLike): Promise<void> {
    if (ws !== this.ws) return;
    this.sendOuter({ type: "join", room: this.roomId, role: "client", epoch: this.epoch, deviceId: this.deviceId ?? undefined });
  }

  private sendOuter(msg: unknown): void { this.ws?.send(JSON.stringify(msg)); }

  private sendRelayPayload(payload: string): void {
    this.frameSeq += 1;
    this.sendOuter({ type: "relay", room: this.roomId, from: "client", to: "host", frameSeq: this.frameSeq, payload });
  }

  private async beginHandshake(): Promise<void> {
    const identity = await this.ensureIdentity();
    const eph = await generateEphemeralEcdhKeyPair();
    const clientNonce = generateNonce();
    this.handshake = { eph, clientNonce, epoch: this.epoch };
    this.setState("handshaking");
    const init = {
      type: "handshake-init", v: RELAY_PROTOCOL_VERSION, suite: RELAY_CRYPTO_SUITE,
      roomId: this.roomId, epoch: this.epoch, role: "client",
      senderPub: bytesToBase64Url(await exportIdentityPublicSpki(identity.publicKey)),
      ephPub: bytesToBase64Url(eph.publicKeyRaw),
      nonce: bytesToBase64Url(clientNonce),
      deviceId: this.deviceId,
    };
    this.sendRelayPayload(JSON.stringify(init));
  }

  private async onMessage(data: unknown): Promise<void> {
    if (typeof data !== "string") return;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(data) as Record<string, unknown>; } catch { return; }
    switch (msg.type) {
      case "joined": {
        if (typeof msg.epoch === "number") { this.epoch = msg.epoch; this.meta.set(META.epoch, String(this.epoch)); }
        if (msg.peerPresent === false && !this.session) this.setState("host_offline");
        await this.beginHandshake();
        return;
      }
      case "peer-status": {
        if (msg.connected === false && this.state === "connected") this.setState("host_offline");
        return;
      }
      case "error": {
        const code = String(msg.code ?? "");
        if (/revok/i.test(code)) { await this.markRevoked(); return; }
        this.setState("error");
        return;
      }
      case "pong": {
        if (this.pingInFlight) {
          this.lastRttMs = Date.now() - this.pingInFlight.startedAt;
          const r = this.pingInFlight.resolve; this.pingInFlight = null; r(this.lastRttMs);
        }
        return;
      }
      case "relay": {
        const payload = typeof msg.payload === "string" ? msg.payload : "";
        await this.onRelayPayload(payload);
        return;
      }
      default: return;
    }
  }

  private async onRelayPayload(payload: string): Promise<void> {
    // Handshake frames travel as JSON payloads (public values only).
    if (!this.session) {
      let hs: Record<string, unknown> | null = null;
      try { hs = JSON.parse(payload) as Record<string, unknown>; } catch { hs = null; }
      if (hs?.type === "handshake-resp") { await this.handleHandshakeResp(hs); return; }
      if (hs?.type === "error" || /revok/i.test(String(hs?.code ?? ""))) { await this.markRevoked(); return; }
    }
    // Encrypted frames: opaque outer payload.
    try {
      const frame = decodeOuterPayload(payload);
      if (!this.session) return;
      const opened = await this.session.openFrame(frame);
      this.lastTransportSeq = opened.header.seq;
      const text = new TextDecoder().decode(opened.plaintext);
      if (opened.header.kind === "chunk") {
        this.coalescer.push({ streamId: opened.header.streamId, kind: "chunk", payload: opened.plaintext });
        return;
      }
      if (opened.header.kind === "pong") {
        if (this.pingInFlight) {
          this.lastRttMs = Date.now() - this.pingInFlight.startedAt;
          const r = this.pingInFlight.resolve; this.pingInFlight = null; r(this.lastRttMs);
        }
        return;
      }
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { parsed = text; }
      this.handleInnerPayload(opened.header.streamId, opened.header.kind, parsed);
    } catch {
      // AEAD/decode failures are dropped silently (anti-replay/tamper surface).
    }
  }

  private handleInnerPayload(streamId: string, kind: string, parsed: unknown): void {
    const p = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
    if (p.type === "rpc-res" && typeof p.correlationId === "string") {
      const pend = this.pendingRpc.get(p.correlationId);
      if (pend) {
        this.pendingRpc.delete(p.correlationId);
        this.clearTimerFn(pend.timer);
        pend.resolve({ status: typeof p.status === "number" ? p.status : 200, body: p.body ?? null });
      }
      return;
    }
    if (p.type === "resync-required") {
      const threadId = String(p.threadId ?? "");
      const decision = safeResume({ clientLastSeq: this.lastSeqForThread(threadId), hostOldestSeq: Number(p.hostOldestSeq ?? 0), hostLatestSeq: Number(p.hostLatestSeq ?? 0) });
      this.emitEvent({ kind: "resync-required", streamId, threadId, payload: decision, raw: parsed });
      return;
    }
    const threadId = typeof p.threadId === "string" ? p.threadId : undefined;
    const seq = typeof p.seq === "number" ? p.seq : undefined;
    this.emitEvent({ kind: typeof p.type === "string" ? p.type : kind, streamId, ...(threadId ? { threadId } : {}), ...(seq !== undefined ? { seq } : {}), payload: parsed, raw: parsed });
  }

  private async handleHandshakeResp(resp: Record<string, unknown>): Promise<void> {
    try {
      const hs = this.handshake;
      if (!hs || !this.identity || !this.hostPubBase64Url) throw new Error("handshake state missing");
      const epoch = typeof resp.epoch === "number" ? resp.epoch : hs.epoch;
      const hostEphPub = base64UrlToBytes(String(resp.ephPub));
      const hostNonce = base64UrlToBytes(String(resp.nonce));
      const transcript = buildHandshakeTranscript({
        roomId: String(resp.roomId ?? this.roomId), epoch,
        hostEphPub, clientEphPub: hs.eph.publicKeyRaw, hostNonce, clientNonce: hs.clientNonce,
      });
      const pinnedHostPub = await importIdentityPublicSpki(base64UrlToBytes(this.hostPubBase64Url));
      const sigOk = await verifyBytes(pinnedHostPub, base64UrlToBytes(String(resp.sig)), transcript);
      if (!sigOk) throw new Error("host signature verification failed");
      const transcriptHash = await sha256(transcript);
      const computedSas = deriveSasCode(transcriptHash);
      const shared = await deriveEcdhSharedBits(hs.eph.privateKey, hostEphPub);
      const pairCode = this.pendingPairCode ?? (await this.secure.get(PENDING_PAIR_CODE_KEY));
      const keys = await deriveSessionKeys({
        sharedBits: shared, transcriptHash,
        ...(pairCode ? { pairCode } : {}),
      });
      const confirmOk = await verifyKeyConfirmation(keys.confirm, transcriptHash, "host", String(resp.confirm));
      if (!confirmOk) throw new Error("host key confirmation failed");
      const clientSig = await signBytes(this.identity.privateKey, transcript);
      const clientConfirm = await computeKeyConfirmation(keys.confirm, transcriptHash, "client");
      this.epoch = epoch;
      this.sas = computedSas;
      this.meta.set(META.epoch, String(epoch));
      this.meta.set(META.sas, computedSas);
      this.session = new E2eeSession({ role: "client", epoch, keys });
      this.sendRelayPayload(JSON.stringify({
        type: "handshake-confirm", v: RELAY_PROTOCOL_VERSION, suite: RELAY_CRYPTO_SUITE,
        roomId: this.roomId, epoch, deviceId: this.deviceId,
        sig: bytesToBase64Url(clientSig), confirm: clientConfirm,
      }));
      // Pairing secret consumed: never persisted beyond first handshake.
      this.pendingPairCode = null;
      await this.secure.delete(PENDING_PAIR_CODE_KEY);
      this.paired = true;
      this.meta.set(META.paired, "1");
      this.reconnectAttempt = 0;
      this.setState("connected");
      this.connectPromise?.resolve(); this.connectPromise = null;
      await this.flushOutboundQueue();
    } catch (e) {
      await this.markRevoked(e instanceof Error ? e.message : "handshake failed");
    }
  }

  private async markRevoked(_reason?: string): Promise<void> {
    this.session?.dispose(); this.session = null;
    this.paired = false;
    this.meta.remove(META.paired);
    await this.secure.delete(PENDING_PAIR_CODE_KEY);
    this.pendingPairCode = null;
    this.setState("revoked");
    this.connectPromise?.reject(new Error("pairing revoked or handshake rejected")); this.connectPromise = null;
    this.ws?.close(); this.ws = null;
  }

  private onSocketClose(): void {
    this.session?.dispose(); this.session = null;
    this.ws = null;
    for (const [id, pend] of this.pendingRpc) { this.clearTimerFn(pend.timer); pend.reject(new Error("connection closed")); this.pendingRpc.delete(id); }
    if (this.manualClose || this.state === "revoked" || this.state === "unpaired") return;
    if (this.paired || this.pendingPairCode) {
      this.reconnectCount += 1;
      this.setState("reconnecting");
      const delay = backoffDelayMs(this.reconnectAttempt, this.random);
      this.reconnectAttempt += 1;
      this.reconnectTimer = this.setTimer(() => {
        void this.openSocket(true).catch(() => this.scheduleReconnect());
      }, delay);
    }
  }
  private scheduleReconnect(): void { this.onSocketClose(); }

  disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer) { this.clearTimerFn(this.reconnectTimer); this.reconnectTimer = null; }
    this.session?.dispose(); this.session = null;
    this.ws?.close(); this.ws = null;
    this.setState(this.paired ? "connecting" : "unpaired");
  }

  /** Unpair & revoke: signed revoke RPC (best-effort), then wipe identity. */
  async unpairAndRevoke(): Promise<void> {
    try {
      if (this.session && this.deviceId) {
        await this.sealPayload("event", { type: "revoke", deviceId: this.deviceId, reason: "user unpaired from Noodlecup Mobile" }, "revoke");
      }
    } catch { /* socket may be down; local wipe proceeds regardless */ }
    this.manualClose = true;
    this.session?.dispose(); this.session = null;
    this.ws?.close(); this.ws = null;
    await this.secure.clear();
    for (const k of Object.values(META)) this.meta.remove(k);
    this.paired = false; this.identity = null; this.pendingPairCode = null;
    this.outboundQueue.clear();
    this.threadSeq.clear();
    this.setState("unpaired");
  }

  private async sealPayload(kind: "rpc-req" | "event" | "ping" | "pong" | "bye", payload: unknown, streamId = "client"): Promise<void> {
    if (!this.session) throw new Error("not connected (no E2EE session)");
    const frame = await this.session.sealFrame({ streamId, kind, plaintext: utf8ToBytes(JSON.stringify(payload)) });
    this.sendRelayPayload(encodeOuterPayload(frame));
  }

  /** Multiplexed RPC over the tunnel: request(method, path, body). */
  async request(method: string, path: string, body?: unknown): Promise<RelayRpcResponse> {
    if (!this.session) throw new Error("not connected (no E2EE session)");
    const correlationId = `rpc-${Date.now().toString(36)}-${Math.floor(this.random() * 1e9).toString(36)}`;
    const result = new Promise<RelayRpcResponse>((resolve, reject) => {
      const timer = this.setTimer(() => { this.pendingRpc.delete(correlationId); reject(new Error(`RPC timeout: ${method} ${path}`)); }, this.requestTimeoutMs);
      this.pendingRpc.set(correlationId, { resolve, reject, timer });
    });
    await this.sealPayload("rpc-req", { type: "rpc-req", correlationId, method, path, ...(body !== undefined ? { body } : {}) }, `rpc:${correlationId}`);
    return result;
  }

  /** Signed ping round-trip -> RTT ms or null when unmeasured/unavailable. */
  async pingRtt(): Promise<number | null> {
    if (!this.session || !this.ws) return null;
    return new Promise((resolve) => {
      this.pingInFlight = { startedAt: Date.now(), resolve };
      void this.sealPayload("ping", { type: "ping" }).catch(() => { this.pingInFlight = null; resolve(null); });
      // Outer-relay ping fallback measurement is intentionally NOT faked:
      // only an encrypted pong counts, so a silent host yields null.
      this.setTimer(() => { if (this.pingInFlight) { this.pingInFlight = null; resolve(null); } }, 5000);
    });
  }

  /** Subscribe/resume a thread stream from the last held app seq. */
  async subscribeThread(threadId: string): Promise<ResumeDecision | null> {
    const sinceSeq = this.lastSeqForThread(threadId);
    try {
      await this.sealPayload("event", { type: "sync", threadId, sinceSeq }, `sync:${threadId}`);
    } catch { return null; }
    return null; // verdict arrives via resync-required / replayed events
  }

  /** Queue an idempotent offline action (note draft/edit ONLY — enforced). */
  enqueueOfflineAction(kind: string, payload: unknown): void {
    this.outboundQueue.enqueue({ id: `q-${Date.now()}-${kind}`, kind, payload, enqueuedAt: Date.now() });
  }

  private async flushOutboundQueue(): Promise<void> {
    await this.outboundQueue.flush(async (action) => {
      const p = action.payload as { method?: string; path?: string; body?: unknown } | null;
      if (!p?.method || !p?.path) return false;
      try { const r = await this.request(p.method, p.path, p.body); return r.status < 400; }
      catch { return false; }
    });
  }

  noteSeq(threadId: string, seq: number): void {
    if (seq > (this.threadSeq.get(threadId) ?? 0)) this.threadSeq.set(threadId, seq);
  }

  diagnostics(): Record<string, unknown> {
    return {
      protocolVersion: RELAY_PROTOCOL_VERSION,
      suite: RELAY_CRYPTO_SUITE,
      state: this.state,
      epoch: this.epoch,
      lastTransportSeq: this.lastTransportSeq,
      sinceSeq: this.sinceSeq,
      reconnects: this.reconnectCount,
      rttMs: this.lastRttMs,
      relay: this.relayUrl,
      room: this.roomId,
      deviceId: this.deviceId,
      sas: this.sas,
      paired: this.paired,
      queuedActions: this.outboundQueue.size,
    };
  }
}

function safeResume(input: { clientLastSeq: number; hostOldestSeq: number; hostLatestSeq: number }): ResumeDecision {
  try { return evaluateResumeCursor(input); }
  catch { return { verdict: "resync-required", reason: "gap", ...input }; }
}
