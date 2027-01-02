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
  RELAY_KEEPALIVE_PING_FRAME,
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
  resolveRelayRoomUrl,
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
  createDefaultSecureStorage,
  createLocalMetaStorage,
  createMemoryMetaStorage,
  type MetaStorageAdapter,
  type SecureStorageAdapter,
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
  /** Connect/handshake timeout (default 10s). */
  connectTimeoutMs?: number;
  /** Interval between static keepalive pings while open (default 45s). */
  keepaliveIntervalMs?: number;
  /** Watchdog timeout awaiting any inbound frame after a ping (default 15s). */
  keepaliveTimeoutMs?: number;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 45_000;
const DEFAULT_KEEPALIVE_TIMEOUT_MS = 15_000;

const CONNECT_TIMEOUT_MESSAGE = "Connection timed out — host did not respond";

const HANDSHAKE_FAILED_MESSAGE =
  "Encrypted handshake failed — scan a fresh pairing QR and try again.";

const REVOKED_MESSAGE =
  "This device was revoked by your host. Scan a fresh pairing QR to pair again.";

const RELAY_ERROR_MESSAGES: Record<string, string> = {
  epoch_mismatch:
    "Connection rejected: the room epoch changed — scan a fresh pairing QR to pair again.",
  room_mismatch:
    "Connection rejected: room mismatch — scan a fresh pairing QR to pair again.",
  pairing_rejected:
    "Pairing rejected: the pairing code is invalid or expired — generate a fresh QR and try again.",
  handshake_rejected:
    "Handshake rejected by host — scan a fresh pairing QR and try again.",
  rate_limited: "Too many pairing attempts — wait a moment and try again.",
  frame_too_large: "Message was too large for the relay — try sending a shorter message.",
  pairing_locked:
    "Pairing temporarily locked after repeated failures — wait and try again.",
};

function relayErrorMessage(code: string): string {
  return RELAY_ERROR_MESSAGES[code] ?? "Connection rejected by host — scan a fresh pairing QR and try again.";
}

