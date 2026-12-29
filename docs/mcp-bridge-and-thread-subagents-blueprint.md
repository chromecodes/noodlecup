# Loopback Internal MCP Bridge & Fork-Safe Thread-Native Subagents — Blueprint

**Status:** Implemented
**Base commit:** `7242510`
**Branch:** `t3/implement-loopback-mcp-bridge-fork-safe-1`

---

## 1. Problem Statement & Verified Root Causes

Three built-in MCP servers (`noodlecup-browser`, `noodlecup-devtools`, `noodlecup-orchestration`) currently spawn as isolated stdio processes with no access to the live Noodlecup server singletons:

1. **P0 — `noodlecup-browser` fails inside packed desktop builds:**
   `apps/desktop/scripts/build.mjs` builds `dist/browser-mcp-cli.js` with `external: ["electron", "playwright-core"]`, while `playwright-core` is declared only in `packages/browser/package.json` (absent from `apps/desktop/package.json` and `app.asar.unpacked/`). Dynamic `import("playwright-core")` in `packages/browser/src/managed-driver.ts` fails at runtime. Meanwhile `apps/desktop/dist/main.mjs` already bundles `playwright-core@1.66.1` and hosts the live `BrowserService`.
2. **P1 — `noodlecup-orchestration` writes inert tickets without launching live subagents:**
   Standalone `apps/server/src/runtime/orchestration/mcp-server.ts` writes `tickets` + `ticket_steps` (and creates `threads` only when `profileId` is passed, without `parentThreadId`), never triggers `orchestrator.start(ticket.id)` / `POST /api/tickets/:id/run`, and ignores `args.wait`. `OrchestratorLoop` has no DB polling loop.
3. **P2 — `noodlecup-devtools` loses live server singletons and thread context:**
   Standalone `main()` in `apps/server/src/runtime/devtools-mcp-server.ts` wires only `{ secretStore, serviceManager, scheduler }`, omitting `processMonitor`, `prWatcher`, `artifactStore`, `secretRequests`, `pluginScaffoldRoot`, `testRunService`, `browserCheck`, `pluginLoader`, `infraTools`, and `terminals`. It also ignores `NOODLECUP_THREAD_ID` even though `McpGateway` injects it. (`git_pr` calls `gh` CLI directly and remains unaffected.)

---

## 2. Fork-Safety & Security Invariants (Non-Negotiable)

1. **Single parent→child relation:** `threads.parent_thread_id` remains the sole relation for both imported subagent trees and live-spawned subagents.
2. **Immutable provenance:** Live-spawned subagents always write `import_key = NULL`, `fork_source_json = NULL`, and `origin_kind = 'spawn'`. Imported rows keep their `import_key` / `fork_source_json` untouched and carry `origin_kind = 'import'`. Manual threads default to `origin_kind = 'manual'`, forked threads to `origin_kind = 'fork'`.
3. **Zero retroactive wake-ups:** `notify_parent` defaults to `'off'` for all existing, imported, manual, forked, and backfilled rows. Only live subagent spawns opt into `notify_parent = 'auto'` (default `'auto'` when spawned with a `parentThreadId`).
4. **Safe spawning under forked parents:** Spawning under a forked BB/T3 parent uses the local Noodlecup `threads.id` as `parent_thread_id` and inherits live Noodlecup values (`project_id`, `profile_id`, `model`, `effort`, `permission_mode`) unless explicitly overridden. External IDs are never trusted. Projectless parents (`project_id IS NULL`) spawn projectless children cleanly unless an explicit `projectId` is passed.
5. **Re-sync / backfill isolation:** `repairExistingThread` runs only on rows with `import_key IS NOT NULL`. Lossless re-import replaces only imported rows (leaving post-import live events, completion notices, and live-spawned children untouched).
6. **Cycle & depth safety:** `parentThreadId` must exist, self-links and cycles are rejected, and nesting depth is capped at `maxDepth = 4`.
7. **Secret non-leakage:** `NOODLECUP_INTERNAL_MCP_TOKEN` is a random 256-bit per-boot token held strictly in memory. It is never written to `session-*.json`, SQLite, `SecretStore`, or logs, and is injected exclusively into child process environments via `resolvedSecrets` / `spawn` env.

