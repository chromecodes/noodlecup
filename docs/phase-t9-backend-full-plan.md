# Phase T9 — Full Backend Plan (T9.1–T9.5 + Developers Phase & `0.1` Additions)

**Status:** Draft for user review (**NO implementation edits yet**)
**Proposed executor:** `opencode` / `opencode/deepseek-v4.1-flash-free` (`variant: "max"`, `isolation: "worktree"`)
**Scope (strict, zero overlap with Frontend plan):** `packages/domain/**`, `packages/db/**`, `packages/browser/**`, `packages/plugin-sdk/**` *(new)*, `apps/server/**`, `apps/cli/**`.
**Do NOT modify:** `apps/console/**`, `apps/web/**`, `apps/desktop/**`, `apps/extension/**`, or held branches (`mobile`, `e4d1c47`).
**Consolidates:** Prior `docs/phase-t9-visuals-mesh-pr-watch-plugins-blueprint.md` (T9.1–T9.5) **+** all Developers-phase & `0.1` backend additions from `docs/roadmap.md`.

---

## 1. Mandatory Repo Rules & Security Invariants
1. **Zero SQL outside `packages/db/`** — ALL migrations, pragmas, read-only SQL checks, and repositories stay strictly inside `packages/db/src/`.
2. **Append-only migrations** — NEVER rewrite `MIGRATION_001_SQL`..`MIGRATION_009_SQL`. Append idempotent `MIGRATION_010_SQL` and record in `schema_migrations`.
3. **Zero secrets in SQLite, disk configs, logs, or API responses** — secret values live ONLY in `SecretStore`. Store key names, `secretRef` strings, or SHA-256 token hashes only.
4. **No shell interpolation** — always `spawn(cmd, args, { cwd })` (never `exec`, never `--force`, never `reset --hard`).
5. **Honest statuses** — missing CLIs (`headscale`, `tailscale`, `docker`, `kubectl`, `gh`) or optional DB drivers (`pg`, `mysql2`) return explicit honest status fields (`installed: false`, `available: false`, `driver_not_installed`, `skipped`), never fabricated results.
6. **License hygiene** — zero AGPL-3.0 code copied (**Headscale** is `BSD-3-Clause`; `agent-browser` patterns are `Apache-2.0`).

---

## 2. Database Schema — `MIGRATION_010_SQL` (`packages/db/`)

Append `MIGRATION_010_SQL` in `packages/db/src/migrations.ts` + matching Drizzle tables in `packages/db/src/schema.ts` + repositories in `packages/db/src/repositories.ts`:

1. **`mesh_settings`** *(T9.2)*: `id`, `mode` (`local_only` | `tailscale_saas` | `headscale_self_hosted`), `headscale_submode` (`managed` | `external`), `login_server_url`, `base_domain`, `embedded_derp_enabled`, `derp_port`, `expose_mcp`, `updated_at`
2. **`mesh_nodes`** *(T9.2)*: `id`, `node_key`, `name`, `dns_name`, `ips_json`, `user_label`, `online`, `last_seen_at`, `synced_at`
3. **`mcp_oauth_clients`** *(T9.2)*: `id`, `name`, `redirect_uris_json`, `scopes_json`, `created_at`, `revoked_at`
4. **`mcp_oauth_tokens`** *(T9.2)*: `id`, `client_id`, `token_hash` (`UNIQUE` SHA-256 only!), `kind` (`access` | `refresh`), `scopes_json`, `expires_at`, `revoked_at`, `created_at`
5. **`pr_watches`** *(T9.3)*: `id`, `actor_id`, `thread_id`, `project_id`, `repository`, `pr_number`, `url`, `until_state` (`checks` | `merged`), `status` (`watching` | `completed` | `paused`), `last_checks_state`, `last_review_count`, `last_comment_count`, `last_mergeable`, `last_pr_state`, `last_checked_at`, `poll_interval_ms`, `created_at`, `updated_at`
6. **`installed_plugins`** *(T9.4)*: `id`, `name`, `version`, `source_type` (`local` | `git` | `marketplace`), `source_ref`, `install_path`, `manifest_json`, `trust_level` (`declarative` | `code`), `permissions_json`, `enabled`, `approved`, `installed_at`, `updated_at`
7. **`plugin_marketplaces`** *(T9.4)*: `id`, `name`, `index_url`, `enabled`, `last_synced_at`, `created_at`
8. **`thread_mcp_overrides`** *(T9.5)*: `PRIMARY KEY (thread_id, server_id)`, `enabled` (`NULL` = inherit, `0` = off, `1` = on), `allowed_tools_json` (nullable), `denied_tools_json` (nullable), `updated_at`
9. **`api_collections` & `api_requests`** *(Developers Phase)*: saved HTTP requests (`id`, `project_id`, `collection_id`, `name`, `method`, `url`, `headers_json` [key names + optional `secretRef`, never raw secret values!], `body`, `last_status`, `last_latency_ms`, `created_at`, `updated_at`)
10. **`test_runs`** *(Agentic Testing)*: `id`, `project_id`, `thread_id`, `kind` (`preview_verify` | `a11y` | `playwright` | `checks` | `deploy_smoke` | `perf`), `status` (`passed` | `failed` | `skipped`), `summary_json`, `artifact_ids_json`, `duration_ms`, `created_at`

