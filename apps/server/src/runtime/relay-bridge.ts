/**
 * Host-side E2EE relay bridge (Noodlecup Mobile v2, blueprint Phase 2).
 *
 * Outbound-only WebSocket dialer to the dumb relay room router; terminates
 * the `@noodlecup/relay-protocol` E2EE session host-side and dispatches
 * phone RPCs through a strict path-template allowlist via `app.inject()`
 * (zero duplicated business logic, no arbitrary passthrough, no admin or
 * secret routes). The host ECDSA P-256 identity private key lives only in
 * the `SecretStore`; pairing codes exist in memory only for their 5-minute
 * single-use window (only their SHA-256 hash is persisted) and neither
 * plaintext payloads nor pairing codes are ever logged.
 */

import { WebSocket } from "ws";
import { DEFAULT_DEVICE_SCOPES } from "@noodlecup/domain";
import { RelayRepository } from "@noodlecup/db";
import type { RelayConfigRecord, RelayDeviceRecord, SqliteDb } from "@noodlecup/db";
import {
  DEFAULT_RELAY_URL,
  E2eeSession,
  RELAY_KEEPALIVE_PING_FRAME,
  RelayOuterMessageSchema,
  StreamCoalescer,
  assertSecureRelayUrl,
  base64UrlToBytes,
  buildHandshakeTranscript,
  bytesToBase64Url,
  bytesToUtf8,
  computeKeyConfirmation,
  concatBytes,
  createDefaultClock,
  decodeOuterPayload,
  deriveEcdhSharedBits,
  deriveSasCode,
  deriveSessionKeys,
  encodeOuterPayload,
  evaluateResumeCursor,
  exportIdentityPrivateJwk,
  exportIdentityPublicSpki,
  formatPairingLink,
  generateEphemeralEcdhKeyPair,
  generateIdentityKeyPair,
  generateNonce,
  generatePairCode,
  importIdentityPrivateJwk,
  importIdentityPublicSpki,
  resolveRelayRoomUrl,
  sha256,
  signBytes,
  utf8ToBytes,
  verifyBytes,
  verifyKeyConfirmation,
  type CoalescerClock,
  type EncryptedFrame,
  type HandshakeConfirm,
  type HandshakeInit,
  type IdentityJwk,
  type RpcRequestPayload,
  type RelayRole,
  HandshakeConfirmSchema,
  HandshakeInitSchema,
} from "@noodlecup/relay-protocol";
import { SlidingWindowRateLimiter } from "../security/http-guards.js";
import type { SecretStore } from "../secrets/store.js";
import {
  PAIRING_TTL_MS,
  PairFailureGuard,
  sha256Hex,
} from "./mobile-auth.js";

export const RELAY_HOST_IDENTITY_SECRET_REF = "relay:host-identity-jwk";
export const RELAY_HANDSHAKE_RATE_LIMIT = { limit: 5, windowMs: 60_000 } as const;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 45_000;
const DEFAULT_KEEPALIVE_TIMEOUT_MS = 15_000;
/** Max raw JSON bytes for a single encrypted rpc-res payload (base64url + envelope stay < 256 KiB). */
const MAX_RPC_RESPONSE_BYTES = 180_000;
/** Cap on events replayed over WS during sync; larger gaps emit resync-required (client uses ?lazy=1). */
const MAX_SYNC_REPLAY_EVENTS = 100;
/** Max raw JSON bytes per coalesced sync event-batch frame. */
const MAX_SYNC_BATCH_BYTES = 64_000;

/** Static host-facing text for outer relay errors (never reflects server text). */
const HOST_RELAY_ERROR_TEXT: Record<string, string> = {
  epoch_mismatch: "Relay rejected the room epoch; re-pair required",
  room_mismatch: "Relay rejected the room identifier",
  invalid_message: "Relay rejected a malformed message",
  rate_limited: "Relay rate limit exceeded",
  frame_too_large: "Relay rejected an oversized frame",
  not_joined: "Relay connection is not joined",
  peer_offline: "Relay peer is offline",
  room_full: "Relay room is full",
  host_already_present: "Relay reports another host is connected",
};

function hostRelayErrorText(code: string): string {
  return HOST_RELAY_ERROR_TEXT[code] ?? "Relay reported an error";
}

export type RelayConnectionState =
  | "disabled"
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

export interface RelayStatusView {
  enabled: boolean;
  /** Effective relay URL (custom override, or built-in DEFAULT_RELAY_URL). */
  relayUrl: string;
  /** Built-in managed zero-knowledge relay URL. */
  defaultRelayUrl: string;
  /** True when the user configured a custom relay URL override. */
  isCustomRelay: boolean;
  roomId: string;
  epoch: number;
  state: RelayConnectionState;
  pairedDeviceCount: number;
  activeSessionCount: number;
  /** SAS of the most recent successful handshake, when available. */
  sas: string | null;
  lastError: string | null;
}

