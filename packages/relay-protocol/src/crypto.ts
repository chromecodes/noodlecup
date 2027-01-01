/**
 * Pure WebCrypto session engine for the Noodlecup E2EE relay protocol.
 *
 * Standard primitives only — zero custom crypto:
 *   ECDSA P-256 (identity signing) · ECDH P-256 (ephemeral KEX) ·
 *   HKDF-SHA256 (directional subkeys) · AES-256-GCM (frames) · HMAC-SHA256
 *   (key confirmation). Runs unchanged on Node 22+, Chromium/Android WebView
 *   and Cloudflare Workers via `globalThis.crypto.subtle`.
 *
 * Security posture (blueprint §2.3):
 *  - Directional AES-256-GCM subkeys: `host->client` and `client->host` are
 *    derived with separate HKDF info labels and are never interchangeable.
 *  - 96-bit IVs are *deterministic*: direction byte ‖ seq (u56) ‖ epoch (u32),
 *    never random, never reused under the same key.
 *  - The full frame header is bound into the AEAD AAD.
 *  - Receivers enforce a strictly monotonic per-direction `seq` (anti-replay)
 *    and reject any `epoch` mismatch (revocation/rotation guard).
 *  - Key confirmation MACs mix the one-time `pairCode` at initial pairing, so
 *    a relay that swaps handshake keys cannot forge confirmation without the
 *    QR secret.
 */

import {
  RELAY_CRYPTO_SUITE,
  RELAY_PROTOCOL_VERSION,
  EncryptedFrameSchema,
  type EncryptedFrame,
  type EncryptedFrameHeader,
  type InnerFrameKind,
  type RelayDirection,
  type RelayRole,
} from "./schemas.js";
import {
  DEFAULT_PAD_BUCKETS,
  base64UrlToBytes,
  bytesToBase64Url,
  concatBytes,
  constantTimeEqual,
  padToBucket,
  unpadFromBucket,
  utf8ToBytes,
  zeroizeBytes,
} from "./encoding.js";

// ---------------------------------------------------------------------------
// Canonical domain-separation labels (exported for cross-suite conformance)
// ---------------------------------------------------------------------------

export const TRANSCRIPT_DOMAIN = "noodlecup-relay-v1/transcript";
export const FRAME_AAD_DOMAIN = "noodlecup-relay-v1/frame";
export const HKDF_INFO_HOST_TO_CLIENT = "noodlecup-relay-v1/key/host->client/aes-256-gcm";
export const HKDF_INFO_CLIENT_TO_HOST = "noodlecup-relay-v1/key/client->host/aes-256-gcm";
export const HKDF_INFO_CONFIRM = "noodlecup-relay-v1/key/confirm/hmac-sha256";

const subtle = globalThis.crypto.subtle;

/**
 * Runtime buffers here are always plain `ArrayBuffer`-backed (never
 * SharedArrayBuffer); this adapts our `Uint8Array` values to the DOM
 * `BufferSource` ABI without widening public signatures.
 */
function bs(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type SessionErrorCode =
  | "replay"
  | "epoch-mismatch"
  | "auth"
  | "direction"
  | "invalid-frame"
  | "disposed"
  | "limit";

export class SessionError extends Error {
  readonly code: SessionErrorCode;

  constructor(code: SessionErrorCode, message: string) {
    super(message);
    this.name = "SessionError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Small byte/int helpers (canonical encodings)
// ---------------------------------------------------------------------------

const U32_MAX = 0xffffffff;
const SEQ_IV_LIMIT = 2 ** 56; // seq occupies 56 IV bits
const SEQ_SESSION_LIMIT = Number.MAX_SAFE_INTEGER; // 2^53 - 1

function assertUint(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new SessionError("invalid-frame", `${name} out of range: ${value}`);
  }
}

function uint32Be(value: number): Uint8Array {
  assertUint("u32 value", value, U32_MAX);
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

function uint64Be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value >= 2 ** 64) {
    throw new SessionError("invalid-frame", `u64 value out of range: ${value}`);
  }
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value));
  return out;
}