---

## 3. Core T9 Deliverables (From Prior Blueprint)

### T9.1 — Dedicated `html_preview` / `html_render` MCP Tools
- Store immutable HTML artifacts (`<= 512 KB`) and rendered PNGs under `<NOODLECUP_HOME>/artifacts/` (`0o600`), traversal-safe.
- MCP tools: `html_preview({ html?, filePath?, title?, heightPx?, threadId? })` and `html_render({ artifactId?, html?, filePath?, width?, height?, fullPage?, allowExternal? })`.
- Route: `GET /api/artifacts/:id` and `GET /api/artifacts/:id/image` with strict CSP:
  `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-ancestors 'self'`.
- Emits `thread_event` `{ type: "html_artifact", artifactId, title, previewUrl, heightPx }`.

### T9.2 — Self-Hosted Mesh (**Headscale**) + Tailnet-Exposed `/mcp` with OAuth 2.0
- **Headscale (`BSD-3-Clause`):** replaces only the Tailscale coordination plane; data plane remains peer-to-peer WireGuard E2EE with official Tailscale clients (`--login-server https://<user-domain>`).
- **3 Modes:** `local_only` · `tailscale_saas` · `headscale_self_hosted` (**managed sidecar** via `spawn("headscale", ["serve"], ...)` OR **external URL** with API key in `SecretStore` under `mesh:headscale:api_key`).
- **New module `apps/server/src/runtime/connections/headscale-service.ts`:**
  - Config/HuJSON ACL generator + optional embedded DERP (`udp/3478`) + Docker Compose VPS template generator.
  - Manage users/nodes, mint single-use/reusable **pre-auth keys** (returned once, never logged), generate `tailscale up --login-server <url> --authkey <key>` and mobile QR payload.
  - Honest `installed: false` when `headscale` binary is absent.
- **OAuth 2.0 Authorization Server (`apps/server/src/runtime/mcp-oauth-server.ts`) for `/mcp`:**
  - `GET /.well-known/oauth-protected-resource`
  - `GET /.well-known/oauth-authorization-server`
  - `POST /oauth/register` (dynamic client registration)
  - `GET /oauth/authorize` + `POST /oauth/authorize` (consent approval)
  - `POST /oauth/token` (`authorization_code` w/ PKCE `S256`, `refresh_token` rotation)
  - `GET /api/mcp/oauth/clients`, `DELETE /api/mcp/oauth/clients/:id` (revoke)
  - Access/refresh tokens stored **only as SHA-256 hashes**; updates `http-guards.ts` allowed `Host`/`Origin` dynamically from `mesh_settings` (never unauthenticated `0.0.0.0`!).
  - Keeps existing loopback bearer-token mode (`NOODLECUP_EXPOSE_MCP=1`) backwards-compatible.
- **REST routes:** `GET/PUT /api/mesh/settings`, `GET /api/mesh/status`, `GET /api/mesh/nodes`, `POST /api/mesh/headscale/preauth-key`, `GET /api/mesh/headscale/compose-template`, `POST /api/mesh/headscale/{start,stop}`.

### T9.3 — PR Watch Push Wakeups
- **New module `apps/server/src/runtime/pr-watcher.ts`:**
  - Adaptive polling loop (`60s → 180s`, paused in `NODE_ENV=test`) via `spawn("gh", ["pr", "view", "--json", ...], { cwd })`.
  - Optional `POST /api/webhooks/github` verified with `X-Hub-Signature-256` HMAC-SHA256 (`timingSafeEqual`, secret in `SecretStore`).
  - State-transition diffing (no duplicate wakeups; ignores old comments after baseline snapshot) waking `thread_id` on: checks failed/passed, new comments/reviews, conflicts, merge/close.
  - Broadcasts WS `{ type: "pr_watch_updated", watch }`.
