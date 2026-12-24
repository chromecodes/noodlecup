# Phase T3 — Backend, Deploy, Memory & 3-Primitive CLI Blueprint

**Status:** Implemented & verified — P2 complete (`noodlecup-devtools` 12-tool MCP, `MIGRATION_007_SQL` `project_memories` + secret guard + Settings → Memory UI, 3-primitive `apps/cli` `noodlecup` CLI)
**Sources:** `notes/research/tool_and_mcp.md`, `AGENTS.md`.

---

## 1. Goal

Equip agents with **token-saving, high-leverage backend & deployment bundle tools** (replacing brittle raw bash loops), add **persistent project memory** (bb strength), and expose a clean **3-primitive local CLI / socket API** (`layout` / `pane` / `agent`, Herdr strength) suited for Arch/Omarchy tiling workflows and multi-machine automation.

---

## 2. Exact Deliverables

### 2.1 DevTools & Verification MCP Server (`apps/server/src/runtime/devtools-mcp-server.ts`)
Registered automatically inside T1's Unified MCP Gateway (toggleable in Settings → Tools):

| Tool | Purpose & Safety Guardrail |
|---|---|
| **`run_checks`** | Runs project `build` / `typecheck` / `test` / `lint` via `spawn` (no shell interpolation); returns **ONLY summary counts + parsed file:line errors** (caps huge stdout to save massive tokens!). |
| **`logs_tail`** | Reads the last N lines of ring-buffered stdout/stderr from Noodlecup-managed dev/server processes (with optional level/regex filter). |
| **`service_status`** | Reports listening local dev ports and owning PIDs/commands (prevents stale-worktree-server bugs like old `:4317`/`:5173`!). Optional `restart` scoped strictly to Noodlecup-managed processes. |
| **`db_schema`** | Inspects table/column/index metadata of a configured local SQLite/Postgres DB (read-only). |
| **`db_query_readonly`** | Executes a query inside a **strict read-only transaction** (`PRAGMA query_only = ON` / `BEGIN READ ONLY`), row limit cap (`≤ 100`), rejects mutating keywords, never exposes credentials. |
| **`http_request`** | Hits a local/allowlisted staging URL (`method`, `path`, `headers?`, `body?`), returns status, latency ms, response headers, and bounded JSON/text body (blocks credential leaks in headers). |
| **`env_check`** | Compares `.env.example` keys against `.env` / process env — reports **`present` / `missing` key NAMES ONLY, zero secret values ever returned or logged!** |
| **`git_pr`** | Safe `spawn("git"|"gh", args)` wrapper: inspect PR status, CI checks, review comments, and open draft PRs (no `--force`, never auto-merge). |
| **`deploy_smoke`** | Reuses `@noodlecup/browser` to load a preview/staging URL (e.g. Vercel preview), verifies HTTP 200, non-empty root render, and zero console/network errors. |

Accompanied by crisp 1-line built-in `apps/server/skills/noodlecup-devtools/SKILL.md`.

### 2.2 Persistent Project Memory (`packages/db/` + MCP + Console)
- **`MIGRATION_007_SQL`:** `project_memories` table (`id PK`, `actor_id`, `scope` `project|global`, `project_id NULL`, `title`, `summary`, `body`, `tags_json`, `source_thread_id NULL`, `created_at`, `updated_at`). Zero SQL outside `packages/db/`.
- **Secret guard:** reject writes matching common secret prefixes (`sk-`, `ghp_`, `AIza`, `nvapi-`, private key headers) with clear `400` error before storing.
- **MCP tools:** `memory_search` (FTS/substring, returns short summaries only!), `memory_get` (progressive disclosure for full body), `memory_save` (durable lessons only).
- **REST routes:** `GET/POST /api/memories`, `GET/PATCH/DELETE /api/memories/:id`.
- **Console UI:** lightweight Memory view/tab (or Vault/Settings sub-view) to inspect, edit, and delete saved project learnings — strict 3-tone OKLCH zinc, zero hex.

### 2.3 3-Primitive Local CLI & Socket API (Herdr Style — `apps/cli/`)
Expose a tiny, scriptable **`noodlecup`** CLI talking to the running server over loopback HTTP/WS (token-authenticated via `SecretStore` / `0600` local socket file):
1. **`layout`** — `noodlecup layout status | module <id> | nav <open|close|toggle> | sub <open|close|toggle>`
2. **`pane`** (terminal) — `noodlecup pane list | open | send <id> <text> | read <id> | close <id>`
3. **`agent`** (thread) — `noodlecup agent list | start <prompt> | tell <id> <text> | status <id> | wait <id> | logs <id>`

Pairs cleanly with **optional detached PTY session survival** (allow terminal sessions in `terminal-manager.ts` to persist across UI reloads/disconnects behind an opt-in flag, reattaching via ring buffer replay!).

### 2.4 Opt-in OS Screen Capture (Deferred Optional Sub-Task)
- Electron `desktopCapturer` single-frame opt-in capture (explicit user click + OS permission dialog — never silent background capture!). Keep gated off by default until requested.

---

## 3. Security & Invariants

1. Zero SQL outside `packages/db/`; append `MIGRATION_007_SQL` without rewriting `001..006`.
2. `db_query_readonly` enforces engine-level read-only transactions + row caps.
3. `env_check` NEVER returns env var values — names & booleans only.
4. `memory_save` blocks credential-shaped strings.
5. `git_pr` / `run_checks` always use `spawn(bin, args, { cwd })` arrays (zero shell interpolation).
6. CLI/socket API is loopback-only and authenticated (`0600` token file).

---

## 4. Verification Criteria

- [ ] `run_checks` parses real TypeScript/Vitest failure lines and truncates huge clean logs.
- [ ] `db_query_readonly` allows `SELECT` (capped at 100 rows) and rejects `INSERT`/`UPDATE`/`DELETE`/`DROP` at the SQLite engine level (`PRAGMA query_only = ON`).
- [ ] `env_check` verifies missing vs. present keys without returning any value (asserted in test!).
- [ ] `memory_save` rejects secret-shaped inputs; `memory_search` → `memory_get` progressive disclosure round-trips cleanly.
- [ ] `noodlecup` CLI exercises `layout`, `pane`, and `agent` commands against a live test server.
- [ ] `pnpm -r build && pnpm -r typecheck && pnpm test` green across all workspaces.
