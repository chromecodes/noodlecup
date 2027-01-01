# Relay pairing & reconnect bugfix blueprint

Status: implementation in progress. Scope: Noodlecup Mobile v2 E2EE relay pairing
and reconnect path (`packages/relay-protocol`, `apps/relay`,
`apps/server/src/runtime/relay-bridge.ts`, `apps/noodlecup-mobile/src/transport/relayClient.ts`).

## Incident summary

After a device was revoked (host epoch bumped `0 -> 1`) the Android app could
get stuck when scanning a fresh pairing QR to pair again. Live local state
showed the host at `epoch: 1`, while fresh pairing links carried no epoch; the
phone kept restoring its stale persisted `epoch: 0`, joined with `epoch: 0`,
and the relay persistently rejected the join with `epoch_mismatch` (+ close
`4001`). Repeated stale attempts also poisoned host-side rate/lockout guards,
and the client's reconnect/error handling could hang, loop, or misreport
generic failures as revocation.

## Verified root causes

1. **Epoch missing from pairing links.** `createPairing()` knows the current
   config epoch but `formatPairingLink` only encoded `relay` + `room` in the
   query and secrets in the fragment. `RelayClient.applyPairing()` never
   adopted an epoch from the link, while `restoreMeta()` restored the stale
   `noodlecup-mobile:epoch` value. Cloudflare DO storage persists the room
   epoch across idleness, so a revoked device with a new QR could not join
   until the epoch was discovered out of band.
2. **`applyPairing()` leaked old runtime state.** Re-pairing did not close the
   previous WebSocket, clear `reconnectTimer`, dispose the old `E2eeSession`,
   clear `handshake`, reset `paired`/`META.paired`, or guard stale socket
   callbacks. Old `onclose` handlers could null/trigger reconnect for the new
   socket, and duplicate relay sockets for the same `deviceId` let the router
   deliver host unicast frames (including handshake responses) to the wrong
   socket.
3. **Duplicate handshake race.** The relay sends a joining client `joined
   {peerPresent:true}` followed immediately by `peer-status {role:"host",
   connected:true}`. The client started `beginHandshake()` on both without an
   in-flight guard, generating two `handshake-init` messages and overwriting
   `this.handshake`; the first `handshake-resp` then failed verification and
   the catch-all called `markRevoked()`.
4. **Host-offline handshake loop.** `joined` always started the handshake even
   when `peerPresent === false`, producing repeated `peer_offline` drops
   instead of waiting for a real `peer-status connected:true`.
5. **Broken error/timeout handling.** Outer relay errors only checked
   `/revok/i`; `epoch_mismatch` merely set state `"error"` without rejecting
   the pending `pair()`/`connect()` promise or stopping reconnect. There was
   no connect/handshake timeout, reconnect timers could be overwritten, and
   `markRevoked()` (and its pending pair-code deletion) was reached for generic
   handshake failures, timeouts, and cleartext error payloads. `markRevoked()`
   also failed to clear reconnect timers/handshake state.
6. **Host lockout/rate-limit poisoning.** `handleHandshakeInit()` counted
   stale-epoch / missing-pairing failures against `PairFailureGuard` (10
   failures / 15 min) and `SlidingWindowRateLimiter` (5 / 60 s), and
   `createPairing()` did not clear stale guard state or a pending handshake.
   Old attempts could therefore block a fresh QR for the same `deviceId`.
7. **Host silent rejections.** Rejected handshake inits/confirms returned
   without any response, leaving the client waiting until timeout. The host
   also ignored outer relay `error` frames.
8. **Revocation UX.** Admin/device revocation bumps the room epoch and the
   relay evicts stale clients (`epoch_mismatch` + close `4001`). Because the
   client left `paired` true and only set state `"error"` without stopping
   reconnects, it never returned to `PairScreen` cleanly.

## Fix design

### 1. Protocol: non-secret `epoch` in the pairing link (`packages/relay-protocol`)

- Add `epoch: EpochSchema.default(0)` to `PairingLinkPayloadSchema`.
- `formatPairingLink()` always includes `epoch` in the query string (next to
  non-secret `relay` + `room`); secrets remain strictly in `#fragment`.