- **MCP tools (`noodlecup-devtools`):** `watch_pull_request`, `unwatch_pull_request`, `list_watched_pull_requests`.
- **REST routes:** `GET/POST /api/pr-watches`, `DELETE /api/pr-watches/:id`, `POST /api/pr-watches/:id/check-now`.

### T9.4 — Self-Building Plugin SDK & Marketplace (Safe-by-Default)
- **New workspace `packages/plugin-sdk/` (`@noodlecup/plugin-sdk`):** `PluginManifestSchema`, pure SDK context types, explicit permission allowlist (`ui:module`, `ui:panel`, `mcp:register`, `skill:provide`, `api:routes`, `fs:project`), `trustLevel: "declarative" | "code"`.
- **Server modules (`apps/server/src/runtime/plugins/`):**
  - `plugin-loader.ts`: validates manifest via Zod, activates `declarative` plugins (SKILL.md + MCP entry + UI metadata, zero host JS!), blocks `code` plugins until explicit `approved === 1` + audit log.
  - `plugin-marketplace.ts`: local dir, Git clone (`spawn("git", ["clone", "--depth=1", url, dest])`), and HTTPS JSON index URL; stages without auto-run.
  - `plugin_scaffold` MCP tool + built-in `noodlecup-plugin-author/SKILL.md` (BB self-building loop with human approval).
- **REST routes:** `GET /api/plugins`, `POST /api/plugins/install`, `POST /api/plugins/:id/{approve,enable,disable}`, `DELETE /api/plugins/:id`, `GET /api/plugins/:id/skill`, `GET/POST /api/plugins/marketplaces`, `DELETE /api/plugins/marketplaces/:id`, `POST /api/plugins/marketplaces/:id/sync`.

### T9.5 — Per-Thread MCP Tool Overrides
- Extend `apps/server/src/runtime/mcp-gateway.ts` with pure `resolveEffectiveMcpPolicy(global, project, threadOverride)`:
  - Writes thread-scoped `0600` config `<home>/mcp/session-<profile>-<threadId>.json` **only when overrides exist**.
  - Reuses shared config when no overrides exist.
- **REST routes:** `GET /api/threads/:id/mcp-overrides`, `PUT /api/threads/:id/mcp-overrides/:serverId`, `DELETE /api/threads/:id/mcp-overrides/:serverId`.

---

## 4. Developers Phase & `0.1` Additions

### D1 — IDE Connect Upgrade (`apps/server/src/runtime/open-in-app.ts` + `app.ts`)
- Extend `POST /api/projects/:id/open-in` to accept optional `{ app, path?, line?, column? }` (traversal-safe inside project root; passes `-g file:line:col` for VS Code/Cursor, `file:line:col` for Zed).
- Add `POST /api/threads/:id/open-in` resolving the thread's active worktree/project root + optional `path`/`line`/`column`.

### D2 — Project File Read Seam + Auto-Detect Dev Scripts + Port Killer
- `GET /api/projects/:id/file?path=...`: text-only, traversal-safe, bounded `<= 512 KB`, **denylist** for `.env*`, `*.pem`, `*.key`, `secrets.enc`, `mcp-auth.json`, `id_rsa*` (returns `403` honest message).
- `GET /api/projects/:id/dev-scripts`: parses `package.json` `scripts`, `Makefile` targets, and `docker-compose.yml` service names (read-only, never executes).
- `POST /api/services/kill-port`: explicit loopback port kill (requires `{ port, confirm: true }`, validates PID ownership, audit-logged).

### D3 — API Request Collections (Postman-lite)
- REST: `GET/POST /api/api-collections`, `DELETE /api/api-collections/:id`, `GET/POST/PATCH/DELETE /api/api-requests[/:id]`, `POST /api/api-requests/:id/run` (reuses `http_request` SSRF/allowlist + `SecretStore` header ref injection, records `lastStatus` + `lastLatencyMs`, never echoes secrets!).

### D4 — Docker Compose & Kubernetes Read-Mostly Tools
- Add to `noodlecup-devtools-mcp` (+ REST `/api/infra/{docker-compose,k8s}`):
  - `docker_compose_status` (read-only `spawn("docker", ["compose", "ps", "--format", "json"])`), `docker_compose_action` (gated `up`/`down`/`restart` requiring `confirm: true`).
  - `k8s_pods`, `k8s_logs`, `k8s_events`, `k8s_rollout_status` via `spawn("kubectl", args)` (honest `available: false` when `kubectl` missing; zero shell interpolation).