export interface RelayPublicDevice {
  id: string;
  label: string;
  epoch: number;
  scopes: string[];
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

/** Minimal structural view of the Fastify instance the bridge dispatches to. */
export interface RelayInjectApp {
  inject(opts: {
    method: string;
    url: string;
    payload?: unknown;
    headers?: Record<string, string>;
  }): Promise<{
    statusCode: number;
    payload: string;
    rawPayload?: Buffer;
  }>;
}

/** Minimal structural view of the thread-events repository (sync replay). */
export interface RelayThreadEventsSource {
  listAfterSeq(
    threadId: string,
    afterSeq?: number,
    limit?: number,
  ): Array<{ seq: number } & Record<string, unknown>>;
  maxSeq(threadId: string): number;
}

/**
 * Transport seam between the bridge core and the relay socket. The
 * production implementation wraps a `ws` client; tests attach an in-memory
 * fake relay transport instead. Handlers are assigned by the bridge.
 */
export interface RelayTransport {
  send(data: string): void;
  close(): void;
  onOpen: (() => void) | null;
  onMessage: ((data: string) => void) | null;
  onClose: (() => void) | null;
  onError: ((message: string) => void) | null;
}

export interface RelayBridgeDeps {
  db: SqliteDb;
  secretStore: SecretStore;
  app: RelayInjectApp;
  threadEvents: RelayThreadEventsSource;
  /** Test seam: transport factory (defaults to a real `ws` dialer). */
  createTransport?: (url: string) => RelayTransport;
  clock?: CoalescerClock;
  now?: () => number;
  random?: () => number;
  rateLimiter?: SlidingWindowRateLimiter;
  failureGuard?: PairFailureGuard;
  /** Interval between static keepalive pings while joined (default 45s). */
  keepaliveIntervalMs?: number;
  /** Watchdog timeout awaiting any inbound frame after a ping (default 15s). */
  keepaliveTimeoutMs?: number;
}

/** Production `ws`-backed transport (outbound dial only). */
export class WsRelayTransport implements RelayTransport {
  onOpen: (() => void) | null = null;
  onMessage: ((data: string) => void) | null = null;
  onClose: (() => void) | null = null;
  onError: ((message: string) => void) | null = null;
  private readonly socket: WebSocket;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.on("open", () => this.onOpen?.());
    this.socket.on("message", (data) => {
      this.onMessage?.(typeof data === "string" ? data : data.toString("utf8"));
    });
    this.socket.on("error", (err) => {
      this.onError?.(err instanceof Error ? err.message : String(err));
    });
    this.socket.on("close", () => this.onClose?.());
  }

  send(data: string): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(data);
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      /* already closed */
    }
  }
}

// ---------------------------------------------------------------------------
// RPC allowlist (blueprint §3 surface — path templates, no passthrough)
// ---------------------------------------------------------------------------

interface AllowlistRule {
  method: string;
  template: string;
  regex: RegExp;
}