function lengthPrefixed(bytes: Uint8Array): Uint8Array {
  return concatBytes(uint32Be(bytes.length), bytes);
}

// ---------------------------------------------------------------------------
// Identity keys (long-lived, ECDSA P-256)
// ---------------------------------------------------------------------------

export interface IdentityKeyPair {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

/** Minimal JWK shape used for persisted identity keys (kept structural so
 * the package never depends on environment-specific DOM lib types). */
export interface IdentityJwk {
  kty: string;
  crv: string;
  x?: string;
  y?: string;
  d?: string;
  ext?: boolean;
  key_ops?: string[];
}

export async function generateIdentityKeyPair(): Promise<IdentityKeyPair> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as { publicKey: CryptoKey; privateKey: CryptoKey };
  return { publicKey: pair.publicKey, privateKey: pair.privateKey };
}

/** Export the identity public key as DER SPKI (wire/QR/DB representation). */
export async function exportIdentityPublicSpki(publicKey: CryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await subtle.exportKey("spki", publicKey));
}

export async function importIdentityPublicSpki(spki: Uint8Array): Promise<CryptoKey> {
  return subtle.importKey("spki", bs(spki), { name: "ECDSA", namedCurve: "P-256" }, false, [
    "verify",
  ]);
}

/** Export the identity private key as JWK (for secure-storage persistence). */
export async function exportIdentityPrivateJwk(privateKey: CryptoKey): Promise<IdentityJwk> {
  return (await subtle.exportKey("jwk", privateKey)) as unknown as IdentityJwk;
}


export async function importIdentityPrivateJwk(jwk: IdentityJwk): Promise<CryptoKey> {
  return subtle.importKey(
    "jwk",
    jwk as unknown as JsonWebKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

/** ECDSA P-256 / SHA-256 signature (WebCrypto emits raw 64-byte r‖s). */
export async function signBytes(privateKey: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, bs(data)),
  );
}

export async function verifyBytes(
  publicKey: CryptoKey,
  signature: Uint8Array,
  data: Uint8Array,
): Promise<boolean> {
  return subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, bs(signature), bs(data));
}

// ---------------------------------------------------------------------------
// CSPRNG id generators (no hardcoded material anywhere)
// ---------------------------------------------------------------------------

export function randomBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/** 128-bit random nonce. */
export function generateNonce(): Uint8Array {
  return randomBytes(16);
}

/** 192-bit one-time pairing secret, base64url (32 chars). */
export function generatePairCode(): string {
  return bytesToBase64Url(randomBytes(24));
}

/** 128-bit random room id, base64url (22 chars). */
export function generateRoomId(): string {
  return bytesToBase64Url(randomBytes(16));
}

/** 96-bit random device id, base64url (16 chars). */
export function generateDeviceId(): string {
  return bytesToBase64Url(randomBytes(12));
}

// ---------------------------------------------------------------------------
// Ephemeral ECDH P-256
// ---------------------------------------------------------------------------

export interface EphemeralEcdhKeyPair {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  /** Raw 65-byte uncompressed point — the wire representation. */
  publicKeyRaw: Uint8Array;
}

export async function generateEphemeralEcdhKeyPair(): Promise<EphemeralEcdhKeyPair> {
  const pair = (await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveKey",
    "deriveBits",
  ])) as { publicKey: CryptoKey; privateKey: CryptoKey };
  const publicKeyRaw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, publicKeyRaw };
}

export async function deriveEcdhSharedBits(
  privateKey: CryptoKey,
  peerPublicKeyRaw: Uint8Array,
): Promise<Uint8Array> {
  const peer = await subtle.importKey(
    "raw",
    bs(peerPublicKeyRaw),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  return new Uint8Array(
    await subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, 256),
  );
}

// ---------------------------------------------------------------------------
// Handshake transcript (canonical, host-before-client ordering)
// ---------------------------------------------------------------------------

