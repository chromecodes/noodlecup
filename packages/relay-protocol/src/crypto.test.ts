import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAD_BUCKETS,
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToUtf8,
  constantTimeEqual,
  utf8ToBytes,
} from "./encoding.js";
import {
  E2eeSession,
  SessionError,
  aesGcmOpen,
  aesGcmSeal,
  buildHandshakeTranscript,
  computeKeyConfirmation,
  deriveEcdhSharedBits,
  deriveFrameIv,
  deriveSessionKeys,
  encodeFrameAad,
  exportIdentityPrivateJwk,
  exportIdentityPublicSpki,
  generateDeviceId,
  generateEphemeralEcdhKeyPair,
  generateIdentityKeyPair,
  generateNonce,
  generatePairCode,
  generateRoomId,
  importIdentityPrivateJwk,
  importIdentityPublicSpki,
  sha256,
  signBytes,
  verifyBytes,
  verifyKeyConfirmation,
  zeroizeBytes,
  type SessionKeys,
} from "./crypto.js";
import type { EncryptedFrameHeader, HandshakeInit, HandshakeResp } from "./schemas.js";

// ---------------------------------------------------------------------------
// Full pairing handshake simulation (host ⇄ client through a "relay")
// ---------------------------------------------------------------------------

interface PairedSession {
  hostSession: E2eeSession;
  clientSession: E2eeSession;
  hostKeys: SessionKeys;
  clientKeys: SessionKeys;
  transcriptHash: Uint8Array;
  hostIdentity: Awaited<ReturnType<typeof generateIdentityKeyPair>>;
  clientIdentity: Awaited<ReturnType<typeof generateIdentityKeyPair>>;
  roomId: string;
  epoch: number;
  pairCode: string;
}

async function runHandshake(options?: {
  pairCode?: string | null;
  epoch?: number;
}): Promise<PairedSession> {
  const epoch = options?.epoch ?? 0;
  const pairCode =
    options?.pairCode === null ? undefined : (options?.pairCode ?? generatePairCode());
  const roomId = generateRoomId();

  const hostIdentity = await generateIdentityKeyPair();
  const clientIdentity = await generateIdentityKeyPair();

  // -- client: handshake-init (public values only) ---------------------------
  const clientEph = await generateEphemeralEcdhKeyPair();
  const clientNonce = generateNonce();
  const init: HandshakeInit = {
    type: "handshake-init",
    v: 1,
    suite: "p256-hkdf-sha256-aes256gcm",
    roomId,
    epoch,
    role: "client",
    senderPub: bytesToBase64Url(await exportIdentityPublicSpki(clientIdentity.publicKey)),
    ephPub: bytesToBase64Url(clientEph.publicKeyRaw),
    nonce: bytesToBase64Url(clientNonce),
    deviceId: generateDeviceId(),
  };

  // -- host: respond with signed transcript + confirmation -------------------
  const hostEph = await generateEphemeralEcdhKeyPair();
  const hostNonce = generateNonce();
  const transcript = buildHandshakeTranscript({
    roomId,
    epoch,
    hostEphPub: hostEph.publicKeyRaw,
    clientEphPub: clientEph.publicKeyRaw,
    hostNonce,
    clientNonce,
  });
  const transcriptHash = await sha256(transcript);
  const hostSig = await signBytes(hostIdentity.privateKey, transcript);
  const hostShared = await deriveEcdhSharedBits(hostEph.privateKey, clientEph.publicKeyRaw);
  const hostKeys = await deriveSessionKeys({ sharedBits: hostShared, transcriptHash, pairCode });
  const resp: HandshakeResp = {
    type: "handshake-resp",
    v: 1,
    suite: "p256-hkdf-sha256-aes256gcm",
    roomId,
    epoch,
    role: "host",
    senderPub: bytesToBase64Url(await exportIdentityPublicSpki(hostIdentity.publicKey)),
    ephPub: bytesToBase64Url(hostEph.publicKeyRaw),
    nonce: bytesToBase64Url(hostNonce),
    sig: bytesToBase64Url(hostSig),
    confirm: await computeKeyConfirmation(hostKeys.confirm, transcriptHash, "host"),
  };

  // -- client: verify host sig against the PINNED QR host pub, derive keys ---
  const clientTranscript = buildHandshakeTranscript({
    roomId,
    epoch,
    hostEphPub: base64UrlToBytes(resp.ephPub),
    clientEphPub: clientEph.publicKeyRaw,
    hostNonce: base64UrlToBytes(resp.nonce),
    clientNonce,
  });
  expect(Array.from(clientTranscript)).toEqual(Array.from(transcript));
  const pinnedHostPub = await importIdentityPublicSpki(base64UrlToBytes(resp.senderPub));
  expect(await verifyBytes(pinnedHostPub, base64UrlToBytes(resp.sig), clientTranscript)).toBe(true);
  const clientShared = await deriveEcdhSharedBits(clientEph.privateKey, base64UrlToBytes(resp.ephPub));
  const clientKeys = await deriveSessionKeys({ sharedBits: clientShared, transcriptHash, pairCode });
  expect(await verifyKeyConfirmation(clientKeys.confirm, transcriptHash, "host", resp.confirm)).toBe(
    true,
  );
  const clientSig = await signBytes(clientIdentity.privateKey, clientTranscript);
  const clientConfirm = await computeKeyConfirmation(clientKeys.confirm, transcriptHash, "client");

  // -- host: verify client sig + confirmation --------------------------------
  const clientPub = await importIdentityPublicSpki(base64UrlToBytes(init.senderPub));
  expect(await verifyBytes(clientPub, clientSig, transcript)).toBe(true);
  expect(await verifyKeyConfirmation(hostKeys.confirm, transcriptHash, "client", clientConfirm)).toBe(
    true,
  );

  const hostSession = new E2eeSession({ role: "host", epoch, keys: hostKeys });
  const clientSession = new E2eeSession({ role: "client", epoch, keys: clientKeys });
  return {
    hostSession,
    clientSession,
    hostKeys,
    clientKeys,
    transcriptHash,
    hostIdentity,
    clientIdentity,
    roomId,
    epoch,
    pairCode: pairCode ?? "",
  };
}

