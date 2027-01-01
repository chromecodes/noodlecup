# Default Managed Relay URL & Zero-Setup Pairing — Blueprint

**Status:** Draft (awaiting Cloudflare deploy URL)
**Related:** `docs/noodlecup-mobile-v2-e2ee-blueprint.md`, `apps/relay/README.md`

## 1. Problem

End users should not have to deploy `apps/relay` or type a `wss://` URL just to pair Noodlecup Mobile (`app.noodlecup.companion`). Today `RelayConnectCard` requires entering a manual relay URL because no default relay instance is deployed or configured yet.

## 2. Design

### 2.1 Single source of truth for the default relay URL
- Export `DEFAULT_RELAY_URL = "wss://noodlecup-relay.noodlecup-relay.workers.dev/room"` from `packages/relay-protocol/src/schemas.ts`.
- Export `resolveRelayRoomUrl(relayUrl, roomId)`: validates via `assertSecureRelayUrl`, appends `/<encodeURIComponent(roomId)>` when the path is bare `/room` or `/room/` (required by Cloudflare Worker's `/room/<roomId>` Durable Object router), and leaves already-scoped paths (e.g. `/room/<id>` or `/relay`) untouched (idempotent).
- Never hardcode provider credentials, account IDs, or secrets in code or `wrangler.toml` (AGENTS.md Rule 5).

### 2.2 Server & Mobile behavior
- `apps/server/src/runtime/relay-bridge.ts`:
  - When `relay_config.relay_url` is `null` (fresh install / never overridden), resolve the effective relay URL to `DEFAULT_RELAY_URL` (no migration required — `021` already stores `relay_url TEXT NULL`).
  - Dial via `resolveRelayRoomUrl(effectiveUrl, cfg.roomId)`.
  - Emit `resolveRelayRoomUrl(effectiveUrl, cfg.roomId)` inside `createPairing()` so even older already-installed mobile APKs dial the exact `/room/<roomId>` DO route immediately.
  - Expose `relayUrl` (effective URL), `defaultRelayUrl`, and `isCustomRelay` (`cfg.relayUrl !== null`) in `GET /api/relay/status` so the UI honestly distinguishes between the built-in default and a user override.
  - `PATCH /api/relay/config` with `{ relayUrl: null }` resets to the built-in default relay.
  - Non-loopback `ws://` URLs continue to be rejected by `assertSecureRelayUrl`.
  - Enabling the relay (`enabled: true`) works immediately on a fresh install with zero URL input.
- `apps/noodlecup-mobile/src/transport/relayClient.ts`:
  - Dial via `resolveRelayRoomUrl(this.relayUrl, this.roomId)` so bare `/room` URLs work on reconnect and manual links too.

### 2.3 Console UI (`apps/console/src/components/settings/RelayConnectCard.tsx`)
- Default view stays zero-setup:
  - Toggle **E2EE relay** ON.
  - Click **Generate Pairing QR** and scan with `app.noodlecup.companion` (the QR payload automatically carries the relay URL + room + host public key + one-time fragment `pairCode`).
- Show a quiet status line indicating whether the built-in relay or a custom relay is active.
- Move the manual Relay URL input and **Reset to default** button inside a collapsed **Advanced (Custom / Self-hosted relay)** disclosure so power users keep full self-hosting sovereignty without cluttering first-time onboarding.
- Strict OKLCH tokens, no native `<select>`, no hardcoded hex colors, Dialog confirmations for destructive actions.

### 2.4 Security & Privacy
- The shared default relay is strictly zero-knowledge (`apps/relay`): it routes opaque P-256 ECDH + AES-256-GCM ciphertext only and cannot decrypt prompts, code, or keys.
- Pairing secrets ride exclusively in the QR URL `#fragment`, expire in 5 minutes, and are single-use.
- Revoking a device rotates the room epoch and evicts older sessions immediately.

## 3. Exact File Map
- `packages/relay-protocol/src/schemas.ts` (+ test): export `DEFAULT_RELAY_URL` (post-deploy) and validate with `assertSecureRelayUrl`.
- `apps/server/src/runtime/relay-bridge.ts` (+ test): effective URL fallback to `DEFAULT_RELAY_URL` when DB `relay_url` is `null`; status field for custom vs default.
- `apps/server/src/runtime/relay-routes.ts` (+ test): return updated status metadata; allow `relayUrl: null` reset.
- `apps/console/src/api.ts`: update `RelayStatusView` type.
- `apps/console/src/components/settings/RelayConnectCard.tsx`: zero-setup primary flow + collapsed Advanced custom relay section.
- `apps/relay/README.md`: record live deploy status and verified Cloudflare Free limits date.

## 4. Verification Plan
1. `wrangler deploy` live check: `GET https://<worker>/health` returns `{"ok":true,"service":"noodlecup-relay"}` and a `wss://.../room/<id>` smoke test connects and receives `joined`.
2. `pnpm -r build && pnpm -r typecheck`.
3. Targeted Vitest suites for `packages/relay-protocol`, `apps/server` (`relay-bridge.test.ts`, `relay-routes.test.ts`), and `apps/relay`.
4. Confirm fresh DB (`relay_url = NULL`) allows `enabled: true` and `POST /api/relay/pair` without supplying a URL, while custom `wss://` override and reset-to-default both work.