### D5 — Perf / Benchmarks, Real-Browser `deploy_smoke` & Test Run History
- Add `browser_perf_metrics` to `packages/browser/src/mcp-server.ts` (Navigation Timing, TTFB, DOMContentLoaded, load, LCP/CLS if available, resource count/transfer bytes — honest `null` when unsupported).
- Wire `deploy_smoke` `checkBrowser: true` to real `@noodlecup/browser` console/network/root-mount check when available (still honest `skipped` when absent).
- Persist runs from `preview_verify`, `a11y`, `run_checks`, `playwright`, `deploy_smoke`, and `perf` into `test_runs`; expose `GET /api/test-runs?projectId=&kind=&limit=` and `POST /api/test-runs/run`.

### D6 — Expanded App Integration Presets (`apps/server/src/runtime/mcp-presets.ts`)
- Add curated presets (metadata + required secret key names only — zero bundled vendor code):
  - **Comms & Productivity:** `google-calendar`, `notion`, `slack`, `discord`, `gmail`, `jira`
  - **Infra & Observability:** `kubernetes`, `prometheus-grafana`
- **External DB drivers note:** keep `pg`/`mysql2` as optional dynamic imports returning honest `driver_not_installed` (no forced heavy bundle bloat unless user opts in).

### D7 — Update Built-in `SKILL.md` Playbooks & `@noodlecup/cli`
- Add concise docs for new tools in `noodlecup-devtools/SKILL.md` and `noodlecup-browser/SKILL.md`.
- Add `noodlecup mesh status` and `noodlecup pr watches` read-only CLI subcommands.

### D8 — Optional `tmux` Session Backend & Background Process / Memory Monitor
- **Design decision:** Keep existing `pty-bridge.py` (`TerminalManager`) and `ServiceManager` as the default portable engine, and add **`tmux` as an opt-in persistence backend** (`backend: "pty" | "tmux"` when `tmux` is installed — verified `tmux 3.6` on Linux; honest `tmuxAvailable: false` fallback when absent or on Windows).
- **Isolated `tmux` socket:** Always run `spawn("tmux", ["-L", "noodlecup", ...])` (dedicated socket so Noodlecup never clutters or kills the user's personal `tmux` sessions; zero shell interpolation!).
- **Session naming & persistence:** Name sessions `nc-<kind>-<id>` (`term` / `service`). Background processes and terminals survive **server/Electron restarts** AND remain directly inspectable/attachable from the user's own shell (`tmux -L noodlecup attach -t <name>`).
- **Real PID-tree memory & CPU monitor (`apps/server/src/runtime/process-monitor.ts`):**
  - Collects honest **recursive child-process tree** RSS memory (`MB`), CPU %, uptime, and child count per terminal / managed service / `tmux` pane PID (Linux `/proc` with `ps` fallback; returns `null` when unavailable — never fabricated!).
  - Aggregates system summary: `{ activeCount, totalRssBytes, hostTotalMemBytes, hostFreeMemBytes, tmuxAvailable }`.
- **REST endpoints & MCP tool:**
  - `GET /api/processes` → unified list of all running background processes (managed services + detached terminals + Noodlecup `tmux` sessions) with `id`, `kind`, `label`, `backend`, `pid`, `childCount`, `rssBytes`, `cpuPct`, `startedAt`, `attachCommand`, `status`.
  - `GET /api/processes/:id/output?lines=200` → read recent scrollback / `tmux capture-pane -p -t <name> -S -<lines>`.
  - `POST /api/processes/:id/kill` → stop cleanly (`SIGTERM` → timeout → `SIGKILL` / `tmux kill-session`), audit-logged, requires explicit `{ confirm: true }`.
  - Add read-only `processes_list` (plus `process_read`) tool to `noodlecup-devtools-mcp` so agents can check runaway builds/dev servers and memory load too.

---

## 5. Verification Criteria
1. `pnpm -r build` & `pnpm -r typecheck` → exit `0` across all workspaces (including new `@noodlecup/plugin-sdk`).
2. `pnpm test` → ALL suites green (new tests for `artifacts`, `headscale-service`, `mcp-oauth-server`, `pr-watcher`, `plugin-loader`, `plugin-marketplace`, `thread-mcp-overrides`, `open-in-app` `file:line`, `file-reader` secret denylist, `dev-scripts`, `api-requests`, `k8s`/`docker-compose` mocks, `browser_perf_metrics`, `process-monitor` + `tmux` backend fallback).
3. Zero SQL outside `packages/db/`, zero shell interpolation, zero secrets in SQLite/audit/logs, zero conflict markers.
4. Clean commit on worktree branch (do NOT push/merge to `main` without review).
