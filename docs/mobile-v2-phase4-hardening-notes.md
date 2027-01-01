# Mobile v2 — Phase 4 Hardening Notes

Standalone opt-in Phase 4 modules (base `7c38872`). These files are
**additive only** and are not wired into `app.ts`, `relay-bridge.ts`, or
`relay-routes.ts` by Phase 4. The snippets below are the exact post-merge
wiring contract for Phases 2 and 3 owners. Nothing here weakens blueprint
§2.6: push payloads carry zero plaintext (tested), Opus fallback is honest,
and multi-node selection never fabricates availability or latency.

Modules:

- `apps/server/src/runtime/relay-opus-transcoder.ts` — `RelayOpusTranscoder`
- `apps/server/src/runtime/relay-push-wake.ts` — `RelayPushWakeDispatcher`, `WakePayloadSchema`
- `apps/server/src/runtime/relay-multi-node.ts` — `PeerHostDescriptorSchema`, `selectBestTransport`, `RelayMultiNodeRegistry`

## 1. Post-merge wiring snippets (Phases 2 & 3)

### 1.1 Opus TTS seam in the Phase 2 host bridge / TTS route

Wire only where the bridge already serves `POST /api/tts/synthesize`
(`apps/server/src/runtime/tts-routes.ts`, returns `audio/wav` today via
`KokoroTtsService.synthesize` in `tts-service.ts`). Negotiate from the
existing request: when the mobile client asks for `format: "opus"`, run
the transcoder over the WAV buffer; otherwise the default-off path returns
the WAV unchanged (marked `fallback: true`, `reason: opus_not_requested`).

```ts
import { RelayOpusTranscoder } from "./relay-opus-transcoder.js";

// Construct once beside KokoroTtsService; ffmpeg is probed lazily and
// cached, and probing is spawn("ffmpeg", ["-version"]) with no shell.
const transcoder = new RelayOpusTranscoder();

// After ttsService.synthesize(...) resolves { audio, contentType: "audio/wav" }:
const requested = wantsOpus(req); // Phase 3 client flag, default off
const result = await transcoder.transcodeWav(result.audio, {
  format: requested ? "opus" : "wav",
  bitrateKbps: 24, // validated range 16-32
  sampleRateHz: 24_000, // or 48000
  allowFallback: true, // false => caller surfaces an honest error instead
});
// result.format / result.contentType / result.bytes are what the bridge sends.
// result.originalBytes / result.outputBytes are real buffer lengths.
```

Honesty contract: missing/failing `ffmpeg` yields
`{ ok: true, format: "wav", fallback: true, reason, bytes: <original WAV>, contentType: "audio/wav" }`.
With `allowFallback: false` the same conditions yield `{ ok: false, error, code }`.
Timeout and byte-limit options (`timeoutMs`, `maxOutputBytes`, `maxInputBytes`)
are enforced in the transcoder; do not add a second timeout at the call site.

### 1.2 Zero-plaintext wake ping (Phase 2 event seam -> Phase 3 phone)

Call the dispatcher from the host's existing thread-event / permission
seam (blueprint §2.5). Only the strict payload may be sent:

```ts
import { RelayPushWakeDispatcher } from "./relay-push-wake.js";

const wake = new RelayPushWakeDispatcher({
  secretStore, // from apps/server/src/secrets/store.ts (SecretStore interface)
  cooldownMs: 30_000, // per-host storm guard; inject now() in tests
});

// On a permission request / message / status change for a paired phone:
const dispatched = await wake.dispatch(
  { type: "wake", hostHintId: pairedHostHintId, event: "permission", ts: Date.now() },
  {
    hostHintId: pairedHostHintId,
    kind: "fcm", // or "unifiedpush"
    endpointRef: "push.endpoint.<device>", // SecretStore ref, never a raw URL in code
    serverKeyRef: "push.serverKey", // SecretStore ref, optional
  },
);
// dispatched: { ok: true, ... } or honest { ok: false, configured: false, reason }
// when unconfigured. Extra keys (any plaintext field) are rejected by
// WakePayloadSchema (strictObject) before any network call.
```

Phase 3 side: on wake, the phone does not read content from the push. It
reconnects over the E2EE tunnel and syncs (`sinceSeq`, blueprint §2.5).
Foreground behaviour stays the fallback when push is unconfigured.

### 1.3 Multi-node registry (Phase 2/3 node switcher)

```ts
import { RelayMultiNodeRegistry, selectBestTransport } from "./relay-multi-node.js";

const registry = new RelayMultiNodeRegistry();
registry.register(peerHostDescriptor); // validated by PeerHostDescriptorSchema

const selection = registry.selectFor(peerHostDescriptor.id, {
  preferredKinds: ["direct-lan", "tailscale", "e2ee-relay"], // user pref, optional
  now: Date.now(),
});
// selection.transport is null when nothing honest can be offered;
// selection.latencyMs is the reported value or null (never fabricated);
// selection.reason distinguishes best_available / user_preferred /
// relay_fallback_stale_host / host_offline_* for the transport badge.
```