export interface HandshakeTranscriptInput {
  roomId: string;
  epoch: number;
  hostEphPub: Uint8Array;
  clientEphPub: Uint8Array;
  hostNonce: Uint8Array;
  clientNonce: Uint8Array;
  protocolVersion?: number;
  suite?: string;
}

/**
 * Canonical transcript bytes: domain tag, protocol version, suite id, room,
 * epoch, then host ephemeral pub, client ephemeral pub, host nonce, client
 * nonce — every variable-length field u32-length-prefixed.
 */
export function buildHandshakeTranscript(input: HandshakeTranscriptInput): Uint8Array {
  const protocolVersion = input.protocolVersion ?? RELAY_PROTOCOL_VERSION;
  const suite = input.suite ?? RELAY_CRYPTO_SUITE;
  assertUint("epoch", input.epoch, U32_MAX);
  for (const [name, bytes] of [
    ["hostEphPub", input.hostEphPub],
    ["clientEphPub", input.clientEphPub],
    ["hostNonce", input.hostNonce],
    ["clientNonce", input.clientNonce],
  ] as const) {
    if (bytes.length === 0) {
      throw new SessionError("invalid-frame", `${name} must not be empty`);
    }
  }
  return concatBytes(
    lengthPrefixed(utf8ToBytes(TRANSCRIPT_DOMAIN)),
    uint32Be(protocolVersion),
    lengthPrefixed(utf8ToBytes(suite)),
    lengthPrefixed(utf8ToBytes(input.roomId)),
    uint32Be(input.epoch),
    lengthPrefixed(input.hostEphPub),
    lengthPrefixed(input.clientEphPub),
    lengthPrefixed(input.hostNonce),
    lengthPrefixed(input.clientNonce),
  );
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.digest("SHA-256", bs(bytes)));
}

// ---------------------------------------------------------------------------
// Session key derivation (HKDF-SHA256, directional subkeys)
// ---------------------------------------------------------------------------

export interface SessionKeys {
  /** AES-256-GCM key used by the host to seal (client to open). */
  hostToClient: CryptoKey;
  /** AES-256-GCM key used by the client to seal (host to open). */
  clientToHost: CryptoKey;
  /** HMAC-SHA256 key for key-confirmation MACs. */
  confirm: CryptoKey;
}

export interface DeriveSessionKeysOptions {
  /** 32-byte ECDH shared secret. */
  sharedBits: Uint8Array;
  /** 32-byte SHA-256 of the handshake transcript (HKDF salt). */
  transcriptHash: Uint8Array;
  /** One-time QR secret; mixes into the IKM at initial pairing only. */
  pairCode?: string | undefined;
}