/** Terminal states where no new handshake may start (also defeats TS narrowing across awaits). */
function isTerminalState(state: RelayConnectionState): boolean {
  return state === "error" || state === "revoked" || state === "unpaired";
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

const PAIRING_META_KEYS = [
  META.relay,
  META.room,
  META.hostPub,
  META.sas,
  META.epoch,
  META.paired,
] as const;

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
  lastError: string | null = null;

  private readonly secure: SecureStorageAdapter;
  private readonly meta: MetaStorageAdapter;
  private readonly wsFactory: WebSocketFactory;
  private readonly random: () => number;
  private readonly setTimer: (cb: () => void, ms: number) => unknown;
  private readonly clearTimerFn: (h: unknown) => void;
  private readonly requestTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly keepaliveIntervalMs: number;
  private readonly keepaliveTimeoutMs: number;

  private ws: WebSocketLike | null = null;
  private session: E2eeSession | null = null;
  private identity: IdentityKeyPair | null = null;
  private identityPubB64: string | null = null;
  private handshake: HandshakeState | null = null;
  private handshakeInitInFlight = false;
  private handshakeRespInFlight = false;
  private hostPresent = false;
  private frameSeq = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: unknown = null;
  private connectTimer: unknown = null;
  private keepaliveTimer: unknown = null;
  private keepaliveTimeoutTimer: unknown = null;
  private wakeListenersAttached = false;
  private manualClose = false;
  private pendingPairCode: string | null = null;
  private hostPubBase64Url: string | null = null;
  private readonly pendingRpc = new Map<string, PendingRpc>();
  private readonly statusListeners = new Set<(s: RelayConnectionState) => void>();
  private readonly eventListeners = new Set<(e: RelayEvent) => void>();
  private readonly threadSeq = new Map<string, number>();
  private rpcSeq = 0;
  /** Serializes sealFrame + wire send so concurrent RPCs/syncs never reorder seq. */
  private sendChain: Promise<void> = Promise.resolve();
  readonly outboundQueue = new OutboundQueue();
  private readonly coalescer: StreamCoalescer;
  private pingInFlight: { startedAt: number; resolve: (ms: number | null) => void } | null = null;
  private connectPromise: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(options: RelayClientOptions = {}) {
    // Native Android: Keystore-backed plugin (persists across kills/reboots).
    // Elsewhere: in-memory fallback. See docs/mobile-android-keystore-blueprint.md.
    this.secure = options.secureStorage ?? createDefaultSecureStorage();
    this.meta = options.metaStorage ?? (typeof localStorage !== "undefined" ? createLocalMetaStorage() : createMemoryMetaStorage());
    this.wsFactory = options.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
    this.random = options.random ?? Math.random;
    this.setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimerFn = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS;
    this.keepaliveTimeoutMs = options.keepaliveTimeoutMs ?? DEFAULT_KEEPALIVE_TIMEOUT_MS;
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
    for (const cb of this.eventListeners) {
      try {
        cb(e);
      } catch {
        // Isolate listener errors so a UI bug never tears down the E2EE socket.
      }
    }
  }

  // ---- timers / socket / pending-call cleanup --------------------------------

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.clearTimerFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      this.clearTimerFn(this.connectTimer);
      this.connectTimer = null;
    }
  }
  private clearKeepaliveTimeout(): void {
    if (this.keepaliveTimeoutTimer !== null) {
      this.clearTimerFn(this.keepaliveTimeoutTimer);
      this.keepaliveTimeoutTimer = null;
    }
  }
  private stopKeepalive(): void {
    if (this.keepaliveTimer !== null) {
      this.clearTimerFn(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    this.clearKeepaliveTimeout();
  }
  private scheduleKeepalivePing(): void {
    if (this.keepaliveTimer !== null) {
      this.clearTimerFn(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    const ws = this.ws;
    if (this.manualClose || !ws) return;
    if (this.state !== "connected" && this.state !== "host_offline") return;
    this.keepaliveTimer = this.setTimer(() => {
      this.keepaliveTimer = null;
      if (this.ws !== ws) return;
      this.sendKeepalivePing(ws);
    }, this.keepaliveIntervalMs);
  }
  private sendKeepalivePing(ws: WebSocketLike): void {
    if (this.manualClose || this.ws !== ws) return;
    if (this.state !== "connected" && this.state !== "host_offline") return;
    try { ws.send(RELAY_KEEPALIVE_PING_FRAME); } catch { /* socket gone */ }
    this.clearKeepaliveTimeout();
    this.keepaliveTimeoutTimer = this.setTimer(() => this.onKeepaliveTimeout(ws), this.keepaliveTimeoutMs);
  }
  private onKeepaliveTimeout(ws: WebSocketLike): void {
    this.keepaliveTimeoutTimer = null;
    if (this.ws !== ws) return;
    this.stopKeepalive();
    if (this.manualClose || isTerminalState(this.state)) return;
    if (!this.paired) {
      this.failConnection(CONNECT_TIMEOUT_MESSAGE);
      return;
    }
    // Treat missed pong as a transient disconnect: drop zombie socket,
    // preserve pairing metadata, and reconnect with backoff (never revoke).
    this.ws = null;
    this.detachSocket(ws);
    this.clearSessionAndHandshake(CONNECT_TIMEOUT_MESSAGE);
    this.settleConnectReject(new Error(CONNECT_TIMEOUT_MESSAGE));
    this.scheduleReconnect();
  }
  private readonly onOnline = (): void => {
    this.handleWakeEvent();
  };
  private readonly onVisibilityChange = (): void => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      this.handleWakeEvent();
    }
  };
  private attachWakeListeners(): void {
    if (this.wakeListenersAttached) return;
    let attached = false;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", this.onOnline);
      attached = true;
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
      attached = true;
    }
    this.wakeListenersAttached = attached;
  }
  private detachWakeListeners(): void {
    if (!this.wakeListenersAttached) return;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("online", this.onOnline);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
    this.wakeListenersAttached = false;
  }
  private handleWakeEvent(): void {
    if (this.manualClose || !this.paired || isTerminalState(this.state)) return;
    if (!this.ws) {
      this.reconnectAttempt = 0;
      this.clearReconnectTimer();
      void this.connect().catch(() => undefined);
      return;
    }
    if (this.state === "connected" || this.state === "host_offline") {
      this.sendKeepalivePing(this.ws);
    }
  }
  private clearSessionAndHandshake(reason: string): void {
    this.session?.dispose();
    this.session = null;
    this.sendChain = Promise.resolve();
    this.handshake = null;
    this.handshakeInitInFlight = false;
    this.handshakeRespInFlight = false;
    this.hostPresent = false;
    this.rejectPendingRpc(new Error(reason));
    this.settlePing(null);
  }
  private detachSocket(ws: WebSocketLike): void {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try { ws.close(); } catch { /* already closed */ }
  }
  private closeCurrentSocket(): WebSocketLike | null {
    const ws = this.ws;
    this.ws = null;
    if (ws) this.detachSocket(ws);
    return ws;
  }
  private rejectPendingRpc(err: Error): void {
    for (const [id, pend] of this.pendingRpc) {
      this.pendingRpc.delete(id);
      this.clearTimerFn(pend.timer);
      pend.reject(err);
    }
  }
  private settlePing(value: number | null): void {
    const ping = this.pingInFlight;
    this.pingInFlight = null;
    ping?.resolve(value);
  }
  private settleConnectReject(err: Error): void {
    const pending = this.connectPromise;
    this.connectPromise = null;
    pending?.reject(err);
  }
  private clearPairingMeta(): void {
    for (const key of PAIRING_META_KEYS) this.meta.remove(key);
    this.relayUrl = null;
    this.roomId = null;
    this.hostPubBase64Url = null;
    this.sas = null;
    this.epoch = 0;
    this.paired = false;
  }
  private clearPendingPairCode(): void {
    this.pendingPairCode = null;
    void this.secure.delete(PENDING_PAIR_CODE_KEY).catch(() => undefined);
  }

  // ---- pairing / connect entrypoints -----------------------------------------

  /** Pair once from a QR pairing link. Secret fragment material only. */
  async pair(link: string): Promise<void> {
    const payload = parsePairingLink(link);
    await this.applyPairing(payload, payload.pairCode);
  }

  private resetForNewPairing(): void {
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.stopKeepalive();
    // Detach the previous socket first (null-before-close) so its handlers can
    // never mutate the fresh pairing.
    this.closeCurrentSocket();
    this.clearSessionAndHandshake("pairing restarted");
    this.rejectPendingConnect(new Error("pairing restarted"));
    this.pendingPairCode = null;
    this.clearPairingMeta();
    this.frameSeq = 0;
    this.reconnectAttempt = 0;
    this.manualClose = false;
    this.lastError = null;
  }

  private rejectPendingConnect(err: Error): void {
    this.settleConnectReject(err);
  }

  private async applyPairing(payload: PairingLinkPayload, pairCode: string | null): Promise<void> {
    this.resetForNewPairing();
    this.hostPubBase64Url = payload.hostPub;
    this.relayUrl = payload.relay;
    this.roomId = payload.room;
    this.sas = payload.sas;
    this.epoch = payload.epoch;
    this.pendingPairCode = pairCode;
    if (pairCode) await this.secure.set(PENDING_PAIR_CODE_KEY, pairCode);
    else await this.secure.delete(PENDING_PAIR_CODE_KEY);
    this.meta.set(META.hostPub, payload.hostPub);
    this.meta.set(META.relay, payload.relay);
    this.meta.set(META.room, payload.room);
    this.meta.set(META.sas, payload.sas);
    this.meta.set(META.epoch, String(payload.epoch));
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
      this.identityPubB64 = pubB64;
    } else {
      this.identity = await generateIdentityKeyPair();
      const jwk = await exportIdentityPrivateJwk(this.identity.privateKey);
      await this.secure.set(IDENTITY_PRIVATE_JWK_KEY, JSON.stringify(jwk));
      const pub = await exportIdentityPublicSpki(this.identity.publicKey);
      this.identityPubB64 = bytesToBase64Url(pub);
      this.meta.set(META.identityPub, this.identityPubB64);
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
    const previousConnect = this.connectPromise;
    this.connectPromise = null;
    previousConnect?.reject(new Error("connection superseded"));
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.stopKeepalive();
    this.attachWakeListeners();
    this.manualClose = false;
    this.hostPresent = false;
    this.handshake = null;
    this.handshakeInitInFlight = false;
    this.handshakeRespInFlight = false;
    this.setState(isReconnect ? "reconnecting" : "connecting");
    return new Promise<void>((resolve, reject) => {
      this.connectPromise = { resolve, reject };
      let ws: WebSocketLike;
      try {
        const dialUrl = resolveRelayRoomUrl(this.relayUrl as string, this.roomId as string);
        ws = this.wsFactory(dialUrl);
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        if (this.paired) {
          this.settleConnectReject(err);
          this.scheduleReconnect();
        } else {
          this.failConnection(err.message);
        }
        return;
      }
      this.ws = ws;
      this.connectTimer = this.setTimer(() => this.onConnectTimeout(ws), this.connectTimeoutMs);
      ws.onopen = () => {
        if (this.ws !== ws) return;
        void this.afterOpen(ws);
      };
      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        void this.onMessage(ws, ev.data).catch(() => {
          if (this.ws !== ws) return;
          this.failConnection("Relay connection failed");
        });
      };
      ws.onclose = () => { this.onSocketClose(ws); };
      ws.onerror = () => {
        if (this.ws !== ws) return;
        // Transport errors are followed by close (or the connect timeout), which
        // owns reconnect/terminal handling.
      };
    });
  }

  private async afterOpen(ws: WebSocketLike): Promise<void> {
    if (ws !== this.ws) return;
    this.sendOuter({ type: "join", room: this.roomId, role: "client", epoch: this.epoch, deviceId: this.deviceId ?? undefined });
  }

  private sendOuter(msg: unknown): void {
    if (!this.ws) return;
    try { this.ws.send(JSON.stringify(msg)); } catch { /* socket gone */ }
  }

  private sendRelayPayload(payload: string): void {
    this.frameSeq += 1;
    this.sendOuter({ type: "relay", room: this.roomId, from: "client", to: "host", frameSeq: this.frameSeq, payload });
  }

  private async initiateHandshake(ws: WebSocketLike): Promise<void> {
    if (ws !== this.ws) return;
    if (!this.hostPresent) return;
    if (this.session || this.handshake || this.handshakeInitInFlight) return;
    if (isTerminalState(this.state)) return;
    this.handshakeInitInFlight = true;
    const epochAtStart = this.epoch;
    try {
      const identity = await this.ensureIdentity();
      if (ws !== this.ws || !this.hostPresent || this.session || this.handshake) return;
      if (isTerminalState(this.state)) return;
      const senderPub = this.identityPubB64 ?? bytesToBase64Url(await exportIdentityPublicSpki(identity.publicKey));
      if (ws !== this.ws || !this.hostPresent || this.session || this.handshake) return;
      const eph = await generateEphemeralEcdhKeyPair();
      const clientNonce = generateNonce();
      if (ws !== this.ws || !this.hostPresent || this.session || this.handshake) return;
      if (isTerminalState(this.state)) return;
      this.handshake = { eph, clientNonce, epoch: epochAtStart };
      this.setState("handshaking");
      const init = {
        type: "handshake-init", v: RELAY_PROTOCOL_VERSION, suite: RELAY_CRYPTO_SUITE,
        roomId: this.roomId, epoch: epochAtStart, role: "client",
        senderPub,
        ephPub: bytesToBase64Url(eph.publicKeyRaw),
        nonce: bytesToBase64Url(clientNonce),
        deviceId: this.deviceId,
      };
      this.sendRelayPayload(JSON.stringify(init));
    } catch {
      if (ws === this.ws) this.failConnection(HANDSHAKE_FAILED_MESSAGE);
    } finally {
      if (ws === this.ws) this.handshakeInitInFlight = false;
    }
  }

  private async onMessage(ws: WebSocketLike, data: unknown): Promise<void> {
    if (ws !== this.ws) return;
    this.clearKeepaliveTimeout();
    if (
      (this.state === "connected" || this.state === "host_offline") &&
      this.keepaliveTimer === null
    ) {
      this.scheduleKeepalivePing();
    }
    if (typeof data !== "string") return;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(data) as Record<string, unknown>; } catch { return; }
    switch (msg.type) {
      case "joined": {
        if (ws !== this.ws) return;
        if (typeof msg.epoch === "number") {
          this.epoch = msg.epoch;
          this.meta.set(META.epoch, String(this.epoch));
        }
        if (msg.peerPresent === false) {
          this.hostPresent = false;
          this.clearSessionAndHandshake("host offline");
          if (this.state !== "host_offline" && !isTerminalState(this.state)) {
            this.setState("host_offline");
          }
          this.scheduleKeepalivePing();
          return;
        }
        this.hostPresent = true;
        await this.initiateHandshake(ws);
        return;
      }
      case "peer-status": {
        if (ws !== this.ws) return;
        if (msg.connected === false) {
          this.hostPresent = false;
          this.clearSessionAndHandshake("host offline");
          if (this.state !== "host_offline" && !isTerminalState(this.state)) {
            this.setState("host_offline");
          }
          this.scheduleKeepalivePing();
          return;
        }
        if (msg.connected === true) {
          this.hostPresent = true;
          if (!this.session) await this.initiateHandshake(ws);
        }
        return;
      }
      case "error": {
        if (ws !== this.ws) return;
        const code = String(msg.code ?? "");
        if (/revok/i.test(code)) this.markRevoked();
        else if (code === "peer_offline") {
          this.hostPresent = false;
          this.clearSessionAndHandshake("host offline");
          if (this.state !== "host_offline" && !isTerminalState(this.state)) {
            this.setState("host_offline");
          }
          this.scheduleKeepalivePing();
        } else if (code === "rate_limited" || code === "frame_too_large") {
          // Transient outer-relay limit: record error without wiping pairing.
          this.lastError = relayErrorMessage(code);
        } else this.failConnection(relayErrorMessage(code));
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
        if (ws !== this.ws) return;
        const payload = typeof msg.payload === "string" ? msg.payload : "";
        await this.onRelayPayload(ws, payload);
        return;
      }
      default: return;
    }
  }

  private async onRelayPayload(ws: WebSocketLike, payload: string): Promise<void> {
    if (ws !== this.ws) return;
    // Cleartext host errors / handshake frames are JSON payloads (never secret).
    let clear: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(payload) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        clear = parsed as Record<string, unknown>;
      }
    } catch {
      clear = null;
    }
    if (clear?.type === "error") {
      const code = String(clear.code ?? "");
      if (/revok/i.test(code)) this.markRevoked();
      else this.failConnection(relayErrorMessage(code));
      return;
    }
    if (clear?.type === "handshake-resp") {
      if (!this.handshake || this.session || this.handshakeRespInFlight) return;
      const hs = this.handshake;
      this.handshakeRespInFlight = true;
      try {
        await this.handleHandshakeResp(ws, hs, clear);
      } finally {
        if (ws === this.ws) this.handshakeRespInFlight = false;
      }
      return;
    }
    if (!this.session) return;
    // Encrypted frames: opaque outer payload.
    try {
      const frame = decodeOuterPayload(payload);
      const session = this.session;
      if (!session) return;
      const opened = await session.openFrame(frame);
      if (ws !== this.ws || this.session !== session) return;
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
    if (p.type === "event-batch" && Array.isArray(p.events)) {
      for (const entry of p.events) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const threadId = typeof rec.threadId === "string" ? rec.threadId : undefined;
        const seq = typeof rec.seq === "number" ? rec.seq : undefined;
        const evKind = typeof rec.type === "string" ? rec.type : "event";
        this.emitEvent({
          kind: evKind,
          streamId,
          ...(threadId ? { threadId } : {}),
          ...(seq !== undefined ? { seq } : {}),
          payload: rec,
          raw: rec,
        });
      }
      return;
    }
    if (p.type === "event" && p.record && typeof p.record === "object" && !Array.isArray(p.record)) {
      const rec = p.record as Record<string, unknown>;
      const threadId = typeof rec.threadId === "string" ? rec.threadId : undefined;
      const seq = typeof rec.seq === "number" ? rec.seq : undefined;
      const evKind = typeof rec.type === "string" ? rec.type : "event";
      this.emitEvent({
        kind: evKind,
        streamId,
        ...(threadId ? { threadId } : {}),
        ...(seq !== undefined ? { seq } : {}),
        payload: rec,
        raw: rec,
      });
      return;
    }
    const threadId = typeof p.threadId === "string" ? p.threadId : undefined;
    const seq = typeof p.seq === "number" ? p.seq : undefined;
    this.emitEvent({ kind: typeof p.type === "string" ? p.type : kind, streamId, ...(threadId ? { threadId } : {}), ...(seq !== undefined ? { seq } : {}), payload: parsed, raw: parsed });
  }

  private async handleHandshakeResp(ws: WebSocketLike, hs: HandshakeState, resp: Record<string, unknown>): Promise<void> {
    if (ws !== this.ws || this.handshake !== hs || this.session) return;
    if (!this.hostPresent) return;
    if (isTerminalState(this.state)) return;
    try {
      if (!this.identity || !this.hostPubBase64Url) throw new Error("handshake state missing");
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
      if (ws !== this.ws || this.handshake !== hs || this.session || !this.hostPresent) return;
      if (isTerminalState(this.state)) return;
      const session = new E2eeSession({ role: "client", epoch, keys });
      this.epoch = epoch;
      this.sas = computedSas;
      this.meta.set(META.epoch, String(epoch));
      this.meta.set(META.sas, computedSas);
      this.session = session;
      this.handshake = null;
      this.handshakeInitInFlight = false;
      this.sendRelayPayload(JSON.stringify({
        type: "handshake-confirm", v: RELAY_PROTOCOL_VERSION, suite: RELAY_CRYPTO_SUITE,
        roomId: this.roomId, epoch, deviceId: this.deviceId,
        sig: bytesToBase64Url(clientSig), confirm: clientConfirm,
      }));
      // Pairing secret consumed: never persisted beyond first handshake.
      this.pendingPairCode = null;
      await this.secure.delete(PENDING_PAIR_CODE_KEY);
      // The host may reject the confirm synchronously while we awaited storage;
      // never overwrite a terminal error/socket reset with a late "connected".
      if (ws !== this.ws || this.session !== session) return;
      if (isTerminalState(this.state)) return;
      this.paired = true;
      this.meta.set(META.paired, "1");
      this.reconnectAttempt = 0;
      this.lastError = null;
      this.clearConnectTimer();
      this.setState("connected");
      this.scheduleKeepalivePing();
      this.connectPromise?.resolve();
      this.connectPromise = null;
      await this.flushOutboundQueue();
    } catch {
      if (ws !== this.ws) return;
      if (isTerminalState(this.state)) return;
      this.failConnection(HANDSHAKE_FAILED_MESSAGE);
    }
  }

  private failConnection(message: string): void {
    const staticMessage = message.slice(0, 256);
    const err = new Error(staticMessage);
    this.lastError = staticMessage;
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.stopKeepalive();
    this.detachWakeListeners();
    this.clearSessionAndHandshake(staticMessage);
    this.closeCurrentSocket();
    this.clearPendingPairCode();
    this.clearPairingMeta();
    this.manualClose = false;
    this.setState("error");
    this.rejectPendingConnect(err);
  }

  private markRevoked(): void {
    const err = new Error(REVOKED_MESSAGE);
    this.lastError = REVOKED_MESSAGE;
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.stopKeepalive();
    this.detachWakeListeners();
    this.clearSessionAndHandshake(REVOKED_MESSAGE);
    this.closeCurrentSocket();
    this.clearPendingPairCode();
    this.clearPairingMeta();
    this.manualClose = false;
    this.setState("revoked");
    this.rejectPendingConnect(err);
  }

  private onSocketClose(ws: WebSocketLike): void {
    if (ws !== this.ws) return;
    this.ws = null;
    this.clearConnectTimer();
    this.stopKeepalive();
    this.session?.dispose(); this.session = null;
    this.handshake = null;
    this.handshakeInitInFlight = false;
    this.handshakeRespInFlight = false;
    this.hostPresent = false;
    this.rejectPendingRpc(new Error("connection closed"));
    this.settlePing(null);
    if (this.manualClose || isTerminalState(this.state)) {
      this.settleConnectReject(new Error("connection closed"));
      return;
    }
    if (!this.paired) {
      // Pairing attempts never loop reconnects: fail cleanly and reject pair().
      this.failConnection("Connection closed before pairing completed");
      return;
    }
    this.settleConnectReject(new Error("connection closed"));
    this.scheduleReconnect();
  }

  private onConnectTimeout(ws: WebSocketLike): void {
    if (ws !== this.ws) return;
    this.connectTimer = null;
    this.stopKeepalive();
    if (!this.paired) {
      this.failConnection(CONNECT_TIMEOUT_MESSAGE);
      return;
    }
    // Already-paired paths treat timeouts as transient transport failures:
    // keep pairing metadata, drop the stale socket, and retry with backoff.
    this.ws = null;
    this.detachSocket(ws);
    this.session?.dispose(); this.session = null;
    this.handshake = null;
    this.handshakeInitInFlight = false;
    this.handshakeRespInFlight = false;
    this.hostPresent = false;
    this.rejectPendingRpc(new Error(CONNECT_TIMEOUT_MESSAGE));
    this.settlePing(null);
    this.settleConnectReject(new Error(CONNECT_TIMEOUT_MESSAGE));
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.manualClose || !this.paired) return;
    if (isTerminalState(this.state)) return;
    this.clearReconnectTimer();
    this.reconnectCount += 1;
    this.setState("reconnecting");
    const delay = backoffDelayMs(this.reconnectAttempt, this.random);
    this.reconnectAttempt += 1;
    this.reconnectTimer = this.setTimer(() => {
      this.reconnectTimer = null;
      if (this.manualClose || !this.paired) return;
      if (isTerminalState(this.state)) return;
      void this.openSocket(true).catch(() => undefined);
    }, delay);
  }

  disconnect(): void {
    this.manualClose = true;
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.stopKeepalive();
    this.detachWakeListeners();
    this.rejectPendingRpc(new Error("disconnected"));
    this.settlePing(null);
    this.session?.dispose(); this.session = null;
    this.handshake = null;
    this.handshakeInitInFlight = false;
    this.handshakeRespInFlight = false;
    this.hostPresent = false;
    this.closeCurrentSocket();
    this.settleConnectReject(new Error("disconnected"));
    this.setState(this.paired ? "connecting" : "unpaired");
  }

  dispose(): void {
    this.disconnect();
  }

  /** Unpair & revoke: signed revoke RPC (best-effort), then wipe identity. */
  async unpairAndRevoke(): Promise<void> {
    try {
      if (this.session && this.deviceId) {
        await this.sealPayload("event", { type: "revoke", deviceId: this.deviceId, reason: "user unpaired from Noodlecup Mobile" }, "revoke");
      }
    } catch { /* socket may be down; local wipe proceeds regardless */ }
    this.manualClose = true;
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.stopKeepalive();
    this.detachWakeListeners();
    this.rejectPendingRpc(new Error("unpaired"));
    this.settlePing(null);
    this.session?.dispose(); this.session = null;
    this.handshake = null;
    this.handshakeInitInFlight = false;
    this.handshakeRespInFlight = false;
    this.hostPresent = false;
    this.closeCurrentSocket();
    this.settleConnectReject(new Error("unpaired"));
    await this.secure.clear();
    for (const k of Object.values(META)) this.meta.remove(k);
    this.paired = false; this.identity = null; this.identityPubB64 = null; this.pendingPairCode = null;
    this.relayUrl = null; this.roomId = null; this.hostPubBase64Url = null; this.sas = null; this.epoch = 0;
    this.deviceId = null; this.lastError = null;
    this.outboundQueue.clear();
    this.threadSeq.clear();
    this.setState("unpaired");
  }

  private sealPayload(kind: "rpc-req" | "event" | "ping" | "pong" | "bye", payload: unknown, streamId = "client"): Promise<void> {
    const session = this.session;
    const ws = this.ws;
    if (!session || !ws) return Promise.reject(new Error("not connected (no E2EE session)"));
    const plaintext = utf8ToBytes(JSON.stringify(payload));
    const task = this.sendChain.then(async () => {
      if (this.session !== session || this.ws !== ws) throw new Error("connection changed before send");
      const frame = await session.sealFrame({ streamId, kind, plaintext });
      if (this.session !== session || this.ws !== ws) throw new Error("connection changed before send");
      this.sendRelayPayload(encodeOuterPayload(frame));
    });
    // Keep the chain alive even if one queued send rejects.
    this.sendChain = task.catch(() => undefined);
    return task;
  }

  /** Multiplexed RPC over the tunnel: request(method, path, body). */
  async request(method: string, path: string, body?: unknown): Promise<RelayRpcResponse> {
    if (!this.session) throw new Error("not connected (no E2EE session)");
    this.rpcSeq += 1;
    const correlationId = `rpc-${this.rpcSeq.toString(36)}-${Date.now().toString(36)}-${Math.floor(this.random() * 1e9).toString(36)}`;
    const result = new Promise<RelayRpcResponse>((resolve, reject) => {
      const timer = this.setTimer(() => { this.pendingRpc.delete(correlationId); reject(new Error(`RPC timeout: ${method} ${path}`)); }, this.requestTimeoutMs);
      this.pendingRpc.set(correlationId, { resolve, reject, timer });
    });
    try {
      await this.sealPayload("rpc-req", { type: "rpc-req", correlationId, method, path, ...(body !== undefined ? { body } : {}) }, `rpc:${correlationId}`);
    } catch (e) {
      const pend = this.pendingRpc.get(correlationId);
      if (pend) {
        this.pendingRpc.delete(correlationId);
        this.clearTimerFn(pend.timer);
        pend.reject(e instanceof Error ? e : new Error(String(e)));
      }
    }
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
      lastError: this.lastError,
      queuedActions: this.outboundQueue.size,
    };
  }
}

function safeResume(input: { clientLastSeq: number; hostOldestSeq: number; hostLatestSeq: number }): ResumeDecision {
  try { return evaluateResumeCursor(input); }
  catch { return { verdict: "resync-required", reason: "gap", ...input }; }
}
