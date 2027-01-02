# Multi-Device Networking, Low-Bandwidth Streaming & Personal Fleet Research

> **Status:** Research archive (December 2026) — accompanies [multi-node-fleet-blueprint.md](../../docs/multi-node-fleet-blueprint.md).  
> **Follow-up (2027-01-02):** E2EE relay vs Cloudflare Tunnel vs Tailscale trade-off analysis grounding the Mobile Connect hold: [mobile-connect-relay-vs-tunnel-research.md](mobile-connect-relay-vs-tunnel-research.md).  
> **Scope:** Synthesizes all networking, throughput, 2G streaming, wireless WebSocket/casting, competitive architecture, failure-probability, and fleet-topology research gathered before writing the deferred blueprint.  
> **Honesty note:** Byte counts, RTTs, uptime percentages, and failure rates below are clearly marked **illustrative estimates (`~`)** based on standard protocol behavior and typical industry ranges — not guaranteed benchmarks or provider SLAs.

---

## 1. Why Standard SSH Bottlenecks at High Transfer Rates

Standard OpenSSH works well for interactive shells and server bootstrapping, but performs poorly as a bulk high-throughput data plane (file sync, large diffs, multiplexed dev streams, port-forwarded previews):

1. **Application-layer flow-control window (BDP mismatch):** SSH enforces its own per-channel receive window on top of TCP (historically 64 KB; later raised to 2 MB in OpenSSH). On a fast link with latency (e.g., `1 Gbps × 50 ms RTT ≈ 6.25 MB` bandwidth-delay product), the sender stalls waiting for `WINDOW_ADJUST` acks and never saturates the pipe.
2. **Head-of-line (HoL) blocking & TCP-in-TCP meltdown:** Multiplexing channels over one TCP socket (`ControlMaster`) means one dropped packet on a bulk copy stalls interactive typing, RPC events, and port forwards behind it. Tunneling TCP inside SSH also stacks congestion-control backoffs.
3. **Single-threaded userspace crypto:** Standard OpenSSH runs a session's cipher stream on one CPU core, saturating that core before multi-gigabit NICs saturate. (**HPN-SSH** patches this with dynamic window scaling + multi-threaded AES-CTR / parallel ChaCha20, but requires patched binaries on both ends.)
4. **No connection migration:** Moving Wi-Fi ↔ cellular drops the TCP session and any non-detached processes or forwards.

### High-Throughput Alternatives Comparison

| Transport | Layer | Strength | Tradeoff |
|---|---|---|---|
| **WireGuard** | L3 VPN (UDP, kernel) | Saturates multi-gigabit links with low CPU (ChaCha20-Poly1305) | Raw UDP may be blocked by DPI/firewalls; manual peer config without control plane |
| **Tailscale** | L3 mesh (WireGuard + NAT traversal) | Near-native WireGuard P2P speeds, MagicDNS, zero-config across NATs | Falls back to slower DERP relays if direct UDP fails; SaaS control plane |
| **Headscale** | Self-hosted Tailscale coordinator | Official Tailscale clients + self-hosted sovereign control plane | Ops overhead (TLS/OIDC/reverse proxy); client updates can lag |
| **NetBird** | L3 mesh (open-source WireGuard) | Self-hostable dashboard, OIDC, signal/relay stack | More moving parts to self-host than SaaS |
| **ZeroTier** | L2 virtual Ethernet (custom VL1) | Supports broadcast/multicast/ARP | Custom protocol; source-available controller license |
| **Nebula** | L3 cert-based overlay | Decentralized CA + lighthouses, high scale | Steep YAML/cert ops curve |
| **QUIC / HTTP/3** (e.g., **iroh**) | L4/L5 (UDP) | Native independent streams (zero cross-stream HoL), instant connection migration, UDP 443 | Hostile networks may block UDP; needs endpoint runtime + relays |
| **gRPC** | RPC / App (HTTP/2 or HTTP/3) | Multiplexed binary streaming for APIs/telemetry | Over HTTP/2 (TCP) still hits L4 HoL blocking; best over HTTP/3 or WireGuard |
| **Mosh** | Interactive terminal (UDP) | State Synchronization Protocol (SSP) survives loss/roaming | Interactive shell only — not bulk transfer |
| **HPN-SSH** | Patched OpenSSH | Removes 2 MB window cap + multi-threaded crypto | Requires patched binary on both endpoints |

