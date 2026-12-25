# Phase T4–T7 Backend — Tools, Connections, Secrets, DB, Services & Scheduler Blueprint

**Status:** Approved for parallel worktree execution (**Track A — Backend**)
**Target agent:** `opencode` / `opencode/deepseek-v4.1-flash-free` (`variant: "max"`)
**Scope (strict, zero overlap with Track B):** `packages/domain/**`, `packages/db/**`, `packages/browser/**`, `apps/server/**`, `apps/cli/**`.
**Do NOT modify:** `apps/console/**`, `apps/desktop/**`, `apps/web/**`, `apps/extension/**`, or held branches (`mobile`, `e4d1c47`).

---

## 1. Mandatory Repo Rules
1. **Zero SQL outside `packages/db/`** — all schema, migrations, repositories, and read-only SQL validation live strictly in `packages/db/src/`.
2. **Append-only migrations** — NEVER rewrite `MIGRATION_001_SQL`..`MIGRATION_007_SQL`. Add idempotent `MIGRATION_008_SQL` + idempotent `ensureMcpServerColumns(db)` in `packages/db/src/client.ts`.
3. **Zero secrets in SQLite, disk configs, logs, or API responses** — secret values live ONLY in `SecretStore` (keychain → AES-256-GCM fallback). Store key names / `secretRef` strings only.
4. **No shell interpolation** — always use `spawn(cmd, args, { cwd })` (never `exec`, never `--force`, never `reset --hard`).
5. **Honest metrics & errors** — never fabricate rows, statuses, latencies, tokens, or driver availability. Missing external CLIs (`docker`, `tailscale`, `gh`, `ssh`) or optional DB drivers (`pg`, `mysql2`) must return explicit honest status fields (`available: false`, `installed: false`, `driver_not_installed`, `skipped`).
6. **Zero AGPL-3.0 code copied.**
7. **Leave clean commit on your worktree branch** (do NOT push or merge into `main`).

---

## 2. Shared Data & REST Contract (Mirrored Verbatim by Track B Frontend)

### 2.1 `packages/domain/src/schemas.ts` Additions

1. **Extend `McpServerRecordSchema`, `CreateMcpServerSchema`, `PatchMcpServerSchema`:**
   - Add optional/defaulted fields:
     - `headerNames: string[]` (default `[]`, key names only — never values)
     - `headerValues?: Record<string, string>` (write-only on Create/Patch, empty string deletes ref)
     - `oauthClientId: string | null` (default `null`)
     - `oauthClientSecret?: string` (write-only on Create/Patch, stored in `SecretStore`)
     - `oauthScopes: string[]` (default `[]`)
     - `oauthAuthUrl: string | null` (default `null`)
     - `oauthTokenUrl: string | null` (default `null`)
     - `oauthConnected: boolean` (default `false`)
     - `allowedTools: string[] | null` (default `null`; `null` = all allowed)
     - `deniedTools: string[]` (default `[]`)
2. **`McpPresetRecord`:** `{ id, name, description, category, transport: "stdio"|"http", command: string|null, args: string[], url: string|null, envNames: string[], headerNames: string[], docsUrl: string|null }`
3. **`McpImportCandidate`:** `{ source: "claude"|"codex"|"gemini"|"opencode", name, transport: "stdio"|"http", command: string|null, args: string[], url: string|null, envNames: string[], headerNames: string[], alreadyExists: boolean }`
4. **`McpExposeStatus`:** `{ enabled: boolean, url: string, toolCount: number, tokenConfigured: boolean }`
5. **`SecretRequestRecord`:** `{ id, actorId, threadId: string|null, label, reason, envName: string|null, targetScope: "mcp_env"|"mcp_header"|"global"|"database"|"project", targetId: string|null, status: "pending"|"fulfilled"|"cancelled", createdAt: number, resolvedAt: number|null }`
6. **`SshHostRecord`:** `{ id, actorId, label, alias: string|null, hostname, user: string|null, port: number, identityNote: string|null, remoteRuntimeDir: string|null, enabled: boolean, createdAt: number, updatedAt: number }`
   - `SshConfigAlias`: `{ alias, hostname: string|null, user: string|null, port: number|null }`
   - `SshTestResult`: `{ ok: boolean, latencyMs: number, hostname: string|null, error: string|null }`
