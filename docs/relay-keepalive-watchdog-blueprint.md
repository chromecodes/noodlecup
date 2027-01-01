# Relay Keepalive Watchdog & Zero-Wake Auto-Response — Blueprint

**Status:** Approved to execute
**Base:** `main` @ `1f87c78` (clean tree)
**Related:** `docs/relay-pairing-bugfix-blueprint.md`, `apps/relay/README.md`

## 1. Verified Incident
On `2027-01-02 03:38`, the desktop host (`relay-bridge.ts`, PID `1244900`, started `01:53`) reported `"state": "connected"` while the live Cloudflare Workers Durable Object reported `peerPresent: false` for room `xS_9sjdHosMTb7KLk27KZg`. Root cause: `relay-bridge.ts` responds to incoming `ping` frames but **never sends periodic keepalive `ping`s**, so a silently dropped NAT / Cloudflare edge WebSocket stays stuck as a half-open zombie socket indefinitely while the phone honestly shows **Host offline**.

## 2. Design (3-Part Liveness Watchdog)

### 2.1 Shared static JSON heartbeat pair
- Exact wire strings (NO dynamic `ts` field, so Cloudflare's `WebSocketRequestResponsePair` matches verbatim at the edge without waking the Durable Object):
  - Ping: `{"type":"ping"}`
  - Pong: `{"type":"pong"}`
- Export `RELAY_KEEPALIVE_PING_FRAME = '{"type":"ping"}'` and `RELAY_KEEPALIVE_PONG_FRAME = '{"type":"pong"}'` (or small helper) from `packages/relay-protocol/src/schemas.ts` (if `apps/relay` doesn't depend on `@noodlecup/relay-protocol`, keep the local constant in `apps/relay/src/protocol.ts` and cross-reference in a comment — zero unnecessary new workspace deps!).

### 2.2 Desktop host watchdog (`apps/server/src/runtime/relay-bridge.ts`)
- Add configurable options on `RelayBridgeDeps` (defaults safe for production, injectable for deterministic tests):
  - `keepaliveIntervalMs?: number` (default `45_000`)
  - `keepaliveTimeoutMs?: number` (default `15_000`)
  - `setTimer` / `clearTimer` (if not already present — or use `setInterval`/`setTimeout` with `.unref?.()` so tests never hang!)
- Behavior while `this.joined === true`:
  - Track `lastInboundAt` updated on **every** incoming message (`handleRawMessage`).
  - Every `keepaliveIntervalMs`, send exact static `{"type":"ping"}` and start a `keepaliveTimeoutMs` watchdog timer.
  - On any incoming frame (`pong` or otherwise), cancel the pending pong watchdog timer.
  - On watchdog expiry (no inbound frame since ping was sent within `keepaliveTimeoutMs`):
    - Mark `this.joined = false`, `this.state = "disconnected"`, `this.lastError = "relay keepalive timed out"`.
    - Detach `this.transport` (null first so stale callbacks are ignored), close/terminate it cleanly (`transport.close()`).
    - Clear watchdog timers and call `this.scheduleReconnect()`.
- Stop/clear watchdog timers cleanly on `stop()`, `restartDialing()`, `handleClose()`, and `error` reconnects.
- Always `.unref?.()` Node timers so the process/Vitest never hangs.
- On incoming `"pong"` outer message: clear watchdog timer and return quietly (never log payloads/secrets).

### 2.3 Cloudflare zero-wake auto-response (`apps/relay/src/cloudflare-worker.ts`)
- Extend the local minimal `RelayDurableObjectState` type (optional method so existing fake DO test states keep working without breaking, or update fakes/add explicit test):
  `setWebSocketAutoResponse?(maybeReqResp?: unknown): void;`
- Inside `RelayRoomDurableObject` constructor (once per DO wake/init), if `typeof this.state.setWebSocketAutoResponse === "function"` and `typeof WebSocketRequestResponsePair === "function"`, register:
  ```ts
  this.state.setWebSocketAutoResponse(
    new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'),
  );
  ```
- Also add a small `globalThis` declaration/type guard for `WebSocketRequestResponsePair` so `apps/relay` still typechecks cleanly under plain `tsc` without adding `@cloudflare/workers-types`!
- Note: Node `ws` adapter (`apps/relay/src/node-server.ts`) already handles `{"type":"ping"}` → `{"type":"pong"}` via `RelayRoomRouter`. Verify `Ping` schema in `apps/relay/src/protocol.ts` accepts `{"type":"ping"}` without `ts` (already optional!).

### 2.4 Mobile client liveness & wake reconnect (`apps/noodlecup-mobile/src/transport/relayClient.ts`)
- Add configurable `keepaliveIntervalMs` (default `45_000`) and `keepaliveTimeoutMs` (default `15_000`) options (using existing injectable `setTimer` / `clearTimerFn`).
- While WebSocket is open (and `state` is `connected` or `host_offline`), send exact static `{"type":"ping"}` every `keepaliveIntervalMs`; cancel timeout on any incoming message (`pong` or otherwise). On timeout: treat as transient disconnect — detach/close zombie socket, preserve `paired`, and schedule backoff reconnect!
- Add lightweight wake listeners (guarded for SSR/Node tests where `window`/`document` may be absent, cleaned up in `disconnect()`/`unpairAndRevoke()` or via explicit `dispose()`):
  - `window` `"online"` event & `document` `"visibilitychange"` (`document.visibilityState === "visible"`): if `this.paired` and not manually closed:
    - If `this.ws` is absent / not connecting, trigger `connect()` immediately (resetting stale backoff).
    - If `this.ws` is open, send an immediate keepalive `{"type":"ping"}` (with `keepaliveTimeoutMs` check) so a zombie phone socket dropped during Doze/network switch is detected and replaced right away instead of sitting dead!
- Ensure zero duplicate timers or leaked listeners across reconnects/re-pairs (`applyPairing`, `onSocketClose`, `disconnect`, `unpairAndRevoke`, `markRevoked`).

## 3. Verification Plan
1. **Unit/regression tests (deterministic with fake timers):**
   - `apps/server/src/runtime/relay-bridge.test.ts`:
     - sends exact `{"type":"ping"}` after `keepaliveIntervalMs`
     - stays connected when `{"type":"pong"}` (or any frame) arrives before `keepaliveTimeoutMs`
     - terminates zombie socket, flips `state` to `"disconnected"`, and triggers reconnect when no frame arrives within `keepaliveTimeoutMs`
     - stops timers cleanly on `stop()`
   - `apps/relay/src/cloudflare-worker.test.ts`:
     - registers `setWebSocketAutoResponse` with exact `('{"type":"ping"}', '{"type":"pong"}')` when available
     - handles `{"type":"ping"}` without `ts` cleanly
   - `apps/noodlecup-mobile/src/transport/relayClient.test.ts`:
     - sends exact `{"type":"ping"}` after `keepaliveIntervalMs`
     - stays connected on `pong` / inbound frame; reconnects on missed `pong` without clearing `paired` or calling `markRevoked()`
     - clears keepalive timers cleanly on `disconnect()` / `unpairAndRevoke()`
2. **Build & typecheck:**
   - `pnpm --filter @noodlecup/relay build && pnpm --filter @noodlecup/server build && pnpm --filter @noodlecup/noodlecup-mobile build`
   - `pnpm --filter @noodlecup/relay typecheck && pnpm --filter @noodlecup/server typecheck && pnpm --filter @noodlecup/noodlecup-mobile typecheck`
3. **Vitest:**
   - `pnpm exec vitest run apps/relay apps/server/src/runtime/relay-bridge.test.ts apps/server/src/runtime/relay-routes.test.ts apps/noodlecup-mobile/src/transport/relayClient.test.ts`
4. **Android build check:**
   - `pnpm --filter @noodlecup/noodlecup-mobile run build:android`
5. Leave changes uncommitted (parent will verify, deploy Worker, commit/push, and repack desktop). Do NOT touch held branches (`mobile` / `c2cf985`, `e4d1c47`).
