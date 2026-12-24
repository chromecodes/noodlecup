# Phase T1 — Unified MCP Gateway, Pi `mcpConfigPath` & Built-in Skills Blueprint

**Status:** Shipped — P0 implemented & verified (unlocks **30 MCP tools** across `@noodlecup/browser` + `orchestration/mcp-server.ts` after Phase T2)
**Sources:** `notes/research/tool_and_mcp.md`, `apps/server/src/runtime/session-manager.ts:133-152`, `apps/server/src/app.ts:370`, `packages/bridges/src/pi/index.ts`, `packages/bridges/src/acp/client.ts:687-740`.

---

## 1. Goal

Make every coding harness (**Pi**, **Antigravity `agy`**, **OpenCode**) automatically see and use Noodlecup's built-in MCP servers (`@noodlecup/browser` — 22 tools: `web_search`, `web_fetch`, and 20 `browser_*` tools; `orchestration/mcp-server.ts` — 6 tools) plus user-registered external MCP servers through **one central gateway** (T3 Code strength), paired with crisp built-in `SKILL.md` playbooks (bb strength) so models know *when* to reach for them without context bloat.

---

## 2. Exact Problems Solved

1. `apps/server/src/app.ts:370` defaults `NOODLECUP_BROWSER_MCP` to **OFF** — agents cannot see the 20 browser/CDP/Playwright tools.
2. `apps/server/src/runtime/session-manager.ts` never attaches `apps/server/src/runtime/orchestration/mcp-server.ts` — agents cannot see `lock_*`, `delegate_task`, or `worktree_handoff`.
3. `packages/bridges/src/pi/index.ts` does **not** load or forward `opts.mcpConfigPath` (only `packages/bridges/src/acp/client.ts:687-740` does).
4. Zero unified MCP config UI (no "register once, share across all harnesses" surface).
5. Zero built-in `SKILL.md` playbooks explaining *when* to invoke Noodlecup tools.

---

## 3. Scope & Non-Overlap Split

- **Track T1-Backend (`packages/{domain,db,bridges}/src/**`, `apps/server/src/**`):**
  - `packages/domain/src/schemas.ts`: `McpServerRecordSchema`, `CreateMcpServerSchema`, `PatchMcpServerSchema`, `McpGatewayConfigSchema`.
  - `packages/db/src/`: append idempotent **`MIGRATION_006_SQL`** (`mcp_servers` table: `id PK`, `actor_id`, `name UNIQUE`, `transport` `stdio|http`, `command NULL`, `args_json`, `url NULL`, `env_names_json`, `enabled`, `scope` `global|project`, `project_id NULL`, `builtin_id NULL`, `created_at`, `updated_at`) — **never store raw secret values in SQLite!** Secret env values go via `SecretStore` (`secretRef`).
  - `packages/bridges/src/pi/index.ts`: add `mcpConfigPath` handling — write/pass Pi-compatible MCP bridge config (or `-e` extension shim) using the exact same isolated `--agent-dir` boundary (never copy host `mcp-auth.json`!). Add unit test in `bridges.test.ts`.
  - `apps/server/src/runtime/mcp-gateway.ts` (+ test):
    - Merges built-in servers (`noodlecup-browser` default **ON** unless `NOODLECUP_BROWSER_MCP=0` or disabled in DB; `noodlecup-orchestration` default **ON** when server CLI built) + enabled user `mcp_servers` (global + matching `projectId`).
    - Writes a single per-thread `0600` JSON config under `<NOODLECUP_HOME>/mcp/session-<profile>.json` and returns `mcpConfigPath`.
    - Adds `secretRef` env injection strictly into child stdio env at launch (never persisted in config JSON or logs!).
  - `apps/server/src/runtime/session-manager.ts`: replace `ensureBrowserMcpConfig()` with `mcpGateway.buildSessionConfig(thread)`.
  - `apps/server/src/app.ts`:
    - REST CRUD: `GET/POST /api/mcp/servers`, `PATCH/DELETE /api/mcp/servers/:id`, `POST /api/mcp/servers/:id/test` (spawns/pings and reports discovered tool count + names).
    - Loopback-guarded **`POST /mcp`** HTTP MCP endpoint (T3 Code parity — opt-in via `NOODLECUP_EXPOSE_MCP=1` + bearer token from `SecretStore`) exposing `list_threads`, `launch_thread`, `read_thread`, `send_message`.
  - **Built-in `SKILL.md` playbooks** (scanned by existing `skill-scanner.ts` as `source: "builtin"`):
    - `packages/browser/skills/noodlecup-browser/SKILL.md` (when to use DOM/computed styles/console/network vs. screenshot vs. Playwright).
    - `apps/server/skills/noodlecup-orchestration/SKILL.md` (when to call `lock_*`, `delegate_task`, `worktree_handoff`).
    - Keep each `SKILL.md` description ≤ 1 sentence (progressive disclosure — minimal token cost!).
- **Track T1-UI (`apps/console/src/**` — run ONLY after `thr_4t6phcghfi` merges!):**
  - `components/settings/ToolsSection.tsx`: register `"tools"` in `settings/sections.ts` — list built-in (`noodlecup-browser`, `noodlecup-orchestration`) + custom MCP servers, toggle enable/disable, add stdio/http server, `Test` button showing real tool count, zero raw secrets displayed.
  - Wire `ComposerDialogs.tsx` Skills dialog to real `api.listSkills()` (removing the old *"will plug in here later"* stub at line 199).
  - Strict 3-tone OKLCH zinc, zero hex, zero native `<select>`.

---

## 4. Security & Invariants

1. Zero SQL outside `packages/db/`; append `MIGRATION_006_SQL` without modifying `001..005`.
2. Zero raw secrets in SQLite, generated MCP JSON files, API responses, or logs — `env_names_json` stores **key names only**; values resolve through `SecretStore`.
3. `POST /mcp` is **disabled by default**, loopback-only, and requires a CSPRNG bearer token compared via `timingSafeEqual`.
4. Missing CLI binaries gracefully omit that server instead of breaking session launch.
5. Zero AGPL-3.0 code copied.

---

## 5. Verification Criteria

- [ ] `pnpm -r build && pnpm -r typecheck && pnpm test` green across all 9 workspaces.
- [ ] Unit tests prove `mcp-gateway.ts` merges built-in + global + project servers, respects disabled toggles, skips missing CLIs, and never writes secret values to disk.
- [ ] Fake-Pi bridge test proves `mcpConfigPath` is forwarded to Pi without leaking host `mcp-auth.json`.
- [ ] `POST /api/mcp/servers/:id/test` discovers real tool names from `@noodlecup/browser` (20 tools) and `orchestration/mcp-server.ts` (6 tools).
- [ ] `skill-scanner.ts` discovers both built-in `SKILL.md` playbooks cleanly.
- [ ] `ToolsSection` passes hex/select greps and handles empty/error states honestly.
