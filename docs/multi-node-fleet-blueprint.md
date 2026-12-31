# Blueprint: Independent Multi-Node Fleet, Brokered Peer Service Links & Mobile Connect

> **Status:** **Draft — Deferred (DO NOT implement yet)**  
> **Research context:** [multi-device-networking-and-fleet-research.md](../notes/research/multi-device-networking-and-fleet-research.md)  
> **Held branches untouched:** Do NOT merge, push, or modify `mobile` (`c2cf985`) or `e4d1c47` (`thr_gtm3474ty8`).  
> **Migration note (updated 2026-12-31 @ `7f1c4b5`):** `main` currently ends at **`MIGRATION_020_SQL`** (20 total) — `MIGRATION_019_SQL` (`model_ratings`, thread task-completion ratings) and `MIGRATION_020_SQL` (`brainstorm_boards`/`brainstorm_decisions`/`brainstorm_tasks`, Brainstorm Wave 1) landed in the `820ddd0..7f1c4b5` window; `MIGRATION_018_SQL` (Mobile Connect v2) merged earlier at `fc026a8`. **Before writing code**, inspect `packages/db/src/migrations.ts` and append the next unused sequential migration number (currently **`MIGRATION_021_SQL`**).

---

## 1. Goal & Target Fleet

Enable a **zero-config, fault-isolated multi-device fleet** managed end-to-end from the **MacBook Pro Noodlecup app** — zero manual YAML, zero port forwarding, zero mandatory single hub:

- **Workstations:** `MacBook Pro` (primary setup/control UI + optional peer), `Mac Studio × 2` (local LLM inference, builds, full projects + file manager, future Xcode/iOS Simulator)
- **GPU Cluster:** `DGX Spark × 4` (local LLM inference, embeddings, training/batch jobs)
- **Remote Server:** `512 GB RAM VPS` (image generation / heavy models, always-on compute, optional secondary anchor)
- **Mobile:** `iPhone / Android` (full **Threads** control + authenticated dev **web previews** across any paired node)

### Core Invariants (Non-Negotiable)
1. **No mandatory hub:** Every compute machine runs the same autonomous `apps/server` (bound to `127.0.0.1` with its own SQLite DB, projects, files, PTYs, and device tokens). Losing any single machine never takes down other connections.
2. **Brokered introduction, direct runtime:** MacBook Pro orchestrates pairing and cross-node linking in the UI, issues scoped tokens directly to both peers, and **steps out of the data path** — `Mac Studio ↔ VPS` stays live when the MacBook Pro lid closes.
3. **Separate `control` vs `service` scopes:** Human clients get `control` scopes (`threads`, `files`, `projects`, `shell`, `previews`). Machine-to-machine links get **strictly `service` scopes** (`llm.inference`, `image.generate`, `embeddings`, `gpu.batch`, `mcp:<name>`) — never blanket root shell or file access.
4. **Loopback-by-default security:** Hosts listen on `127.0.0.1` and expose outward only via LAN-authenticated pairing, `tailscale serve` / Headscale, or explicit HTTPS tunnel (`cloudflared` / `frp`).
5. **Re-sync, never fragile sockets:** Detached PTYs/agents keep running across disconnects; WebSockets resume via `?sinceSeq=<n>`.
6. **Zero duplication & honest metrics:** Reuse existing connection services, `SecretStore`, UI tokens/primitives (zero hex, zero native `<select>`, zero `window.confirm`). Unknown latency/tool/health values stay `null` / `—`.

### Explicit Non-Goals (Out of Scope for Phases 1–3)
- Custom VPN / kernel TUN drivers (reuse Tailscale / Headscale / WireGuard / HTTPS tunnels).
- Custom FUSE / macFUSE / WinFsp WAN filesystem mounts (use host-anchored RPC + file endpoints).
- Custom video codec or custom TURN server (Phase 4 uses WebRTC + `coturn` / `scrcpy`).
- Full background system-file/app hosting on stock iOS/Android (mobile is a scoped client/viewer).
- Replacing `ssh-manager.ts` key policy (never read, store, or return private SSH keys).

