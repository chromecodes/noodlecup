# Noodlecup Product Pipeline & Roadmap (`0.1 → 0.2 → 0.3`)

**Canonical build pipeline** defining what ships before moving to the next major version. All foundational Settings, Tools, MCPs, and complex infrastructure land in **`0.1`** so `0.2` and `0.3` sit on solid ground.

> **Status rule:** Mark items `Done` only when merged on `main` and verified by build/typecheck/tests.

---

## `0.1` — Core Platform, Tooling, Integrations & Dev-to-Deploy *(Current)*

| Step | Phase | Status | Already Shipped on `main` (baseline `b2f9370`, updated through `7f1c4b5`) | Remaining to Complete |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **Initial app setup** | **Done** | pnpm monorepo (10-workspace when this step shipped; **12 workspaces today** — `apps/mobile` landed with Mobile Connect v2 `fc026a8`, see handover doc §3), frameless 4-col Electron shell, SQLite + Drizzle (`MIGRATION_001`..`009`), `SecretStore`, MIT public repo (`chromecodes/noodlecup`), unpacked Linux desktop app. | — |
| **2** | **Threads chat view** | **Almost complete** | Multi-harness ACP/RPC (`pi`, `agy`, `opencode`), streaming queue, drafts, `@file`/`/slash` palette, `Ctrl+F` search, `Ctrl+K` palette, attachments, checkpoints, branch conflict badge, inline diff annotator, element picker, rich Markdown/Mermaid/TTS, shell width locks & bottom-pinned Settings/Customize. | • Finish **T3-style Provider Settings UI** ([t3-provider-settings-ui-blueprint.md](t3-provider-settings-ui-blueprint.md) — P0+P1)<br>• Structured `UiContextChip` thumbnail chip in `Composer.tsx`<br>• Optional Mermaid fullscreen/compact polish (`8badeeb`…`d4426c8` dormant)<br>• General chat UI polish from hands-on testing |
| **3** | **Tooling & MCPs** *(Active)* | **In progress** | **93 built-in MCP tools** across 3 servers (`noodlecup-browser` 27 incl. `@eN` refs, WebMCP & a11y audit; `noodlecup-devtools` **56** incl. `html_preview`/`html_render`, `plugin_scaffold`, k8s, PR-watch, `perf_smoke`, `bundle_size_check`, `health_monitors_list`, `health_check_now`, +5 Code Symbol Index `symbol_search`/`symbol_read`/`symbol_refs`/`repo_map`/`index_status` +5 wired `OPS_MCP_TOOLS` +4 Brainstorm; `noodlecup-orchestration` 10) + opt-in HTTP `/mcp` server (4: `list_threads`/`launch_thread`/`read_thread`/`send_message`), unified `McpGateway` (ACP + Pi, HTTP headers, OAuth PKCE, allow/deny filters, host importer, 8 presets), **App Connect: 29 curated presets + `Settings → Integrations`**, `Settings → Tools` (incl. wired `ToolProfilesAndWebhooksCard` + `GET /api/mcp/tool-profiles`), `Settings → Secrets`, `Settings → Plugins` (`@noodlecup/plugin-sdk` + loader + scaffold), `@noodlecup/cli` (`layout`/`pane`/`agent`), 3 built-in `SKILL.md` playbooks, UI Guide with Harness Environment & Tools/MCP sections (catalog synced 56/93). **Plan A/B integration wiring DONE (`2f3c75f`, merged `888d7e5`).** | • **T9.5:** Per-thread MCP tool overrides (`global → project → thread`)<br>• Interactive OAuth consent/refresh polish inside `Settings → Tools`<br>• Local/Git plugin marketplace hardening on top of the shipped loader |
| **4** | **Agentic features** *(spawning, monitoring, automation, scheduling)* | **In progress** | `delegate_task` MCP tool, loopback `/mcp` (`list_threads`/`launch_thread`/`read_thread`/`send_message`), `schedule_task` cron/one-time scheduler + `Settings → Automations`, `request_secret` queue, persistent `project_memories` (`Settings → Memory`), detached `/api/terminals` PTYs, redacted `audit_events`, **loop-safe subagents** (depth-capped, max depth 4), **PR watch** (`watch_pull_request` + adaptive `gh` poller), **UI Guide Harness section**, **Focus Mode**. | • Live agent monitoring / status view (`idle` / `working` / `blocked` / failed)<br>• End-to-end thread-spawning UX & completion wakeups<br>*(HMAC-signed event webhooks **shipped** — `/api/webhooks/*` mounted + console listeners, `2f3c75f`/`888d7e5`.)* |
| **5** | **End-to-end dev → deploy** *(GitHub, Docker, Kubernetes, monitoring, benchmarks, live logs, DBs)* | **In progress** | `git_pr` (`gh` status/checks/CI logs/rerun/draft/create/merge/link issue), `docker_status`/`docker_logs`/`docker_compose_*`, `service_control` + `logs_tail` ring buffer, `env_check` (names only), `http_request` (allowlist + secret refs), `deploy_smoke` (fetch-based + browser check hook), **Kubernetes read-mostly tools** (`k8s_pods`, `k8s_logs`, `k8s_events`, `k8s_rollout_status`), DB read-only registry (`SQLite` live; `pg` & `mysql2` live drivers merged via `72442d1`), `perf_smoke` + `bundle_size_check`, health monitors (`MIGRATION_017_SQL`), honest `@noodlecup/web` waitlist → `POST /api/waitlist`, `Settings → Databases & Services`, SQLite WAL/backup/integrity/prune, `processes_list`/`process_read`. **Production observability + deploy connectors WIRED** (Plan A `03e56d4` modules mounted by `2f3c75f`/`888d7e5`: Sentry issues, OTel summaries, Vercel/Cloudflare/Fly/Railway connectors, browser-backed `deploy_smoke`). **Benchmarks module shipped** (`66ce05f`: OpenRouter + Artificial Analysis v2 + honest Suggestions) with **Local Session Benchmarks & 24h heatmap** (`b240fc4`: 9 read-only local sources) and **thread task-completion ratings** (`aac8c1b`, `MIGRATION_019_SQL`, server-derived anti-spoofing) feeding the Local Runs leaderboard. |
| **6** | **App integrations** *(Calendar, Notion, others)* | **Planned** | Extensible `McpGateway` + OAuth 2.0 PKCE + `SecretStore` + curated preset registry (`github`, `linear`, `sentry`, `supabase`, `vercel`, `cloudflare`, `postgres`, `playwright`), App Connect `Settings → Integrations` (29 presets). | • Add curated presets & OAuth setups for **Google Calendar**, **Notion**, **Slack / Discord**, **Gmail / Outlook**, **Jira / Linear**<br>• Verify token refresh, scoped permissions, and revoke flows end-to-end |