**Rule for Noodlecup:** Use SSH (`ssh-manager.ts`, `BatchMode=yes`) strictly for **discovery, health tests, and bootstrapping** a remote node — never as the bulk data plane when a direct/mesh/tunnel HTTP/WS/QUIC path is available.

---

## 2. Minimal-Bandwidth / 2G-Resilient Streaming

Approximate 2G budgets:
- **GPRS:** `~30–50 kbps` (`~4–6 KB/s`)
- **EDGE (2.75G):** `~100–200 kbps` (`~12–25 KB/s`)
- **RTT latency:** `~300–1,000+ ms` with frequent jitter and packet loss

### Four Layers to Shrink a Live Stream

1. **Coalesced deltas instead of full snapshots (`10×–100×` win):** Send only latest state diffs on a cadence (`250–1000 ms`, drop intermediate spinners/cursor ticks — Mosh SSP pattern). Map 36-byte UUIDs to session-local 1–2 byte varints at handshake. Fetch heavy tool outputs, diffs, and images lazily on demand.
2. **Schema-compiled binary wire format (`3×–8×` smaller than JSON):** JSON repeats keys on every frame. CBOR/MessagePack reduce overhead (`~0.5–0.7×`); **Protobuf / FlatBuffers / Cap'n Proto** (`~0.2–0.35×`) use 1-byte tags + varints; custom `[opcode][varint streamId][bytes]` is `~2–4 B` overhead.
3. **Stateful streaming compression with shared dictionary (`5×–20×` on text/code/logs):** Never run standalone `gzip` per small message (header + cold window can enlarge tiny frames). Use persistent streaming **`zstd` with a pre-trained dictionary** (or sliding-window `permessage-deflate`).
4. **Tiny framing & minimal round trips:**

| Transport | Per-Frame Overhead | Notes for 2G |
|---|---|---|
| **HTTP/1.1 polling** | `~300–800 B` headers/request + RTT waits | Avoid on 2G |
| **WebSocket (persistent)** | `2 B` server→client (`6 B` client→server masked) after upgrade | Best zero-friction option for web/mobile |
| **MQTT / MQTT-SN** | `2–4 B` fixed header | Strong pub/sub fit for flaky links |
| **CoAP (UDP)** | `4 B` fixed header | Avoids TCP HoL stalls on extreme lossy links |
| **QUIC** | Small post-handshake (`0-RTT`), independent streams | Initial handshake packets are padded `~1,200 B` (noticeable on slow GPRS) |

### Illustrative Wire Cost (One `~25 B` Text Event, Excl. IP/TCP `40 B` Headers)

| Stack | Est. Bytes / Event | Max Theoretical Rate at `4 KB/s` GPRS |
|---|---|---|
| HTTP/1.1 POST + JSON | `~450–700 B` | `~6–8` events/sec (+ RTT stalls) |
| WebSocket + JSON | `~100–140 B` | `~30–40` events/sec |
| WebSocket + Protobuf + dict-`zstd` | `~15–35 B` | `~115–260` events/sec |
| Raw UDP / MQTT-SN + bit-packed delta | `~10–28 B` | `~140–400` events/sec |

---

## 3. Vision Comparison: Personal Unified Device Network

Goal explored: connect laptop, servers, and mobile devices into one private network with access to files and apps. The closest historical ancestor is **Plan 9 (9P)** ("everything is a file"). Today, no single product delivers all layers cleanly:

| System | Private Mesh | Identity / ACLs | Filesystem Access | App / Compute Access | Cross-OS (incl. Mobile) | Gap |
|---|---|---|---|---|---|---|
| **Tailscale** | WireGuard + DERP | SSO, ACLs | No (BYO SMB/SFTP/SSH) | No | Great | Closed SaaS control plane; networking only |
| **Headscale** | Tailscale clients | OIDC | No | No | Great | Self-hosted coordinator only |
| **NetBird** | OSS WireGuard + relay | OIDC + posture | No | Adding MCP/service routing | Good | No file/app layer |
| **ZeroTier** | L2 virtual LAN | Controller rules | No | No | Good | Custom VL1; source-available controller |
| **Nebula** | CA + lighthouses | Cert groups | No | No | CLI-heavy | Network layer only |
| **Syncthing** | Direct TLS/relay per folder | Device IDs | Synced folders only | No | Android ok, iOS limited | Copies everywhere; no on-demand browse/apps |
| **KDE Connect** | LAN/Wi-Fi only | Pairing | SFTP browse | Clipboard/notifs/input | Good | No WAN mesh, no remote execution |
| **Apple Continuity** | Proprietary | Apple ID | iCloud Drive | Handoff/Mirroring | Apple only | Closed ecosystem |
| **Plan 9 (9P)** | LAN-era | Simple | Everything is a file | Processes/UI as files | Dead on mobile | No NAT traversal or mobile sandboxing |
| **iroh** *(library)* | QUIC P2P + relay | Node pubkeys | Toolkit only | Toolkit only | Rust/FFI | Transport brick, not a product |

---

## 4. Wireless WebSockets & External Casting Components

### Limitations of Wireless WebSockets Alone
- **Discovery & NAT:** Same Wi-Fi needs mDNS/QR; hotel/office/campus Wi-Fi often enables **AP/client isolation**. Across networks, raw WebSockets cannot traverse NAT without a relay or tunnel.
- **TCP HoL blocking:** Bulk files or video frames on the same socket stall typing/RPC on any dropped wireless packet.
- **Poor fit for live media:** No jitter buffer, frame-dropping, or adaptive bitrate — packet loss turns `~50 ms` latency into multi-second lag.
- **TLS / mixed content:** `https://` clients block `ws://`; LAN self-signed certs fail trust checks on browsers/iOS/Android without pinning, local CA, or real domain TLS.
- **Roaming & mobile sleep:** Wi-Fi↔5G drops TCP immediately; iOS/Android suspend background WebSockets.
- **App-only pipe:** Doesn't expose `http://laptop:3000` to arbitrary browsers/CLIs without a reverse proxy.

### External Components for Casting & Reachability
- **Screen / window / audio casting:** **WebRTC** (UDP, SRTP, adaptive bitrate, frame-dropping; WS only for signaling!), **FFmpeg / GStreamer** (`NVENC` / `VAAPI` / `VideoToolbox`), **Sunshine / Moonlight** (ultra-low-latency desktop/GPU), **`scrcpy`** (Android screen + touch over Wi-Fi), **Google Cast / AirPlay / Miracast / DLNA** (one-way TVs), **LiveKit / MediaMTX** (SFU/relay off-LAN).
- **Discovery, traversal & web-app casting:** **mDNS / Bonjour / Avahi** (LAN discovery), **`coturn`** (STUN/TURN relay for WebRTC), **`cloudflared` / `frp` / Tailscale / NetBird** (NAT traversal + valid TLS), **authenticated HTTP/WS reverse proxy** (cast web dev apps like `localhost:5173` directly with zero video encoding).

---

## 5. Honest Limitations & Risk Critique

### Option A Limits (Riding Tailscale / Headscale / NetBird)
- Extra VPN app install/login friction.
- **Single active VPN slot** on stock iOS/Android (conflicts with corporate/privacy/ad-block VPNs).
- DERP relay fallback on symmetric NAT; SaaS metadata exposure vs self-hosted ops burden.
- WireGuard alone does not provide stream multiplexing or 2G delta compression.