---

## 2. Existing Building Blocks to Reuse (Do NOT Duplicate)

Verified in the current repository:
- **`apps/server/src/runtime/connections/ssh-manager.ts`** — `spawn("ssh", ...)` (`BatchMode=yes`, `parseSshConfig`, `testSshHost`, `execSshHost`). Reuse for VPS discovery, health checks, and one-click headless server bootstrap.
- **`apps/server/src/runtime/connections/tailscale-service.ts`** — `getTailscaleStatus`, opt-in `tailscale serve`. Reuse for mesh endpoint detection and 1-click HTTPS publishing.
- **`apps/server/src/runtime/connections/headscale-service.ts`** — existing Headscale management + `HEADSCALE_API_KEY_SECRET_REF`. Reuse for self-hosted mesh mode. *(Cleanup note: consider extracting shared `spawnCapture` across `ssh-manager.ts`, `tailscale-service.ts`, and `headscale-service.ts` when touching these files.)*
- **`packages/db/src/schema.ts`** — existing tables: `ssh_hosts`, `mesh_settings`, `mesh_nodes`. Extend/link rather than creating competing host/node tables.
- **`apps/server/src/secrets/store.ts`** — `SecretStore` (OS keychain → AES-256-GCM fallback). All outbound peer/service tokens live **only** here.
- **`apps/server/src/runtime/mcp-gateway.ts` & `internal-mcp-bridge.ts`** — reuse for exposing remote `service` capabilities (e.g., `image.generate`) to agents as standard MCP tools.
- **`apps/server/src/runtime/session-manager.ts`** — existing provider/model layer accepts OpenAI-compatible endpoints (remote `llm.inference` plugs in cleanly via base URL + `SecretStore` ref).
- **Console UI primitives:** `apps/console/src/components/ui/{select,dialog,switch,badge}.tsx`, `CopyButton`, `SettingsGroup`, `mesh` card patterns (`MeshCard.tsx`).

---

## 3. Architecture Overview

```mermaid
flowchart TB
  subgraph Clients["Human Clients (Node Switcher)"]
    MBP["MacBook Pro (Desktop UI + Setup Broker)"]
    Phone["iPhone / Android (Threads + Previews)"]
  end
  subgraph Nodes["Autonomous Peer Nodes (each runs apps/server on 127.0.0.1)"]
    VPS["512 GB VPS (image.generate + heavy compute)"]
    MS1["Mac Studio #1 (llm.inference + builds)"]
    MS2["Mac Studio #2 (llm.inference + builds)"]
    DGX["4x DGX Spark (llm.inference + embeddings + batch)"]
  end

  MBP & Phone <-->|"control token (independent per node)"| VPS
  MBP & Phone <-->|"control token (independent per node)"| MS1
  MBP & Phone <-->|"control token (independent per node)"| MS2
  MBP & Phone <-->|"control token (independent per node)"| DGX

  MS1 <-->|"service token (llm.inference <-> image.generate)"| VPS
  MS1 <-->|"LAN service link"| DGX
  MS2 <-->|"service token (image.generate)"| VPS
```

### Ordered Transport Fallback Per Node
Each saved peer connection holds an **ordered endpoint array** (auto-selected on connect/reconnect):
1. `lan` — direct local network (mDNS-discovered or saved LAN IP; TLS or app-layer E2E)
2. `tailscale` — `tailscale serve` HTTPS URL (via Tailscale or Headscale)
3. `tunnel` — explicit HTTPS tunnel URL (`cloudflared` / `frp` / user reverse proxy)
4. `ssh-tunnel` — loopback `-L` fallback for headless VPS control/bootstrap only (never bulk media)

