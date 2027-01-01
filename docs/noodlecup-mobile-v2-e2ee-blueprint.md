# Noodlecup Mobile v2 — Permanent E2EE WebSocket Relay Blueprint

> **Status:** **Draft — awaiting user review before implementation**
> **Base commit:** `ef83946` (branch `t3/design-noodlecup-mobile-v2-e2ee-relay`)
> **Scope:** Docs-only plan. Zero implementation code in this change.
> **App name:** **Noodlecup Mobile** (second standalone mobile app; distinct from existing `apps/mobile`)
> **Held branches untouched:** `mobile` (`c2cf985`), `e4d1c47` (`thr_gtm3474ty8`) — never touched, merged, or reused.
> **Migration correction (verified on disk):** the brief suggested a future `MIGRATION_018_SQL`, but `MIGRATION_018_SQL` (Mobile Connect v2), `MIGRATION_019_SQL` (model ratings) and `MIGRATION_020_SQL` (Brainstorm) already exist in `packages/db/src/migrations.ts:702,757,782` and `MIGRATION_VERSIONS` ends at `"020"` in `packages/db/src/client.ts:31`. The next unused migration is therefore **`MIGRATION_021_SQL`** — re-verify before Phase 2 coding starts.

This blueprint designs a permanent, end-to-end encrypted (E2EE) WebSocket relay so the phone can supervise a Noodlecup host from anywhere — cellular, corporate Wi-Fi, CGNAT, 2G — with **no Tailscale, no open ports, and no re-pairing**: both host and phone dial *outbound* to a stable `wss://` relay, pair **once** via QR, and reconnect forever until explicitly revoked.

---

## 1. Product Identity & Coexistence with Existing `apps/mobile`

### 1.1 Decision: second standalone app, distinct identity

| Property | Existing app (unchanged) | **Noodlecup Mobile (new)** |
|---|---|---|
| Workspace | `apps/mobile` (`@noodlecup/mobile`, verified `apps/mobile/package.json:2`) | **`apps/noodlecup-mobile`** (`@noodlecup/noodlecup-mobile`) |
| Capacitor `appId` | `app.noodlecup.mobile` (verified `apps/mobile/capacitor.config.ts:4`) | **`app.noodlecup.companion`** ← **picked** |
| Display name | `Noodlecup` (`capacitor.config.ts:5`) | **Noodlecup Mobile** |
| `webDir` | `../console/dist` — wraps full console (`capacitor.config.ts:6`) | Own Vite build output (`apps/noodlecup-mobile/dist`) — dedicated mobile UI |
| Transport | Direct HTTP(S)/WS to host over LAN / Tailscale Serve / Headscale (see `docs/mobile-connect-blueprint.md`, `docs/in-app-mobile-connect-tailscale-blueprint.md`) | Permanent E2EE WebSocket relay; zero Tailscale required |
| Surface | Entire desktop console squeezed responsively | 4 focused modules only (§3): Overview · Threads · Notes · Settings |

**Why `app.noodlecup.companion` (pros/cons vs the alternative `app.noodlecup.mobile.app`):**

- `app.noodlecup.mobile.app` — Pro: names the category. Con: reads like a typo, and is confusingly one segment away from the existing `app.noodlecup.mobile` in Android settings / app drawers, inviting wrong-app bug reports.
- `app.noodlecup.companion` — Pro: unmistakably a *different installable app*, matches the product role (companion/supervision client, not the console), works unchanged as an iOS bundle id, and cannot be mistaken for an upgrade of `apps/mobile`. Con: "companion" is generic, and Android `applicationId` is effectively immutable after release signing — renaming later means a new install + re-pair. This is acceptable because pairing is QR-once (§2) and the name is locked in Open Decision #1 before Phase 3.

### 1.2 Coexistence rules

1. **Zero interference:** `apps/mobile/**` is not modified, imported, or wrapped by the new app. The existing full-console-over-LAN/Tailscale path keeps working exactly as shipped at `ef83946`.
2. **Separate installables:** distinct `appId` ⇒ separate APK (and later iOS bundle), separate app-data sandbox, separate secure-storage keys. A user may install both; they pair independently.
3. **No squeezed desktop shell:** the new app does **not** reuse `FourColumnShell`/the responsive console tree. It is a mobile-first bottom-tab app (§3) with its own navigation, while *logic* (not layout) is shared (§4).
4. **Held branches:** `mobile` (`c2cf985`) and `e4d1c47` (`thr_gtm3474ty8`) are never branched from, merged, or referenced as implementation sources (AGENTS.md rule 6).
5. **Honest positioning:** Noodlecup Mobile is a *supervision/companion* client (quota, running agents, threads, approvals, notes). Deep desktop surfaces (Git, files, terminal PTYs, settings admin) stay in `apps/console` / `apps/mobile`.

---

## 2. Transport Architecture — Permanent E2EE WebSocket Relay (Zero Tailscale, Pair Once Forever)

### 2.1 Core problem solved