7. **`TailscaleStatus`:** `{ installed: boolean, loggedIn: boolean, self: { name: string, dnsName: string|null, ips: string[] } | null, peers: Array<{ name: string, dnsName: string|null, ips: string[], online: boolean, os: string|null }>, serveUrl: string|null, error: string|null }`
8. **`DbConnectionEngine`:** `"sqlite" | "postgres" | "mysql"`
   - **`DbConnectionRecord`:** `{ id, actorId, projectId: string|null, label, engine, host: string|null, port: number|null, databaseName: string|null, filePath: string|null, sslMode: string|null, hasSecret: boolean, readOnly: true, enabled: boolean, createdAt: number, updatedAt: number }`
   - Create/Patch accepts write-only `secretValue?: string` (DSN or password → stored in `SecretStore` under `db:<id>:dsn`, never persisted in SQLite).
   - `DbTestResult`: `{ ok: boolean, engine, status: "connected"|"driver_not_installed"|"error", tables?: string[], error: string|null, latencyMs: number }`
9. **`ServiceInstanceRecord`:** `{ id, actorId, projectId: string|null, name, command, args: string[], cwd: string|null, port: number|null, autoRestart: boolean, status: "stopped"|"running"|"errored", pid: number|null, lastExitCode: number|null, createdAt: number, updatedAt: number }`
10. **`ScheduledTaskRecord`:** `{ id, actorId, projectId: string|null, threadId: string|null, name, prompt, cronExpression: string|null, runAt: number|null, enabled: boolean, lastRunAt: number|null, lastStatus: "ok"|"error"|null, lastError: string|null, nextRunAt: number|null, createdAt: number, updatedAt: number }`
11. **`TerminalSessionRecord`:** `{ id, termId, projectId: string|null, threadId: string|null, cols: number, rows: number, pid: number|null, alive: boolean, exitCode: number|null, createdAt: number }`

### 2.2 REST Endpoints (`apps/server/src/app.ts`)