function flipLastBit(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes);
  const last = out.length - 1;
  out[last] = (out[last] ?? 0) ^ 0x01;
  return out;
}

// ---------------------------------------------------------------------------
// Identity keys
// ---------------------------------------------------------------------------

describe("identity keys", () => {
  it("generates ECDSA P-256 pairs and round-trips SPKI", async () => {
    const a = await generateIdentityKeyPair();
    const b = await generateIdentityKeyPair();
    const spkiA = await exportIdentityPublicSpki(a.publicKey);
    expect(spkiA.length).toBe(91); // fixed SPKI size for P-256
    const imported = await importIdentityPublicSpki(spkiA);
    const transcript = utf8ToBytes("transcript");
    const sig = await signBytes(a.privateKey, transcript);
    expect(await verifyBytes(imported, sig, transcript)).toBe(true);
    // Independent keys verify nothing.
    const otherPub = await exportIdentityPublicSpki(b.publicKey);
    expect(await verifyBytes(await importIdentityPublicSpki(otherPub), sig, transcript)).toBe(false);
  });

  it("round-trips the private key through JWK for secure-storage persistence", async () => {
    const identity = await generateIdentityKeyPair();
    const jwk = await exportIdentityPrivateJwk(identity.privateKey);
    expect(jwk.kty).toBe("EC");
    expect(jwk.crv).toBe("P-256");
    expect(typeof jwk.d).toBe("string");
    const reimported = await importIdentityPrivateJwk(jwk);
    const data = utf8ToBytes("persist me");
    // ECDSA is randomized per signature, so equality of two signatures is
    // NOT expected — verification against the original public key is.
    expect(await verifyBytes(identity.publicKey, await signBytes(reimported, data), data)).toBe(true);
  });
});