---

## 3. Architecture & Data Flow

### Phase 1 — Internal Loopback MCP Bridge (Fixes P0 & P2)

- **Shared pure forwarding helper (`packages/domain/src/mcp-bridge-client.ts`):**
  Exported from `@noodlecup/domain` so `packages/browser` and `apps/server` reuse the exact same implementation without circular dependencies.
  - Reads `NOODLECUP_SERVER_URL` and `NOODLECUP_INTERNAL_MCP_TOKEN` from `env` to determine whether bridge mode is active.
  - `forwardMcpMessageToBridge(server, message, env, context, opts)` POSTs JSON-RPC to `${serverUrl}/internal/mcp/${server}` with `Authorization: Bearer <token>` and non-secret headers `x-noodlecup-thread-id`, `x-noodlecup-project-id`, `x-noodlecup-browser-session` using a generous abort timeout (default `600_000` ms).
  - `serveStdioViaBridge(...)` handles line-delimited JSON-RPC over stdin/stdout (ignoring `notifications/*`, returning `-32700` on parse error, forwarding requests to the bridge).
- **Live `BrowserService` MCP integration (`packages/browser/src/mcp-server.ts`, `apps/server/src/runtime/browser-service.ts`):**
  - Add optional `withDriver` and `getPolicy` hooks to `BrowserMcpServerOptions` so `BrowserService` can cache a per-session `BrowserMcpServer` wired directly to `this.withActiveDriver(sessionKey, fn)` and live `this.getPolicy(sessionKey)`.
  - Preserves `SnapshotRefRegistry` across `browser_snapshot` → `browser_click @e1`, shares tabs, policy, extension driver source, and desktop CDP/Playwright inside the single server process without duplicating any tool handler.
  - After `browser_open` / `browser_navigate` / `browser_close` / `browser_request_takeover`, syncs streaming and broadcasts state/takeover updates to the right-panel Browser tab.
- **Internal bridge handler (`apps/server/src/runtime/internal-mcp-bridge.ts`):**
  - Generates ephemeral 256-bit hex token via `randomBytes(32).toString("hex")` strictly in memory.
  - Tracks dynamic bound server URL via `setServerUrl(url)` / `getServerUrl()` so ephemeral `port: 0` listeners work accurately once `app.listen()` resolves in `startServer`.
  - Handles `POST /internal/mcp/:server` for `server ∈ { browser, devtools, orchestration }`:
    - Hard loopback check via `isLoopbackRemoteAddress` (`403` for non-loopback regardless of `mesh_settings` or `NOODLECUP_EXPOSE_MCP`).
    - Constant-time bearer check via `verifyBearerToken` (`401` on missing/invalid token). Works even when `NOODLECUP_EXPOSE_MCP=0`.
    - Validates `x-noodlecup-thread-id` against `repos.threads` and `x-noodlecup-project-id` against `repos.projects` (resolving `defaultCwd` from project root when present); normalizes `x-noodlecup-browser-session` via `normalizeSessionKey`.
    - Dispatches:
      - `browser`: `browserService.handleMcpMessage(browserSession, req.body)`
      - `devtools`: `DevtoolsMcpHandler` wired with ALL live singletons (`repos`, `defaultDbPath`, `defaultCwd`, `secretStore`, `secretRequests`, `serviceManager`, `scheduler`, `processMonitor`, `prWatcher`, `artifactStore`, `pluginLoader`, `pluginScaffoldRoot: join(home, "plugins")`, `infraTools`, `testRunService`, `terminals`, `browserCheck` via `browserService.checkPage`, validated `projectId`/`threadId`).
      - `orchestration`: `McpHandler` wired with live `repos`, `config`, `home`, `worktreesRoot`, `switches`, `handovers`, `worktree`, `orchestrator`, `subagentService`, and validated caller `threadId`/`projectId`.
