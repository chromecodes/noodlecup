# @noodlecup/relay-protocol

Pure, shared E2EE relay protocol for the Noodlecup Mobile v2 permanent relay
(blueprint: `docs/noodlecup-mobile-v2-e2ee-blueprint.md`, Phase 0). One code
path for the host bridge (`apps/server`), the relay adapters (`apps/relay`),
the phone app (`apps/noodlecup-mobile`) and the test suite.

**Zero custom crypto. Zero new runtime dependencies** beyond `zod` (already in
the workspace) — everything below is standard WebCrypto via
`globalThis.crypto.subtle`.

## Crypto suite

| Property | Value |
| --- | --- |
| Suite id | `p256-hkdf-sha256-aes256gcm` (`RELAY_CRYPTO_SUITE`) |
| Protocol version | `1` (`RELAY_PROTOCOL_VERSION`) |
| Identity keys | ECDSA P-256 (transcript signing, pinned at pairing) |
| Key exchange | Ephemeral ECDH P-256, fresh per connection |
| KDF | HKDF-SHA256, salt = transcript hash, distinct info labels per key |
| Frames | AES-256-GCM (128-bit tag), two **directional** subkeys |
| Key confirmation | HMAC-SHA256 over transcript hash + role; mixes the 192-bit `pairCode` at initial pairing |

Why P-256: baseline WebCrypto in Node ≥22, Chromium, Cloudflare Workers and
Android WebViews. X25519 (`@noble/curves`) stays a *fallback suite* only; the
suite id makes that switchable without breaking pairings.

### Wire security invariants (all enforced by `E2eeSession`)

- **Deterministic 96-bit IVs** — `direction byte ‖ seq (u56) ‖ epoch (u32)`;
  never random, never reused under a key (keys rotate per session and epoch).
- **Full header in AAD** — `v, direction, epoch, seq, streamId, kind, ts` are
  bound into the AEAD; any mutation breaks authentication.
- **Strictly monotonic per-direction `seq`** — `seq ≤ lastRecvSeq` is rejected
  (replay + backwards); the tunnel is ordered.
- **Epoch guard** — frames from any other epoch are rejected before crypto;
  revocation bumps the epoch and instantly invalidates prior keys.
- **pairCode-mixed confirmation** — the IKM is `ECDH ‖ pairCode` at initial
  pairing, so a malicious relay that substitutes its own ephemeral keys cannot
  derive session keys or forge key confirmation without the QR secret.
- **SAS** — 6-digit code derived from the transcript hash
  (`deriveSasCode`), compared by humans on both UIs.
- **Honest zeroization** — `dispose()` drops key handles and blocks reuse;
  WebCrypto `CryptoKey` material is non-extractable and GC-managed, which is
  documented rather than overclaimed.

## Wire contract

### Pairing link (secret material strictly in `#fragment`)

```
noodlecup-mobile://pair?relay=wss://<relay-host>/room&room=<id>#hostPub=<b64url>&pairCode=<b64url>&sas=<6 digits>
```

`relay` + `room` ride the query (routing, not secret); `hostPub`, `pairCode`
and `sas` ride **only** in the fragment. `parsePairingLink` hard-rejects any
pairing secret found in the query string and any non-`wss://` relay except
`ws://` loopback (`127.0.0.1` / `localhost` / `[::1]`, for tests/dev only).

### Outer relay contract (relay ⇄ endpoints)

`join`, `joined`, `peer-status`, `relay` (`{ room, from, to, frameSeq,
payload }`, `payload` = opaque base64url of the encrypted-frame JSON via
`encodeOuterPayload`/`decodeOuterPayload`), `ping`, `pong`, `error` — see
`src/schemas.ts`. The relay parses exactly these and forwards everything else
as opaque bytes; it holds no keys and stores no plaintext.

### Inner handshake + frames (endpoints only)