function templateToRegex(template: string): RegExp {
  const parts = template
    .split("/")
    .map((seg) => (seg.startsWith(":") ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  return new RegExp(`^${parts.join("/")}$`);
}

const RPC_ALLOWLIST_TEMPLATES: ReadonlyArray<readonly [string, string]> = [
  ["GET", "/api/profiles"],
  ["POST", "/api/profiles/:id/discover"],
  ["GET", "/api/projects"],
  ["GET", "/api/projects/:id/files"],
  ["GET", "/api/projects/:id/file"],
  ["GET", "/api/threads"],
  ["POST", "/api/threads"],
  ["GET", "/api/threads/:id"],
  ["PATCH", "/api/threads/:id"],
  ["POST", "/api/threads/:id/regenerate-title"],
  ["GET", "/api/threads/:id/stats"],
  ["GET", "/api/threads/:id/context"],
  ["POST", "/api/threads/:id/compact"],
  ["POST", "/api/threads/:id/reset-context"],
  ["GET", "/api/threads/:id/checkpoints"],
  ["GET", "/api/threads/:id/attachments"],
  ["POST", "/api/threads/:id/attachments"],
  ["GET", "/api/threads/:id/attachments/:attId"],
  ["GET", "/api/threads/:id/subagents"],
  ["GET", "/api/threads/:id/events"],
  ["POST", "/api/threads/:id/messages"],
  ["GET", "/api/threads/:id/queue"],
  ["POST", "/api/threads/:id/queue"],
  ["DELETE", "/api/threads/:id/queue/:itemId"],
  ["POST", "/api/threads/:id/cancel"],
  ["POST", "/api/threads/:id/fork"],
  ["POST", "/api/threads/:id/permissions/all"],
  ["POST", "/api/threads/:id/permissions/:reqId"],
  ["PUT", "/api/threads/:id/ratings"],
  ["GET", "/api/prompts"],
  ["POST", "/api/prompts"],
  ["GET", "/api/skills"],
  ["GET", "/api/browser/tabs"],
  ["POST", "/api/browser/open"],
  ["POST", "/api/browser/navigate"],
  ["POST", "/api/browser/close"],
  ["GET", "/api/browser/console-logs"],
  ["GET", "/api/browser/network-errors"],
  ["GET", "/api/terminals"],
  ["POST", "/api/terminals"],
  ["GET", "/api/terminals/:id"],
  ["POST", "/api/terminals/:id/input"],
  ["POST", "/api/terminals/:id/resize"],
  ["DELETE", "/api/terminals/:id"],
  ["GET", "/api/notes"],
  ["POST", "/api/notes"],
  ["PATCH", "/api/notes/:id"],
  ["DELETE", "/api/notes/:id"],
  ["GET", "/api/tts/status"],
  ["POST", "/api/tts/synthesize"],
  ["DELETE", "/api/tts/synthesize"],
];

const RPC_ALLOWLIST: readonly AllowlistRule[] = RPC_ALLOWLIST_TEMPLATES.map(
  ([method, template]) => ({ method, template, regex: templateToRegex(template) }),
);

/** True when (method, path) is on the blueprint §3 RPC allowlist. */
export function isRelayRpcAllowed(method: string, path: string): boolean {
  const pathname = path.split("?")[0] ?? path;
  const upper = method.toUpperCase();
  return RPC_ALLOWLIST.some((rule) => rule.method === upper && rule.regex.test(pathname));
}

// ---------------------------------------------------------------------------
// Bridge
// ---------------------------------------------------------------------------

type IdentityPrivateKey = Awaited<ReturnType<typeof generateIdentityKeyPair>>["privateKey"];

interface HostIdentity {
  privateKey: IdentityPrivateKey;
  publicSpkiB64: string;
}

interface PendingPairing {
  pairCode: string;
  codeHash: string;
  expiresAt: number;
  label: string;
}

interface PendingHandshake {
  deviceId: string;
  senderPubB64: string;
  mode: "pinned" | "pairing";
  /** sha256 hash of the expected pairCode (pairing mode only). */
  pairCodeHash: string | null;
  label: string;
  transcript: Uint8Array;
  transcriptHash: Uint8Array;
  keys: Awaited<ReturnType<typeof deriveSessionKeys>>;
}

interface ActiveSession {
  session: E2eeSession;
  sas: string;
  /** Serializes sealFrame + wire send so concurrent RPC/event/sync frames stay strictly ordered. */
  sendChain: Promise<void>;
}

export class RelayBridge {
  readonly repo: RelayRepository;

  private readonly deps: RelayBridgeDeps;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly rateLimiter: SlidingWindowRateLimiter;
  private readonly failureGuard: PairFailureGuard;
  private readonly coalescer: StreamCoalescer;

  private identity: HostIdentity | null = null;
  private identityPromise: Promise<HostIdentity> | null = null;
  private transport: RelayTransport | null = null;
  private state: RelayConnectionState = "disconnected";
  private joined = false;
  private lastError: string | null = null;
  private outerSeq = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly keepaliveIntervalMs: number;
  private readonly keepaliveTimeoutMs: number;
  private keepaliveIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private keepaliveTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private lastInboundAt = 0;
  private lastPingSentAt = 0;
  private stopped = true;
  private started = false;

  private pendingPairing: PendingPairing | null = null;
  private pendingHandshake: PendingHandshake | null = null;
  private readonly sessions = new Map<string, ActiveSession>();
  private lastSas: string | null = null;

  constructor(deps: RelayBridgeDeps) {
    this.deps = deps;
    this.repo = new RelayRepository(deps.db);
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.rateLimiter = deps.rateLimiter ?? new SlidingWindowRateLimiter();
    this.failureGuard = deps.failureGuard ?? new PairFailureGuard({ now: this.now });
    this.keepaliveIntervalMs = deps.keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS;
    this.keepaliveTimeoutMs = deps.keepaliveTimeoutMs ?? DEFAULT_KEEPALIVE_TIMEOUT_MS;
    this.coalescer = new StreamCoalescer({
      clock: deps.clock ?? createDefaultClock(),
      onFlush: (batches) => {
        void this.flushEventBatches(batches).catch(() => undefined);
      },
    });
  }

  // ---- Lifecycle -----------------------------------------------------------

  /**
   * Dial out when enabled. Fire-and-forget safe. The host identity is loaded
   * lazily (first pairing/handshake): eager generation here would write to
   * the SecretStore on every boot even when the relay is disabled.
   */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.dial();
  }

  stop(): void {
    this.stopped = true;
    this.started = false;
    this.stopKeepalive();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const transport = this.transport;
    this.transport = null;
    this.joined = false;
    try {
      transport?.close();
    } catch {
      /* noop */
    }
    for (const entry of this.sessions.values()) {
      try {
        entry.session.dispose();
      } catch {
        /* noop */
      }
    }
    this.sessions.clear();
    this.pendingHandshake = null;
    this.state = this.repo.getConfig(this.now()).enabled ? "disconnected" : "disabled";
    try {
      this.coalescer.dispose();
    } catch {
      /* noop */
    }
  }

  /** Attach a transport (production dialer calls this; tests attach fakes). */
  attachTransport(transport: RelayTransport): void {
    this.transport = transport;
    transport.onOpen = () => {
      const cfg = this.repo.getConfig(this.now());
      this.sendRaw({
        type: "join",
        room: cfg.roomId,
        role: "host",
        epoch: cfg.epoch,
      });
    };
    transport.onMessage = (data) => {
      void this.handleRawMessage(data).catch(() => undefined);
    };
    transport.onClose = () => {
      if (this.transport !== transport) return; // stale transport (restartDialing)
      this.stopKeepalive();
      this.transport = null;
      this.joined = false;
      for (const entry of this.sessions.values()) {
        try {
          entry.session.dispose();
        } catch {
          /* noop */
        }
      }
      this.sessions.clear();
      if (this.stopped) return;
      const cfg = this.repo.getConfig(this.now());
      this.state = cfg.enabled ? (this.lastError ? "error" : "disconnected") : "disabled";
      this.scheduleReconnect();
    };
    transport.onError = (message) => {
      this.lastError = message.slice(0, 256);
      if (!this.stopped && this.state !== "connected") this.state = "error";
    };
  }

  private dial(): void {
    if (this.stopped) return;
    const cfg = this.repo.getConfig(this.now());
    if (!cfg.enabled) {
      this.state = "disabled";
      return;
    }
    const effectiveUrl = cfg.relayUrl ?? DEFAULT_RELAY_URL;
    let dialUrl: string;
    try {
      dialUrl = resolveRelayRoomUrl(effectiveUrl, cfg.roomId);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.state = "error";
      return;
    }
    this.state = "connecting";
    const factory = this.deps.createTransport ?? ((url: string) => new WsRelayTransport(url));
    try {
      this.attachTransport(factory(dialUrl));
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.state = "error";
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const cfg = this.repo.getConfig(this.now());
    if (!cfg.enabled) return;
    const attempt = Math.min(this.reconnectAttempt, 6);
    this.reconnectAttempt += 1;
    const backoff = Math.min(30_000, 500 * 2 ** attempt);
    const jitter = Math.floor(this.random() * 250);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.state = "connecting";
      this.dial();
    }, backoff + jitter);
    // Never keep the process alive solely for a reconnect timer (tests).
    (this.reconnectTimer as { unref?: () => void }).unref?.();
  }

  /** Re-dial after a config change (enable/disable, URL, room rotation). */
  private restartDialing(): void {
    this.stopKeepalive();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const transport = this.transport;
    this.transport = null;
    this.joined = false;
    try {
      transport?.close();
    } catch {
      /* noop */
    }
    this.reconnectAttempt = 0;
    this.lastError = null;
    if (!this.stopped) this.dial();
  }

  // ---- Identity ------------------------------------------------------------

  /** Load (or generate+persist) the host ECDSA identity from the SecretStore. */
  async ensureIdentity(): Promise<HostIdentity> {
    if (this.identity) return this.identity;
    if (!this.identityPromise) {
      this.identityPromise = (async () => {
        const stored = await this.deps.secretStore.get(RELAY_HOST_IDENTITY_SECRET_REF);
        if (stored) {
          const parsed = JSON.parse(stored) as {
            privateJwk: IdentityJwk;
            publicSpki: string;
          };
          const privateKey = await importIdentityPrivateJwk(parsed.privateJwk);
          this.identity = { privateKey, publicSpkiB64: parsed.publicSpki };
          return this.identity;
        }
        const pair = await generateIdentityKeyPair();
        const privateJwk = await exportIdentityPrivateJwk(pair.privateKey);
        const publicSpkiB64 = bytesToBase64Url(await exportIdentityPublicSpki(pair.publicKey));
        await this.deps.secretStore.set(
          RELAY_HOST_IDENTITY_SECRET_REF,
          JSON.stringify({ v: 1, privateJwk, publicSpki: publicSpkiB64 }),
        );
        this.identity = { privateKey: pair.privateKey, publicSpkiB64 };
        return this.identity;
      })().catch((err) => {
        this.identityPromise = null;
        throw err;
      });
    }
    return this.identityPromise;
  }

  async getHostPublicKeyB64(): Promise<string> {
    return (await this.ensureIdentity()).publicSpkiB64;
  }

  // ---- Admin surface (used by relay-routes.ts) -----------------------------

  getConfig(): RelayConfigRecord {
    return this.repo.getConfig(this.now());
  }

  getStatus(): RelayStatusView {
    const cfg = this.repo.getConfig(this.now());
    let state = this.state;
    if (!cfg.enabled) state = "disabled";
    else if (this.joined) state = "connected";
    else if (state === "disabled") state = "disconnected";
    return {
      enabled: cfg.enabled,
      relayUrl: cfg.relayUrl ?? DEFAULT_RELAY_URL,
      defaultRelayUrl: DEFAULT_RELAY_URL,
      isCustomRelay: cfg.relayUrl !== null,
      roomId: cfg.roomId,
      epoch: cfg.epoch,
      state,
      pairedDeviceCount: this.repo.countActiveDevices(),
      activeSessionCount: this.sessions.size,
      sas: this.lastSas,
      lastError: this.lastError,
    };
  }

  async patchConfig(patch: {
    enabled?: boolean;
    relayUrl?: string | null;
    rotateRoom?: boolean;
  }): Promise<RelayConfigRecord> {
    if (typeof patch.relayUrl === "string" && patch.relayUrl.length > 0) {
      assertSecureRelayUrl(patch.relayUrl);
    }
    const before = this.repo.getConfig(this.now());
    const updated = this.repo.patchConfig(patch, this.now());
    const dialShapeChanged =
      updated.enabled !== before.enabled ||
      updated.relayUrl !== before.relayUrl ||
      updated.roomId !== before.roomId ||
      updated.epoch !== before.epoch;
    if (dialShapeChanged) {
      // Epoch/room changes invalidate every live session immediately.
      if (updated.epoch !== before.epoch || updated.roomId !== before.roomId) {
        for (const entry of this.sessions.values()) {
          try {
            entry.session.dispose();
          } catch {
            /* noop */
          }
        }
        this.sessions.clear();
        this.pendingHandshake = null;
      }
      this.restartDialing();
    }
    return updated;
  }

  /**
   * Generate a single-use pairing code (5-min TTL). The plaintext code lives
   * only in memory until consumed; the QR link carries it in `#fragment`.
   */
  async createPairing(label?: string): Promise<{
    pairingId: string;
    link: string;
    expiresAt: number;
    sas: string;
    roomId: string;
    epoch: number;
  }> {
    const cfg = this.repo.getConfig(this.now());
    const effectiveUrl = cfg.relayUrl ?? DEFAULT_RELAY_URL;
    const dialUrl = resolveRelayRoomUrl(effectiveUrl, cfg.roomId);
    const identity = await this.ensureIdentity();
    // A freshly issued QR starts a clean pairing window: drop a stale pending
    // handshake, relay-handshake rate buckets, and failure lockouts so earlier
    // failed/stale attempts can never block the same device re-pairing.
    this.pendingHandshake = null;
    this.rateLimiter.resetPrefix("relay-handshake:");
    this.failureGuard.clearAll();
    const pairCode = generatePairCode();
    const codeHash = sha256Hex(pairCode);
    const cleanLabel = (label ?? "").trim().slice(0, 128);
    const expiresAt = this.now() + PAIRING_TTL_MS;
    this.repo.deleteUnconsumedPairingTokens();
    const token = this.repo.createPairingToken({
      codeHash,
      label: cleanLabel,
      expiresAt,
      now: this.now(),
    });
    this.pendingPairing = { pairCode, codeHash, expiresAt, label: cleanLabel };
    const sas = deriveSasCode(
      await sha256(concatBytes(base64UrlToBytes(identity.publicSpkiB64), utf8ToBytes(pairCode))),
    );
    const link = formatPairingLink({
      relay: dialUrl,
      room: cfg.roomId,
      epoch: cfg.epoch,
      hostPub: identity.publicSpkiB64,
      pairCode,
      sas,
    });
    return { pairingId: token.id, link, expiresAt, sas, roomId: cfg.roomId, epoch: cfg.epoch };
  }

  listDevicesPublic(): RelayPublicDevice[] {
    return this.repo.listDevices().map((d) => ({
      id: d.id,
      label: d.label,
      epoch: d.epoch,
      scopes: d.scopes,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      revokedAt: d.revokedAt,
    }));
  }

  /**
   * Revoke a device: stamp `revoked_at`, bump the room epoch, and drop every
   * live session immediately (old keys die with the epoch).
   */
  revokeDevice(deviceId: string): { revoked: boolean; epoch: number } {
    const revoked = this.repo.revokeDevice(deviceId, this.now());
    const epoch = revoked ? this.repo.bumpEpoch(this.now()) : this.repo.getConfig(this.now()).epoch;
    for (const [id, entry] of this.sessions) {
      void id;
      try {
        entry.session.dispose();
      } catch {
        /* noop */
      }
    }
    this.sessions.clear();
    this.pendingHandshake = null;
    if (revoked) this.restartDialing();
    return { revoked, epoch };
  }

  // ---- Event streaming seam (called from app.ts broadcastThread) ----------- 

  publishThreadEvent(record: {
    threadId: string;
    type?: string;
    seq?: number;
    [key: string]: unknown;
  }): void {
    if (this.sessions.size === 0 || this.coalescer.isDisposed) return;
    const kind =
      record.type === "permission_request"
        ? "permission"
        : record.type === "error"
          ? "error"
          : "delta";
    try {
      this.coalescer.push({
        streamId: record.threadId,
        kind,
        payload: utf8ToBytes(JSON.stringify(record)),
      });
    } catch {
      /* disposed mid-flight */
    }
  }

  private async flushEventBatches(
    batches: ReadonlyArray<{
      streamId: string;
      items: ReadonlyArray<{ payload: Uint8Array }>;
    }>,
  ): Promise<void> {
    const sessions = [...this.sessions.values()];
    if (sessions.length === 0) return;
    for (const batch of batches) {
      const events: unknown[] = [];
      for (const item of batch.items) {
        try {
          events.push(JSON.parse(bytesToUtf8(item.payload)) as unknown);
        } catch {
          events.push(bytesToUtf8(item.payload));
        }
      }
      const plaintext = utf8ToBytes(JSON.stringify({ type: "event-batch", events }));
      for (const entry of sessions) {
        await this.sealAndSend(entry, batch.streamId, "event", plaintext).catch(
          () => undefined,
        );
      }
    }
  }

  // ---- Wire handling ---------------------------------------------------------

  private sendRaw(value: unknown): void {
    try {
      this.transport?.send(JSON.stringify(value));
    } catch {
      /* transport gone */
    }
  }

  private sendRelayPayload(payload: string, to: string): void {
    const cfg = this.repo.getConfig(this.now());
    this.sendRaw({
      type: "relay",
      room: cfg.roomId,
      from: "host",
      to,
      frameSeq: this.outerSeq++,
      payload,
    });
  }

  private sealAndSend(
    entry: ActiveSession,
    streamId: string,
    kind: "rpc-res" | "event" | "chunk" | "ping" | "pong" | "bye",
    plaintext: Uint8Array,
    deviceId?: string,
  ): Promise<void> {
    const task = entry.sendChain.then(async () => {
      const frame: EncryptedFrame = await entry.session.sealFrame({
        streamId,
        kind,
        plaintext,
        ts: Math.trunc(this.now()),
      });
      const target =
        deviceId ??
        [...this.sessions.entries()].find(([, e]) => e === entry)?.[0] ??
        "client";
      this.sendRelayPayload(encodeOuterPayload(frame), target);
    });
    // Keep the chain moving even if one send fails (e.g. session disposed).
    entry.sendChain = task.catch(() => undefined);
    return task;
  }

  private clearKeepaliveTimeout(): void {
    if (this.keepaliveTimeoutTimer) {
      clearTimeout(this.keepaliveTimeoutTimer);
      this.keepaliveTimeoutTimer = null;
    }
  }

  private stopKeepalive(): void {
    if (this.keepaliveIntervalTimer) {
      clearInterval(this.keepaliveIntervalTimer);
      this.keepaliveIntervalTimer = null;
    }
    this.clearKeepaliveTimeout();
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    if (this.stopped || !this.joined || !this.transport) return;
    this.keepaliveIntervalTimer = setInterval(() => {
      this.sendKeepalivePing();
    }, this.keepaliveIntervalMs);
    (this.keepaliveIntervalTimer as { unref?: () => void }).unref?.();
  }

  private sendKeepalivePing(): void {
    if (this.stopped || !this.joined || !this.transport) {
      this.stopKeepalive();
      return;
    }
    this.lastPingSentAt = this.now();
    try {
      this.transport.send(RELAY_KEEPALIVE_PING_FRAME);
    } catch {
      /* transport gone */
    }
    this.clearKeepaliveTimeout();
    this.keepaliveTimeoutTimer = setTimeout(() => {
      this.handleKeepaliveTimeout();
    }, this.keepaliveTimeoutMs);
    (this.keepaliveTimeoutTimer as { unref?: () => void }).unref?.();
  }

  private handleKeepaliveTimeout(): void {
    this.keepaliveTimeoutTimer = null;
    if (this.stopped || !this.joined) return;
    if (this.lastInboundAt >= this.lastPingSentAt) return;
    this.stopKeepalive();
    this.joined = false;
    this.state = "disconnected";
    this.lastError = "relay keepalive timed out";
    // Null ref first so stale close callbacks are ignored.
    const transport = this.transport;
    this.transport = null;
    for (const entry of this.sessions.values()) {
      try {
        entry.session.dispose();
      } catch {
        /* noop */
      }
    }
    this.sessions.clear();
    try {
      transport?.close();
    } catch {
      /* already closed */
    }
    this.scheduleReconnect();
  }

  /** Handle one raw outer-relay message (transport seam for tests). */
  async handleRawMessage(data: string): Promise<void> {
    this.lastInboundAt = this.now();
    this.clearKeepaliveTimeout();
    let value: unknown;
    try {
      value = JSON.parse(data) as unknown;
    } catch {
      return;
    }
    const parsed = RelayOuterMessageSchema.safeParse(value);
    if (!parsed.success) return;
    const msg = parsed.data;
    switch (msg.type) {
      case "joined":
        this.joined = true;
        this.reconnectAttempt = 0;
        this.lastError = null;
        this.state = "connected";
        this.startKeepalive();
        return;
      case "ping":
        this.sendRaw({ type: "pong", ts: msg.ts ?? this.now() });
        return;
      case "pong":
        // Watchdog already cleared above on inbound frame.
        return;
      case "error":
        // Never reflect relay-provided message text into status/logs.
        this.lastError = hostRelayErrorText(msg.code);
        return;
      case "relay": {
        const cfg = this.repo.getConfig(this.now());
        if (msg.room !== cfg.roomId) return;
        await this.handleRelayPayload(msg.payload, msg.to);
        return;
      }
      default:
        return;
    }
  }

  private async handleRelayPayload(payload: string, to: string): Promise<void> {
    // Cleartext handshake messages first (public values only).
    let probe: unknown;
    try {
      probe = JSON.parse(payload) as unknown;
    } catch {
      probe = null;
    }
    const probeType =
      probe && typeof probe === "object" && "type" in probe
        ? String((probe as { type: unknown }).type)
        : "";
    if (probeType === "handshake-init") {
      await this.handleHandshakeInit(probe, to);
      return;
    }
    if (probeType === "handshake-confirm") {
      await this.handleHandshakeConfirm(probe);
      return;
    }
    if (probeType === "handshake-resp") return;

    // Encrypted frame: try each live session (AEAD picks the right one).
    let frame: EncryptedFrame;
    try {
      frame = decodeOuterPayload(payload);
    } catch {
      return;
    }
    for (const [deviceId, entry] of this.sessions) {
      let plaintext: Uint8Array;
      try {
        plaintext = (await entry.session.openFrame(frame)).plaintext;
      } catch {
        continue;
      }
      await this.handleInnerPlaintext(entry, deviceId, frame.kind, plaintext);
      return;
    }
  }

  private async handleInnerPlaintext(
    entry: ActiveSession,
    deviceId: string,
    kind: string,
    plaintext: Uint8Array,
  ): Promise<void> {
    if (kind === "ping") {
      await this.sealAndSend(entry, deviceId, "pong", utf8ToBytes("{}"), deviceId).catch(
        () => undefined,
      );
      return;
    }
    if (kind === "bye" || kind === "pong") return;
    let value: unknown;
    try {
      value = JSON.parse(bytesToUtf8(plaintext)) as unknown;
    } catch {
      return;
    }
    const type =
      value && typeof value === "object" && "type" in value
        ? String((value as { type: unknown }).type)
        : "";
    if (type === "rpc-req") {
      await this.dispatchRpc(entry, deviceId, value as RpcRequestPayload);
    } else if (type === "sync") {
      await this.handleSync(entry, deviceId, value as { threadId: string; sinceSeq: number });
    } else if (type === "revoke") {
      const target =
        value && typeof value === "object" && "deviceId" in value
          ? String((value as { deviceId: unknown }).deviceId)
          : "";
      if (target === deviceId) {
        await this.sealAndSend(entry, deviceId, "bye", utf8ToBytes("{}"), deviceId).catch(
          () => undefined,
        );
        this.revokeDevice(deviceId);
      }
    }
    // rpc-res / resync-required inbound to the host are ignored by design.
  }

  // ---- Handshake -------------------------------------------------------------

  private async storedPubMatches(device: RelayDeviceRecord, senderPubB64: string): Promise<boolean> {
    try {
      const jwk = JSON.parse(device.devicePubJwk) as never;
      const key = await globalThis.crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["verify"],
      );
      const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey("spki", key));
      return bytesToBase64Url(spki) === senderPubB64;
    } catch {
      return false;
    }
  }

  private senderPubToJwk(senderPubB64: string): string {
    // SPKI P-256 keys end with the 65-byte uncompressed point 0x04‖X‖Y.
    // (Imported verify keys are non-extractable, so derive the public JWK
    // from the SPKI bytes instead of exportKey.)
    const spki = base64UrlToBytes(senderPubB64);
    const point = spki.subarray(spki.length - 65);
    if (point.length !== 65 || point[0] !== 0x04) {
      throw new Error("sender public key is not a P-256 SPKI");
    }
    return JSON.stringify({
      kty: "EC",
      crv: "P-256",
      x: bytesToBase64Url(point.subarray(1, 33)),
      y: bytesToBase64Url(point.subarray(33, 65)),
    });
  }

  /** Send a static cleartext error payload to one client device. */
  private sendHostError(code: string, deviceId: string): void {
    this.sendRelayPayload(JSON.stringify({ type: "error", code }), deviceId);
  }

  private async handleHandshakeInit(probe: unknown, _to: string): Promise<void> {
    const parsed = HandshakeInitSchema.safeParse(probe);
    if (!parsed.success) return;
    const init: HandshakeInit = parsed.data;
    const cfg = this.repo.getConfig(this.now());

    const decision = this.rateLimiter.consume(
      `relay-handshake:${init.deviceId}`,
      RELAY_HANDSHAKE_RATE_LIMIT,
      this.now(),
    );
    if (!decision.allowed) {
      this.sendHostError("rate_limited", init.deviceId);
      return;
    }
    if (this.failureGuard.checkLocked(init.deviceId).locked) {
      this.sendHostError("pairing_locked", init.deviceId);
      return;
    }
    if (init.roomId !== cfg.roomId) {
      this.sendHostError("room_mismatch", init.deviceId);
      return;
    }
    if (init.epoch !== cfg.epoch) {
      // Explicitly a stale epoch (e.g. after revocation/QR refresh): fail
      // fast without counting toward the pairing failure lockout.
      this.sendHostError("epoch_mismatch", init.deviceId);
      return;
    }

    const device = this.repo.getDevice(init.deviceId);
    let mode: "pinned" | "pairing";
    let pairCodeMix: string | undefined;
    let pairCodeHash: string | null = null;
    let label = device?.label ?? "";
    const activePairing =
      this.pendingPairing !== null && this.now() < this.pendingPairing.expiresAt
        ? this.pendingPairing
        : null;

    if (device && device.revokedAt === null && (await this.storedPubMatches(device, init.senderPub))) {
      mode = "pinned";
    } else if (activePairing !== null) {
      mode = "pairing";
      pairCodeMix = activePairing.pairCode;
      pairCodeHash = activePairing.codeHash;
      label = activePairing.label || label;
    } else if (device && device.revokedAt !== null) {
      this.sendHostError("revoked", init.deviceId);
      return;
    } else {
      this.failureGuard.recordFailure(init.deviceId);
      this.sendHostError("pairing_rejected", init.deviceId);
      return;
    }

    const identity = await this.ensureIdentity();
    const hostEph = await generateEphemeralEcdhKeyPair();
    const hostNonce = generateNonce();
    const clientEphPub = base64UrlToBytes(init.ephPub);
    const clientNonce = base64UrlToBytes(init.nonce);
    const transcript = buildHandshakeTranscript({
      roomId: cfg.roomId,
      epoch: cfg.epoch,
      hostEphPub: hostEph.publicKeyRaw,
      clientEphPub,
      hostNonce,
      clientNonce,
    });
    const transcriptHash = await sha256(transcript);
    const sig = await signBytes(identity.privateKey, transcript);
    const shared = await deriveEcdhSharedBits(hostEph.privateKey, clientEphPub);
    const keys = await deriveSessionKeys({
      sharedBits: shared,
      transcriptHash,
      ...(pairCodeMix ? { pairCode: pairCodeMix } : {}),
    });
    const resp = {
      type: "handshake-resp" as const,
      v: 1 as const,
      suite: "p256-hkdf-sha256-aes256gcm" as const,
      roomId: cfg.roomId,
      epoch: cfg.epoch,
      role: "host" as RelayRole,
      senderPub: identity.publicSpkiB64,
      ephPub: bytesToBase64Url(hostEph.publicKeyRaw),
      nonce: bytesToBase64Url(hostNonce),
      sig: bytesToBase64Url(sig),
      confirm: await computeKeyConfirmation(keys.confirm, transcriptHash, "host"),
    };
    this.pendingHandshake = {
      deviceId: init.deviceId,
      senderPubB64: init.senderPub,
      mode,
      pairCodeHash,
      label,
      transcript,
      transcriptHash,
      keys,
    };
    this.sendRelayPayload(JSON.stringify(resp), init.deviceId);
  }

  private async handleHandshakeConfirm(probe: unknown): Promise<void> {
    const parsed = HandshakeConfirmSchema.safeParse(probe);
    if (!parsed.success) return;
    const confirmMsg: HandshakeConfirm = parsed.data;
    const pending = this.pendingHandshake;
    if (!pending || pending.deviceId !== confirmMsg.deviceId) {
      this.sendHostError("handshake_rejected", confirmMsg.deviceId);
      return;
    }
    const cfg = this.repo.getConfig(this.now());
    if (confirmMsg.roomId !== cfg.roomId) {
      this.pendingHandshake = null;
      this.sendHostError("room_mismatch", confirmMsg.deviceId);
      return;
    }
    if (confirmMsg.epoch !== cfg.epoch) {
      this.pendingHandshake = null;
      this.sendHostError("epoch_mismatch", confirmMsg.deviceId);
      return;
    }

    let verified = false;
    try {
      const clientPub = await importIdentityPublicSpki(base64UrlToBytes(pending.senderPubB64));
      const sigOk = await verifyBytes(
        clientPub,
        base64UrlToBytes(confirmMsg.sig),
        pending.transcript,
      );
      const macOk = await verifyKeyConfirmation(
        pending.keys.confirm,
        pending.transcriptHash,
        "client",
        confirmMsg.confirm,
      );
      verified = sigOk && macOk;
    } catch {
      verified = false;
    }
    if (!verified) {
      this.failureGuard.recordFailure(confirmMsg.deviceId);
      this.pendingHandshake = null;
      this.sendHostError("handshake_rejected", confirmMsg.deviceId);
      return;
    }

    if (pending.mode === "pairing") {
      if (!pending.pairCodeHash) {
        this.pendingHandshake = null;
        this.sendHostError("pairing_rejected", confirmMsg.deviceId);
        return;
      }
      const consumed = this.repo.consumePairingToken(pending.pairCodeHash, this.now());
      if (!consumed) {
        this.failureGuard.recordFailure(confirmMsg.deviceId);
        this.pendingHandshake = null;
        this.sendHostError("pairing_rejected", confirmMsg.deviceId);
        return;
      }
      this.pendingPairing = null;
      let pubJwk = "";
      try {
        pubJwk = await this.senderPubToJwk(pending.senderPubB64);
      } catch {
        this.failureGuard.recordFailure(confirmMsg.deviceId);
        this.pendingHandshake = null;
        this.sendHostError("handshake_rejected", confirmMsg.deviceId);
        return;
      }
      this.repo.upsertDevice({
        id: pending.deviceId,
        label: pending.label || `Relay device ${pending.deviceId.slice(0, 8)}`,
        devicePubJwk: pubJwk,
        epoch: cfg.epoch,
        scopes: [...DEFAULT_DEVICE_SCOPES],
        now: this.now(),
      });
    } else {
      this.repo.touchLastSeen(pending.deviceId, this.now());
    }

    const session = new E2eeSession({ role: "host", epoch: cfg.epoch, keys: pending.keys });
    const sas = deriveSasCode(pending.transcriptHash);
    const previous = this.sessions.get(pending.deviceId);
    try {
      previous?.session.dispose();
    } catch {
      /* noop */
    }
    this.sessions.set(pending.deviceId, { session, sas, sendChain: Promise.resolve() });
    this.lastSas = sas;
    this.failureGuard.reset(pending.deviceId);
    this.pendingHandshake = null;
  }

  // ---- RPC dispatch (allowlist only, via app.inject) -------------------------

  private async dispatchRpc(
    entry: ActiveSession,
    deviceId: string,
    req: RpcRequestPayload,
  ): Promise<void> {
    if (!isRelayRpcAllowed(req.method, req.path)) {
      await this.sealAndSend(
        entry,
        deviceId,
        "rpc-res",
        utf8ToBytes(
          JSON.stringify({
            type: "rpc-res",
            correlationId: req.correlationId,
            status: 403,
            body: { statusCode: 403, error: "forbidden path" },
          }),
        ),
        deviceId,
      ).catch(() => undefined);
      return;
    }
    let status: number;
    let body: unknown;
    try {
      const res = await this.deps.app.inject({
        method: req.method,
        url: req.path,
        ...(req.body !== undefined ? { payload: req.body } : {}),
        headers: { "x-noodlecup-relay-device": deviceId },
      });
      status = res.statusCode;
      body = decodeInjectBody(res);
    } catch {
      status = 502;
      body = { statusCode: 502, error: "relay dispatch failed" };
    }
    let payloadBytes = utf8ToBytes(
      JSON.stringify({ type: "rpc-res", correlationId: req.correlationId, status, body }),
    );
    if (payloadBytes.byteLength > MAX_RPC_RESPONSE_BYTES) {
      payloadBytes = utf8ToBytes(
        JSON.stringify({
          type: "rpc-res",
          correlationId: req.correlationId,
          status: 413,
          body: {
            statusCode: 413,
            error: "response too large for relay frame; request a smaller page (e.g. ?lazy=1)",
          },
        }),
      );
    }
    await this.sealAndSend(
      entry,
      deviceId,
      "rpc-res",
      payloadBytes,
      deviceId,
    ).catch(() => undefined);
  }

  // ---- Sync / resume ----------------------------------------------------------

  private async handleSync(
    entry: ActiveSession,
    deviceId: string,
    payload: { threadId: string; sinceSeq: number },
  ): Promise<void> {
    const { threadId, sinceSeq } = payload;
    let latest = 0;
    let oldest = 0;
    try {
      latest = this.deps.threadEvents.maxSeq(threadId);
      const first = this.deps.threadEvents.listAfterSeq(threadId, 0, 1);
      oldest = first.length > 0 ? first[0]!.seq : latest;
    } catch {
      latest = 0;
      oldest = 0;
    }
    let decision: ReturnType<typeof evaluateResumeCursor>;
    try {
      decision = evaluateResumeCursor({
        clientLastSeq: sinceSeq,
        hostOldestSeq: oldest,
        hostLatestSeq: latest,
      });
    } catch {
      decision = {
        verdict: "resync-required",
        reason: "gap",
        clientLastSeq: sinceSeq,
        hostOldestSeq: oldest,
        hostLatestSeq: latest,
      };
    }

    if (decision.verdict === "resync-required") {
      await this.sealAndSend(
        entry,
        deviceId,
        "event",
        utf8ToBytes(
          JSON.stringify({
            type: "resync-required",
            threadId,
            hostOldestSeq: decision.hostOldestSeq,
            hostLatestSeq: decision.hostLatestSeq,
          }),
        ),
        deviceId,
      ).catch(() => undefined);
      return;
    }
    // Initial open (sinceSeq <= 0): client loads the tail via ?lazy=1. Never
    // burst-replay hundreds/thousands of frames over the relay on first open.
    if (sinceSeq <= 0) {
      await this.sealAndSend(
        entry,
        deviceId,
        "event",
        utf8ToBytes(
          JSON.stringify({ type: "sync-complete", threadId, latestSeq: latest }),
        ),
        deviceId,
      ).catch(() => undefined);
      return;
    }

    if (latest - sinceSeq > MAX_SYNC_REPLAY_EVENTS) {
      await this.sealAndSend(
        entry,
        deviceId,
        "event",
        utf8ToBytes(
          JSON.stringify({
            type: "resync-required",
            threadId,
            hostOldestSeq: oldest,
            hostLatestSeq: latest,
          }),
        ),
        deviceId,
      ).catch(() => undefined);
      return;
    }

    if (decision.verdict === "replay") {
      const events = this.deps.threadEvents.listAfterSeq(
        threadId,
        sinceSeq,
        MAX_SYNC_REPLAY_EVENTS,
      );
      // Coalesce replay into bounded event-batch frames so reconnects never trip relay rate limits.
      let batch: Array<{ seq: number } & Record<string, unknown>> = [];
      let batchBytes = 0;
      const flushBatch = async () => {
        if (batch.length === 0) return;
        const toSend = batch;
        batch = [];
        batchBytes = 0;
        await this.sealAndSend(
          entry,
          deviceId,
          "event",
          utf8ToBytes(JSON.stringify({ type: "event-batch", events: toSend })),
          deviceId,
        ).catch(() => undefined);
      };
      for (const record of events) {
        const recSize = utf8ToBytes(JSON.stringify(record)).byteLength;
        if (batch.length > 0 && batchBytes + recSize > MAX_SYNC_BATCH_BYTES) {
          await flushBatch();
        }
        batch.push(record);
        batchBytes += recSize;
      }
      await flushBatch();
    }
    await this.sealAndSend(
      entry,
      deviceId,
      "event",
      utf8ToBytes(
        JSON.stringify({ type: "sync-complete", threadId, latestSeq: latest }),
      ),
      deviceId,
    ).catch(() => undefined);
  }
}

function decodeInjectBody(res: { statusCode: number; payload: string; rawPayload?: Buffer }): unknown {
  if (res.statusCode === 204 || !res.payload) return undefined;
  try {
    return JSON.parse(res.payload) as unknown;
  } catch {
    const raw = res.rawPayload ?? Buffer.from(res.payload, "binary");
    return { encoding: "base64", data: raw.toString("base64") };
  }
}