- **Gateway env injection (`apps/server/src/runtime/mcp-gateway.ts`):**
  - Accepts optional `internalBridge: { getUrl: () => string | null; getToken: () => string }`.
  - `buildSessionConfig(thread)` emits ONLY non-secret env vars on disk (`NOODLECUP_HOME`, `NOODLECUP_DB`, `NOODLECUP_PROJECT_ID`, `NOODLECUP_THREAD_ID`, `NOODLECUP_BROWSER_SESSION` for browser, and `ELECTRON_RUN_AS_NODE: "1"` in Electron). Never emits `NOODLECUP_INTERNAL_MCP_TOKEN` or `NOODLECUP_SERVER_URL` into `session-*.json` (omitting the key avoids literal `${VAR}` shadowing in MCP clients that do not interpolate placeholders).
  - `resolveEnvSecretsForThread(thread)` injects `NOODLECUP_SERVER_URL` and `NOODLECUP_INTERNAL_MCP_TOKEN` strictly in memory for child process env when at least one built-in server is enabled for the thread and the bridge URL is live.
  - `testStdioServer(...)` injects bridge env vars directly into spawned built-in probes.
- **Three stdio entrypoints:**
  - `packages/browser/src/cli.ts`: when bridge env vars are set, forwards via `serveStdioViaBridge("browser", ...)` with zero `playwright-core` import; otherwise keeps standalone `BrowserMcpServer`.
  - `apps/server/src/runtime/devtools-mcp-server.ts`: when bridge env vars are set, forwards via `serveStdioViaBridge("devtools", ...)`; standalone `main()` also reads `NOODLECUP_THREAD_ID` and forwards it into `DevtoolsMcpHandler`.
  - `apps/server/src/runtime/orchestration/mcp-server.ts`: when bridge env vars are set, forwards via `serveStdioViaBridge("orchestration", ...)`; otherwise keeps standalone `serveMcpStdio`.

### Phase 2 — Schema & Fork-Safe Thread-Native Subagents (Fixes P1)

- **Domain (`packages/domain/src/schemas.ts`):**
  - Add `ThreadVisibilitySchema` (`"visible" | "hidden"`), `ThreadNotifyParentSchema` (`"auto" | "off"`), `ThreadOriginKindSchema` (`"spawn" | "fork" | "import" | "manual"`).
  - Add optional `visibility`, `notifyParent`, `originKind` on `ThreadSchema` and `CreateThreadSchema`.
- **Database (`packages/db/src/migrations.ts`, `client.ts`, `schema.ts`, `repositories.ts`):**
  - Never rewrite migrations `001`–`014`.
  - Add `visibility`, `notify_parent`, `origin_kind` to `THREADS_ADDED_COLUMNS` in `client.ts` (idempotent `PRAGMA table_info` check in `ensureThreadColumns`):
    - `visibility TEXT NOT NULL DEFAULT 'visible'`
    - `notify_parent TEXT NOT NULL DEFAULT 'off'`
    - `origin_kind TEXT`
  - Append idempotent `MIGRATION_015_SQL` creating `idx_threads_origin_kind` and `idx_threads_visibility` (run after `ensureThreadColumns`), and append `"015"` to `MIGRATION_VERSIONS`.
  - Mirror columns in Drizzle `packages/db/src/schema.ts`.
  - Update `toThread`, `create`, `createImported` (`originKind: "import"`, `notifyParent: "off"`), `fork` (`originKind: "fork"`, `notifyParent: "off"`), `patch`, `SubagentThreadSummary`, `toSubagentSummary`, and `listSubagentsWithCounts`.
- **`WorktreeHandoff` reuse (`apps/server/src/runtime/orchestration/worktree-handoff.ts`):**
  - Extract a shared `createGitWorktree({ projectRootPath, projectId, key, branchName? })` helper + `worktreePathFor(projectId, key)` so both `WorktreeHandoff.promote` and `SubagentService.spawnSubagent` share one git worktree implementation with zero duplication.
- **`SessionManager` (`apps/server/src/runtime/session-manager.ts`):**
  - Add optional `resolveThreadCwd?: (thread: ThreadRecord) => string | null` (used so worktree-mode spawned subagents execute inside their isolated worktree, restart-safely).
  - Add optional `onTurnSettled?: (thread: ThreadRecord, outcome: { status: "idle" | "error"; error?: string | null; lastAssistantText?: string | null; cancelled?: boolean }) => void | Promise<void>`.
  - Capture `turnStartSeq` before calling the harness and extract real assistant text emitted during that turn; invoke `onTurnSettled` in `finally` when `!this.shuttingDown && !shouldRetryFallback`.