`handshake-init` → `handshake-resp` → `handshake-confirm` carry public values
(ephemeral pubs, nonces, identity pubs) plus transcript signatures and the
key-confirmation MAC. Encrypted frames are
`{ v, direction, epoch, seq, streamId, kind, ts, ct }` with
`kind ∈ rpc-req | rpc-res | event | chunk | ping | pong | bye`; the plaintext
is an inner payload (`rpc-req`, `rpc-res`, `sync`, `resync-required`,
`revoke`) or raw chunk bytes.

## Usage sketch

```ts
import {
  E2eeSession, buildHandshakeTranscript, sha256, signBytes, verifyBytes,
  generateEphemeralEcdhKeyPair, generateNonce, generatePairCode,
  deriveEcdhSharedBits, deriveSessionKeys, computeKeyConfirmation,
  verifyKeyConfirmation, StreamCoalescer, createManualClock,
  evaluateResumeCursor,
} from "@noodlecup/relay-protocol";

// 1. ephemeral exchange (public values only, forwarded by the relay)
const eph = await generateEphemeralEcdhKeyPair();
const nonce = generateNonce();
// ...peer sends its ephPub + nonce; both build the same transcript:
const transcript = buildHandshakeTranscript({ roomId, epoch, hostEphPub, clientEphPub, hostNonce, clientNonce });
const transcriptHash = await sha256(transcript);

// 2. verify the peer's transcript signature against the PINNED identity key
//    (host pub arrives via the QR #fragment; device pub was pinned at pairing)
//    sig = await signBytes(identity.privateKey, transcript)

// 3. derive directional keys; pass pairCode only during initial pairing
const keys = await deriveSessionKeys({ sharedBits, transcriptHash, pairCode });
// 4. exchange + verify key confirmations, then open the session
const session = new E2eeSession({ role: "client", epoch, keys });
const frame = await session.sealFrame({ streamId: "chat-1", kind: "rpc-req", plaintext });
const opened = await session.openFrame(peerFrame); // throws SessionError on tamper/replay/epoch

// 5. coalesce token deltas (deterministic clock in tests)
// 6. resume: evaluateResumeCursor({ clientLastSeq, hostOldestSeq, hostLatestSeq })
```

## Components

| Module | Contents |
| --- | --- |
| `schemas.ts` | Zod v4 wire schemas, pairing link parse/format, outer payload codec |
| `encoding.ts` | base64url, concat, constant-time compare, SAS, bucket padding |
| `crypto.ts` | Identity/ECDH/HKDF/AES-GCM engine + `E2eeSession` |
| `coalescer.ts` | `StreamCoalescer` (150–250 ms window, immediate-flush kinds, injected clock) |
| `resume.ts` | `evaluateResumeCursor`, idempotent-only `OutboundQueue` |

## Environment matrix (honest status)

| Environment | Status |
| --- | --- |
| Node ≥22 (tested on Node 26, this repo's CI gate) | ✅ covered by the unit suite (`crypto.subtle` ECDH/ECDSA/HKDF/AES-GCM/HMAC) |
| Desktop Chromium | ⬜ same WebCrypto surface; re-check in the Phase 2 host-bridge integration run |
| **Target Android WebView (physical device)** | ⬜ **Phase 3 spike still pending** — `crypto.subtle` P-256 `generateKey`/`exportKey` must be verified on the actual WebView build before UI work; if it fails, the suite id allows switching to the `@noble/curves` X25519 fallback. No physical device run has happened yet — do not treat P-256 WebView support as verified. |
| Cloudflare Workers | ⬜ same WebCrypto surface; verified in Phase 1 deploy smoke test |

## Phase 3 notes (parked decisions)

- **Secure-storage plugin:** the identity private key must live in
  Keystore-backed storage (never plain `localStorage`). Plugin choice +
  license audit is an open Phase 3 spike (`exportIdentityPrivateJwk` /
  `importIdentityPrivateJwk` are the persistence seam). Zero keys are
  hardcoded anywhere in this package; all test material is generated at
  runtime via `crypto.getRandomValues`.
- **Padding buckets:** `DEFAULT_PAD_BUCKETS` (256 B … 128 KiB) is a pragmatic
  v1; revisit after 2G field measurements.