### Option B Limits (Standalone `iroh` / QUIC + Self-Hosted Relays)
- Hostile networks may block/throttle UDP (even 443) → requires TCP/WS fallback (brings back HoL blocking).
- Operator owns global relay bandwidth, latency placement, DDoS defense, and version compatibility.
- QUIC padded initial handshake (`~1,200 B`) is noticeable on GPRS; `zstd` dictionaries + schemas need strict version negotiation.
- No transparent OS-level routing without local proxy/TUN.
- Rust-first native bindings (N-API / UniFFI) add cross-platform Electron/mobile packaging cost.

### Shared Hard Limits (Both Options)
- **Mobile OS sandboxing:** iOS kills background listeners and blocks arbitrary cross-app/system access; Android OEMs aggressively kill background services. Mobile is a **scoped peer/controller**, not a headless server.
- **POSIX latency physics:** Remote `git status`, bundlers, and `node_modules` over `100–600 ms` RTT crawl on mounted disks; move compute to the data (RPC/PTY) instead.
- **Two different "app access" problems:** Headless apps (CLI, web, DB, MCP) are cheap over HTTP/WS/PTY; native GUI apps require GPU video/input streaming.
- **Security & agent blast radius:** Permission fatigue plus prompt-injected agents pivoting across devices (`phone → laptop → prod`).
- **Sleeping/offline hardware:** Cannot be reached without Wake-on-LAN, always-on nodes, or store-and-forward queues.
- **Scope trap:** Mesh + relays + VFS + sync + GUI streaming + policy broker are six separate multi-year products.

---

## 6. Capability Ladder (Easy → Impossible)

- **Easy (1–2/10, days):** Remote command/agent exec (laptop↔server); QR pairing + revoke; on-demand remote file browse/read/edit; mobile as thread controller + web preview viewer; clipboard/link push.
- **Medium (3–4/10, weeks):** Overlay mesh via Tailscale/Headscale/NetBird; 2G-resilient binary delta stream; scoped capability broker + audit log; selective folder delta sync; localhost web-app port forwarding; detached persistent PTYs/tmux.
- **Hard (5–6/10, months):** Built-in NAT traversal + relays (no VPN app); transparent OS hostnames (`.mesh`); conflict-safe multi-device offline sync; WebRTC/Moonlight desktop streaming; cross-OS native transport packaging.
- **Very Hard (7–8/10, multi-quarter):** WAN mountable FUSE/macFUSE/WinFsp; seamless single-window GUI forwarding; safe autonomous multi-device AI agents; global zero-knowledge relay ops + DDoS defense; reliable OEM-proof Android background hosting.
- **Near-Impossible (9/10, fragile/root):** Local-speed POSIX builds over WAN mount; full background file/app server on stock iOS; smooth heavy native apps over 2G.
- **Impossible (10/10, physics/OS walls):** Unrestricted access to *all* iOS/Android system files & third-party apps on stock OS; reaching sleeping/powered-off/airgapped hardware with no wake relay; zero-latency continental/2G gigabit transfer; two competing active system VPNs simultaneously on stock mobile; full-root access across all devices with zero blast radius.

---

## 7. How Comparable Apps Solve Remote & Mobile Connections

| App | Pairing & Auth | Direct / Fast Path | Off-LAN / NAT Path | Transport / Runtime Model |
|---|---|---|---|---|
| **T3 Code** (`pingdotgg/t3code`) | `t3 pair` QR/deep link (token in URL `#` fragment) + human approval code (`K7QM-2XFD`) | Auto-upgrades to direct LAN or Tailscale (up to 2 GB attachments) | **T3 Connect** (Cloudflare Workers control plane + Cloudflare Tunnels data plane) | Persistent WS sync + mobile approval pushes; execution anchored on host |
| **BB** | Pairing code (`bb access login --code`) + DPoP-bound tokens | Strict `127.0.0.1` loopback | `tailscale serve --bg --https=443` (ACLs as boundary) | HTTP/WS API behind Tailscale HTTPS |
| **VS Code Remote Tunnels** | GitHub / Microsoft OAuth | Brokered via Dev Tunnels | Outbound-only WS from host to `*.devtunnels.ms` | SSH tunneled over WS + multiplexed port forwarding |
| **Claude Code Remote Control** | Terminal QR / link (`claude remote-control`) | Cloud sync backend | Persistent relay/sync backend | Local agent runs uninterrupted; mobile re-syncs on reconnect |
| **Happy Coder** | QR negotiates E2EE keys | Always via relay | Dumb central WS relay (sees only encrypted blobs) | Mobile/web UI for prompts, diffs, approvals |
| **VibeTunnel** | Tunnel / Tailnet auth | Tailscale Serve (private) | Tailscale Funnel or ngrok | PTY ↔ WS ↔ `xterm.js`; zero custom SaaS relay |
| **Coder** | `coderd` auth | WireGuard Tailnet | DERP relay over TCP/WS when UDP fails | Outbound-only workspace daemon; web terminals over WS |
| **Zed** | Standard SSH keys | Direct SSH | SSH / user VPN / jump host | Thin GPUI client + detached `remote_server` over SSH `ControlMaster` |