- **Today:** `apps/mobile` needs the host reachable at a stable URL — LAN IP, or `tailscale serve` HTTPS (`docs/in-app-mobile-connect-tailscale-blueprint.md`). Away from Wi-Fi without Tailscale (the user's stated situation), there is no route. Quick Tunnels (`*.trycloudflare.com`) rotate the URL on every restart, which breaks permanence and would force re-pairing.
- **Relay model:** host and phone each open an **outbound** `wss://` connection to a long-lived relay and join a private *room*. The relay only forwards opaque ciphertext between the two room members. No inbound ports on the host, no VPN app on the phone, works behind CGNAT / corporate Wi-Fi / cellular / 2G. Pairing is a one-time QR (§2.3); reconnection is automatic with the persisted device keypair (§2.4).

```mermaid
flowchart LR
  subgraph Host["Host machine (apps/server :4317)"]
    BR["relay-bridge.ts (outbound wss only)"]
  end
  subgraph Phone["Phone (Noodlecup Mobile)"]
    APP["E2EE client (outbound wss only)"]
  end
  BR <-->|"opaque AEAD frames"| RELAY["Relay (room router)"]
  APP <-->|"opaque AEAD frames"| RELAY
  APP -.->|"never sent to relay"| QR["One-time pairing QR"]
  QR -.-> BR
```

### 2.2 Relay deployment options (honest free/paid matrix)

The relay is deliberately **dumb**: room membership, role routing (1 host ↔ N paired phones), bounded opaque-frame forwarding, and an ephemeral replay ring buffer (§2.5). It holds no keys and cannot decrypt.

| Option | Cost target | Role |
|---|---|---|
| **A. Cloudflare Workers Free + SQLite Durable Objects (primary)** | `~$0/mo` (`*.workers.dev`) | First deployment. One Durable Object per room (single-threaded ⇒ frames stay ordered, seq logic race-free), WebSocket Hibernation so idle rooms don't burn duration/CPU. |
| **B. Self-hosted Node `ws` relay (`apps/relay`)** | User's future `0.2` VPS (`docs/multi-node-fleet-blueprint.md` §1 fleet) | Identical wire protocol and room state machine; the long-term sovereign option, zero vendor lock-in. |

**Limits — honest note.** Cloudflare's documented Workers Free entitlements at time of writing are commonly cited as ~100k requests/day and ~10 ms CPU per invocation on the free plan, with SQLite-backed Durable Objects and WebSocket hibernation available — **all of these figures must be re-verified against Cloudflare's live limits/pricing pages before Phase 1 deploy** (they change, and WebSocket message accounting vs request accounting matters). The design budgets below are chosen to stay well inside *any* plausible free tier; Phase 1 exit criteria (§5) include a recorded re-check:

- **Coalesce streaming:** token deltas batched over a `~150–250 ms` window (§2.5) instead of one frame per token — streaming is ~4–7 frames/s worst case per active thread, not hundreds.
- **Hibernation:** use the DO WebSocket Hibernation API so a connected-but-idle phone costs no continuous invocation.
- **Bounded buffers:** ring buffer capped in *frames and bytes* (§2.5); oversize frames rejected at the relay.
- **No relay-side crypto work:** AEAD is end-to-end host↔phone; the relay only copies bytes, minimizing CPU per message.

**What the relay stores vs never sees (both options, identical contract):**

- *Sees/stores:* room id (random, §2.3), member socket count, public key material exchanged in the clear at handshake (see §2.4 — public keys are not secret), opaque ciphertext frames, per-direction transport sequence numbers, frame sizes/timestamps, and a bounded ephemeral replay buffer while a peer is briefly offline (§2.5).
- *Never sees:* plaintext thread/note/quota/TTS content, pairing codes, device private keys, session keys, or `SecretStore` material. Relay logs must contain **zero plaintext keywords** — enforced by the zero-knowledge integration test (§6).

### 2.3 Cryptographic protocol (standard primitives only — zero custom crypto)

**Pairing QR / link format (secret material only in `#fragment`):**

```text
noodlecup-mobile://pair?relay=wss://<relay-host>/room&room=<128-bit random id>#hostPub=<base64url>&pairCode=<192-bit one-time secret>&sas=<short safety code>
```

- `relay` + `room` ride in the query (routing data, not secret); `hostPub` and `pairCode` ride **only** in the `#fragment`, so they never reach relay access logs, proxies, or analytics — the same hygiene rule the existing pair flow uses (`qrUrl = ${origin}/pair#code=${secret}`, `apps/server/src/runtime/mobile-auth.ts:562`, scrubbed via `history.replaceState` — see `docs/mobile-connect-blueprint.md` §2).
- The phone **never sends `pairCode` to the relay in cleartext**; it is mixed into key derivation (§2.4), so a relay that swaps handshake keys still cannot forge key confirmation without the QR secret.
- Scanning reuses the shipped in-app scanner logic: `resolveScannedPairingPayload()` / `decodeImageDataQr()` / `supportsNativeQrDetection()` / `createNativeQrDetector()` in `apps/console/src/lib/qrScanner.ts:62,183,207` (extracted to shared code per §4 — not copied).

**Key-exchange choice — honest comparison and recommendation:**

| Option | Support reality | Verdict |
|---|---|---|
| WebCrypto `X25519` | Availability varies by browser/WebView generation (newer Chromium yes; older Android WebViews and some mobile engines lag). A Capacitor app rides whatever WebView version the phone has. | ✗ Too uneven as the *only* path today |
| WebCrypto `ECDH P-256` | Baseline WebCrypto in browsers, Node ≥22, Cloudflare Workers, and Android WebViews; zero new dependencies. | ✅ **Primary (recommended)** |
| `@noble/curves` X25519 (pure JS) | Identical behavior on Node/browser/Worker; adds a dependency + bundle, needs its own audit/license check. | Fallback suite (`kex` v2) if the P-256 device matrix fails |

**Pick: ECDH P-256 + HKDF-SHA256 + AES-256-GCM via WebCrypto** (Node host, phone WebView, tests — one code path in `packages/relay-protocol`). The protocol carries an explicit suite id (`kex: "p256-hkdf-sha256-aes256gcm"`) so X25519 via `@noble/curves` can be added later without breaking pairings. Phase 0 includes a device-matrix spike (§5) validating `crypto.subtle` ECDH generateKey/export on the target Android WebView; failure flips the default to the `@noble/curves` suite before any UI is built. (Verified on disk: **no** `@noble/curves`, `libsodium-wrappers`, or secure-storage package exists in the repo today — any addition is a Phase 0 decision with license audit, Open Decision #3.)

**Session establishment (every connection, after pairing):**

1. Host and phone exchange ephemeral P-256 ECDH public keys + fresh random nonces + `deviceId`/`hostId` + room `epoch` in cleartext handshake frames (public values only).
2. Each side **signs the transcript** (protocol version, suite id, room id, both ephemeral pubs, both nonces, epoch) with its long-lived identity signing key — ECDSA P-256. Host identity private key lives in the existing `SecretStore` (`apps/server/src/secrets/store.ts`, `SecretStore` interface verified — keychain → AES-256-GCM file fallback); phone identity private key lives in secure storage (§2.4).
3. Peers verify signatures against the **pinned** public keys established at pairing (host pub from the QR fragment; phone device pub stored host-side in `MIGRATION_021_SQL`, §4). Unknown/revoked keys ⇒ close before any application frame.
4. Shared secret → `HKDF-SHA256(shared, salt = transcriptHash, info = "noodlecup-relay-v1")` → two **directional** AES-256-GCM subkeys (`host->client`, `client->host`) via separate HKDF info labels. A **key-confirmation** MAC exchange (each side proves possession of the derived key before traffic) completes the handshake; at first pairing the confirmation additionally mixes `pairCode` (§2.3), authenticating the QR channel itself.
5. **Framing/anti-replay:** every frame carries a monotonic 64-bit per-direction transport sequence number bound into the AEAD AAD (header = version, direction, epoch, seq, streamId, kind). Receivers reject `seq ≤ lastSeq` (the tunnel is ordered), any AEAD failure, or any epoch regression. Nonces are derived from `(epoch, seq)` — never random, never reused under a key; keys rotate every reconnect (fresh ephemeral) and on epoch bump.
6. **SAS verification:** both UIs display a short safety code derived from the transcript hash (host in desktop Settings, phone in Settings §3.4); mismatch ⇒ abort + re-pair. This catches a MITM who somehow obtained a valid-looking QR screen share.

### 2.4 Pair once, never re-scan until revoked

- **Phone:** long-lived device identity keypair (ECDSA P-256 sign key + the key *used for pairing pinning*) is generated on first launch and persisted in **Android Keystore-backed secure storage** via a Capacitor secure-storage plugin (plugin choice + license = Phase 0 spike; fallback: Keystore-wrapped blob via a minimal native module). **Never plain `localStorage`** — note the existing `apps/mobile` flow still stores its bearer token in `localStorage` (`saveNativeConnection`, `apps/console/src/lib/mobileConnection.ts:132`) and its blueprint explicitly defers Keystore hardening (`docs/mobile-connect-blueprint.md` §9); Noodlecup Mobile must not repeat that. Only `deviceId`, labels, and non-secret metadata may live in `localStorage`.
- **Host:** stores the phone's device public key + label + `epoch` + `revoked_at` in SQLite via the **additive `MIGRATION_021_SQL`** in `packages/db/` (zero SQL outside `packages/db/` — AGENTS.md rule 2; new tables `relay_devices` / `relay_pairing_tokens` mirroring the shipped `paired_devices`/`pairing_tokens` pattern in `packages/db/src/mobile-repositories.ts`, registered in `MIGRATION_VERSIONS` + `DB_STATUS_TABLE_ALLOWLIST`). A new table (not extending `paired_devices`) because relay devices authenticate by key signature, not by bearer `token_hash` (which is `NOT NULL` on the existing table, `migrations.ts:707`).
- **Reconnect:** phone dials the relay, joins the room, runs §2.3 step 1–5 signed handshake — **no QR, no PIN, no user interaction**. The existing rate-limit/failure-lockout machinery (`SlidingWindowRateLimiter` + `PairFailureGuard`, `apps/server/src/security/http-guards.ts:370` / `mobile-auth.ts:304`) is reused host-side for pairing attempts.
- **Revocation (either side, immediate):** desktop revokes ⇒ host sets `revoked_at`, bumps room `epoch`, drops the live bridged socket (same teardown pattern as `MobileAuthService.revokeDevice`/`disconnectDevice`, `mobile-auth.ts:659,677`); phone fails its next handshake signature check. Phone "Unpair & Revoke" ⇒ phone sends a signed revoke RPC, deletes its identity keys, and the host retires the device row + bumps epoch. Old session keys die with the epoch. Stolen-phone story = revoke from desktop (§3.4).

### 2.5 Low-bandwidth / 2G-resilient wire protocol

**Frame envelope (v1, minimal JSON header over the encrypted channel; relay sees only the outer opaque blob):**

```json
{ "v": 1, "seq": 1042, "streamId": "chat-7f3", "kind": "rpc-req|rpc-res|event|chunk|ping|pong|bye",
  "ts": 0, "ct": "<base64url AES-GCM ciphertext incl. tag>" }
```

The header fields above live *inside* the AEAD AAD; the relay-visible outer frame is just `{ room, frameSeq, bytes }`. A compact-binary header is a Phase 4 optimization only if measurement demands it (multi-device research §2 estimates WS+JSON already ~100–140 B/event vs `~450–700 B` for HTTP polling — `notes/research/multi-device-networking-and-fleet-research.md` §2).

**Multiplexing:** all traffic rides the single tunnel as RPC: correlation-id request/response pairs (mapped to the verified REST surface in §3 via the host bridge, §4), a server-push **event stream** (thread events, permission requests, status changes), and chunked binary streams (`streamId` + offset/total + per-stream SHA-256) for attachments/audio.

**Streaming coalescing:** host coalesces token deltas for `~150–250 ms` before sealing a frame; **flush immediately** on tool-call start/end, permission request, turn completion, and errors. This is both the 2G budget mechanism and the Cloudflare free-tier budget mechanism (§2.2).

**Resume (`sinceSeq`) — two sequence spaces, kept distinct:**

- *Transport* `frameSeq` (§2.3): anti-replay inside one session; resets per reconnect.
- *Application* seq: the host's persisted `thread_events.seq` (`ThreadEventRecordSchema`, `packages/domain/src/schemas.ts:145`). On reconnect the phone sends `sync { sinceSeq }` per subscribed thread; the host replays `repos.threadEvents.listAfterSeq(threadId, afterSeq)` — exactly the mechanism the shipped `/ws` already uses (`app.ts:5107–5113`, `GET /api/threads/:id/events?afterSeq=` at `app.ts:2544`). Host ring buffer is therefore the **database itself** (no bespoke host buffer needed); if the phone is ahead of the host's retained events the host replies `resync-required` and the phone refetches a tail (lazy mode already exists: `?lazy=1` + `listTailByResponses`, `app.ts:2529`).
- *Relay buffer tradeoff:* optionally the relay DO keeps a **bounded, short-TTL encrypted** ring buffer (opaque ⇒ still zero-knowledge) so a phone that blips for seconds resumes without a host round-trip. Cost: relay storage quota + one more place ciphertext lives. **Decision for v1: host-side `sinceSeq` replay only; relay buffer deferred** (revisit in Phase 4 if cellular-drop testing shows gaps — Open Decision #5 note).

**Keepalive, backpressure, offline queue:**

- App-level `ping`/`pong` on the tunnel + WS ping frames; reconnect with exponential backoff **with jitter** (cap ~30 s), state surfaced honestly (`Connected (E2EE) · Reconnecting · Host offline`).
- **Offline action queue (idempotent only):** note drafts and note edits queue locally with an "unsynced local draft" badge (§3.3). **Never auto-replay** destructive/non-idempotent commands — permission approve/deny, thread delete, subagent stop — after reconnect; they are discarded with a visible notice and require fresh user confirmation.
- Frame size caps at both relay and host bridge (reject > cap before decrypt attempt beyond a cheap header check); per-room rate limits on pairing/handshake attempts.

**Push notifications — honest gap:** Android kills background WebSockets (and OEM battery savers kill the app), so Phases 0–3 are **foreground-only**: alerts while the app is open (in-app banner/sound/haptics, §3.4). The shipped VAPID Web Push path (`push_subscriptions`, `notification-router.ts`, `docs/mobile-connect-blueprint.md` §5) is browser-oriented and does not wake a Capacitor WebView reliably. Phase 4 (§5) adds optional **FCM/UnifiedPush wake-up** where the push payload contains **zero plaintext** — only a wake ping ("open Noodlecup Mobile; new activity may be waiting") — then the phone reconnects over the E2EE tunnel and syncs. No push content ever transits FCM.

**Padding/metadata minimization (pragmatic v1):** optional bucketed padding of frames to a small set of size buckets (defeats trivial length fingerprinting at ~bytes cost); fixed coalescing window already smears timing. Full traffic-analysis resistance is out of scope and stated as such in the threat table.

### 2.6 Threat model: E2EE Relay vs Tailscale Serve

| Threat | E2EE Relay (this design) | Tailscale Serve (existing `apps/mobile`) |
|---|---|---|
| **Compromised/malicious relay** | Sees ciphertext + metadata (room, sizes, timing, IPs). Cannot read or forge: pinned-key signatures + AEAD + key confirmation. Worst case: drop/delay frames (availability), detectable via seq gaps. | N/A (no relay), but the Tailscale coordination/DERP infrastructure is trusted for reachability; content is TLS-to-host, so a network MITM between phone and DERP still cannot read plaintext. |
| **MITM on QR scan** | QR holder is authenticated: host pub pinned from fragment + `pairCode` mixed into key confirmation + SAS compare (§2.3). A photographed QR is a real risk ⇒ pairing codes are **single-use, short-TTL** (mirror existing 5-min `PAIRING_TTL_MS`, `mobile-auth.ts:29`) and regeneration is one tap. | Same QR-photograph risk for `#code=`; TLS to the Tailscale host authenticates the *host name*, not the pairing intent. |
| **Stolen phone** | Attacker with unlocked phone + app data: identity key is in Keystore-backed storage (not exportable as plain JS-readable `localStorage`). Still: revoke from desktop immediately (§2.4); device scopes are least-privilege (`chat/permissions/cancel` precedent, `packages/domain/src/mobile.ts:11`). Locked-phone theft ⇒ Keystore keys unavailable to a cold attacker. | Bearer's long-lived device token in `localStorage` (`mobileConnection.ts:11,132`) is simply copied with app data; revoke from desktop closes it too, but there is no hardware-backed key story today. |
| **Lost host / main machine dies** | Phone shows honest `Host offline`; relay room idles (hibernated, ~free). Nothing to re-pair when host returns — same room, same pinned keys. Threads/note *state* lives on the host DB (single-host truth, unchanged). | Identical host-down behavior; additionally the `*.ts.net` name/serve mapping must be healthy for reconnection. |
| **Metadata leakage** | Relay operator (or anyone observing relay traffic) learns: IPs, connection times, frame sizes/timing, room pairing graph. Mitigations: bucketed padding (§2.5), coalescing, room ids are random per host and never reused across hosts. Timing/size analysis can still infer "a turn is streaming" — accepted, documented residual risk. | Tailscale control plane sees device/node metadata; DERP relays see ciphertext + timing/size similarly; the tailnet membership graph leaks to the coordinator. |
| **Replay / injection by relay or MITM** | Strict per-direction monotonic seq + AEAD tag + signed transcript + epoch (§2.3). Replayed frames rejected; injected frames fail AEAD. | TLS + device token; replay bounded by TLS/record layer and token auth, but no application-layer anti-replay beyond the WS session. |
| **Availability** | Relay is a single point of forwarding failure ⇒ host↔phone pause (state intact, resumes via `sinceSeq`). Mitigation: self-hosted relay option (§2.2B); future `Direct LAN` / Tailscale transport badges imply multi-transport later (§3.4). | Depends on tailnet + Serve host; phone needs VPN app active (single-VPN-slot conflicts noted in research §5). |

---

## 3. 4 Focused Mobile-First Modules (Verified APIs & Reused Helpers)

**Shared shell contract (all modules):** bottom tab bar **Overview · Threads · Notes · Settings**; `env(safe-area-inset-*)` padding; `≥44px` thumb targets; inputs `font-size ≥16px` (prevents iOS auto-zoom — precedent in `docs/mobile-connect-blueprint.md` §8); strict 3-tone OKLCH zinc tokens (`950/900/850` + soft white) with status tokens (`--destructive`, `--warning`, `--success`, `--primary`) — **zero hardcoded hex, zero native `<select>`** (custom sheet/select primitive only), **zero `window.confirm`** (two-step `Dialog` confirms); monochrome `lucide-react` icons. Every screen implements **loading / empty / offline / reconnecting / unavailable** states explicitly; all RPCs go through the §2 tunnel (method/path/body mapped host-side by the bridge, §4) — the phone never speaks HTTP to the host in v1.

**Navigation:** tab bar switches modules; thread open pushes a full-screen detail over the tab bar with its own back affordance; sheets for create/edit/confirm. Deep state = selected thread id + `sinceSeq` cursor per thread.

### 3.1 Module 1 — Overview

**Provider & Profile Quota Limits**

- Data source (verified): `GET /api/profiles` → `ProfileRecord[]` (`ProfileSchema`, `schemas.ts:66`) carrying `quotaSnapshotJson`, `accountLabel`, `planLabel`, `harnessId`, `status`. Parsed by the shipped `parseQuota()` (`apps/console/src/api.ts:1595`) and aggregated by `computeAccumulatedLimits()` (`apps/console/src/lib/quotaSummary.ts:326`) with `quotaRemainingTone()` (`:95`), `formatResetCountdown()` (`:190`), `formatRemainingPct()` (`:206`).
- Rendering is **fully data-driven** from `QuotaAccountEntry`/`AccumulatedWindowSummary` (`quotaSummary.ts:15,36`): groups by the provider-reported `window`/`group` strings (`normalizeWindowKey`, `:129`) — **zero hardcoded provider names, plans, or window kinds**; `session`/`weekly` buckets that no provider reported render as `—` (honest `null`, per `quotaSummary.ts:6–9` header contract).
- Percent used/remaining, next-reset countdowns, aggregate pool % and refresh gain (`refreshLine`) mirror the desktop Limits module semantics.
- Manual refresh per profile via `POST /api/profiles/:id/discover` (`app.ts:2218`, returns fresh quota + models) behind an explicit Refresh button with loading state — never auto-polled on 2G. Estimates, where used, are prefixed `~`; unreported values stay `null`/`—`.
- Quota bars use the shipped tone classes (`quotaToneBarClass`/`quotaToneTextClass`, `quotaSummary.ts:103,116`) mapped onto the mobile token set — no new color logic.

**Currently Running Agents & Subagents**

- Data sources (verified): `GET /api/threads` filtered to `status === "running"` (`ThreadStatusSchema = idle|running|error`, `schemas.ts:9`); children via `GET /api/threads/:id/subagents` → `repos.threads.listSubagentsWithCounts(id)` returning `{ parent, subagents: SubagentThreadSummary[] }` (`app.ts:2495`, `packages/db/src/repositories.ts:489` — fields: `parentThreadId`, `status`, `model`, `harnessId`, `updatedAt`, `eventCount`, `depth`).
- Parent→child tree rendered from `parentThreadId` + `depth` (recursive CTE already in the repo, `repositories.ts:595`); spawn semantics/limits (`DEFAULT_SUBAGENT_MAX_DEPTH = 4`, `apps/server/src/runtime/subagent-service.ts:17`) are host-enforced, the phone only displays.
- Each row: title, harness/model (from data), status badge, elapsed time derived honestly from `updatedAt`/`createdAt` (labelled as elapsed-since-update, never fabricated metrics), and **current-tool summary derived from the latest persisted thread event** (`ThreadEventRecord.type`/`payloadJson`, `schemas.ts:145`) — e.g. latest tool-call name if present, else `—`. Honest gap: there is no HTTP "current tool" field today; Phase 2 may additively expose it on the summary (see §7) rather than the phone guessing.
- Tap row → owning thread (§3.2). Stop/cancel = `POST /api/threads/:id/cancel` (`app.ts:2577`) behind a two-step confirm dialog; never queued offline (§2.5).

### 3.2 Module 2 — Threads

- **List:** `GET /api/threads` (`app.ts:2246`, optional `?projectId=`), client-side search + filters (active/all/archived/project) over `ThreadRecord` (`archivedAt`, `pinnedAt`, `lastReadAt` unread semantics, `schemas.ts:86`); inbox grouping reuses `groupThreadsForMobileInbox()` (`apps/console/src/lib/mobile.ts:147`) via §4 extraction. Badges: running/error, unread (`lastReadAt === 0` or older than `updatedAt`), approval-needed (see below).
- **Create:** `POST /api/threads` with `CreateThreadSchema` (`schemas.ts:581`: `projectId` nullable, `profileId` required, `model?`, `effort?`, `permissionMode?`, `workspaceMode?`). Project options from `GET /api/projects` (`app.ts:1439`); profile/model options from `GET /api/profiles` + `POST /api/profiles/:id/discover` model list — **all selectors are the custom mobile sheet primitive** fed by live data, zero native `<select>`, zero hardcoded model lists.
- **Chat view:** events via the tunnel event stream + `GET /api/threads/:id/events?afterSeq=&limit=` (`app.ts:2517`) and lazy tail `?lazy=1` (`app.ts:2529`) for long threads. Markdown/code rendering, collapsible tool-call/thinking blocks. Send = `POST /api/threads/:id/messages` `{ text }` → `202` (`app.ts:2546`, `SendMessageSchema`, `schemas.ts:671`); steer-while-streaming = sending again while running (host queue semantics at `POST /api/threads/:id/queue`, `app.ts:4773` — Phase 3 verifies which path the session manager treats as steer vs queue and uses that one); interrupt = `POST /api/threads/:id/cancel`.
- **Inline permission cards (highest priority surface):** pushed as events the moment the host raises them; Approve/Deny call `POST /api/threads/:id/permissions/:reqId` `{ decision: "allow"|"deny" }` (`app.ts:2598`, `PermissionResponseSchema`, `schemas.ts:675`) or `.../permissions/all` (`app.ts:2583`). **Never auto-replayed from the offline queue** (§2.5); a stale card whose pending request expired resolves to an honest "no longer pending" state on tap.
- **Response action bar:** Copy (reuse clipboard helper pattern), **Rate** via `PUT /api/threads/:id/ratings` (`apps/server/src/runtime/rating-routes.ts:34`, 1–5 scale from `MIGRATION_019_SQL`), TTS (below), **Fork** via `POST /api/threads/:id/fork` `{ upToSeq, title? }` (`app.ts:2320`). Touch targets `≥44px` with text labels (no icon-only-critical actions).
- **Compact TTS bar:** reuses `splitSpeechChunks()` + chunk-ramp constants (`apps/console/src/lib/ttsPlayer.ts:340,41`), `resolveEffectiveTtsEngine()` (`:80`), `TtsAudioCache` (`apps/console/src/lib/ttsPrefetch.ts:73`). Engine calls: `GET /api/tts/status`, `POST /api/tts/synthesize` `{ text ≤4000, voice?, speed?, jobId? }` → `audio/wav` bytes (`apps/server/src/runtime/tts-routes.ts:17,21`), `DELETE /api/tts/synthesize?job_id=` (`:66`). Host-offline honesty: `503 kokoro_offline` renders "Kokoro is offline on the host" — no fake playback. **Bandwidth honesty:** WAV over a 2G relay is expensive; v1 requires an explicit user tap, caps prefetch depth (`KOKORO_PREFETCH_DEPTH`, `ttsPrefetch.ts:14`; mobile cache cap below the desktop `MAX_CACHE_BYTES` 12 MiB), honors the cellular-audio guard toggle (§3.4), and defers Opus/low-bitrate transcoding to Phase 4.
- **Connection indicator:** persistent slim bar — `Connected (E2EE)` / `Reconnecting…` / `Host offline` — driven by tunnel state, plus per-thread resume via `sinceSeq` (§2.5).

### 3.3 Module 3 — Notes

- **List/search/filter:** `GET /api/notes?archived=&tag=&q=&projectId=` (`app.ts:1959`); client filtering via shipped pure helpers `filterNotes()`, `sortNotes()`, `splitPinnedOthers()`, `collectLabelChips()` (`apps/console/src/lib/notes.ts:258,322,333,314`). Filters: pinned / labels (#hashtag-derived via `noteLabels()`, `:234`) / checklist / archived. Colors map through `NOTE_COLORS` + `noteTintVar()` → `var(--note-tint-*)` tokens (`notes.ts:149,157`) — token-driven, zero hex.
- **Composer & inline edit:** tall anchored composer for new notes; inline edit reusing `draftToPatch()` (`notes.ts:450`) and the **`isNoteEmpty()` guard (`:428`) so an empty save never fires the HTTP 400** the server would return (`app.ts:1971–1981`). Checklists via `toggleChecklistItem`/`addChecklistItem`/`parseChecklistBody`/`checklistItemsToBody` (`notes.ts:52,66,118,137`); tags via `parseTagsInput()` (`:23`). Creates = `POST /api/notes` (201), edits = `PATCH /api/notes/:id`, delete = `DELETE /api/notes/:id` (204) (`app.ts:1971,1983,1997`).
- **Actions:** pin, copy (`noteToMarkdown`, `notes.ts:515`), archive, two-step delete dialog.
- **Offline drafts:** drafts persist locally (encrypted app storage) with an **"unsynced local draft"** badge; on reconnect the queue flushes idempotent note saves only, and a server-newer conflict surfaces an explicit keep-mine/keep-server choice — **never silent overwrite** (§2.5).

### 3.4 Module 4 — Dedicated Mobile Settings

- **Connection & Host Management:** live tunnel state; relay endpoint (`wss://…`, editable only via re-pair — it is part of the pinned pairing, shown read-only with copy); host fingerprint/SAS display (`§2.3` step 6); paired device label; transport badge (`E2EE Relay` now; `Direct LAN`/`Tailscale` reserved enum values for future transports — no fake badges); **Test Connection** (signed ping round-trip, RTT shown or `null` if unmeasured); **Unpair & Revoke** (two-step dialog, §2.4). **Multi-node hook:** a reserved, honestly-disabled "Hosts" section ("0.2 multi-node — coming later") shaped by `docs/multi-node-fleet-blueprint.md` §5 (per-node `remote_nodes`, node switcher) so Phase 4 can slot MacBook Pro / Mac Studio / VPS peers in without redesign.
- **Appearance:** selector sheet populated from `THEME_DEFINITIONS` / `THEME_MODES` / `DEFAULT_THEME_MODE` (`apps/console/src/lib/themeRegistry.ts:245,248,251`) — **never a hardcoded theme list**; font scale + comfortable/compact density rows in the same sheet primitives.
- **Audio/TTS:** engine preference (`auto|kokoro|browser` — `TTS_ENGINES`, `ttsPlayer.ts:20`), default voice (from `GET /api/tts/status` voices), speed (`TTS_SPEEDS`, `:15`), cellular/low-bandwidth audio guard toggle (blocks synth fetch on metered links until explicit tap).
- **Alerts & Behavior:** foreground sounds/haptics toggles; approval-alert prominence (persistent banner until acted); per-thread notification level where relevant (`NotificationLevelSchema`, `schemas.ts:13`); Phase 4 push toggle rendered **disabled with "deferred" copy** (§2.5) — no dead toggles that pretend to work.
- **Diagnostics & Security:** protocol/suite version, room epoch, last transport `seq`, last app `sinceSeq`, reconnect count, last RTT (`null` if unmeasured), local cache size + **Clear Cache**, and a copyable **redacted** diagnostics report (zero tokens/keys/host secrets — reuse the `maskSensitiveText` discipline, `quotaSummary.ts:398`).

---

## 4. Repository Layout, Shared Code & Minimal Additive Changes

### 4.1 Diagrams

**Pairing handshake (one-time):**

```mermaid
sequenceDiagram
  participant D as Desktop Settings (host)
  participant R as Relay (dumb router)
  participant P as Phone (Noodlecup Mobile)
  D->>D: generate pairCode + room id, derive SAS
  D-->>P: QR: relay+room in query, hostPub+pairCode in #fragment
  P->>P: generate device identity keypair (Keystore-backed)
  P->>R: wss connect, join room (host role absent yet)
  D->>R: wss connect (outbound), join room as host
  P->>R: ephemeral pub + nonce + devicePub (cleartext pubkeys)
  R->>D: forward opaque handshake frame
  D->>R: ephemeral pub + nonce + signed transcript
  R->>P: forward
  P->>P: verify host sig (pinned hostPub), derive keys, confirm incl. pairCode
  D->>D: verify phone sig + confirmation, store devicePub in MIGRATION_021
  Note over P,D: pair once — keys pinned both sides, never re-scan
```

**Normal encrypted flow + reconnect resume:**

```mermaid
sequenceDiagram
  participant P as Phone
  participant R as Relay
  participant H as Host bridge
  participant S as apps/server handlers (unchanged)
  P->>R: handshake (signed transcript, fresh ephemeral)
  R->>H: forward
  H->>H: verify pinned device sig, derive directional keys
  H-->>P: AEAD frames via relay (events, coalesced 150–250ms)
  P->>R: AEAD rpc-req { correlationId, method, path, body }
  R->>H: forward ciphertext
  H->>S: app.inject() on allowlisted path (no logic duplication)
  S-->>H: response / streamed chunks
  H-->>P: AEAD rpc-res
  alt cellular drop mid-stream
    P->>R: reconnect + handshake, sync { sinceSeq }
    R->>H: forward
    H-->>P: replay listAfterSeq(sinceSeq), then live events
  end
```

### 4.2 Shared-code decision (evaluated against the live build setup)

Verified constraints: `packages/domain` and `packages/db` build with `tsc` (`rootDir: src` → `dist`, exports point at `dist/*.js`, `package.json` files); `apps/console` is a Vite app (`moduleResolution: Bundler`, `noEmit`) importing those `dist` builds. Cross-importing `apps/console/src/**` from a second app via relative paths would fight `rootDir` and drag console-only deps (e.g. `quotaSummary.ts` imports `parseQuota` from `apps/console/src/api.ts:1595`, which also owns fetch/`resolveApiUrl` plumbing — a coupling that must be untangled, not imported).

**Decision: extract, don't copy, don't cross-import.**

1. **`packages/relay-protocol`** (new, Phase 0) — pure, React-free, DOM-free-where-possible: framing, WebCrypto ECDH/HKDF/AES-GCM session, transcript/signing, coalescer, `sinceSeq` resume helpers, zod schemas. Consumed by server, relay, mobile, and tests identically (the `packages/bridges`/`packages/browser` precedent: small pure packages beside `domain`/`db`).
2. **`packages/mobile-core`** (new, Phase 3a — *before* mobile screens) — receives the **moved** pure helpers from `apps/console/src/lib/` (`quotaSummary`, `notes` pure fns, `mobile` inbox grouping, `qrScanner` pure fns, `themeRegistry`, `ttsPlayer` chunking/engine prefs, `ttsAudio`, `ttsPrefetch`, plus `parseQuota` moved out of `api.ts`), with **console re-export shims** left behind so every existing console import/test keeps working untouched. Single source of truth ⇒ zero duplication (AGENTS.md rule 4). DOM/localStorage-touching helpers (`mobileConnection` storage, `mobileApi` fetch) are **not** moved — the new app has its own transport (§2) and its own secure storage.
3. **React primitives:** the mobile app builds its own thin mobile primitives (sheet select, confirm dialog, segmented control) in `apps/noodlecup-mobile/src/components/ui/` styled by the same tokens, because `apps/console/src/components/ui/*` are app-bound React components, not a publishable package. To avoid divergence, Phase 3a first evaluates alias-importing the console primitives in a one-file spike; if Vite+tsc accept it cleanly it becomes the default, else the mobile primitives above are built and the duplication risk is recorded as a follow-up extraction ticket. (Console components are **reads** in this evaluation — `apps/console/**` edits remain owned by the parallel responsive-UI agent and are out of scope for the relay phases until Phase 3a's sequenced extraction ticket.)

### 4.3 Exact additive module list (nothing existing is rewritten)

| Addition | Contents | Rules honored |
|---|---|---|
| `packages/relay-protocol/` | Framing, crypto session, coalescer, resume, zod schemas, unit tests | Pure + tested; used by all three runtimes |
| `apps/relay/` | Cloudflare Worker + DO (primary) **and** Node `ws` adapter sharing one room state machine from `relay-protocol` tests; `wrangler` config lives here only | Relay code only here; zero SQL outside `packages/db/` (DO SQLite inside the relay is the relay's own store, not app DB) |
| `MIGRATION_021_SQL` in `packages/db/src/migrations.ts` + schema + repo (mirror `mobile-repositories.ts` pattern) | `relay_devices` (label, device sign/pub keys, epoch, `revoked_at`, last-seen), `relay_pairing_tokens` (code hash, expiry, consumed), host room config row if needed; register `"021"` in `MIGRATION_VERSIONS` (`client.ts`) and tables in `DB_STATUS_TABLE_ALLOWLIST` (`maintenance.ts`) | Append-only; next-unused number re-verified at code time |
| `apps/server/src/runtime/relay-bridge.ts` | Outbound relay client; E2EE termination; **allowlisted RPC dispatch via `app.inject()` to the existing Fastify handlers** (reuses 100% of business logic — zero duplicated handlers); internal thread-event subscription seam (on-persisted hook, precedent: `SubagentService` `onEventPersisted` opt, `subagent-service.ts:142`); host identity key in `SecretStore`; relay pairing/device HTTP routes mirroring `mobile-routes.ts` desktop-loopback guards (`requireDesktop`, `:104`) | No new business logic; no public HTTP surface beyond desktop-loopback pairing admin |
| Desktop Settings → Mobile Connect "E2EE Relay" card | In `MobileConnectSection` flow (sequenced after the parallel console agent; file owned by Phase 2 ticket): relay URL field (`*.workers.dev` default or VPS), Generate Pairing QR (new payload §2.3), paired relay devices list + revoke, SAS display | Reuses existing QR render + device-list patterns; zero hex/select/confirm violations |
| `apps/noodlecup-mobile/` | React + Vite + Capacitor shell (own `capacitor.config.ts` with `app.noodlecup.companion`, webDir = own dist), 4 modules (§3), QR scan (§4.2), secure-storage integration, `build:android` script mirroring `apps/mobile/package.json:9` | New workspace only; `apps/mobile` untouched |

**Invariants restated:** strict OKLCH tokens, custom primitives only, `SecretStore` on host, Keystore-backed storage on phone, zero SQL outside `packages/db/`, honest `null`/`~` metrics, data-driven selectors everywhere (§3).

---

## 5. Phased Implementation Roadmap (Phases 0–4) with Acceptance Criteria & File Ownership

Parallelism rule (AGENTS.md rule 7): parallel tracks must have **zero file overlap**; tracks marked ⇌ may run concurrently.

### Phase 0 — Shared E2EE relay protocol package
- **Files (sole owner):** `packages/relay-protocol/**` (+ root `pnpm-workspace.yaml` glob already covers `packages/*` — verified; no workspace edit needed beyond the new package dir).
- **Work:** framing + AEAD seq/anti-replay, P-256 ECDH + HKDF directional keys + transcript signing + key confirmation (+ `pairCode` mixing), coalescer (`~150–250 ms`, immediate-flush kinds), `sinceSeq` gap/resume helpers, zod envelope schemas, suite-versioning. WebCrypto device-matrix spike (Node 22 + desktop Chromium + target Android WebView via a throwaway Capacitor page) deciding P-256-default vs `@noble/curves` fallback (§2.3). Secure-storage plugin spike (license + Keystore behavior) feeding Open Decision #3.
- **Acceptance:** exhaustive unit tests green (round-trip, wrong-key, replay, tamper/AAD, coalescer batching math, gap detection — full list §6); spike results recorded in the package README; **zero** edits outside `packages/relay-protocol/`.

### Phase 1 — Relay service ⇌ (parallel with Phase 0's second half; zero overlap)
- **Files (sole owner):** `apps/relay/**`.
- **Work:** Cloudflare Worker + SQLite DO room router with WebSocket Hibernation; Node `ws` adapter (server already depends on `ws@^8.23.4`, `apps/server/package.json`) implementing the **same** room state machine (join host/client, forward opaque frames in order, bounded relay ring-buffer off by default, rate limits, max frame size); live re-verification of Cloudflare free-tier limits recorded in `apps/relay/README.md` before deploy (§2.2).
- **Acceptance:** zero-knowledge tests (§6) pass against **both** adapters from one conformance suite; relay logs/state provably contain no plaintext test keywords; pairing-attempt rate limiting demonstrated.

### Phase 2 — Host bridge & persistent pairing
- **Files (sole owner):** `packages/db/**` (`MIGRATION_021_SQL`, schema, repo, `client.ts`, `maintenance.ts`), `apps/server/src/runtime/relay-bridge.ts` (+ test), minimal wiring in `apps/server/src/app.ts` (construct bridge, pass event-subscription seam, register desktop-loopback relay admin routes), `apps/server/src/secrets/` only if a new ref helper is needed, desktop `MobileConnectSection` E2EE Relay card (sequenced to avoid the parallel console agent's files — confirm ownership at ticket start).
- **Work:** host identity key in `SecretStore`; outbound-only relay dial with reconnect/backoff; E2EE termination; allowlisted `app.inject()` RPC dispatch (threads/events/messages/cancel/permissions/subagents/profiles+discover/notes/tts-status+synthesize/ratings/projects — exactly the §3 surface, path-template allowlist, no arbitrary passthrough); streaming event fan-out with §2.5 coalescing; revoke = epoch bump + socket teardown (§2.4); pairing routes reuse `PairFailureGuard`/`SlidingWindowRateLimiter` patterns from `mobile-auth.ts`/`http-guards.ts`.
- **Acceptance:** fake-phone E2EE client pair→RPC→event→revoke integration test green (§6); revoked device rejected on next handshake with zero application frames exchanged; desktop can pair/revoke entirely in-app; `pnpm -r build && pnpm -r typecheck && pnpm test` green.

### Phase 3 — `apps/noodlecup-mobile` app MVP
- **Files (sole owner):** `apps/noodlecup-mobile/**`; Phase 3a extraction ticket first: `packages/mobile-core/**` + console re-export shims in `apps/console/src/lib/{quotaSummary,notes,mobile,qrScanner,themeRegistry,ttsPlayer,ttsAudio,ttsPrefetch}.ts` and `parseQuota` relocation from `apps/console/src/api.ts` (sequenced after the parallel console agent lands; console tests must pass unchanged via shims).
- **Work:** Capacitor shell (`app.noodlecup.companion`, `Noodlecup Mobile`, camera permission mirroring `apps/mobile` manifest precedent); secure-storage identity keys; tunnel client (handshake, coalescing receiver, `sinceSeq` sync, offline queue for notes only); the 4 modules of §3 with all five states each; QR scan via extracted `qrScanner` logic; Android debug APK build.
- **Acceptance:** §6 manual device checklist passes (cellular pair-once, kill/reopen no re-scan, desktop revoke lockout); static audits clean (zero hex/native-`<select>`/`window.confirm`/SQL-outside-db/secrets); Overview quota matches desktop Limits values for the same host (same data, same helpers).

### Phase 4 — Hardening & optional enhancements
- Low-bitrate Opus TTS transcoding host-side (replaces WAV chunking when negotiated); FCM/UnifiedPush **wake-ping only** (§2.5) with foreground fallback retained; multi-node host switcher per `docs/multi-node-fleet-blueprint.md` (per-node rooms/pinned keys, transport badges gain `Direct LAN`/`Tailscale` values when those transports land); relay encrypted ring buffer if drop-testing demands it (§2.5); iOS build (bundle id `app.noodlecup.companion`, `capacitor://localhost` origin precedent in `http-guards.ts:16`); X25519 `@noble/curves` suite if Phase 0 matrix indicated it.
- **Acceptance:** each item ships behind its own flag/toggle with honest disabled-state copy when unavailable; no Phase 4 item may weaken §2.6 guarantees (push payloads carry zero plaintext — tested).

**Sequencing summary:** Phase 0 → Phase 1 (⇌ late Phase 0) → Phase 2 → Phase 3 (3a extraction gates screens) → Phase 4 (itemized). Phases 0/1 are safe to run in parallel under separate owners; Phase 2 depends on both APIs freezing; Phase 3 depends on Phase 2's RPC allowlist.

---

## 6. Verification & Testing Strategy

- **Unit (`packages/relay-protocol`, exhaustive):** crypto round-trip (both suites if built); wrong-key/wrong-signature rejection; replay rejection (seq reuse, epoch regression); tamper rejection (ciphertext flip, AAD/header mutation); directional-key isolation (host key cannot decrypt client frames); coalescer batching math (window flush, immediate-flush kinds, max-frame split); `sinceSeq` gap/resume math (in-order, gap→resync-required, ahead-of-host); revocation epoch bump invalidating prior keys; pairing-code confirmation forgery without `pairCode` fails.
- **Integration (Node relay + fake host + fake phone):** full pair→handshake→RPC→event→revoke cycle against **both** relay adapters from the shared conformance suite; assert relay logs/state contain **only** ciphertext — automated scan for plaintext canary strings (thread text, tokens, note content) in relay memory dumps and logs; presence of any canary fails the suite.
- **Low-bandwidth simulation:** deterministic harness injecting `~300–1000+ ms` RTT, packet drop/reorder at the transport shim, and mid-stream disconnect/reconnect — asserting no lost tokens after `sinceSeq` resume, no coalescer starvation, honest `Reconnecting` UI states, and zero auto-replay of permission/delete/stop actions from the offline queue.
- **Build/typecheck/APK gates (every phase):** `pnpm -r build` → exit 0, `pnpm -r typecheck` → exit 0, `pnpm test` → exit 0 (commands per `AGENTS.md` / root `package.json`); static audits on touched files — zero hex colors, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`, zero secrets/keys in code/logs/docs; `pnpm --filter @noodlecup/noodlecup-mobile run build:android` produces an APK whose `aapt2` dump shows `appId app.noodlecup.companion` (distinct from `app.noodlecup.mobile`).
- **Manual physical-device checklist (Phase 3 exit):** (1) pair once over cellular with Wi-Fi off and host on a different network; (2) complete one full thread turn incl. a permission approve/dictate cycle; (3) kill the app, reopen — zero re-scan, session resumes; (4) revoke from desktop Settings — next phone reconnect is rejected immediately and the app lands on an honest re-pair screen; (5) host machine sleeps/kills server — phone shows `Host offline`, recovers cleanly on return; (6) airplane-mode mid-stream for 30 s — resume loses no tokens.

---

## 7. Open Decisions for User Approval

No Phase 0 code starts until these are answered (defaults are the blueprint's recommendations):

1. **Identity lock-in:** approve `appId = app.noodlecup.companion`, display name **Noodlecup Mobile**, workspace `apps/noodlecup-mobile` (`@noodlecup/noodlecup-mobile`)? (Immutable after release signing — §1.1.)
2. **First relay deployment:** Cloudflare Workers Free + SQLite DOs (`*.workers.dev`, with the live-limit re-check as a Phase 1 gate) first, self-hosted Node relay for the `0.2` VPS later — or self-host first if a VPS is already available?
3. **Crypto suite + storage plugin:** approve WebCrypto **P-256 ECDH + HKDF-SHA256 + AES-256-GCM** primary (X25519 via `@noble/curves` only as fallback suite), and the Phase 0 secure-storage plugin choice after its license/Keystore spike? No dependency is added before this approval.
4. **Shared-code extraction timing:** approve creating `packages/mobile-core` (Phase 3a, with console re-export shims) before mobile screens — required to satisfy zero-duplication without cross-app imports (§4.2)? Sequencing caveat: the `apps/console/**` shims must wait until the parallel responsive-UI agent's work lands.
5. **TTS over relay priority:** ship v1 explicit-tap WAV (with mobile cache caps + cellular guard) and defer Opus transcoding to Phase 4 — or is low-bitrate audio a Phase 2/3 blocker?
6. **Push priority:** accept foreground-only alerts for Phases 0–3 with FCM/UnifiedPush wake-ping deferred to Phase 4 (§2.5), or is background wake-up required for MVP (with its store-review/permission cost)?
7. **Migration number:** confirm `MIGRATION_021_SQL` as the next migration at implementation time (re-verify `packages/db/src/migrations.ts` then — `018`–`020` already exist; see header correction).

---

## Appendix — Verified Source Inspection Log (base `ef83946`)

Read in full or targeted sections before writing; every path/symbol above traces to this list:

- `AGENTS.md` (rules 2,3,4,5,6,7 applied throughout)
- `docs/mobile-connect-blueprint.md`, `docs/in-app-mobile-connect-tailscale-blueprint.md`, `docs/mobile-qr-scanner-blueprint.md`, `docs/multi-node-fleet-blueprint.md`, `notes/research/multi-device-networking-and-fleet-research.md`
- `apps/mobile/capacitor.config.ts`, `apps/mobile/package.json`
- `apps/server/src/runtime/mobile-auth.ts`, `mobile-routes.ts`, `subagent-service.ts`, `tts-routes.ts`, `rating-routes.ts`; `apps/server/src/security/http-guards.ts`; `apps/server/src/secrets/store.ts` (head); `apps/server/src/app.ts` (notes `1959–2000`, profiles/threads/subagents/events/messages/permissions `2152–2612`, TTS wiring, `/ws` replay `5107–5113`)
- `apps/console/src/lib/quotaSummary.ts`, `notes.ts`, `mobile.ts`, `mobileApi.ts`, `mobileConnection.ts`, `qrScanner.ts`, `themeRegistry.ts`, `ttsPlayer.ts`, `ttsAudio.ts`, `ttsPrefetch.ts`; `apps/console/src/api.ts` (`parseQuota:1595`, TTS client `461–491`); `apps/console/package.json`
- `packages/domain/src/schemas.ts` (Thread/Profile/Quota/Note/Message/Permission schemas), `packages/domain/src/mobile.ts` (`PairedDeviceSchema`, scopes)
- `packages/db/src/migrations.ts` (`MIGRATION_018/019/020_SQL`), `packages/db/src/client.ts` (`MIGRATION_VERSIONS`), `packages/db/src/mobile-repositories.ts`, `packages/db/src/repositories.ts` (`SubagentThreadSummary`, `listSubagentsWithCounts`)

**Gaps/ambiguities found in the live repo (recorded, not papered over):**

1. **Migration numbering:** brief said `MIGRATION_018_SQL`; live next-unused is `021` (see header). Blueprint uses `021` with a re-verify gate.
2. **No relay/crypto/secure-storage code exists:** grep finds no relay implementation (only unrelated test strings), no `@noble/curves`/`libsodium-wrappers`, and no Capacitor secure-storage dependency in any `package.json`. All three are Phase 0 additions.
3. **`parseQuota` coupling:** quota parsing lives inside fetch-owning `apps/console/src/api.ts`, blocking clean reuse until the Phase 3a extraction (§4.2).
4. **No HTTP "current tool" field** on subagent summaries (`SubagentThreadSummary` has status/model/eventCount only) — Overview derives it from the latest thread event or stays `—` (§3.1).
5. **Cloudflare free-tier limits** (requests/day, CPU, DO storage, WS message accounting) are stated as verify-before-deploy items, not asserted facts (§2.2).
6. **WebCrypto X25519 support is device-dependent** (§2.3) — hence P-256 primary + Phase 0 device-matrix spike.
7. **Steer semantics** (send-while-running vs explicit queue endpoint) must be confirmed against `session-manager` behavior in Phase 3 before wiring the composer (§3.2).
8. Existing `apps/mobile` stores its device token in `localStorage` (`mobileConnection.ts:132`); its Keystore follow-up was explicitly deferred (`docs/mobile-connect-blueprint.md` §9) — Noodlecup Mobile does not inherit that deferral (§2.4).