- **`SubagentService` (`apps/server/src/runtime/subagent-service.ts`):**
  - `spawnSubagent(input)`: validates parent existence/cycles/depth (`maxDepth = 4`), resolves live parent defaults (project, profile, model, effort, permissionMode), checks profile usability, provisions isolated worktree if `workspaceMode === "worktree"`, creates child with `originKind: "spawn"`, `importKey: null`, `forkSourceJson: null`, `visibility`, `notifyParent` (default `"auto"` when `parentThreadId` exists else `"off"`), broadcasts `thread_created`, starts immediately via `sessionManager.sendMessage`, and supports `wait: true` with clamped timeout (`1_000..600_000` ms, default `120_000` ms) without killing the child on timeout.
  - `getStatus(threadId)`: live status, `eventCount`, `lastAssistantText`, `lastError`, `childCount`.
  - `list(parentThreadId)`: delegates to `repos.threads.listSubagentsWithCounts(parentThreadId)`.
  - `cancel(threadId)`: calls `sessionManager.cancel(threadId)`.
  - `handleTurnSettled(thread, outcome)`: resolves pending waiters first, then fires parent wake-up ONLY when `!outcome.cancelled && thread.originKind === "spawn" && thread.notifyParent === "auto" && thread.parentThreadId != null`. Builds a redacted concise notice referencing `[title](noodlecup-thread://<id>)`; persists a `status` notice event on the parent timeline; delivers via `repos.threadQueue` (+ `queue_updated` broadcast) when parent is running, or `sessionManager.sendMessage(parent.id, notice, { skipUserMessage: true })` when parent is idle. Skips quietly if parent is missing or archived.
  - `drainQueue` in `app.ts` preserves `skipUserMessage: true` for queued items with `actorId === "system"`.
- **Orchestration MCP (`apps/server/src/runtime/orchestration/mcp-server.ts`):**
  - Expose `spawn_subagent`, `subagent_status`, `subagent_list`, `subagent_cancel` alongside existing lock/delegation/worktree tools (10 tools total).
  - `delegate_task` routes through `subagentService.spawnSubagent` by default (honoring `wait`, `timeoutMs`, `visibility`, `notifyParent`, `parentThreadId`, caller `threadId`). Uses `tickets` + `ticket_steps` (and starts `orchestrator.start(ticket.id)` when wired) only when `useTicket: true` or `parentTicketId` / `ticketId` is supplied, or as standalone fallback when `subagentService` is absent.
  - Reuse shared `switches`, `handovers`, `worktree` instances when injected from `app.ts`.
- **Minimal HTTP routes (`apps/server/src/app.ts`):**
  - Add `POST /api/threads/:id/subagents` (spawns live subagent via `subagentService.spawnSubagent`). Reuse existing `GET /api/threads/:id/subagents` and `POST /api/threads/:id/cancel`.

### Phase 3 — Session Importer Alignment

- `apps/server/src/runtime/session-import/importer.ts`:
  - `repairExistingThread` returns early if `!thread.importKey`.
  - Imported rows always carry `originKind: "import"`, `notifyParent: "off"`, `visibility: "visible"`.
- Regression test in `importer.test.ts` verifying:
  1. Importing a BB/T3 parent + children sets `originKind: "import"`, `notifyParent: "off"`, zero wake-ups.
  2. Spawning a live subagent under the forked parent sets `originKind: "spawn"`, `importKey: null`, `forkSourceJson: null`, `notifyParent: "auto"`, runs immediately, and wakes the parent on settlement.
  3. Lossless re-sync/backfill of the forked parent preserves the live-spawned child and completion notice verbatim.

### Phase 4 — Minimal Console UI Polish

- `apps/console/src/lib/subagents.ts`: add optional `originKind`, `visibility`, `notifyParent` on `SubagentSummary`, plus pure helpers `subagentOriginBadgeLabel` and `splitNoticeThreadLinks` (for clickable `noodlecup-thread://<id>` links in timeline notices).
- `apps/console/src/components/SubagentTree.tsx`: render monochrome token `Badge` indicators (`Spawned`, `Imported` when no `forkLabel`, `Hidden` when `visibility === "hidden"`).
- `apps/console/src/components/Sidebar.tsx` + `apps/console/src/lib/sidebar.ts`: filter `visibility === "hidden"` threads out of the sidebar by default, with a `"Hidden subagents"` toggle inside the existing Filter popover.
- `apps/console/src/components/Timeline.tsx`: render clickable `noodlecup-thread://<id>` links inside `notice` rows using `onOpenThread`.
- Strict 3-tone OKLCH zinc tokens, zero hardcoded colors, zero native `<select>`.