**5 shared rules:** (1) Host-anchored execution; (2) Loopback-by-default (`127.0.0.1`) + authenticated tunnel/mesh; (3) Direct fast-path (LAN/Tailscale) + universal outbound fallback; (4) One-time QR/code pairing + revokable tokens (optional E2EE); (5) Detached host + sequence-based re-sync after drops.

---

## 8. Target Fleet Topology & VPS Failure Analysis

**Fleet:**
- **Home lab:** `Mac Studio × 2` + `4 × DGX Spark`
- **Remote server:** `512 GB RAM` VPS
- **Remote clients:** `MacBook Pro` + `iPhone / Android`

### Illustrative Annual Failure Probabilities (If the 512 GB VPS Were "Main")

| Failure Mode | Typical Est. Annual Rate | Impact If VPS Is Hard Hub |
|---|---|---|
| Transient outage (reboot, patch, hypervisor/NIC blip) | `~0.1% – 0.5%` (`~9–44 hrs/yr`) | Remote routing/UI drops |
| Provider / region outage | `~0.05% – 0.2%` (`~4–17 hrs/yr`) | Entire control plane offline |
| Unrecoverable disk death (single NVMe AFR vs RAID) | `~0.1% – 2%/yr` | Local DB/threads/weights lost without backup |
| Human/config/deploy error (migrations, firewall, cert) | `~1% – 5%/yr` | Often the #1 real-world outage cause |
| Security compromise | Low freq, catastrophic impact | Blanket root keys compromise all 8 machines |

*(Home lab single ISP + power circuit: `~0.5% – 2%/yr` / `~44–175 hrs/yr` unreachable from outside.)*

- **Hard hub (series):** `P(fail) ≈ P(VPS) + P(Home) ≈ ~0.6%–2.5%/yr` (`~50–220 hrs/yr`), **and** a VPS outage breaks local MacBook Pro ↔ Mac Studio/DGX Spark control 3 feet away!
- **Independent peers + direct LAN/Tailscale bypass + optional tiny `$5/mo` failover anchor (different provider/region):** Realistic control-plane availability rises to `~99.95%–99.99%` (`~1–4 hrs/yr`), and **home-lab local control stays unaffected by cloud outages**.

### Key Architectural Breakthrough: Two-Layer Mesh (Control + Scoped Service Links)

To satisfy *both* fault isolation **and** cross-node AI collaboration (e.g., **Mac Studio** provides local LLM inference while **512 GB VPS** runs image generation):
1. **Control Connections (`control` scope):** Every node runs the same autonomous `apps/server` with its own SQLite DB, auth, and paired device tokens. MacBook Pro and Phone hold **independent per-node connections** (node switcher, no mandatory hub).
2. **Brokered Peer Service Links (`service` scope):** Set up entirely inside the MacBook Pro UI in 3 steps (**Pair Mac Studio → Add VPS → Link Selected**). MacBook Pro **brokers the introduction** (exchanges endpoint + scoped service-only tokens such as `llm.inference` or `image.generate`), then **steps out of the data path** so `Mac Studio ↔ VPS` (and `Mac Studio ↔ DGX Spark`) communicate directly even when the MacBook Pro sleeps.
