# Mobile Connect Research — E2EE Relay vs. Cloudflare Tunnel vs. Tailscale vs. Alternatives

> **Date:** 2027-01-02  
> **Repo state at snapshot:** `main` @ `4a9cabe` (Noodlecup Mobile Connect **held** here for reflection & product alignment)  
> **Related docs:** `notes/research/multi-device-networking-and-fleet-research.md`, `docs/noodlecup-mobile-v2-e2ee-blueprint.md`, `docs/mobile-android-keystore-blueprint.md`, `docs/noodlecup-mobile-full-thread-module-blueprint.md`

---

## 1. Context — Why This Review Happened

Noodlecup currently ships **two** separate Android mobile apps:

| App | Workspace | Capacitor `appId` | UI Source | Transport |
|---|---|---|---|---|
| **Noodlecup** (main mobile app) | `apps/mobile` | `app.noodlecup.mobile` | **Pre-built `../console/dist` bundled inside APK** (`apps/mobile/capacitor.config.ts:6`) | Direct HTTP(S)/WS (LAN / Tailscale Serve) |
| **Noodlecup Lite** (`noodlecup-lite`, E2EE relay) | `apps/noodlecup-mobile` | `app.noodlecup.companion` | Dedicated 4-tab UI (`apps/noodlecup-mobile/dist`, `~3.9 MB`) | Zero-knowledge E2EE WebSocket relay (`apps/relay`) |

During live testing (`946c812..4a9cabe`), the companion app's scope grew from a lightweight supervision pager into full Thread-module parity (projects, model discovery, compact/handoff, composer extras, right-panel Info / Subagents / Browser / Terminal / Files), exposing real architectural friction between the **256 KiB / 30 msg/s Cloudflare Durable Object relay** and heavy desktop-style workflows.

---

## 2. Verified Live Limits — Current E2EE Relay (`apps/relay`)

Verified directly in `apps/relay/src/protocol.ts`, `apps/relay/README.md`, and live Cloudflare Free docs (2027-01-01):

| Limit | Value | Practical Impact |
|---|---|---|
| `MAX_FRAME_BYTES` | `262,144` bytes (`256 KiB` total JSON frame) | ~`180 KiB` max raw plaintext after `padToBucket` + AES-256-GCM + `base64url` (`~1.34×` overhead) + JSON envelope |
| `MAX_MESSAGES_PER_SECOND` | `30` / `1,000 ms` sliding window per socket | Bursts (e.g., unbatched `sync` replay, unbundled Vite HMR, byte-by-byte terminal) trip `rate_limited` |
| `MAX_CLIENTS_PER_ROOM` | `8` | Room cap (1 host ↔ up to 8 paired phones) |
| `MAX_JOIN_ATTEMPTS_PER_WINDOW` | `10` / `10,000 ms` | Join abuse protection |
| Single `sendChain` / `sendSeq` | Serialized per E2EE session | Head-of-line blocking unless priority interleaving is added |
| Cloudflare Workers Free | `100k` req/day (Workers + DOs), `10 ms` CPU, SQLite DOs, `5 GB` storage | Hibernated WS keepalives are zero-wake via `WebSocketRequestResponsePair`; heavy traffic hits daily quota |
| Live real-world thread sizes | `17 / 48` threads > `120 KiB` raw in first 200 events (max `721 KiB`) | Required switching mobile to `?lazy=1` tail paging + `sync` batching + `413` guard (`0fa747a`) |

---

## 3. How T3 Connect Works (Verified Public Architecture)

From `pingdotgg/t3code` public repo & docs:

- **Control plane vs. data plane split:** `t3.codes` (Cloudflare Workers + Clerk auth) handles **login, machine discovery, and tunnel provisioning** — it stays **out of the heavy data path**.
- **Data transport:** Each host runs an outbound **Cloudflare Tunnel (`cloudflared`)** (no Tailscale required, no open ports, works alongside a user's personal VPN). The phone connects directly to the tunnel's HTTPS/WSS hostname with **no 256 KiB WS frame cap** and **no DO 30 msg/s limiter**.
- **Mobile app stack:** `apps/mobile` in `pingdotgg/t3code` is built with **Expo (React Native)** — not a Capacitor WebView wrapper — yielding native gestures, back navigation, keyboard handling, and push notifications.

---

## 4. Cloudflare Tunnel Pricing & Limits (Verified Live)

From Cloudflare official documentation (verified 2027-01-02):

| Tier | Cost | Notes |
|---|---|---|
| **Included Free** | **`$0 / month`** | Up to **1,000 `cloudflared` tunnels** per account (inactive tunnels count toward the 1,000; up to 25 replicas per tunnel). Applies across Free & standard paid plans. |
| **Permanent hostname** | **`~$8–$12 / year`** | Requires a domain attached to Cloudflare (at-cost on Cloudflare Registrar). |
| **Quick Tunnel (`trycloudflare.com`)** | **`$0`** | No domain or account needed, **but URL rotates on every restart** (breaks pair-once permanence). |
| **Beyond 1,000 tunnels ("Tunnels for Platforms")** | **`$4.50 / additional tunnel / month`** | Self-serve PAYG expansion (custom Enterprise pricing above that). |
| **Auth** | **`$0`** | Can protect `:4317` with Noodlecup's own QR device pairing token (no paid Cloudflare Access needed). |

---

## 5. Full Comparison — Options Without Tailscale

**Key constraint discovered:** On stock Android and iOS, only **one system VPN slot** may be active at a time. **Tailscale blocks a user's personal or corporate VPN.** Both the E2EE WebSocket relay and Cloudflare Tunnel run over normal outbound HTTPS/WSS and **coexist with personal VPNs**.

| Option | Personal VPN OK? | User Needs Domain/App? | E2EE (Zero-Knowledge)? | Throughput / Limits | Real Catch |
|---|---|---|---|---|---|
| **E2EE WS Relay on CF Free DO** (`apps/relay`, current) | Yes | No (`$0`, single `*.workers.dev`) | **Yes** (AES-256-GCM + Keystore + SAS) | `256 KiB` / `30 msg/s` / `100k req/day` | Heavy bursts & big files hit walls; `100k` quota shared across all rooms |
| **E2EE WS Relay on Node VPS** (`apps/relay` Node adapter) | Yes | No (for users); `~$4–$5/mo` VPS | **Yes** | **High** — caps in `protocol.ts` are configurable (e.g., `4–16 MiB`, hundreds msg/s) | Operator runs 1 small VPS; still needs chunking/priority for huge files & browser proxy |
| **Named Cloudflare Tunnel** (`cloudflared`) | Yes | Yes — 1 domain (`~$10/yr`) for up to 1,000 free tunnels | No (TLS terminates at CF edge) | Native HTTP/2 & QUIC, no 256 KiB / 30 msg/s cap | Must bundle/manage `cloudflared`; `$4.50/mo/tunnel` past 1,000 hosted tunnels |
| **Quick Cloudflare Tunnel** | Yes | No (`$0`) | No | Native HTTP/2 | Rotating `*.trycloudflare.com` URL breaks permanent pairing |
| **Direct LAN (`192.168.x.x:4317`)** | Yes | No | Local network only | Full native speed | Same Wi-Fi only |
| **Port Forward + Free DDNS** | Yes | Free subdomain | Optional TLS | Full native speed | Fails behind CGNAT; painful router/TLS setup |
| **Self-hosted `frp` / `rathole` on VPS** | Yes | 1 wildcard domain + VPS | No (unless wrapped) | Full native HTTP/WS | Operator runs VPS + wildcard TLS |
| **WebRTC DataChannel (P2P + TURN)** | Usually | No | **Yes** (DTLS E2EE) | Direct P2P, no relay caps | ~15–30% strict NATs still need TURN fallback; higher code complexity |

---

## 6. Connectivity Speed Analysis

- **Small, frequent interactions (approvals, steering replies, status, terminal keystrokes):**
  - Network path is identical (`Phone → CF edge → Laptop`). Local WebCrypto AES-256-GCM adds only **~1–2 ms**.
  - **Pre-built APK UI wins on cold open & weak cellular** — **0 KB** of HTML/JS/CSS downloaded to open the app (`sinceSeq` fetches only deltas).
  - **Important realization:** Because `apps/mobile` (`app.noodlecup.mobile`) **already bundles `../console/dist`**, it **also** downloads 0 KB of UI on launch — so the companion relay has **no raw speed advantage** over a direct tunnel with `apps/mobile`!
- **Large transfers & bursty dev traffic (on current `256 KiB / 30 msg/s` DO relay):**
  - `50 KiB` code file / lazy thread page → 1 frame, instant (~1 RTT).
  - `2 MB` image/bundle → ~17 chunked frames (~`2.7 MB` on wire with `+34%` base64url overhead) → ~`0.7–1.5 s`.
  - Unbundled Vite dev server (`400` tiny ES modules) → capped at `30 msg/s` → **~13+ s cold load** unless batched or served built (`vite preview`).

---

## 7. What **Cannot** (or Shouldn't) Run Through the Current `256 KiB / 30 msg/s` DO Relay

### Hard impossible (protocol / OS walls)
1. Reaching a **sleeping, powered-off, or offline** laptop.
2. Opening laptop `http://localhost:port` in **external phone apps** (Chrome/Safari/DB clients) — only an *in-app* WebView intercepting requests can tunnel it E2EE.
3. **Public shareable URLs** for teammates/clients without paired E2EE keys.
4. **Raw TCP/UDP or real-time media** (60 fps remote desktop/screencast, WebRTC video, raw SSH).
5. **Reliable background alerts** with zero push service (Android Doze kills idle WS; requires FCM/UnifiedPush wake-pings).

### Practically unworkable on CF Free DO limits
6. Large binary transfers (`> ~20–50 MB`).
7. Unbundled Vite/Next.js dev mode cold loads & live HMR WebSockets.
8. Live desktop browser screencasting.
9. Heavy multi-tenant SaaS usage on CF Free (`100k req/day` shared across all rooms).
10. Unbuffered high-volume log streams (`tail -f` dumping MB/s).

*(Note: **Feasible** over the E2EE relay when built cleanly: exact UI rendered inside APK, approvals/steering, compact/handoff, model switching, subagents, coalesced `xterm.js` terminal, text file browsing, chunked small/medium attachments, in-app Browser for public URLs directly + allowlisted built `localhost` previews.)*

---

## 8. Product Realization & Agreed Direction (Hold Point)

### Clear finding
- **What `noodlecup-lite` (`apps/noodlecup-mobile`) actually wants to solve:** *"Quick work on poor connections — keep things running: approve/deny, restart failed threads on another model/provider, context refresh (compact/handoff), quick quota checks, and save ideas in Notes."*
- **Trade-off reality:** Since `apps/mobile` (`app.noodlecup.mobile`) **already bundles pre-built `apps/console/dist`** and has identical per-message latency over a tunnel, rebuilding desktop IDE surfaces (Browser, Terminal, Files) inside `noodlecup-mobile` over a `256 KiB / 30 msg/s` relay **costs more than it gains**.

### Recommended 3-Tier Launch Architecture (Zero Vendor Server Lock-In)
1. **Default zero-setup companion (`$0`, no domain, personal-VPN friendly):** Existing `apps/noodlecup-mobile` + `apps/relay` (either CF Workers Free for early usage or one `$4–$5/mo` Node `ws` VPS with raised limits). Keep focused strictly on the 6 quick-triage actions + push wake alerts.
2. **Power-user / BYO full control (`$0` to Noodlecup):** `app.noodlecup.mobile` (`apps/console/dist`) over **LAN**, **Tailscale** (optional — blocks personal VPN), or **BYO Cloudflare Tunnel** (for users with a domain/CF account).
3. **Optional paid convenience later:** Managed **Noodlecup Connect** (named Cloudflare Tunnels under one Noodlecup domain) priced to cover `$4.50/mo/tunnel` past the first 1,000 free tunnels — or self-hosted `apps/relay` / WebRTC P2P evolution.

### Open Decisions (When Resuming Mobile Connect)
1. Decide whether to buy one `~$10/yr` domain for permanent named Cloudflare Tunnels (`app.noodlecup.mobile`).
2. Decide whether to keep or trim the extra Browser / Terminal / Files tabs inside `apps/noodlecup-mobile` so it stays lean for quick triage.
3. Decide whether to move `apps/relay` from Cloudflare Free DO to a Node `ws` VPS (raising `MAX_FRAME_BYTES` / `MAX_MESSAGES_PER_SECOND`).
4. Wire Phase 4 push wake-pings (FCM/UnifiedPush) for reliable background approval alerts.