### Two-Lane Data Flow
- **Lane 1 (Control WebSocket):** JSON or optional binary-delta envelope (Threads events, approvals, terminal control, presence, WebRTC signaling) with `?sinceSeq=<n>` resume and heartbeats.
- **Lane 2 (HTTP / Streaming Binary):** File uploads/downloads (range requests), generated images/audio/video (artifact URLs — **never** large base64 blobs in the control WS), and dev web previews.

### Low-Bandwidth / 2G Mode (Opt-In / Auto-Negotiated)
When a mobile client negotiates `mode=compact` (flaky cellular):
- Integer-interned IDs + compact binary framing (Protobuf or int-keyed CBOR)
- Persistent streaming `zstd` (shared dictionary version-negotiated at handshake) or sliding-window deflate
- Coalesced state deltas (`250–1000 ms` cadence) + lazy fetch for heavy tool outputs/images

---

## 4. Data Model (Additive, Append-Only Migration)

> **Never modify prior migrations.** Pick the next unused migration version after checking `packages/db/src/migrations.ts` (currently `MIGRATION_021_SQL` — `main` ends at `MIGRATION_020_SQL`). Zero plaintext tokens in SQLite — store **SHA-256 hashes** for *inbound* issued tokens and **`SecretStore` refs** for *outbound* consumed tokens.

### New Tables

1. **`paired_devices`** (inbound trust grants held by *each* node for clients and peers that call *into* it)
   - `id TEXT PRIMARY KEY`
   - `label TEXT NOT NULL` (e.g. `"Hameed's iPhone"`, `"vps-512gb"`)
   - `kind TEXT NOT NULL` (`'client' | 'peer'`)
   - `role TEXT NOT NULL` (`'admin' | 'member' | 'service_only'`)
   - `token_hash TEXT NOT NULL UNIQUE` (SHA-256 of bearer/DPoP-bound token)
   - `scopes_json TEXT NOT NULL` (e.g. `["threads.control","previews.read"]` or `["service:image.generate"]`)
   - `public_key TEXT` (optional Ed25519 pubkey for signed revocations / future E2EE)
   - `revocation_epoch INTEGER NOT NULL DEFAULT 0`
   - `last_seen_at INTEGER`, `created_at INTEGER NOT NULL`, `revoked_at INTEGER`