---

## `0.2` — Mobile Connect & Full Remote Access *(After `0.1`)*

- **Mobile app — Mobile Connect v2 MERGED on `main` (`fc026a8`, 2026-12-30):** responsive `< 768px` shell, QR+PIN pairing, Web Push/VAPID, PWA + Capacitor 6.2.4 Android shell (`apps/mobile`, `app.noodlecup.mobile`), `MIGRATION_018_SQL`. The held v3 refs (`mobile` / `c2cf985` & `e4d1c47`) are **superseded in full** (zero missing features) and kept HELD, unmerged, pending an explicit user decision. Remaining `0.2` mobile work: the bullets below.
- **Connecting environments:** Remote SSH runtime bootstrap (`~/.noodlecup/runtime`), remote git worktrees, port forwarding, remote preview URL rewriting, and optional `device_*` (ADB/mobile) bridge.
- **Full remote access (zero vendor cloud):** **T9.2** — self-hosted **Headscale** (`BSD-3-Clause`) mesh coordinator on the user's own server + Tailscale client compatibility (`--login-server`) + mesh-exposed `/mcp` with full OAuth 2.0 (`/.well-known/*`, PKCE `S256`, SHA-256 token hashes only).

---

## `0.2.5` — Brainstorm, Quota Scheduling & Model Benchmarks *(After `0.2`, Before `0.3`)*

