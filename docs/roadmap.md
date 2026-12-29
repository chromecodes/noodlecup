# Noodlecup Product Pipeline & Roadmap (`0.1 → 0.2 → 0.3`)

**Canonical build pipeline** defining what ships before moving to the next major version. All foundational Settings, Tools, MCPs, and complex infrastructure land in **`0.1`** so `0.2` and `0.3` sit on solid ground.

> **Status rule:** Mark items `Done` only when merged on `main` and verified by build/typecheck/tests.

---

## `0.1` — Core Platform, Tooling, Integrations & Dev-to-Deploy *(Current)*

| Step | Phase | Status | Already Shipped on `main` (`b2f9370`) | Remaining to Complete |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **Initial app setup** | **Done** | 10-workspace pnpm monorepo, frameless 4-col Electron shell, SQLite + Drizzle (`MIGRATION_001`..`009`), `SecretStore`, MIT public repo (`chromecodes/noodlecup`), unpacked Linux desktop app. | — |
| **2** | **Threads chat view** | **Almost complete** | Multi-harness ACP/RPC (`pi`, `agy`, `opencode`), streaming queue, drafts, `@file`/`/slash` palette, `Ctrl+F` search, `Ctrl+K` palette, attachments, checkpoints, branch conflict badge, inline diff annotator, element picker, rich Markdown/Mermaid/TTS, shell width locks & bottom-pinned Settings/Customize. | • Finish **T3-style Provider Settings UI** ([t3-provider-settings-ui-blueprint.md](t3-provider-settings-ui-blueprint.md) — P0+P1)<br>• Structured `UiContextChip` thumbnail chip in `Composer.tsx`<br>• Optional Mermaid fullscreen/compact polish (`8badeeb`…`d4426c8` dormant)<br>• General chat UI polish from hands-on testing |
| **3** | **Tooling & MCPs** *(Active)* | **In progress** | **75 built-in MCP tools** across 3 servers (`noodlecup-browser` 27 incl. `@eN` refs, WebMCP & a11y audit; `noodlecup-devtools` 38 incl. `html_preview`/`html_render`, `plugin_scaffold`, k8s & PR-watch tools; `noodlecup-orchestration` 10) + opt-in HTTP `/mcp` server (4: `list_threads`/`launch_thread`/`read_thread`/`send_message`), unified `McpGateway` (ACP + Pi, HTTP headers, OAuth PKCE, allow/deny filters, host importer, 8 presets), **App Connect: 29 curated presets + `Settings → Integrations`**, `Settings → Tools`, `Settings → Secrets`, `Settings → Plugins` (`@noodlecup/plugin-sdk` + loader + scaffold), `@noodlecup/cli` (`layout`/`pane`/`agent`), 3 built-in `SKILL.md` playbooks, UI Guide with Harness Environment & Tools/MCP sections. | • **T9.5:** Per-thread MCP tool overrides (`global → project → thread`)<br>• Interactive OAuth consent/refresh polish inside `Settings → Tools`<br>• Local/Git plugin marketplace hardening on top of the shipped loader |
| **4** | **Agentic features** *(spawning, monitoring, automation, scheduling)* | **In progress** | `delegate_task` MCP tool, loopback `/mcp` (`list_threads`/`launch_thread`/`read_thread`/`send_message`), `schedule_task` cron/one-time scheduler + `Settings → Automations`, `request_secret` queue, persistent `project_memories` (`Settings → Memory`), detached `/api/terminals` PTYs, redacted `audit_events`, **loop-safe subagents** (depth-capped, max depth 4), **PR watch** (`watch_pull_request` + adaptive `gh` poller), **UI Guide Harness section**, **Focus Mode**. | • HMAC-signed event webhook receiver + external triggers (in progress on a parallel worktree)<br>• Live agent monitoring / status view (`idle` / `working` / `blocked` / failed)<br>• End-to-end thread-spawning UX & completion wakeups |
| **5** | **End-to-end dev → deploy** *(GitHub, Docker, Kubernetes, monitoring, benchmarks, live logs, DBs)* | **In progress** | `git_pr` (`gh` status/checks/CI logs/rerun/draft/create/merge/link issue), `docker_status`/`docker_logs`/`docker_compose_*`, `service_control` + `logs_tail` ring buffer, `env_check` (names only), `http_request` (allowlist + secret refs), `deploy_smoke` (fetch-based + browser check hook), **Kubernetes read-mostly tools** (`k8s_pods`, `k8s_logs`, `k8s_events`, `k8s_rollout_status`), DB read-only registry (`SQLite` live; `Postgres`/`MySQL` seam), `Settings → Databases & Services`, SQLite WAL/backup/integrity/prune, `processes_list`/`process_read`. | • Live **`pg` & `mysql2`** drivers, `perf_smoke` + bundle-size benchmarks, health monitors, honest waitlist wiring (*in progress* — `331d6df` priority dev tools, pending merge)<br>• **Production observability** (Sentry issues, OTel span summary) + **deploy platform connectors** (Vercel/Cloudflare/Fly/Railway) + **browser-backed `deploy_smoke`** (*in progress* — [observability-and-deploy-tools-blueprint.md](observability-and-deploy-tools-blueprint.md))<br>• Wire `@noodlecup/web` waitlist form to `POST /api/waitlist` (lands with `331d6df`) |
| **6** | **App integrations** *(Calendar, Notion, others)* | **Planned** | Extensible `McpGateway` + OAuth 2.0 PKCE + `SecretStore` + curated preset registry (`github`, `linear`, `sentry`, `supabase`, `vercel`, `cloudflare`, `postgres`, `playwright`), App Connect `Settings → Integrations` (29 presets). | • Add curated presets & OAuth setups for **Google Calendar**, **Notion**, **Slack / Discord**, **Gmail / Outlook**, **Jira / Linear**<br>• Verify token refresh, scoped permissions, and revoke flows end-to-end |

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
- **Phase T9 (next `0.1` + `0.2` mesh bridge):** [phase-t9-backend-full-plan.md](phase-t9-backend-full-plan.md) + [phase-t9-frontend-ui-full-plan.md](phase-t9-frontend-ui-full-plan.md) (`T9.1`–`T9.5`)
- **Observability & deploy tools:** [observability-and-deploy-tools-blueprint.md](observability-and-deploy-tools-blueprint.md)
- **Provider Settings UI:** [t3-provider-settings-ui-blueprint.md](t3-provider-settings-ui-blueprint.md)
- **M0–M4 Org Vision:** [m0-blueprint.md](m0-blueprint.md)