Descriptors carry `secretRef` names only (SecretStore convention). Inline
credential fields are rejected by the strict schemas. Roles are
`workstation | inference | vps | mobile`; transport kinds are
`e2ee-relay | direct-lan | tailscale`, matching
`docs/multi-node-fleet-blueprint.md` §3 ordered fallback and §5 capability
manifest shape. Persistence (tables/repositories) is a Phase 2/db-owned
follow-up — this module is intentionally pure and storage-free.

## 2. iOS Capacitor checklist (`app.noodlecup.companion`)

- [ ] `capacitor.config.ts`: `appId: "app.noodlecup.companion"`, display
      name `Noodlecup Mobile`, `server.hostname` / origin notes: Capacitor
      serves the web layer from the `capacitor://localhost` origin on iOS
      (precedent: `capacitor://localhost` handling in
      `apps/server/src/security/http-guards.ts`). The E2EE relay dial is
      outbound `wss://` from that origin; no `http://` host origin is used.
- [ ] Secure storage: device identity keypair in Keychain-backed storage
      via the Phase 0/3 secure-storage plugin (never `localStorage`);
      only `deviceId`/labels/non-secret metadata in `localStorage`.
- [ ] Push entitlements (only if wake-ping ships on iOS): `aps-environment`
      entitlement, APNs key held server-side in `SecretStore` (referenced
      by ref from `relay-push-wake`), remote-notification background mode
      justified solely as a content-free wake ping.
- [ ] App Store review notes: background wake causes no content display;
      payload contains zero plaintext (only `type/hostHintId/event/ts`);
      app fetches content only after user-visible reconnect over E2EE;
      foreground alerts remain available if the user declines permission.
      Declare the `NSCameraUsageDescription` only with the QR-scanner
      purpose string.
- [ ] Verify Keychain accessibility flags survive lock/reboot and that
      deleting the app removes keys (re-pair story matches Android).

## 3. Cloudflare Workers Free + DO limits — live verification checklist

Re-verify against Cloudflare's live limits/pricing pages immediately
before production deploy (figures drift; blueprint §2.2). Record the
date and source in `apps/relay/README.md` when Phase 1 lands.

- [ ] Workers Free daily request allowance and per-invocation CPU time.
- [ ] WebSocket message accounting vs request accounting on the free plan.
- [ ] SQLite Durable Objects availability, storage, and write limits.
- [ ] WebSocket Hibernation API availability and idle-room behaviour.
- [ ] Outbound connection / duration limits for long-lived room sockets.
- [ ] Confirm the §2.5 budget still fits: coalesced frames (~150-250 ms),
      bounded ring buffers, no relay-side crypto work, DO per room.

## 4. Console re-export shim checklist (Phase 3a, post-merge)

When `packages/mobile-core` lands (Phase 3a), wire it back so console
imports keep working with zero duplication:

- [ ] Move pure helpers once into `packages/mobile-core` (`quotaSummary`,
      `notes` pure fns, `mobile` inbox grouping, `qrScanner` pure fns,
      `themeRegistry`, `ttsPlayer` chunking/engine prefs, `ttsAudio`,
      `ttsPrefetch`, and `parseQuota` out of `apps/console/src/api.ts`).
- [ ] Leave one-line re-export shims in each
      `apps/console/src/lib/<name>.ts` (`export * from "@noodlecup/mobile-core"`),
      so existing console imports/tests pass unchanged.
- [ ] Do not move DOM/`localStorage` helpers (`mobileConnection` storage,
      `mobileApi` fetch) — the mobile app owns its transport and storage.
- [ ] Phase 4 modules stay server-side in `apps/server/src/runtime/`;
      do not copy them into `mobile-core`. Phase 3 consumes Phase 4 only
      through the bridge contract in §1 above.
- [ ] Run the full gate after shims: `pnpm -r build`, `pnpm -r typecheck`,
      `pnpm test`, plus static audits (zero hex/native select/SQL-outside-db).

## 5. Honest gaps

- No FCM/UnifiedPush provider library is integrated; `relay-push-wake`
  posts the strict payload to the configured HTTPS endpoint via an
  injectable `fetchImpl`. Provider-specific request shaping (FCM v1 API
  envelope) belongs to the Phase 2/3 wiring owner behind this seam.
- `ffmpeg` availability is probed at runtime; hosts without it always
  take the WAV fallback. No compression ratio is ever reported.
- Multi-node persistence, probing, and badges are UI/Phase 2 concerns;
  `relay-multi-node` only validates descriptors and selects transports.