- **Brainstorm module — SHIPPED (dual-surface, `971e18d` + `7f1c4b5`):** MIT **Excalidraw** (`@excalidraw/excalidraw@0.18.1`, lazy-loaded) scratchpad canvas + deterministic compiler (no raw layout JSON sent to LLMs) → decisions/tasks with calibrated **`~` P50–P90 token ranges**; standalone module + Right Panel companion, optimistic `version` 409 Reload, WS `brainstorm_updated`. Blueprint: [brainstorm-dual-surface-blueprint.md](brainstorm-dual-surface-blueprint.md) *(Shipped)*.
- **Benchmarks & 24-hour TTFT/traffic heatmap — SHIPPED:** Benchmarks module (`66ce05f`) + **Local Session Benchmarks & 24h heatmap** (`b240fc4`: 9 read-only local sources, honest `—` empty cells) + **thread ratings** feedback loop (`aac8c1b`).
- **Remaining `0.2.5` follow-ups (deferred):** weekly quota-reset **Calendar bin-packer** (visually bin-pack tasks inside remaining weekly budget, spill overflow into *next week*; weekly quota limits strip already shipped via `049778f`), optional tiny **live-turn micro-probes**, and the honestly out-of-scope `~/.cursor` / `~/.claude` schema checks.
- **Blueprint:** [brainstorm-quota-benchmark-blueprint.md](brainstorm-quota-benchmark-blueprint.md) *(canvas scope superseded & shipped; bin-packer/micro-probes remain Draft — Deferred)*.

---

## `0.3` — Agentic Orchestration Module *(Org-Style, After `0.2.5`)*

- **Org rules & guidelines:** Agents operate strictly under predefined roles, policies, permissions, budgets, and approval gates like an engineering organization.
- **Orchestration UI & workflows:** Surface the already-built M0 engines (`tickets`, `file_locks`, `handovers`, `checkpoints`, `conflict-radar`) in the console, plus multi-role sequence plans, dedicated test-agent & review gates, quota-aware routing, earned worktree auto-promotion, and future multi-user/org sync (`m0-blueprint.md` §8).

---

## Optional / Deferred Pipeline *(Implement Only If Triggered)*

Non-blocking candidates kept out of `0.1`–`0.3` critical path; each stays dormant until its real-world trigger fires, and requires a dedicated blueprint before implementation.

| Candidate | Status | Area | Trigger to Implement | Research / Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Obscura headless browser driver** (`Apache-2.0`, Rust + V8) | **Optional — Deferred** | `@noodlecup/browser` (`BrowserDriverRegistry`) | Heavy background JS scraping hits headless Chromium RAM/startup limits, batch-scraping pool is needed, or Chromium-free PDF / optional stealth transport is requested. Keep Electron `WebContentsView` & real Chrome primary. | [obscura-headless-browser-research.md](../notes/research/obscura-headless-browser-research.md) |
| **Transparency Monitor — Phase 2** (`egress_events` + host-wide listening ports + waterfall) | **Optional — Planned** | `packages/db/` (`MIGRATION_022_SQL`), `apps/server`, `apps/console` | After hands-on use of Phase 1 floating Overview popover (`0b04bad`), when structured outbound origin/byte logging, `ss -tunp` host-wide ports, or a top-level Monitor module are needed. | [workspace-overview-floating-tab-blueprint.md](workspace-overview-floating-tab-blueprint.md) |

---

## Active Reference Blueprints
- **Phase T9 (next `0.1` + `0.2` mesh bridge):** [phase-t9-backend-full-plan.md](phase-t9-backend-full-plan.md) + [phase-t9-frontend-ui-full-plan.md](phase-t9-frontend-ui-full-plan.md) (`T9.1`–`T9.5`)
- **Observability & deploy tools:** [observability-and-deploy-tools-blueprint.md](observability-and-deploy-tools-blueprint.md)
- **Provider Settings UI:** [t3-provider-settings-ui-blueprint.md](t3-provider-settings-ui-blueprint.md)
- **M0–M4 Org Vision:** [m0-blueprint.md](m0-blueprint.md)