describe("CSPRNG generators", () => {
  it("emits correct shapes and never repeats", () => {
    const pairCode = generatePairCode();
    const roomId = generateRoomId();
    const deviceId = generateDeviceId();
    expect(pairCode).toMatch(/^[A-Za-z0-9_-]{32}$/); // 192-bit
    expect(roomId).toMatch(/^[A-Za-z0-9_-]{22}$/); // 128-bit
    expect(deviceId).toMatch(/^[A-Za-z0-9_-]{16}$/); // 96-bit
    expect(generatePairCode()).not.toBe(pairCode);
    expect(generateRoomId()).not.toBe(roomId);
    expect(generateNonce()).not.toEqual(generateNonce());
  });
});

// ---------------------------------------------------------------------------
// Handshake: signatures, confirmations, forgery resistance
// ---------------------------------------------------------------------------

describe("handshake", () => {
  it("completes a full pair; both sides derive matching keys", async () => {
    const pair = await runHandshake();
    const frame = await pair.hostSession.sealFrame({
      streamId: "s",
      kind: "ping",
      plaintext: utf8ToBytes("hello"),
    });
    const opened = await pair.clientSession.openFrame(frame);
    expect(bytesToUtf8(opened.plaintext)).toBe("hello");
  });

  it("rejects signatures from the wrong key or on tampered transcripts", async () => {
    const pair = await runHandshake();
    const transcript = buildHandshakeTranscript({
      roomId: pair.roomId,
      epoch: pair.epoch,
      hostEphPub: utf8ToBytes("host-eph"),
      clientEphPub: utf8ToBytes("client-eph"),
      hostNonce: utf8ToBytes("host-nonce"),
      clientNonce: utf8ToBytes("client-nonce"),
    });
    const sig = await signBytes(pair.hostIdentity.privateKey, transcript);
    expect(await verifyBytes(pair.hostIdentity.publicKey, sig, transcript)).toBe(true);
    expect(await verifyBytes(pair.clientIdentity.publicKey, sig, transcript)).toBe(false);
    expect(await verifyBytes(pair.hostIdentity.publicKey, flipLastBit(sig), transcript)).toBe(false);
    const tampered = buildHandshakeTranscript({
      roomId: pair.roomId,
      epoch: pair.epoch + 1,
      hostEphPub: utf8ToBytes("host-eph"),
      clientEphPub: utf8ToBytes("client-eph"),
      hostNonce: utf8ToBytes("host-nonce"),
      clientNonce: utf8ToBytes("client-nonce"),
    });
    expect(await verifyBytes(pair.hostIdentity.publicKey, sig, tampered)).toBe(false);
  });

  it("initial-pairing key confirmation cannot be forged without the pairCode", async () => {
    const pairCode = generatePairCode();
    const hostEph = await generateEphemeralEcdhKeyPair();
    const clientEph = await generateEphemeralEcdhKeyPair();
    const transcript = buildHandshakeTranscript({
      roomId: generateRoomId(),
      epoch: 0,
      hostEphPub: hostEph.publicKeyRaw,
      clientEphPub: clientEph.publicKeyRaw,
      hostNonce: generateNonce(),
      clientNonce: generateNonce(),
    });
    const transcriptHash = await sha256(transcript);

    // Honest path: pairCode mixed into the IKM.
    const honestKeys = await deriveSessionKeys({
      sharedBits: await deriveEcdhSharedBits(hostEph.privateKey, clientEph.publicKeyRaw),
      transcriptHash,
      pairCode,
    });
    const honestConfirm = await computeKeyConfirmation(honestKeys.confirm, transcriptHash, "client");
    expect(await verifyKeyConfirmation(honestKeys.confirm, transcriptHash, "client", honestConfirm)).toBe(
      true,
    );

    // Attacker path: a relay that substituted its own ephemeral keys can
    // compute a shared secret and knows the transcript, but lacks pairCode.
    const attackerShared = await deriveEcdhSharedBits(hostEph.privateKey, clientEph.publicKeyRaw);
    const attackerKeys = await deriveSessionKeys({ sharedBits: attackerShared, transcriptHash });
    const forgedConfirm = await computeKeyConfirmation(attackerKeys.confirm, transcriptHash, "client");
    expect(await verifyKeyConfirmation(honestKeys.confirm, transcriptHash, "client", forgedConfirm)).toBe(
      false,
    );

    // And the forged session keys differ from the honest ones.
    const probe = utf8ToBytes("probe");
    const iv = deriveFrameIv(0, "client->host", 0);
    const aad = encodeFrameAad({
      v: 1,
      direction: "client->host",
      epoch: 0,
      seq: 0,
      streamId: "s",
      kind: "ping",
      ts: 0,
    } satisfies EncryptedFrameHeader);
    const honestCt = await aesGcmSeal(honestKeys.clientToHost, iv, probe, aad);
    await expect(aesGcmOpen(attackerKeys.clientToHost, iv, honestCt, aad)).rejects.toThrow();
  });

  it("malformed confirmations verify to false instead of throwing", async () => {
    const pair = await runHandshake();
    expect(
      await verifyKeyConfirmation(pair.hostKeys.confirm, pair.transcriptHash, "client", "!!!not-base64url"),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// E2eeSession: round-trip, isolation, replay, tamper, epoch, limits
// ---------------------------------------------------------------------------

describe("E2eeSession round-trip", () => {
  it("seals and opens in both directions with bucket padding active", async () => {
    const pair = await runHandshake();
    const payload = utf8ToBytes("x".repeat(10));

    const hostFrame = await pair.hostSession.sealFrame({
      streamId: "chat-7f3",
      kind: "event",
      plaintext: payload,
      ts: 1700000000000,
    });
    expect(hostFrame.direction).toBe("host->client");
    expect(hostFrame.seq).toBe(0);
    // 10B payload + 3B prefix padded into the 256B bucket, + 16B GCM tag
    expect(base64UrlToBytes(hostFrame.ct).length).toBe(256 + 16);
    const atClient = await pair.clientSession.openFrame(hostFrame);
    expect(bytesToUtf8(atClient.plaintext)).toBe("x".repeat(10));
    expect(atClient.header.streamId).toBe("chat-7f3");
    expect(atClient.header.ts).toBe(1700000000000);

    const clientFrame = await pair.clientSession.sealFrame({
      streamId: "chat-7f3",
      kind: "rpc-req",
      plaintext: utf8ToBytes('{"answer":42}'),
    });
    expect(clientFrame.direction).toBe("client->host");
    const atHost = await pair.hostSession.openFrame(clientFrame);
    expect(bytesToUtf8(atHost.plaintext)).toBe('{"answer":42}');
  });

  it("supports disabling padding and custom buckets", async () => {
    const pair = await runHandshake();
    const noPadHost = new E2eeSession({
      role: "host",
      epoch: pair.epoch,
      keys: pair.hostKeys,
      padBuckets: null,
    });
    const noPadClient = new E2eeSession({
      role: "client",
      epoch: pair.epoch,
      keys: pair.clientKeys,
      padBuckets: null,
    });
    const frame = await noPadHost.sealFrame({ streamId: "s", kind: "chunk", plaintext: utf8ToBytes("12345") });
    expect(base64UrlToBytes(frame.ct).length).toBe(5 + 16);
    const opened = await noPadClient.openFrame(frame);
    expect(bytesToUtf8(opened.plaintext)).toBe("12345");

    const bigHost = new E2eeSession({
      role: "host",
      epoch: pair.epoch,
      keys: pair.hostKeys,
      padBuckets: [4096],
    });
    const bigClient = new E2eeSession({
      role: "client",
      epoch: pair.epoch,
      keys: pair.clientKeys,
      padBuckets: [4096],
    });
    const paddedFrame = await bigHost.sealFrame({
      streamId: "s",
      kind: "chunk",
      plaintext: utf8ToBytes("12345"),
    });
    expect(base64UrlToBytes(paddedFrame.ct).length).toBe(4096 + 16);
    expect(bytesToUtf8((await bigClient.openFrame(paddedFrame)).plaintext)).toBe("12345");
  });

  it("sequence numbers increase strictly per direction", async () => {
    const pair = await runHandshake();
    for (let i = 0; i < 5; i += 1) {
      const frame = await pair.hostSession.sealFrame({
        streamId: "s",
        kind: "event",
        plaintext: utf8ToBytes(String(i)),
      });
      expect(frame.seq).toBe(i);
      expect((await pair.clientSession.openFrame(frame)).header.seq).toBe(i);
    }
    expect(pair.clientSession.lastReceivedSeq).toBe(4);
    expect(pair.hostSession.sendNextSeq).toBe(5);
  });
});

describe("E2eeSession rejection paths", () => {
  it("rejects seq reuse and backwards seq (replay protection)", async () => {
    const pair = await runHandshake();
    const f1 = await pair.hostSession.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("1") });
    const f2 = await pair.hostSession.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("2") });
    const f3 = await pair.hostSession.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("3") });
    await pair.clientSession.openFrame(f1);
    await pair.clientSession.openFrame(f3); // gaps are tolerated (upstream drops)
    await expect(pair.clientSession.openFrame(f3)).rejects.toMatchObject({ code: "replay" });
    await expect(pair.clientSession.openFrame(f2)).rejects.toMatchObject({ code: "replay" });
    await expect(pair.clientSession.openFrame(f1)).rejects.toMatchObject({ code: "replay" });
  });

  it("rejects epoch mismatches in both directions", async () => {
    const pair = await runHandshake();
    const oldFrame = await pair.hostSession.sealFrame({
      streamId: "s",
      kind: "event",
      plaintext: utf8ToBytes("old"),
    });
    const nextEpochClient = new E2eeSession({
      role: "client",
      epoch: pair.epoch + 1,
      keys: pair.clientKeys,
    });
    await expect(nextEpochClient.openFrame(oldFrame)).rejects.toMatchObject({ code: "epoch-mismatch" });
    const nextEpochHost = new E2eeSession({ role: "host", epoch: pair.epoch + 1, keys: pair.hostKeys });
    const newFrame = await nextEpochHost.sealFrame({
      streamId: "s",
      kind: "event",
      plaintext: utf8ToBytes("new"),
    });
    await expect(pair.clientSession.openFrame(newFrame)).rejects.toMatchObject({ code: "epoch-mismatch" });
  });

  it("rejects wrong-direction frames", async () => {
    const pair = await runHandshake();
    const hostFrame = await pair.hostSession.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("h") });
    // Correct pairing: client opens host frames, host opens client frames.
    await expect(pair.clientSession.openFrame(hostFrame)).resolves.toBeTruthy();
    const clientFrame = await pair.clientSession.sealFrame({
      streamId: "s",
      kind: "event",
      plaintext: utf8ToBytes("c"),
    });
    await expect(pair.hostSession.openFrame(clientFrame)).resolves.toBeTruthy();
    // A host-role session fed its own direction sees a direction violation.
    const secondHost = new E2eeSession({ role: "host", epoch: pair.epoch, keys: pair.hostKeys });
    await expect(secondHost.openFrame(hostFrame)).rejects.toMatchObject({ code: "direction" });
  });

  it("rejects tampered ciphertext (bit flip)", async () => {
    const pair = await runHandshake();
    const frame = await pair.hostSession.sealFrame({
      streamId: "s",
      kind: "event",
      plaintext: utf8ToBytes("secret"),
    });
    const tampered = { ...frame, ct: bytesToBase64Url(flipLastBit(base64UrlToBytes(frame.ct))) };
    await expect(pair.clientSession.openFrame(tampered)).rejects.toMatchObject({ code: "auth" });
  });

  it("rejects header/AAD mutations of any field", async () => {
    const pair = await runHandshake();
    const frame = await pair.hostSession.sealFrame({
      streamId: "s",
      kind: "event",
      plaintext: utf8ToBytes("secret"),
      ts: 1000,
    });
    const mutations: Partial<typeof frame>[] = [
      { streamId: "s2" },
      { kind: "rpc-req" },
      { ts: 1001 },
      { seq: frame.seq + 1000 },
    ];
    for (const mutation of mutations) {
      await expect(pair.clientSession.openFrame({ ...frame, ...mutation })).rejects.toMatchObject({
        code: expect.stringMatching(/auth|replay/),
      });
    }
  });

  it("rejects frames sealed under a different session's keys (wrong-key)", async () => {
    const pairA = await runHandshake();
    const pairB = await runHandshake();
    const frameA = await pairA.hostSession.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("a") });
    await expect(pairB.clientSession.openFrame(frameA)).rejects.toMatchObject({ code: "auth" });
  });

  it("keeps directional keys isolated", async () => {
    const pairCode = generatePairCode();
    const hostEph = await generateEphemeralEcdhKeyPair();
    const clientEph = await generateEphemeralEcdhKeyPair();
    const transcript = buildHandshakeTranscript({
      roomId: generateRoomId(),
      epoch: 0,
      hostEphPub: hostEph.publicKeyRaw,
      clientEphPub: clientEph.publicKeyRaw,
      hostNonce: generateNonce(),
      clientNonce: generateNonce(),
    });
    const transcriptHash = await sha256(transcript);
    const keys = await deriveSessionKeys({
      sharedBits: await deriveEcdhSharedBits(hostEph.privateKey, clientEph.publicKeyRaw),
      transcriptHash,
      pairCode,
    });
    const aad = encodeFrameAad({
      v: 1,
      direction: "host->client",
      epoch: 0,
      seq: 0,
      streamId: "s",
      kind: "event",
      ts: 0,
    } satisfies EncryptedFrameHeader);
    const iv = deriveFrameIv(0, "host->client", 0);
    const ct = await aesGcmSeal(keys.hostToClient, iv, utf8ToBytes("host frame"), aad);
    // The client->host key must never open host->client frames.
    await expect(aesGcmOpen(keys.clientToHost, iv, ct, aad)).rejects.toThrow();
    expect(bytesToUtf8(await aesGcmOpen(keys.hostToClient, iv, ct, aad))).toBe("host frame");
    // Direction is bound into the IV too: right key, wrong-direction IV fails.
    const clientIv = deriveFrameIv(0, "client->host", 0);
    await expect(aesGcmOpen(keys.hostToClient, clientIv, ct, aad)).rejects.toThrow();
  });

  it("enforces plaintext caps and session seq limits", async () => {
    const pair = await runHandshake();
    const tiny = new E2eeSession({
      role: "host",
      epoch: pair.epoch,
      keys: pair.hostKeys,
      maxPlaintextBytes: 4,
    });
    await expect(
      tiny.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("12345") }),
    ).rejects.toMatchObject({ code: "limit" });
    // Seq space is used to the last safe integer, then forces a re-handshake.
    const atLimit = new E2eeSession({
      role: "host",
      epoch: pair.epoch,
      keys: pair.hostKeys,
      initialSendSeq: Number.MAX_SAFE_INTEGER - 1,
    });
    await expect(
      atLimit.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("x") }),
    ).resolves.toMatchObject({ seq: Number.MAX_SAFE_INTEGER - 1 });
    await expect(
      atLimit.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("x") }),
    ).resolves.toMatchObject({ seq: Number.MAX_SAFE_INTEGER });
    await expect(
      atLimit.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("x") }),
    ).rejects.toMatchObject({ code: "limit" });
  });

  it("refuses use after dispose()", async () => {
    const pair = await runHandshake();
    const frame = await pair.hostSession.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("x") });
    pair.clientSession.dispose();
    await expect(pair.clientSession.openFrame(frame)).rejects.toMatchObject({ code: "disposed" });
    await expect(
      pair.clientSession.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("x") }),
    ).rejects.toMatchObject({ code: "disposed" });
  });

  it("rejects structurally invalid frames", async () => {
    const pair = await runHandshake();
    await expect(pair.clientSession.openFrame({ type: "nonsense" })).rejects.toMatchObject({
      code: "invalid-frame",
    });
    await expect(pair.clientSession.openFrame({ ...await pair.hostSession.sealFrame({ streamId: "s", kind: "event", plaintext: utf8ToBytes("x") }), ct: "bad+char/" })).rejects.toMatchObject({
      code: expect.stringMatching(/invalid-frame|auth/),
    });
  });
});