| Group | Method & Path | Notes |
|---|---|---|
| **MCP Presets** | `GET /api/mcp/presets` | Curated templates (GitHub, Linear, Sentry, Supabase, Vercel, Cloudflare, Postgres, Playwright) |
| **MCP Import** | `POST /api/mcp/import-preview` | Structural parse of host Claude/Codex/Gemini/OpenCode configs — **zero raw secrets / zero `mcp-auth.json`** |
| **MCP Import** | `POST /api/mcp/import` | Body `{ candidates: McpImportCandidate[] }` — creates disabled-or-enabled server entries (names/args/url/envNames only) |
| **MCP OAuth** | `POST /api/mcp/servers/:id/oauth/status` | Updates `oauthConnected` metadata / tests stored token ref |
| **MCP OAuth** | `DELETE /api/mcp/servers/:id/oauth` | Clears `mcp:<id>:oauth:*` secrets & sets `oauthConnected = false` |
| **Expose `/mcp`** | `GET /api/mcp/expose` | Returns `McpExposeStatus` (never returns raw token) |
| **Expose `/mcp`** | `POST /api/mcp/expose/rotate-token` | Rotates CSPRNG bearer token in `SecretStore`; returns `{ ok: true, token }` once |
| **Secret Requests** | `GET /api/secrets/requests` | Optional `?status=pending` |
| **Secret Requests** | `POST /api/secrets/requests` | Creates pending request (also callable by MCP) |
| **Secret Requests** | `POST /api/secrets/requests/:id/fulfill` | Body `{ value: string }` — writes to `SecretStore`, marks `fulfilled`, never echoes value |
| **Secret Requests** | `POST /api/secrets/requests/:id/cancel` | Marks `cancelled` |
| **SSH Hosts** | `GET / POST /api/connections/ssh` | CRUD |
| **SSH Hosts** | `PATCH / DELETE /api/connections/ssh/:id` | CRUD |
| **SSH Config** | `GET /api/connections/ssh/config-aliases` | Parses `~/.ssh/config` `Host` blocks only (never private keys!) |
| **SSH Test** | `POST /api/connections/ssh/:id/test` | `spawn("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", target, "echo ok"])` |
| **SSH Exec** | `POST /api/connections/ssh/:id/exec` | Body `{ command: string, args?: string[], timeoutMs?: number }` — loopback/explicit user action, timeout-bounded |
| **Tailscale** | `GET /api/connections/tailscale/status` | `spawn("tailscale", ["status", "--json"])`; graceful `{ installed: false, ... }` |
| **Tailscale** | `POST /api/connections/tailscale/serve` | Opt-in `tailscale serve` HTTPS MagicDNS proxy (explicit body `{ port?: number, confirm: true }`) |
| **Tailscale** | `POST /api/connections/tailscale/serve/off` | Disables `tailscale serve` |
| **Databases** | `GET / POST /api/connections/databases` | Read-only DB registry; `secretValue` stored in `SecretStore` |
| **Databases** | `PATCH / DELETE /api/connections/databases/:id` | Deletes `SecretStore` ref on DELETE |
| **Databases** | `POST /api/connections/databases/:id/test` | Real SQLite schema probe; Postgres/MySQL honest `driver_not_installed` unless `pg`/`mysql2` resolvable |
| **Services** | `GET / POST /api/services` | Managed local services CRUD |
| **Services** | `DELETE /api/services/:id` | Stops if running & removes |
| **Services** | `POST /api/services/:id/start` | Starts child process with ring-buffer log capture |
| **Services** | `POST /api/services/:id/stop` | Stops cleanly (`SIGTERM` → timeout → `SIGKILL`) |
| **Services** | `POST /api/services/:id/restart` | Stop + start |
| **Services** | `GET /api/services/:id/logs` | `?lines=100` from ring buffer |
| **Schedules** | `GET / POST /api/schedules` | Scheduled task CRUD |
| **Schedules** | `PATCH / DELETE /api/schedules/:id` | CRUD |
| **Schedules** | `POST /api/schedules/:id/run-now` | Triggers immediately |
| **Terminals** | `GET / POST /api/terminals` | Detached PTY management (backs `@noodlecup/cli` `noodlecup pane`) |
| **Terminals** | `GET / DELETE /api/terminals/:id` | Inspect / kill |
| **Terminals** | `POST /api/terminals/:id/resize` | Body `{ cols, rows }` |

---

## 3. DB Layer (`packages/db/`)
- Append `MIGRATION_008_SQL` in `packages/db/src/migrations.ts` creating `ssh_hosts`, `db_connections`, `service_instances`, `scheduled_tasks`, `secret_requests` with indexes.
- Add matching Drizzle definitions in `packages/db/src/schema.ts`.
- Add `ensureMcpServerColumns(db)` in `packages/db/src/client.ts` adding `header_names_json`, `oauth_client_id`, `oauth_scopes_json`, `oauth_auth_url`, `oauth_token_url`, `oauth_connected`, `allowed_tools_json`, `denied_tools_json` idempotently (called inside `migrate(db)`).
- Add repositories in `packages/db/src/repositories.ts`: `SshHostsRepository`, `DbConnectionsRepository`, `ServiceInstancesRepository`, `ScheduledTasksRepository`, `SecretRequestsRepository`, and extend `McpServersRepository`.
- Update `packages/db/src/readonly.ts`: export `validateReadonlySql(sql: string)` and clean error/limit helpers reusable for SQLite, Postgres, and MySQL read-only checks.

---

## 4. Server Runtime Modules (`apps/server/src/runtime/`)
1. **`mcp-gateway.ts`:**
   - Secret refs: `mcp:<id>:header:<NAME>`, `mcp:<id>:oauth:client_secret`, `mcp:<id>:oauth:access_token`.
   - `buildSessionConfig`: emit HTTP `headers` as `${NAME}` placeholders, inject values strictly via child env; filter probe/metadata results by `allowedTools` / `deniedTools`.
   - `mcp-presets.ts`: curated static registry (8 presets).
   - `mcp-importer.ts`: safe structural parser for Claude/Codex/Gemini/OpenCode configs (explicitly rejects/skips `mcp-auth.json` and strips literal secret env/header values, keeping only key names).
