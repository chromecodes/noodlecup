# Noodlecup Product Pipeline & Roadmap (`0.1 → 0.2 → 0.3`)

**Canonical build pipeline** defining what ships before moving to the next major version. All foundational Settings, Tools, MCPs, and complex infrastructure land in **`0.1`** so `0.2` and `0.3` sit on solid ground.

> **Status rule:** Mark items `Done` only when merged on `main` and verified by build/typecheck/tests.

---

## `0.1` — Core Platform, Tooling, Integrations & Dev-to-Deploy *(Current)*

| Step | Phase | Status | Already Shipped on `main` (`ad9b647`) | Remaining to Complete |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **Initial app setup** | **Done** | 10-workspace pnpm monorepo, frameless 4-col Electron shell, SQLite + Drizzle (`MIGRATION_001`..`009`), `SecretStore`, MIT public repo (`chromecodes/noodlecup`), unpacked Linux desktop app. | — |
| **2** | **Threads chat view** | **Almost complete** | Multi-harness ACP/RPC (`pi`, `agy`, `opencode`), streaming queue, drafts, `@file`/`/slash` palette, `Ctrl+F` search, `Ctrl+K` palette, attachments, checkpoints, branch conflict badge, inline diff annotator, element picker, rich Markdown/Mermaid/TTS, shell width locks & bottom-pinned Settings/Customize. | • Finish **T3-style Provider Settings UI** ([t3-provider-settings-ui-blueprint.md](t3-provider-settings-ui-blueprint.md) — P0+P1)<br>• Structured `UiContextChip` thumbnail chip in `Composer.tsx`<br>• Optional Mermaid fullscreen/compact polish (`8badeeb`…`d4426c8` dormant)<br>• General chat UI polish from hands-on testing |
| **3** | **Tooling & MCPs** *(Active)* | **In progress** | **53 MCP tools** across 4 servers (`noodlecup-browser` 26 incl. `@eN` refs & WebMCP, `noodlecup-devtools` 17, `noodlecup-orchestration` 6, opt-in `noodlecup-http-mcp` 4), unified `McpGateway` (ACP + Pi, HTTP headers, OAuth PKCE, allow/deny filters, host importer, 8 presets), 3 built-in `SKILL.md` playbooks, `Settings → Tools` & `Settings → Secrets`, `@noodlecup/cli` (`layout`/`pane`/`agent`). | • **T9.1:** Dedicated `html_preview` / `html_render` MCP tools + sandboxed `HtmlArtifactCard`<br>• **T9.4:** Self-building `@noodlecup/plugin-sdk` & local/Git marketplace + `Settings → Plugins`<br>• **T9.5:** Per-thread MCP tool overrides (`global → project → thread`)<br>• Interactive OAuth consent/refresh polish inside `Settings → Tools` |
| **4** | **Agentic features** *(spawning, monitoring, automation, scheduling)* | **Started** | `delegate_task` MCP tool, loopback `/mcp` (`list_threads`/`launch_thread`/`read_thread`/`send_message`), `schedule_task` cron/one-time scheduler + `Settings → Automations`, `request_secret` queue, persistent `project_memories` (`Settings → Memory`), detached `/api/terminals` PTYs, redacted `audit_events`. | • **T9.3:** Event-driven **PR watch push wakeups** (adaptive `gh` poller + HMAC GitHub webhook)<br>• External webhook / event triggers (non-PR)<br>• Live agent monitoring / status view (`idle` / `working` / `blocked` / failed)<br>• End-to-end thread-spawning UX & completion wakeups |
| **5** | **End-to-end dev → deploy** *(GitHub, Docker, Kubernetes, monitoring, benchmarks, live logs, DBs)* | **Started** | `git_pr` (`gh` status/checks/CI logs/rerun/draft/create/merge/link issue), `docker_status`/`docker_logs`, `service_control` + `logs_tail` ring buffer, `env_check` (names only), `http_request` (allowlist + secret refs), `deploy_smoke`, DB read-only registry (`SQLite` live; `Postgres`/`MySQL` seam), `Settings → Databases & Services`, SQLite WAL/backup/integrity/prune. | • Install/enable live **`pg` & `mysql2`** drivers (plus optional Supabase helper)<br>• **Kubernetes** read-mostly tools (`k8s_pods`, `k8s_logs`, `k8s_events`, `k8s_rollout_status`, gated restart/scale)<br>• **Production monitoring / observability** (Sentry/OTel error lookup, uptime/alert checks)<br>• **Benchmarks & perf checks** (HTTP latency/throughput smoke, Lighthouse/Core Web Vitals in browser, bundle size tracking)<br>• Real-browser `deploy_smoke` wiring + deploy platform connectors (Vercel, Cloudflare, Fly/Railway)<br>• Wire `@noodlecup/web` waitlist form to `POST /api/waitlist` |
| **6** | **App integrations** *(Calendar, Notion, others)* | **Planned** | Extensible `McpGateway` + OAuth 2.0 PKCE + `SecretStore` + curated preset registry (`github`, `linear`, `sentry`, `supabase`, `vercel`, `cloudflare`, `postgres`, `playwright`). | • Add curated presets & OAuth setups for **Google Calendar**, **Notion**, **Slack / Discord**, **Gmail / Outlook**, **Jira / Linear**<br>• Verify token refresh, scoped permissions, and revoke flows end-to-end |