---

## 4. Verification Plan

- Unit & integration tests:
  - `apps/server/src/runtime/internal-mcp-bridge.test.ts`
  - `apps/server/src/runtime/subagent-service.test.ts`
  - `apps/server/src/runtime/session-import/importer.test.ts`
  - `apps/server/src/runtime/devtools-mcp-server.test.ts`
  - `apps/server/src/runtime/orchestration/mcp-server.test.ts`
  - `apps/server/src/runtime/mcp-gateway.test.ts`
  - `apps/server/src/t8-routes.test.ts` (expect migration `"015"`)
  - `apps/console/src/lib/subagents.test.ts`
- Commands: `pnpm -r build`, `pnpm -r typecheck`, `pnpm test`
- Static audits: zero hex/rgb/hsl in touched console files, zero native `<select>`, zero SQL outside `packages/db/`, zero `NOODLECUP_INTERNAL_MCP_TOKEN` or secret values written to disk/JSON.

---

## 5. Addendum — Desktop `main.mjs` `playwright-core` ESM Bundling Fix

**Symptom:** After shipping the loopback bridge (`79a65a9`), calling live browser tools inside the packed `@noodlecupdesktop` binary failed with `__dirname is not defined`.

**Verified Root Cause:**
- `browser-mcp-cli.js` itself contains `0` references to `__dirname` and correctly forwards requests over `POST /internal/mcp/browser` (verified live child processes receive `NOODLECUP_SERVER_URL`, `NOODLECUP_INTERNAL_MCP_TOKEN`, and `NOODLECUP_CDP_URL`).
- In `apps/desktop/scripts/build.mjs`, `common` set `external: ["electron"]`, and only `browser-mcp-cli.js` overrode `external: ["electron", "playwright-core"]`. Despite the comment on `main.mjs` stating `playwright-core` should remain external, `main.mjs` did not override `external`.
- Consequently, esbuild bundled CommonJS `playwright-core@1.66.1` directly into ESM `apps/desktop/dist/main.mjs`, producing bare `__dirname` calls inside `packages/playwright-core/src/package.ts` (`packageRoot = path.join(__dirname, "..")`), `webp_codec.wasm`, and `trace-viewer` (plus `scriptDirectory = __dirname + "/"`). Simply shimming `__dirname` in `main.mjs` would still break relative lookups for `package.json`, `lib/`, `bin/`, and `webp_codec.wasm`.
- The earlier isolated smoke check missed this because it imported unbundled `apps/server/dist/`, not `app.asar/dist/main.mjs`.

**Fix:**
1. `apps/desktop/scripts/build.mjs`: add `external: ["electron", "playwright-core"]` to the `main.mjs` esbuild config so `await import("playwright-core")` resolves the real CJS package at runtime with real `__dirname` and package assets.
2. `apps/desktop/package.json`: declare `"playwright-core": "^1.66.1"` directly in `dependencies` so dev-mode `apps/desktop/dist/main.mjs` resolves it consistently with packaged builds.
3. `apps/desktop/electron-builder.json`: add `"node_modules/playwright-core/**/*"` to `asarUnpack` so both `main.mjs` (including executable helpers like `xdg-open` / `bin/`) and standalone `app.asar.unpacked/dist/browser-mcp-cli.js` resolve unpacked `playwright-core`.

**Verification:**
- Assert `apps/desktop/dist/main.mjs` has zero bundled `playwright-core` package-root `__dirname` references and preserves `import("playwright-core")`.
- Repack `@noodlecup/desktop` and run a real `browser_open("https://example.com")` → `browser_snapshot` → `browser_close` smoke test through the **packed `app.asar/dist/main.mjs`** + `app.asar.unpacked/dist/browser-mcp-cli.js` under `ELECTRON_RUN_AS_NODE=1`.