// ---------------------------------------------------------------------------
// Revocation / rotation
// ---------------------------------------------------------------------------

describe("revocation & rotation", () => {
  it("makes pre-rotation frames unreadable and epoch-guarded after re-handshake", async () => {
    const pair = await runHandshake({ epoch: 0 });
    const preRotation = await pair.hostSession.sealFrame({
      streamId: "s",
      kind: "event",
      plaintext: utf8ToBytes("pre-revocation"),
    });

    // Revocation: epoch bumps, both sides re-handshake with fresh ephemerals.
    const next = await runHandshake({ epoch: 1 });
    expect(next.epoch).toBe(1);
    expect(constantTimeEqual(next.transcriptHash, pair.transcriptHash)).toBe(false);

    await expect(next.clientSession.openFrame(preRotation)).rejects.toMatchObject({
      code: "epoch-mismatch",
    });
    const postRotation = await next.hostSession.sealFrame({
      streamId: "s",
      kind: "event",
      plaintext: utf8ToBytes("post-revocation"),
    });
    await expect(pair.clientSession.openFrame(postRotation)).rejects.toMatchObject({
      code: expect.stringMatching(/auth|epoch-mismatch/),
    });
    expect(bytesToUtf8((await next.clientSession.openFrame(postRotation)).plaintext)).toBe(
      "post-revocation",
    );
  });

  it("rotates keys on every reconnect even within one epoch", async () => {
    const first = await runHandshake({ epoch: 0 });
    const second = await runHandshake({ epoch: 0 });
    const frame = await first.hostSession.sealFrame({
      streamId: "s",
      kind: "event",
      plaintext: utf8ToBytes("stale"),
    });
    await expect(second.clientSession.openFrame(frame)).rejects.toMatchObject({ code: "auth" });
  });
});