---

## `0.2` — Mobile Connect & Full Remote Access *(After `0.1`)*

- **Mobile app:** Reconcile and advance the held mobile PWA work (`mobile` / `c2cf985` & `e4d1c47` — pairing, push notifications, mobile-tuned workspace).
- **Connecting environments:** Remote SSH runtime bootstrap (`~/.noodlecup/runtime`), remote git worktrees, port forwarding, remote preview URL rewriting, and optional `device_*` (ADB/mobile) bridge.
- **Full remote access (zero vendor cloud):** **T9.2** — self-hosted **Headscale** (`BSD-3-Clause`) mesh coordinator on the user's own server + Tailscale client compatibility (`--login-server`) + mesh-exposed `/mcp` with full OAuth 2.0 (`/.well-known/*`, PKCE `S256`, SHA-256 token hashes only).

---

## `0.2.5` — Brainstorm, Quota Scheduling & Model Benchmarks *(After `0.2`, Before `0.3`)*

- **Brainstorm module:** Infinite scratchpad/sketch canvas (MIT **Excalidraw** or custom SVG board — never AGPL) + linked research cards + compact semantic-graph export (no raw layout JSON sent to LLMs) → **Convert to Plan → Split Tasks** with dependency arrows and calibrated **`~` P50–P90 token ranges**.
- **Weekly quota-reset calendar packer:** Reuse existing Calendar (`time_settings`, `calendar_events`, linked `scheduled_tasks`) to display provider/profile weekly reset deadlines, visually bin-pack tasks inside remaining weekly budget, and spill overflow cleanly into *next week*.
- **Benchmarks & 24-hour TTFT/traffic heatmap:** Per-model/profile quality ratings (manual + pass rate) + real **24×7 TTFT (ms, lower = faster), tokens/sec, and 429/error heatmap** populated honestly from live runs (plus optional tiny scheduled micro-probes; empty cells stay `—`). Schedule task packs onto Calendar off-peak slots for best throughput & latency.
- **Blueprint:** [brainstorm-quota-benchmark-blueprint.md](brainstorm-quota-benchmark-blueprint.md) *(Draft — Deferred)*.

---

## `0.3` — Agentic Orchestration Module *(Org-Style, After `0.2.5`)*

- **Org rules & guidelines:** Agents operate strictly under predefined roles, policies, permissions, budgets, and approval gates like an engineering organization.
- **Orchestration UI & workflows:** Surface the already-built M0 engines (`tickets`, `file_locks`, `handovers`, `checkpoints`, `conflict-radar`) in the console, plus multi-role sequence plans, dedicated test-agent & review gates, quota-aware routing, earned worktree auto-promotion, and future multi-user/org sync (`m0-blueprint.md` §8).

---

## Active Reference Blueprints
- **Phase T9 (next `0.1` + `0.2` mesh bridge):** [phase-t9-visuals-mesh-pr-watch-plugins-blueprint.md](phase-t9-visuals-mesh-pr-watch-plugins-blueprint.md) (`T9.1`–`T9.5`)
- **Provider Settings UI:** [t3-provider-settings-ui-blueprint.md](t3-provider-settings-ui-blueprint.md)
- **M0–M4 Org Vision:** [m0-blueprint.md](m0-blueprint.md)