2. **`secret-requests.ts`:**
   - Coordinates `secret_requests` rows + `SecretStore` fulfillment + WS broadcast `{ type: "secret_request_updated", request }` (no secret value ever broadcast!).
3. **`connections/ssh-manager.ts`:**
   - `~/.ssh/config` alias parser (never reads `IdentityFile` contents!), `spawn("ssh", ...)` health test and bounded non-interactive exec.
4. **`connections/tailscale-service.ts`:**
   - `spawn("tailscale", ["status", "--json"])`, opt-in `serve` / `serve --off` with explicit confirmation.
5. **`service-manager.ts`:**
   - Spawns managed local service commands (`spawn(cmd, args, { cwd })`, no shell), tracks PID/status/exit code, keeps bounded stdout/stderr ring buffer (default 500 lines), cleans up on server close.
6. **`scheduler.ts`:**
   - Pure cron expression parser/matcher (`parseCronField`, `matchesCron`, `computeNextRunAt`) with colocated tests (`scheduler.test.ts`).
   - Timer loop (disabled by default in `NODE_ENV=test` unless explicitly started) firing `schedule_triggered` WS events and optionally posting the prompt into `threadId` if present.
7. **`terminal-manager.ts`:**
   - Registry for detached PTY sessions wrapping existing `pty-bridge.py` logic so REST `/api/terminals` and WS clients can attach/detach without killing the PTY on socket close.
8. **`devtools-mcp-server.ts` upgrades:**
   - Expand `git_pr`: add `ci_logs`, `ci_rerun`, `pr_create`, `pr_merge` (requires `confirm: true`), `link_issue` via `spawn("gh", args, { cwd })`.
   - Upgrade `http_request`: support explicit `allowedOrigins` + optional `headerSecretRefs` resolved from `SecretStore` (never echoed).
   - Upgrade `deploy_smoke`: optional `checkBrowser: true` hook (runs console/network check when browser CDP/Playwright is available, otherwise returns honest `browserCheck: "skipped"`).
   - Add MCP tools: `request_secret`, `service_control` (`list|start|stop|restart|logs`), `docker_status`, `docker_logs`, `schedule_task` (`list|create|cancel`).
   - Keep `db_schema` / `db_query_readonly` supporting `connectionId` (SQLite live; Postgres/MySQL honest `driver_not_installed` when driver unavailable).
9. **Built-in `SKILL.md` updates:** concisely list the new tools in `apps/server/skills/noodlecup-devtools/SKILL.md` and `packages/browser/skills/noodlecup-browser/SKILL.md`.

---

## 5. Browser Upgrades (`packages/browser/`)
1. **`packages/browser/src/snapshot-refs.ts` (+ `snapshot-refs.test.ts`):**
   - Pure helper building compact accessibility-style snapshots with ephemeral `@e1`, `@e2`, ... element refs (invalidated on navigation), keeping token output tight (`vercel-labs/agent-browser` Apache-2.0 clean-room pattern — zero AGPL code!).
2. **`packages/browser/src/mcp-server.ts`:**
   - Add `compact` + ref lookup support on `browser_snapshot` / `browser_click` / `browser_type` / `browser_select`.
   - Add `browser_webmcp_list` and `browser_webmcp_call` tools probing `navigator.modelContext` cleanly (honest empty array when unsupported by the page).
   - Update `packages/browser/src/mcp-server.test.ts` tool count assertion accordingly.

---

## 6. Verification Criteria (Mandatory Before Finishing)
1. `pnpm -r build` (all 10 workspaces) → exits `0`
2. `pnpm -r typecheck` → exits `0`
3. `pnpm test` → ALL Vitest suites green (including new tests for `mcp-importer`, `scheduler`, `ssh-manager`, `tailscale-service`, `service-manager`, `secret-requests`, `snapshot-refs`, `db/readonly`, and `server.test.ts` routes)
4. Zero SQL outside `packages/db/`: `git diff -- ':(exclude)packages/db/*' ':(exclude)docs/*' | grep -nE '^\+.*\b(CREATE TABLE|ALTER TABLE|INSERT INTO|DELETE FROM)\b'` → 0 matches
5. Zero conflict markers & zero obvious secrets in diff
6. Clean commit on your worktree branch (`git status -s` empty). Do NOT push or merge to `main`.