// ---------------------------------------------------------------------------
// IV + AAD derivation
// ---------------------------------------------------------------------------

describe("deriveFrameIv / encodeFrameAad", () => {
  it("derives distinct deterministic IVs per (epoch, direction, seq)", () => {
    const a = deriveFrameIv(0, "host->client", 0);
    const b = deriveFrameIv(0, "host->client", 0);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(a.length).toBe(12);
    expect(Array.from(deriveFrameIv(0, "client->host", 0))).not.toEqual(Array.from(a));
    expect(Array.from(deriveFrameIv(0, "host->client", 1))).not.toEqual(Array.from(a));
    expect(Array.from(deriveFrameIv(1, "host->client", 0))).not.toEqual(Array.from(a));
  });

  it("rejects out-of-range epochs and seqs", () => {
    expect(() => deriveFrameIv(-1, "host->client", 0)).toThrow(SessionError);
    expect(() => deriveFrameIv(2 ** 32, "host->client", 0)).toThrow(SessionError);
    expect(() => deriveFrameIv(0, "host->client", -1)).toThrow(SessionError);
    expect(() => deriveFrameIv(0, "host->client", 2 ** 56)).toThrow(SessionError);
  });

  it("produces canonical AAD bytes", () => {
    const header = {
      v: 1,
      direction: "host->client",
      epoch: 3,
      seq: 42,
      streamId: "chat-7f3",
      kind: "event",
      ts: 1700000000000,
    } satisfies EncryptedFrameHeader;
    expect(Array.from(encodeFrameAad(header))).toEqual(Array.from(encodeFrameAad({ ...header })));
    expect(Array.from(encodeFrameAad(header))).not.toEqual(
      Array.from(encodeFrameAad({ ...header, streamId: "chat-7f4" })),
    );
    expect(() => encodeFrameAad({ ...header, epoch: -1 })).toThrow(SessionError);
  });
});

describe("zeroizeBytes", () => {
  it("scrubs buffers", () => {
    const bytes = utf8ToBytes("sensitive");
    zeroizeBytes(bytes);
    expect(Array.from(bytes)).toEqual(new Array(bytes.length).fill(0));
  });
});

describe("session padding defaults", () => {
  it("exposes the shared DEFAULT_PAD_BUCKETS contract", () => {
    expect(DEFAULT_PAD_BUCKETS[0]).toBe(256);
    expect(DEFAULT_PAD_BUCKETS).toContain(65536);
  });
});