- `parsePairingLink()` reads `epoch` from the query string; legacy links
  without it default to `0`; malformed/out-of-range values fail validation.
- Host `createPairing()` passes `epoch: cfg.epoch` into `formatPairingLink()`.

### 2. Client lifecycle & error state machine (`apps/noodlecup-mobile/src/transport/relayClient.ts`)

- **Full re-pair reset** in `applyPairing()`: clear reconnect/connect timers,
  reject/supersede old pending connect promise, detach old socket (null first,
  then close) so stale callbacks are ignored by `ws === this.ws` guards,
  dispose old session, clear handshake/inflight flags and pending RPC/ping,
  clear `paired` + `META.paired`, adopt `payload.epoch` into runtime +
  `META.epoch`, persist the new pair code, then `openSocket()`. Identity
  private key and `deviceId` are preserved so the same device re-pairs and the
  host repo clears `revoked_at`.
- **Single in-flight handshake**: `initiateHandshake()` is guarded by
  `handshakeStarted || handshake || session`, and handshake completion is
  socket-identity checked. Handshake starts only when host is actually present
  (`joined.peerPresent === true` or `peer-status {role:"host",connected:true}`);
  host offline disposes any stale session/handshake and waits without sending
  init. `peer-status false` clears optimistic sessions so a host reconnect
  triggers a fresh handshake.
- **Connect/handshake timeout**: injectable `connectTimeoutMs` (default
  10_000 ms). While unpaired (explicit pairing), timeout fails cleanly and
  rejects `pair()`. While already paired, timeout is treated as a transient
  transport failure: keep `paired`, detach/close the socket, and schedule
  backoff reconnect. Host-offline waits for a paired device do not clear
  pairing state. Timeouts are cleared on connect/close/terminal error.
- **Terminal vs revoked vs transient errors**:
  - Outer/cleartext `revoked` -> `markRevoked()` (state `"revoked"`, clears
    timers/handshake/session, removes paired meta/pair code, rejects pending
    promise, preserves identity/deviceId).
  - `epoch_mismatch`, `pairing_rejected`, `handshake_rejected`, room mismatch,
    handshake verification failures, and outer generic rejections:
    `failConnection()` sets state `"error"`, stops reconnect loop, removes
    paired meta, rejects pending `pair()`/`connect()`, clears handshake/timers,
    exposes a static `lastError`, preserves identity/deviceId, and does **not**
    call `markRevoked()`.
  - `peer_offline` / host offline presence transitions are transient
    (`host_offline`), not revocation.
  - Successful connect clears `lastError` and resets reconnect backoff.
- **Prompt pair settle**: `openSocket()` tracks the current task; socket close
  or terminal error rejects pending promises so `PairScreen` exits the busy
  state with a visible error. Pairing no longer loops reconnects on its own;
  only an already-paired device auto-reconnects.
- **Stale socket/message guards**: open/message/close/error and async
  handshake/session continuations verify the originating socket is still
  current before mutating state or sending frames.
- Expose `lastError` so `App.tsx` can display it on `PairScreen` for background
  terminal errors (e.g. host epoch eviction) without requiring a user-initiated
  `pair()` rejection.

### 3. Host bridge hardening (`apps/server/src/runtime/relay-bridge.ts`)

- `PairFailureGuard.clearAll()` and `SlidingWindowRateLimiter.resetPrefix()`
  support clearing stale relay-handshake limiter/lockout entries.
- `createPairing()` clears stale `pendingHandshake`, `relay-handshake:` limiter
  entries, and failure-guard entries before issuing the freshly linked QR. It
  passes the current config epoch into the link.
- `handleHandshakeInit()`:
  - Keeps strict room-epoch contract; rejects stale epoch with a static
    cleartext `{type:"error", code:"epoch_mismatch"}` payload to the device
    (no failure-guard increment for epoch/room mismatch).
  - Sends static cleartext errors for rate limit (`rate_limited`), lockout
    (`pairing_locked`), revoked device (`revoked`), and missing/expired
    pairing (`pairing_rejected`) so clients fail fast instead of timing out.
  - Malformed/unsupported crypto payloads still remain silent for client
    timeout/error handling.
