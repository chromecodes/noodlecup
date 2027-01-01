# @noodlecup/relay

Zero-knowledge WebSocket relay for the Noodlecup Mobile v2 E2EE transport
(blueprint: `docs/noodlecup-mobile-v2-e2ee-blueprint.md`, Phase 1). The relay
is deliberately **dumb**: it validates outer routing fields, tracks room
membership (1 host ↔ N clients), enforces size/rate limits, and forwards
**opaque `payload` strings verbatim**. It holds no keys and can never
decrypt, log, or store message content.

One room state machine (`RelayRoomRouter`) powers **both** adapters:

- `src/node-server.ts` — self-hosted Node `ws` relay (VPS / local)
- `src/cloudflare-worker.ts` — Cloudflare Workers + SQLite Durable Object
  (WebSocket Hibernation API)

## Outer wire contract (v1, JSON text frames)

All messages are JSON **text** frames validated with strict Zod v4 schemas
(`src/protocol.ts`, `strictObject` — unknown fields rejected).

**client/host → relay**

```jsonc
{ "type": "join",  "room": "<16-128 chars [A-Za-z0-9_-]>", "role": "host"|"client", "epoch": 0, "deviceId": "optional" }
{ "type": "relay", "room": "…", "from": "host"|"client", "to": "host"|"client"|"<deviceId>", "frameSeq": 0, "payload": "<opaque ciphertext>" }
{ "type": "ping",  "ts": 123 }                       // ts optional
```

**relay → client/host**

```jsonc
{ "type": "joined", "room": "…", "role": "host"|"client", "epoch": 0, "peerPresent": true }
{ "type": "peer-status", "room": "…", "role": "host"|"client", "deviceId": "optional", "connected": true }
{ "type": "relay", "room": "…", "from": "…", "to": "…", "frameSeq": 0, "payload": "…verbatim…" }
{ "type": "pong", "ts": 123 }
{ "type": "error", "code": "…", "message": "static description" }
```

Error codes: `invalid_message` · `room_id_invalid` · `not_joined` ·
`frame_too_large` · `rate_limited` · `peer_offline` · `epoch_mismatch` ·
`host_already_present` · `room_full`. Error `message`s are **static
strings** — they never echo payloads, room ids, or message content.

### Routing rules

- `client → host` frames go **only** to the room's host (`to` must be
  `"host"`); clients sending to other targets are rejected.
- `host → client`: `to: "client"` broadcasts to every joined client;
  `to: "<deviceId>"` unicasts to that client. No clients connected ⇒ honest
  `peer_offline`, frame dropped (nothing is buffered).
- A socket's `from` must match its joined `role` (spoofs rejected).
- **Epoch** (revocation): the room epoch only advances via a **host** join
  with a strictly higher epoch; that evicts every client joined with an
  older epoch (`error epoch_mismatch` + close `4001`) so revoked devices
  drop immediately. Clients must match the room epoch exactly; a host whose
  epoch is older than the room's is rejected (fail-closed).
- Device ids `host` and `client` are reserved.
- Presence: the host learns about every client join/leave; each client
  learns about host join/leave (honest `peer-status`, no buffering, no
  replay). The optional encrypted replay ring-buffer is **off by default**
  (blueprint §2.5); host-side `sinceSeq` replay is the v1 truth.

### Limits (defaults, `src/protocol.ts`)

| Limit | Value |
| --- | --- |
| `MAX_FRAME_BYTES` (whole JSON frame incl. payload) | 262 144 (256 KiB) |
| `MAX_CLIENTS_PER_ROOM` | 8 |
| `MAX_MESSAGES_PER_SECOND` / `MESSAGE_RATE_WINDOW_MS` | 30 / 1 000 |
| `MAX_JOIN_ATTEMPTS_PER_WINDOW` / `JOIN_RATE_WINDOW_MS` | 10 / 10 000 |

WebSocket close codes (application range): `4000 invalid_message`,
`4001 epoch_mismatch`, `4002 host_already_present`, `4003 room_full`,
`4004 room_id_invalid`, `4005 rate_limited`, `4006 internal`, `1001` on
shutdown.

## Deployment A — self-hosted Node (`ws`)

```sh
pnpm --filter @noodlecup/relay run build
RELAY_HOST=127.0.0.1 RELAY_PORT=8788 node apps/relay/dist/cli.js
# or: pnpm --filter @noodlecup/relay start
```