2. **`remote_nodes`** (outbound directory of *other* nodes this app/node can connect to — complements `mesh_nodes`)
   - `id TEXT PRIMARY KEY`
   - `mesh_node_key TEXT` (optional FK/match to `mesh_nodes.node_key` when on Tailscale/Headscale)
   - `ssh_host_id TEXT` (optional FK/match to `ssh_hosts.id` for VPS bootstrap)
   - `label TEXT NOT NULL`, `group_name TEXT` (e.g. `"Home Lab"`, `"Cloud"`, `"Workstations"` — UI grouping only)
   - `endpoints_json TEXT NOT NULL` (ordered `[{ kind, url, priority }]`)
   - `secret_ref TEXT` (`SecretStore` key holding this client/node's token for calling the remote node)
   - `capabilities_json TEXT NOT NULL DEFAULT '[]'` (last-fetched manifest from remote `/api/node/capabilities`)
   - `is_local INTEGER NOT NULL DEFAULT 0`, `enabled INTEGER NOT NULL DEFAULT 1`
   - `last_transport TEXT`, `last_latency_ms INTEGER`, `last_seen_at INTEGER`, `last_error TEXT`
   - `created_at INTEGER NOT NULL`, `updated_at INTEGER NOT NULL`

3. **`peer_service_links`** (explicit machine-to-machine capability grants/consumptions)
   - `id TEXT PRIMARY KEY`
   - `remote_node_id TEXT NOT NULL REFERENCES remote_nodes(id) ON DELETE CASCADE`
   - `direction TEXT NOT NULL` (`'expose' | 'consume'`)
   - `capability TEXT NOT NULL` (data-driven: `llm.inference`, `image.generate`, `embeddings`, `gpu.batch`, `mcp:<id>`)
   - `provider_config_json TEXT` (e.g., local model base URL/adapter name for `expose`, fallback priority order for `consume`)
   - `enabled INTEGER NOT NULL DEFAULT 1`
   - `last_status TEXT`, `last_checked_at INTEGER`, `last_error TEXT`
   - `created_at INTEGER NOT NULL`, `updated_at INTEGER NOT NULL`

4. **`pairing_sessions`** (short-lived ephemeral pairing challenges, auto-pruned)
   - `id TEXT PRIMARY KEY`, `code_hash TEXT NOT NULL`, `human_code TEXT NOT NULL` (e.g. `K7QM-2XFD`)
   - `requested_label TEXT`, `requested_kind TEXT`, `requested_scopes_json TEXT NOT NULL`
   - `status TEXT NOT NULL` (`'pending' | 'approved' | 'rejected' | 'expired'`)
   - `expires_at INTEGER NOT NULL`, `created_at INTEGER NOT NULL`

---

## 5. Domain Contracts & API Surface

### Capability Manifest (`GET /api/node/capabilities` — authenticated or minimal pre-pair metadata)
Data-driven from what is actually installed/configured on the node (never hardcoded):
```json
{
  "nodeId": "node_...",
  "label": "Mac Studio #1",
  "os": "darwin",
  "arch": "arm64",
  "version": "0.x.y",
  "controlScopes": ["threads.control", "files.read", "files.write", "projects.manage", "shell.exec", "previews.read"],
  "services": [
    { "capability": "llm.inference", "protocol": "openai-compatible", "healthy": true, "models": ["..."] }
  ],
  "transports": ["lan", "tailscale"]
}
```

### Pairing & Device Endpoints
- `POST /api/pairing/start` — create short-lived QR payload (`noodlecup://pair?host=...#token=...`, token strictly in `#` fragment so proxies don't log it) + human approval code (`K7QM-2XFD`).
- `POST /api/pairing/claim` — client submits pairing token + desired label; transitions to `pending` until human approves (or auto-approves single-use LAN token if policy allows).
- `POST /api/pairing/:id/approve` / `reject` — admin-only; returns issued token **once** (stored hashed on server, in `SecretStore` on client).
- `GET /api/devices`, `PATCH /api/devices/:id`, `POST /api/devices/:id/revoke` — list/scope/instant-revoke with `revocation_epoch` bump and active WS termination.

### Remote Node & Brokered Peer-Link Endpoints
- `GET /api/nodes`, `POST /api/nodes`, `PATCH /api/nodes/:id`, `DELETE /api/nodes/:id`, `POST /api/nodes/:id/probe`
- `POST /api/nodes/bootstrap-ssh` — uses `ssh-manager.ts` to probe remote Linux/macOS host, install/start headless `@noodlecup/server` in `remote_runtime_dir` (bound `127.0.0.1`), detect Tailscale/tunnel, and return a pairing handshake.
- `POST /api/nodes/link-peers` — **Brokered Introduction** called by MacBook Pro UI:
  1. Calls Node A (`POST /api/pairing/issue-service-token` with `scopes: ["service:..."]`) → returns token `T_B_to_A`.
  2. Calls Node B (`POST /api/pairing/issue-service-token` with `scopes: ["service:..."]`) → returns token `T_A_to_B`.
  3. Registers Node A endpoint + `T_A_to_B` on Node B (`SecretStore` only), and Node B endpoint + `T_B_to_A` on Node A (`SecretStore` only).
  4. **Clears both tokens from MacBook Pro memory** — MacBook Pro is now out of the data path.
- `GET /api/peer-links`, `PATCH /api/peer-links/:id`, `DELETE /api/peer-links/:id` (unlink revokes both sides cleanly).

### Service Proxy Endpoints (Heavy AI Payloads Over HTTP, Not WS)
- `POST /api/services/llm/*` — authenticated OpenAI-compatible pass-through gated by `service:llm.inference` scope.
- `POST /api/services/image/generate` — authenticated image-gen endpoint gated by `service:image.generate` scope; returns streamed binary or artifact ref (no huge base64 on WS).
- Generic extension point for future `embeddings`, `audio.tts`, `gpu.batch`, or remote `mcp:<id>` forwarding.

### Dev Web Preview Proxy
- Authenticated HTTP + WS reverse proxy for `localhost:<port>` dev apps (Vite, Next, Expo Web, Flutter Web).
- **Important SPA/HMR invariant:** Prefer subdomain/origin-mapped preview URLs (e.g., `p5173.<node-host>` via Tailscale Serve / tunnel) over naive `/preview/5173/` path rewriting so root-relative `/assets/*`, cookies, and HMR WebSockets work out of the box.

### WebSocket Resume
- Extend existing WS endpoint with `?sinceSeq=<n>` replay buffer for Threads/node events + `ping`/`pong` liveness + honest state transitions (`connecting` → `direct_lan` / `tailscale` / `tunnel` / `reconnecting` / `offline`).

---

## 6. Simple In-App UX Flow (All Managed From MacBook Pro)

1. **Step 1 — Pair Mac Studio (`~15 s`):**
   - `Settings → Connections → Nodes → Add Device`.
   - mDNS auto-discovers `Mac Studio` on LAN (fallback: QR scan / manual URL).
   - Click **Pair** → confirm matching 8-char code (`K7QM-2XFD`) on Mac Studio → full control live (Projects, File Manager, Threads, Terminal, Previews).
2. **Step 2 — Add VPS (`~1 min`):**
   - Click **Add Server (VPS)** → pick existing `~/.ssh/config` alias or enter host/user/port.
   - Guided progress steps: `SSH Probe` → `Install Headless Server` → `Configure Tailscale / Tunnel` → `Pair`.
   - If neither Tailscale nor tunnel exists on both sides, show one honest message with actionable setup buttons (never fail silently).
3. **Step 3 — Link Peers (1 Click):**
   - Prompt card after adding any node: **"Link `<VPS>` with your other devices?"**
   - Checkboxes per node + toggled service direction (`VPS → Local LLM`, `Mac Studio → Image Gen`, `Phone → Threads & Previews`).
   - Clicking **Link Selected** runs `POST /api/nodes/link-peers` and shows live health badge per link.
4. **Everyday Node Switcher:**
   - Clean workspace switcher in Console & Mobile listing nodes grouped by `Home Lab` / `Cloud` / `Workstations` with honest transport badge (`LAN`, `Tailscale`, `Tunnel`, `Offline`) and latency ms.
   - Deleting/revoking a device or unlinking a peer pair takes 1 click (two-step `Dialog` confirm — zero `window.confirm`).

---

## 7. Security, Recovery & Failure-Isolation Invariants

- **Two-admin rule:** Encourage at least 2 `admin` devices (e.g., `MacBook Pro` + `iPhone`). If MacBook Pro is stolen, revoke it from Phone or Mac Studio to invalidate its key/token across online nodes.
- **No root SSH keys on VPS:** Machine-to-machine links use strictly scoped `service:*` tokens. Compromising the VPS never grants shell/file access on Mac Studios or DGX Sparks.
- **Optional tiny failover anchor:** Users can optionally add a small `$5/mo` secondary VPS (different region/provider) holding only encrypted directory/revocation metadata — unrelated to the 512 GB compute box.
- **Encrypted portable backup + recovery kit:** Periodic client-side encrypted snapshot of portable metadata (`remote_nodes`, `peer_service_links` *minus tokens*, preferences, memories, schedules) unlocked by a user-held recovery key. Local-only unpushed files stay on their node (git remotes / selective sync protect them).
- **Rate limits & audit trail:** Brute-force protection on pairing codes, expiry (`5 min`), strict scope enforcement on every route, audit log for `pair`, `approve`, `revoke`, `link`, `unlink`, and remote `shell.exec`.
- **Fallback chains for AI services:** Consumers configure ordered providers (e.g., `llm.inference: [mac-studio-1, dgx-spark-1, vps-512gb]`). If one node goes down, only that capability degrades honestly (`offline`) until a healthy fallback takes over.

---

## 8. Phased Implementation Plan (For Later Execution)

### Phase 1 — Independent Nodes, Pairing & Mobile Threads/Previews
- Additive DB migration (`paired_devices`, `remote_nodes`, `peer_service_links`, `pairing_sessions`) + repositories + Zod schemas in `packages/domain`.
- Auth middleware supporting scoped `control` vs `service` tokens + `revocation_epoch` + `?sinceSeq=` WS resume.
- QR `#`-fragment pairing + human approval + device management UI (`Settings → Connections`).
- Console **Node Switcher** routing Projects, File Manager, Threads, Terminal, Git, and Previews to selected `nodeId` (independent connections).
- Authenticated HTTP/WS **web preview proxy** (origin/subdomain aware).
- **Exit criteria:** MacBook Pro ↔ Mac Studio full control + iPhone/Android Threads + web preview over LAN or Tailscale Serve.

### Phase 2 — VPS SSH Bootstrap & Brokered Peer Service Links
- `POST /api/nodes/bootstrap-ssh` reusing `ssh-manager.ts` + headless `@noodlecup/server` installer + macOS `launchd` / Linux `systemd --user` helpers.
- Capability manifest (`GET /api/node/capabilities`) + `POST /api/nodes/link-peers` brokered handshake.
- `service:llm.inference` (OpenAI-compatible pass-through into provider layer) + `service:image.generate` (HTTP binary/artifact pass-through into MCP gateway) + ordered fallback routing.
- 3-step MacBook Pro onboarding wizard (`Pair Mac Studio` → `Add VPS` → `Link Selected`).
- **Exit criteria:** MacBook Pro lid closed → Mac Studio agent invokes VPS `image.generate` and VPS agent invokes Mac Studio `llm.inference` directly; killing either degrades only that capability honestly.

### Phase 3 — Resilience, 2G Mode & Optional Cluster Scale
- Compact binary delta WS mode (`mode=compact`, Protobuf/CBOR + interned IDs + negotiated streaming `zstd` dict) for flaky cellular.
- Encrypted metadata backup + recovery kit export/restore + two-admin revocation broadcast.
- `DGX Spark × 4` cluster grouping + selective folder delta sync (explicit conflict copy policy).
- Optional HTTPS tunnel helper (`cloudflared` / `frp`) when Tailscale/Headscale is absent.

### Phase 4 — Live Screen / Simulator / Desktop Casting (Optional Future)
- WebRTC signaling over existing control WS + `coturn` fallback config.
- Desktop capture (`desktopCapturer` / PipeWire / `VideoToolbox`) for native desktop apps and **iOS Simulator** on Mac Studio.
- Optional `scrcpy` bridge for Android device casting + control.

---

## 9. Planned Verification Strategy (When Implementing)

- **Unit tests:** Pairing token expiry/hash/scope enforcement, `#`-fragment URL generator, ordered endpoint fallback, `?sinceSeq=` replay buffer, brokered `link-peers` flow (verifying broker retains zero tokens), `service` vs `control` isolation (service token rejected on `/api/threads`, `/api/files`, `/api/shell`).
- **Integration tests:** Two ephemeral local `apps/server` instances (`Node A`, `Node B`) executing full pair → brokered link → cross-node `llm.inference` & binary `image.generate` → kill `Node B` → verify `Node A` stays healthy with honest offline error → revoke token → verify immediate `401` + WS drop.
- **Static audits:** Zero SQL outside `packages/db/`, zero secrets in SQLite/logs/config files, zero hex/rgb/hsl, zero native `<select>`, zero `window.confirm`, zero `--force` / `reset --hard`, held branches untouched.
- **Full gate:** `pnpm -r build && pnpm -r typecheck && pnpm test`.