- `handleHandshakeConfirm()` sends static cleartext errors for stale
  epoch/room, failed key confirmation/signature, missing/consumed pairing
  token, and invalid sender key; preserves failure accounting for real
  verification failures; resets guard on success.
- Host `handleRawMessage()` handles outer relay `error` messages by
  recording a bounded static `lastError` (no payload/secret leakage).

### 4. Relay duplicate-device routing (`apps/relay/src/room-router.ts`)

- Track join order per connection; host unicast by `to: deviceId` routes to the
  **latest** joined client socket for that device (`deviceId`), not the first.
- On a client socket close, send `peer-status {connected:false}` to the host
  only when no other joined client socket with the same `deviceId` remains,
  preventing a stale socket's close from falsely marking a re-paired device
  offline. No new close-code contract is introduced.

## Testing plan

Failing tests first, then implementation:

- `packages/relay-protocol`: epoch query present/round-trip, legacy missing
  epoch defaults to 0, invalid epoch rejected, secrets still fragment-only.
- `apps/noodlecup-mobile`:
  - re-pair resets runtime state, adopts link epoch, closes old socket/ignores
    stale close/messages, preserves identity/deviceId;
  - duplicate `joined` + `peer-status` produces exactly one handshake-init
    and no revocation;
  - joined with host offline sends no init until peer-status true; reconnect
    after host offline/online handshakes once;
  - handshake failure, timeout, host `epoch_mismatch`/`pairing_rejected`, and
    outer `epoch_mismatch` reject promptly, state `"error"`, paired cleared,
    no reconnect loop and no `"revoked"` status; explicit revoked still works;
  - background reconnect epoch eviction returns to unpaired/error with
    `lastError`.
- `apps/server`:
  - pairing link carries config epoch and fresh QR clears stale handshake
    rate/failure guard + pending handshake;
  - revoked same-`deviceId` device re-pairs successfully with fresh QR at new
    epoch and restores active device row (`revokedAt === null`);
  - host emits static cleartext errors for stale epoch/pairing rejection;
  - host records outer relay error; success resets guard.
- `apps/relay` conformance: duplicate `deviceId` joins route unicast to the
  latest socket and suppress stale close `connected:false` while another
  same-device socket remains joined; explicit ws integration tests.
- Verification commands:
  - `pnpm --filter @noodlecup/relay-protocol build && pnpm --filter @noodlecup/relay build && pnpm --filter @noodlecup/server build && pnpm --filter @noodlecup/noodlecup-mobile build`
  - `pnpm --filter @noodlecup/relay-protocol typecheck && pnpm --filter @noodlecup/relay typecheck && pnpm --filter @noodlecup/server typecheck && pnpm --filter @noodlecup/noodlecup-mobile typecheck`
  - `pnpm exec vitest run packages/relay-protocol apps/relay apps/server/src/runtime/relay-bridge.test.ts apps/server/src/runtime/relay-routes.test.ts apps/noodlecup-mobile`
  - Live/in-process two-socket `wss`/`ws` smoke against the built relay/bridge.

## Artifacts to rebuild/redeploy after merge

- **Relay (must redeploy)** `apps/relay` Cloudflare Worker/DO and/or Node
  relay: duplicate-device routing/close-presence fix in `room-router.ts`.
- **Host server/desktop (must rebuild/restart)** `apps/server` +
  `packages/relay-protocol` + `packages/db` as bundled: epoch in pairing link,
  guard clearing, host error replies, client-compatible behavior.
- **Mobile app (must rebuild/reinstall APK)** `apps/noodlecup-mobile`: epoch
  adoption, re-pair reset, handshake guard, timeout/error handling, lastError
  display. Rebuild Android debug/release APK for `app.noodlecup.companion`.
- Protocol schema change is backward-compatible for links (missing epoch = 0)
  but host and phone must be updated together for the epoch-in-link fix.

No commit, push, deploy, or held-branch operations are part of this task.