- `RELAY_HOST` (default `127.0.0.1`) — bind address. Use `0.0.0.0` (behind a
  reverse proxy with TLS) or your VPS interface. **Terminate TLS in front**
  (Caddy/nginx) — clients dial `wss://`.
- `RELAY_PORT` (default `8788`).
- `GET /health` returns `{"ok":true,"rooms":<n>,"connections":<n>}` —
  metadata only: zero room ids, zero payloads, zero secrets.
- WebSocket endpoint: `/room/<roomId>` (path room authoritative — a join for
  a different room is rejected) or any path (room learned from the first
  `join`; the QR pairing URL's bare `/room` base works).
- Rooms exist only while at least one socket is attached; the last departure
  reaps the room's state entirely (epoch history included — a rejoining host
  re-seeds it; host epochs are monotonic in the host DB, so staleness still
  fail-closes).
- No secrets are read from the environment; there is nothing to leak.

## Deployment B — Cloudflare Workers Free + SQLite DOs

```sh
cd apps/relay
npx wrangler login          # auth lives in your env, never in wrangler.toml
npx wrangler deploy         # uses wrangler.toml (main = src/cloudflare-worker.ts)
```

- `GET /health` → `{"ok":true,"service":"noodlecup-relay"}`.
- WS upgrades at `/room/<roomId>` route to the `RelayRoom` Durable Object
  (`env.RELAY_ROOM.idFromName(roomId)`), SQLite-backed
  (`new_sqlite_classes`), WebSocket **Hibernation API**: the DO persists
  only room METADATA (roomId, epoch; per-socket connId/role/deviceId/epoch
  attachments) and rebuilds the shared `RelayRoomRouter` on wake. Payloads
  are never persisted anywhere.
- Unlike the Node adapter, the DO's room epoch survives full disconnects
  (stored), so a revocation bump cannot be forgotten by a restart.

**Verify live Cloudflare limits before deploying** — figures below are
commonly cited for the Workers Free plan but entitlements change; re-check
Cloudflare's live limits/pricing pages and record the date in this file:

- [ ] Requests/day entitlement (commonly cited ≈ 100 000/day) — and how WS
      **messages** count against requests vs duration billing.
- [ ] CPU time per invocation (commonly cited ≈ 10 ms free) — the relay only
      copies bytes + parses small JSON headers, but verify.
- [ ] WebSocket **Hibernation** availability on your plan + incoming/outgoing
      hibernation message accounting.
- [ ] Durable Objects **SQLite storage** quota (this relay stores one tiny
      metadata row per room ever used — a few dozen bytes; plan pruning if
      you create millions of rooms).
- [ ] `compatibility_date` in `wrangler.toml` — bump to deploy day.
- [ ] Set the real `account_id`/route in your local (uncommitted) config or
      via `wrangler.toml` env vars — never commit it.

> **Honest status:** the Cloudflare adapter is verified against a fake
> Durable Object state + WebSocket stubs in this repo. It is **not yet
> live-deployed**; the checklist above gates the first deploy (blueprint §5,
> Phase 1 exit).

## Zero-knowledge guarantee & security notes

- The relay **never** parses, inspects, logs, stores, or echoes `payload`
  content. It cannot decrypt: all cryptography is end-to-end
  (`packages/relay-protocol`), the relay only copies opaque strings.
- `getSnapshot()` exposes metadata only: `roomId, hostConnected,
  clientCount, epoch, forwardedFrames, rejectedFrames`. `/health` exposes
  counts only. Log events carry ids/roles/counts and static labels — never
  message content. This is enforced by the zero-knowledge canary suite in
  `src/conformance.ts` + adapter tests (distinctive canary strings pushed
  through joins/frames/errors; any leak fails the suite).
- Errors are static strings; oversize frames are rejected **before** any
  deeper parsing; rate limiting is per-socket (join + message windows).
- Per-IP limits and multi-node room auth are future hardening (Phase 4);
  until then, run the Node adapter behind your usual edge rate-limiter if
  exposed publicly.

## Development

```sh
pnpm vitest run apps/relay                        # full suite (77 tests)
pnpm --filter @noodlecup/relay run build          # tsc → dist/
pnpm --filter @noodlecup/relay run typecheck      # strict tsc --noEmit
```

Layout: `protocol.ts` (wire schemas + limits) · `rate-limit.ts` (pure
sliding-window limiter) · `room-router.ts` (shared state machine) ·
`node-server.ts` + `cli.ts` (Node adapter) · `cloudflare-worker.ts` (Workers
+ DO adapter) · `conformance.ts` (adapter-agnostic behavioral suite — reuse
it for any future adapter).