export async function deriveSessionKeys(
  options: DeriveSessionKeysOptions,
): Promise<SessionKeys> {
  if (options.sharedBits.length === 0) {
    throw new SessionError("invalid-frame", "sharedBits must not be empty");
  }
  if (options.transcriptHash.length === 0) {
    throw new SessionError("invalid-frame", "transcriptHash must not be empty");
  }
  // Secret material rides in the IKM: 256-bit ECDH output (optionally) mixed
  // with the 192-bit pairCode so a relay that substitutes its own ephemeral
  // keys cannot derive the session keys — or forge confirmation — without
  // the QR secret.
  const ikm = options.pairCode
    ? concatBytes(options.sharedBits, utf8ToBytes(options.pairCode))
    : options.sharedBits;
  const baseKey = await subtle.importKey("raw", bs(ikm), "HKDF", false, ["deriveBits"]);
  const derive = async (info: string): Promise<Uint8Array> =>
    new Uint8Array(
      await subtle.deriveBits(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: bs(options.transcriptHash),
          info: bs(utf8ToBytes(info)),
        },
        baseKey,
        256,
      ),
    );
  const [hostToClientRaw, clientToHostRaw, confirmRaw] = await Promise.all([
    derive(HKDF_INFO_HOST_TO_CLIENT),
    derive(HKDF_INFO_CLIENT_TO_HOST),
    derive(HKDF_INFO_CONFIRM),
  ]);
  const toAesKey = (raw: Uint8Array): Promise<CryptoKey> =>
    subtle.importKey("raw", bs(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
  const [hostToClient, clientToHost, confirm] = await Promise.all([
    toAesKey(hostToClientRaw),
    toAesKey(clientToHostRaw),
    subtle.importKey(
      "raw",
      bs(confirmRaw),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    ),
  ]);
  return { hostToClient, clientToHost, confirm };
}

// ---------------------------------------------------------------------------
// Key confirmation (MAC over transcript hash + role)
// ---------------------------------------------------------------------------

export async function computeKeyConfirmation(
  confirmKey: CryptoKey,
  transcriptHash: Uint8Array,
  role: RelayRole,
): Promise<string> {
  const data = concatBytes(transcriptHash, utf8ToBytes(`confirm:${role}`));
  return bytesToBase64Url(new Uint8Array(await subtle.sign("HMAC", confirmKey, bs(data))));
}

/** Constant-time verification; malformed inputs verify to `false`. */
export async function verifyKeyConfirmation(
  confirmKey: CryptoKey,
  transcriptHash: Uint8Array,
  role: RelayRole,
  confirm: string,
): Promise<boolean> {
  let expected: Uint8Array;
  try {
    expected = base64UrlToBytes(confirm);
  } catch {
    return false;
  }
  const data = concatBytes(transcriptHash, utf8ToBytes(`confirm:${role}`));
  const actual = new Uint8Array(await subtle.sign("HMAC", confirmKey, bs(data)));
  return constantTimeEqual(actual, expected);
}

// ---------------------------------------------------------------------------
// Deterministic IV + AAD
// ---------------------------------------------------------------------------

const DIRECTION_BYTE: Record<RelayDirection, number> = {
  "host->client": 0,
  "client->host": 1,
};

/**
 * 96-bit AES-GCM IV: direction byte (1) ‖ epoch u32 BE (4 bytes) ‖ seq u56
 * BE (7 bytes). Deterministic in (epoch, direction, seq); never random, so
 * IVs can never collide under a fixed session key (keys rotate per session
 * and per epoch).
 */
export function deriveFrameIv(
  epoch: number,
  direction: RelayDirection,
  seq: number,
): Uint8Array {
  assertUint("epoch", epoch, U32_MAX);
  if (!Number.isInteger(seq) || seq < 0 || seq >= SEQ_IV_LIMIT) {
    throw new SessionError("invalid-frame", `seq out of IV range: ${seq}`);
  }
  const iv = new Uint8Array(12);
  const view = new DataView(iv.buffer);
  view.setUint8(0, DIRECTION_BYTE[direction]);
  view.setUint32(1, epoch); // bytes 1..5
  const seqBig = BigInt(seq);
  for (let i = 0; i < 7; i += 1) {
    iv[5 + i] = Number((seqBig >> BigInt(8 * (6 - i))) & 0xffn); // bytes 5..12
  }
  return iv;
}

/**
 * Canonical AAD bytes for a frame header: domain tag, u32 version,
 * direction byte, u32 epoch, u64 seq, then length-prefixed streamId, kind
 * and u64 ts. Both sealers and openers call this with the same typed fields,
 * so any header mutation breaks AEAD authentication.
 */
export function encodeFrameAad(header: EncryptedFrameHeader): Uint8Array {
  assertUint("epoch", header.epoch, U32_MAX);
  return concatBytes(
    lengthPrefixed(utf8ToBytes(FRAME_AAD_DOMAIN)),
    uint32Be(header.v),
    new Uint8Array([DIRECTION_BYTE[header.direction]]),
    uint32Be(header.epoch),
    uint64Be(header.seq),
    lengthPrefixed(utf8ToBytes(header.streamId)),
    lengthPrefixed(utf8ToBytes(header.kind)),
    uint64Be(header.ts),
  );
}

// ---------------------------------------------------------------------------
// Low-level AES-256-GCM (exported for conformance tests + callers)
// ---------------------------------------------------------------------------

export async function aesGcmSeal(
  key: CryptoKey,
  iv: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  const params: AesGcmParams = { name: "AES-GCM", iv: bs(iv), tagLength: 128 };
  if (aad) params.additionalData = bs(aad);
  return new Uint8Array(await subtle.encrypt(params, key, bs(plaintext)));
}

export async function aesGcmOpen(
  key: CryptoKey,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  const params: AesGcmParams = { name: "AES-GCM", iv: bs(iv), tagLength: 128 };
  if (aad) params.additionalData = bs(aad);
  return new Uint8Array(await subtle.decrypt(params, key, bs(ciphertext)));
}

// ---------------------------------------------------------------------------
// E2eeSession — stateful seal/open with anti-replay + epoch guard
// ---------------------------------------------------------------------------

export interface E2eeSessionOptions {
  role: RelayRole;
  epoch: number;
  keys: SessionKeys;
  /** First outbound seq (default 0). */
  initialSendSeq?: number;
  /** Highest inbound seq already accepted (default -1 = none). */
  initialRecvSeq?: number;
  /** Padding buckets for plaintexts; `null` disables padding. */
  padBuckets?: readonly number[] | null;
  /** Reject sealing plaintexts above this size (default 1 MiB). */
  maxPlaintextBytes?: number;
}

export interface SealFrameOptions {
  streamId: string;
  kind: InnerFrameKind;
  plaintext: Uint8Array;
  ts?: number;
}

export interface OpenedFrame {
  header: EncryptedFrameHeader;
  plaintext: Uint8Array;
}

const DEFAULT_MAX_PLAINTEXT_BYTES = 1_048_576;

/**
 * One directionally-armed end-to-end session. `role` fixes which subkey
 * seals and which opens; hosts and clients holding the same `SessionKeys`
 * get complementary views and can never confuse the directions.
 */
export class E2eeSession {
  readonly role: RelayRole;
  readonly epoch: number;

  private keys: SessionKeys | null;
  private sendSeq: number;
  private lastRecvSeq: number;
  private readonly padBuckets: readonly number[] | null;
  private readonly maxPlaintextBytes: number;
  private disposed = false;

  constructor(options: E2eeSessionOptions) {
    assertUint("epoch", options.epoch, U32_MAX);
    const initialSendSeq = options.initialSendSeq ?? 0;
    const initialRecvSeq = options.initialRecvSeq ?? -1;
    if (!Number.isInteger(initialSendSeq) || initialSendSeq < 0) {
      throw new SessionError("invalid-frame", `initialSendSeq must be ≥ 0: ${initialSendSeq}`);
    }
    if (!Number.isInteger(initialRecvSeq) || initialRecvSeq < -1) {
      throw new SessionError("invalid-frame", `initialRecvSeq must be ≥ -1: ${initialRecvSeq}`);
    }
    this.role = options.role;
    this.epoch = options.epoch;
    this.keys = options.keys;
    this.sendSeq = initialSendSeq;
    this.lastRecvSeq = initialRecvSeq;
    this.padBuckets = options.padBuckets === undefined ? DEFAULT_PAD_BUCKETS : options.padBuckets;
    this.maxPlaintextBytes = options.maxPlaintextBytes ?? DEFAULT_MAX_PLAINTEXT_BYTES;
  }

  /** Direction this session seals with. */
  get direction(): RelayDirection {
    return this.role === "host" ? "host->client" : "client->host";
  }

  /** Next outbound sequence number. */
  get sendNextSeq(): number {
    this.assertUsable();
    return this.sendSeq;
  }

  /** Highest inbound sequence number accepted so far (-1 = none). */
  get lastReceivedSeq(): number {
    this.assertUsable();
    return this.lastRecvSeq;
  }

  private assertUsable(): void {
    if (this.disposed) {
      throw new SessionError("disposed", "E2eeSession has been disposed");
    }
  }

  private sealKey(): CryptoKey {
    return this.role === "host" ? this.keys!.hostToClient : this.keys!.clientToHost;
  }

  private openKey(): CryptoKey {
    return this.role === "host" ? this.keys!.clientToHost : this.keys!.hostToClient;
  }

  /** Seal one frame; enforces the plaintext cap and the seq session limit. */
  async sealFrame(options: SealFrameOptions): Promise<EncryptedFrame> {
    this.assertUsable();
    if (this.sendSeq > SEQ_SESSION_LIMIT) {
      throw new SessionError(
        "limit",
        "outbound seq space exhausted for this session; re-handshake required",
      );
    }
    if (options.plaintext.byteLength > this.maxPlaintextBytes) {
      throw new SessionError(
        "limit",
        `plaintext ${options.plaintext.byteLength}B exceeds cap ${this.maxPlaintextBytes}B`,
      );
    }
    const seq = this.sendSeq;
    this.sendSeq += 1;
    const header: EncryptedFrameHeader = {
      v: RELAY_PROTOCOL_VERSION,
      direction: this.direction,
      epoch: this.epoch,
      seq,
      streamId: options.streamId,
      kind: options.kind,
      ts: options.ts ?? 0,
    };
    const iv = deriveFrameIv(header.epoch, header.direction, header.seq);
    const aad = encodeFrameAad(header);
    const padded =
      this.padBuckets === null ? options.plaintext : padToBucket(options.plaintext, this.padBuckets);
    const ct = await aesGcmSeal(this.sealKey(), iv, padded, aad);
    return { ...header, ct: bytesToBase64Url(ct) };
  }

  /**
   * Open one frame. Rejects, in order: malformed envelopes, epoch mismatch,
   * wrong-direction frames, `seq ≤ lastRecvSeq` replays, and any AEAD
   * authentication failure (tampered ciphertext or mutated header/AAD).
   */
  async openFrame(frame: unknown): Promise<OpenedFrame> {
    this.assertUsable();
    const parsed = EncryptedFrameSchema.safeParse(frame);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]?.message ?? "unknown validation failure";
      throw new SessionError("invalid-frame", `frame failed schema validation: ${issue}`);
    }
    const f = parsed.data;
    if (f.epoch !== this.epoch) {
      throw new SessionError(
        "epoch-mismatch",
        `frame epoch ${f.epoch} does not match session epoch ${this.epoch}`,
      );
    }
    const expectedDirection: RelayDirection =
      this.role === "host" ? "client->host" : "host->client";
    if (f.direction !== expectedDirection) {
      throw new SessionError("direction", `unexpected direction "${f.direction}" for ${this.role}`);
    }
    if (f.seq <= this.lastRecvSeq) {
      throw new SessionError(
        "replay",
        `frame seq ${f.seq} is not newer than last accepted seq ${this.lastRecvSeq}`,
      );
    }
    const header: EncryptedFrameHeader = {
      v: f.v,
      direction: f.direction,
      epoch: f.epoch,
      seq: f.seq,
      streamId: f.streamId,
      kind: f.kind,
      ts: f.ts,
    };
    const iv = deriveFrameIv(header.epoch, header.direction, header.seq);
    const aad = encodeFrameAad(header);
    let padded: Uint8Array;
    try {
      padded = await aesGcmOpen(this.openKey(), iv, base64UrlToBytes(f.ct), aad);
    } catch {
      throw new SessionError(
        "auth",
        "AEAD authentication failed (wrong key, replayed IV or tampered frame)",
      );
    }
    this.lastRecvSeq = f.seq;
    const plaintext = this.padBuckets === null ? padded : unpadFromBucket(padded);
    return { header, plaintext };
  }

  /**
   * Drop key handles and counters. CryptoKey material itself is
   * non-extractable and GC-managed; this clears every reference we hold and
   * blocks further use (best-effort zeroization, honestly documented).
   */
  dispose(): void {
    this.disposed = true;
    this.keys = null;
    this.sendSeq = 0;
    this.lastRecvSeq = -1;
  }
}

export { zeroizeBytes };
