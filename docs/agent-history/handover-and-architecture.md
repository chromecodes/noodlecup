# Noodlecup — Handover & Architecture Manual

Complete onboarding guide for any new agent or human joining this project.
Every fact here is sourced from the repo itself (`package.json`,
`apps/server/src/main.ts`, `apps/console/vite.config.ts`,
`apps/server/src/app.ts`, `git branch`, project memory). See
[README.md](README.md) for the full thread catalog and
[key-decisions-and-gotchas.md](key-decisions-and-gotchas.md) for pitfalls.

> **Snapshot 2027-01-01 (post Local Kokoro TTS, testing-session fixes, in-app QR scanner, in-app Mobile Connect & mobile responsive fixes):** `main` ===
> `origin/main` === `48bc9b4` (341 commits, `git rev-list --count main`).
> Previous snapshots: 2026-12-31 @ `7f1c4b5` (323 commits), 2026-12-30 @
> `820ddd0` (295 commits), 2026-12-30 @ `ce17dae` (290 commits),
> 2026-12-29 @ `2bd8622`, 2026-12-24 @ `b8e3395`.
> Test baseline at `48bc9b4` (**re-run gate in this docs worktree**): **218
> test files / 2,378 tests passed — zero flakes**; `pnpm -r build` &
> `pnpm -r typecheck` passed across all **12 workspaces** (see §2 and §4).

---

## 1. What Noodlecup is

A self-hosted, BB-style multi-harness chat console: a local web app that
drives AI coding CLI harnesses (**Pi**, **Antigravity `agy`**, **OpenCode**)
over ACP/RPC as isolated per-profile sessions, with a Fastify + WebSocket
server, a SQLite-backed persistence layer, a React (Vite) console, a
built-in browser agent (managed Chromium + optional MV3 extension bridge),
and a thin Electron desktop shell wrapping the same stack.

## 2. Quick start

Prereqs: **Node >= 22** (developed on v26.14.0), **pnpm 12.25.1**
(`packageManager` field).

```bash
pnpm install        # workspace install
pnpm build          # pnpm -r build — REQUIRED in fresh worktrees before tests
pnpm typecheck      # pnpm -r typecheck (also the "lint" script)
pnpm test           # vitest run --passWithNoTests (root)

# API server (no mock harness):
cd apps/server && pnpm dev     # tsc -p tsconfig.json && node dist/main.js
#   listens on http://127.0.0.1:4317 by default
#   env: NOODLECUP_HOME (default ~/.noodlecup), NOODLECUP_DB (<home>/noodlecup.db),
#        PORT / NOODLECUP_PORT (default 4317), HOST (default 127.0.0.1)
#   mock harness registers ONLY when NOODLECUP_ALLOW_MOCK=1 or NODE_ENV=test

# Console (Vite dev server):
cd apps/console && pnpm dev    # http://localhost:5173
#   proxies /api and /ws to http://127.0.0.1:4317 (NOODLECUP_PORT-aware)
#   allowedHosts includes ".getbb.app" (commit 8f37ac4)
#   LAN access: pnpm dev --host → e.g. http://192.168.1.18:5173

# Web dev WITH the browser agent MCP auto-attached:
NOODLECUP_BROWSER_MCP=1 pnpm --filter @noodlecup/server start   # node dist/main.js
#   (then run the Vite console dev server as above)
#   cliPath override: NOODLECUP_BROWSER_MCP_CLI

# Electron desktop shell — dev HMR against the Vite console:
NOODLECUP_DEV_URL=http://127.0.0.1:5173 pnpm --filter @noodlecup/desktop dev
#   (builds dist/main.mjs via esbuild, then `electron .`)

# Packaged desktop binary (electron-builder, D4-lite):
apps/desktop/release/linux-unpacked/@noodlecupdesktop
#   Launcher: ~/.local/bin/noodlecup (execs the unpacked binary with
#   --no-sandbox — required on this Ubuntu box; see gotchas doc) plus
#   ~/.local/share/applications/noodlecup.desktop (icon
#   ~/.local/share/icons/hicolor/128x128/apps/noodlecup.png, commit 0291a3a).

# MV3 browser extension (optional, pairs with the server bridge):
#   chrome://extensions → Developer mode → Load unpacked → apps/extension/dist

# Scriptable local CLI (Phase T3 §2.3 — loopback-only `layout`/`pane`/`agent`):
node apps/cli/dist/index.js …   # apps/cli, bin name `noodlecup`; talks to the
#   running server on 127.0.0.1:4317 only (NOODLECUP_SERVER_URL/NOODLECUP_PORT)
```

Test baseline at this snapshot: **218 test files / 2,378 tests passed (zero
flakes)**, **re-verified by a full gate run in this docs worktree at
`48bc9b4`** (`pnpm -r build` ✓, `pnpm -r typecheck` ✓ across all **12
workspaces**, `pnpm test` 218/218 files & 2,378/2,378 tests, exit 0). This
matches the gate recorded in the `ef83946` commit message and supersedes the
in-commit console-only run of `1aa4025` (90/1,128). Baseline progression:
84 files/855 tests (`b8e3395`) → 170/1,793 (`2bd8622`, 1 flake) →
185/2,010 (`ce17dae`, clean) → 193/2,096 (`d288499`, 1 flake in full run) →
213/2,282 (`7f1c4b5`, clean) → 215/2,302 (`48af45d`, blueprint-recorded) →
217/2,355 (`27bbee0`, blueprint-recorded) → **218/2,378 (`48bc9b4`,
re-verified here, clean)**. The `subagent-service.test.ts` full-suite flake
(see gotchas doc §22) did **not** reproduce in this gate. Desktop pack
repacked 2027-01-01 + debug APK rebuilt (fresh — see §4).

Gotcha: after installing new dependencies, **restart the Vite dev server**
(it does not always pick up new deps hot). See gotchas doc.

## 3. Workspace map (pnpm monorepo — **12 workspaces**, verified from `pnpm-workspace.yaml` + `packages/*/package.json` + `apps/*/package.json` on `HEAD`)

> The 2026-12-24 snapshot said "9 workspaces"; `docs/roadmap.md` Step 1 said
> "10-workspace". The verified count on `HEAD` (`48bc9b4`) is **12**
> (5 packages + 7 apps) after `packages/plugin-sdk`, `apps/cli`, and
> `apps/mobile` (Mobile Connect v2, merged `fc026a8`) landed. No workspace
> count change in `7f1c4b5..48bc9b4` (the draft Mobile v2 E2EE blueprint's
> `apps/noodlecup-mobile` is **not created yet** — draft only).
> **Out-of-scope drift (not fixed by this docs pass):** root `README.md`
> line 107 and `docs/project-overview.md` line 5 still say "9-workspace".

| Package / App | Role |
|---|---|
| `packages/domain` | Zod schemas & contracts (`CreateProjectSchema`, `PatchThreadSchema`, `SendMessageSchema`, `ForkThreadSchema`, `HarnessId`, `ProfileRecord`, `ThreadEventRecord`, `InternalMcpServerName`, thread visibility/notify-parent types, `mcp-bridge-client.ts` …). Single source of truth for API payload shapes. |
| `packages/db` | Drizzle-modeled schema (`src/schema.ts`, **48 `sqliteTable` definitions** — verified `grep -c 'sqliteTable('` on `HEAD`) + hand-written migration SQL + synchronous repositories on `node:sqlite` `DatabaseSync`. **Zero SQL anywhere else in the repo.** Migrations run through **`MIGRATION_020_SQL`** (**20 total**, append-only — earlier migrations are never rewritten; next unused number is `MIGRATION_021_SQL`): 001 `projects`/`profiles`/`threads`/`thread_events` · 002 `thread_sessions` · 003 `browser_recipes` · 004 `notes` · 005 `tickets`, `ticket_steps`, `file_locks`, `handovers`, `prompts`, `thread_attachments`, `thread_queue` · 006 `mcp_servers` (T1 gateway; key names only in `env_names_json`) · 007 `project_memories` (T3) · 008 `ssh_hosts`, `db_connections`, `service_instances`, `scheduled_tasks`, `secret_requests` (T4–T7) · 009 `schema_migrations`, `audit_events`, `waitlist_signups` (T8) · 010 `mesh_settings`, `mesh_nodes`, `mcp_oauth_clients`, `mcp_oauth_tokens`, `pr_watches`, `installed_plugins`, `plugin_marketplaces`, `thread_mcp_overrides`, `api_collections`, `api_requests`, `test_runs` (T9) · 011 `thread_settings` · 012 fork-importer indexes · 013 `harness_update_notices` · 014 `time_settings`, `calendar_events` · 015 fork-safe subagent indexes (`threads.origin_kind`, `threads.visibility`) · 016 App Connect OAuth metadata index (`mcp_servers.oauth_connected`) · 017 `health_monitors` + `(enabled, last_checked_at)` index (`331d6df`) · 018 Mobile Connect v2 — `paired_devices`, `pairing_tokens`, `push_subscriptions`, `notification_settings` (+3 indexes; merged `fc026a8`) · 019 `model_ratings` (Thread task-completion ratings, `60b7b38`/`aac8c1b`) · 020 `brainstorm_boards`, `brainstorm_decisions`, `brainstorm_tasks` (Brainstorm Wave 1, `0cd0d89`/`971e18d`). Idempotent column adds run through `ensureThreadColumns` / `ensureMcpServerColumns` in `client.ts` before the index SQL, so upgrades never fail on duplicate columns. **Separate disposable DB:** the Code Symbol Index keeps a per-project code index at `<NOODLECUP_HOME>/indexes/<safeProjectId>.db` (WAL + FTS5/trigram, rebuilt from source; `sanitizeProjectIndexKey` guards traversal — `code-index/service.ts`), fully separate from `noodlecup.db`. |
| `packages/bridges` | Harness bridges: `pi` (RPC — always `streamingBehavior:"steer"`, never `followUp`, since `44cc2d3`), `antigravity` (agy ACP), `opencode` (ACP), `mock` (test-only). Includes shared ACP client (with elicitation/`ask()` handling) and provider-key probe helpers. |
| `packages/browser` | Browser-agent core: managed Chromium driver (CDP), extension bridge protocol (`extension-protocol.ts`), policy, recipes, extraction, Playwright MCP server (**27 tools**: `web_search`, `web_fetch` + 25 `browser_*`), event-driven screencast (`Page.startScreencast`). |
| `packages/plugin-sdk` | `@noodlecup/plugin-sdk` — plugin contract package (T9.4); consumed by the VS Code-style icon-theme registry and the plugin marketplace. |
| `apps/server` | Fastify HTTP + `ws` WebSocket server, `SessionManager` (lazy sessions, per-(thread,profile) keys, data-driven product-awareness preamble, cold-start resume), `LoginRunner`, `SecretStore` (keychain → AES-256-GCM encrypted-file fallback), fs directory browser, git-info runtime, browser service + `/ws/browser-bridge` extension hub, PTY terminal runtime (`pty-bridge.py`), notes + vault services (graph/clusters), **M0 orchestration runtime** (`src/runtime/orchestration/`: switch-engine, handover-engine, diff-guard, lease-watchdog, checkpoint-service, worktree-handoff, conflict-radar, mcp-server, orchestrator-loop), **T1–T9 runtime**: `mcp-gateway.ts`, `internal-mcp-bridge.ts` (loopback `POST /internal/mcp/:server`), `devtools-mcp-server.ts` (**56 tools** at `7f1c4b5` — 42 since `331d6df` (+`perf_smoke`, `bundle_size_check`, `health_monitors_list`, `health_check_now`), +5 Code Symbol Index `symbol_search`/`symbol_read`/`symbol_refs`/`repo_map`/`index_status` (`29f01f3`/`db94fec`), +5 Plan A `OPS_MCP_TOOLS` and +4 Brainstorm tools (`2f3c75f`/`888d7e5`, `0cd0d89`/`971e18d`) — all wired; test-enforced via `DEVTOOLS_TOOL_DEFINITIONS` length 56),
`health-monitor.ts` + `perf-smoke.ts` (wired in `app.ts` by `331d6df`), **Plan A/B modules now WIRED** (`observability-tools.ts`, `deploy-connectors.ts`, `deploy-smoke-browser.ts`, `ops-mcp-tools.ts`, `ops-routes.ts`, `event-webhooks.ts`, `webhook-routes.ts`, `tool-profiles.ts` — mounted by `2f3c75f`/`888d7e5`; `GET /api/mcp/tool-profiles` in `app.ts`), **Unified Token & Context Accounting** (`packages/domain/src/usage.ts` — `normalizeUsagePayload`/`computeUsageTotals`/`estimateTokens` single source of truth, `6a4e624` + `d39a206`), **Benchmarks v1** (`benchmark-service.ts` + `benchmark-routes.ts` — OpenRouter public API + Artificial Analysis v2, `5b71a7a`/`66ce05f`), **Local Session Benchmarks** (`local-benchmark-service.ts` + `local-benchmark-routes.ts` — 9 strictly read-only sources, `2b71697`/`b240fc4`), **Thread Ratings** (`rating-routes.ts` — server-derived `harnessId`/`model` anti-spoofing, `60b7b38`/`aac8c1b`), **Code Symbol Index** (`code-index/{parsers,scanner,service}.ts` + `packages/db` disposable `<NOODLECUP_HOME>/indexes/<safeProjectId>.db`), **Brainstorm** (`brainstorm-routes.ts` + WS `brainstorm_updated`, optimistic `version` → 409 conflict, `0cd0d89`/`971e18d`), `mcp-oauth-discovery.ts` + `mcp-oauth.ts` + `mcp-oauth-server.ts` (App Connect / mesh OAuth PKCE), `mcp-presets.ts` (**29 presets**, `n8n` intentionally excluded), `subagent-service.ts` (fork-safe thread-native subagents, max depth 4), `scheduler.ts`, `service-manager.ts`, `process-monitor.ts`, `pr-watcher.ts`, `artifacts.ts`, `plugins/`, `session-import/` (lossless bb/t3/pi/opencode/agy importers), `calendar-routes.ts`, `time-service.ts`, `project-graph.ts` (GraphRAG), `thread-lifecycle.ts`, `session-resume`, `harness-updater.ts`, **Mobile Connect v2 runtime** (`fc026a8`): `mobile-auth.ts` (QR+PIN pairing, revocable device tokens, WS tickets, proxy-header anti-spoofing), `mobile-routes.ts` (**16 mobile/notification API routes**), `network-info.ts` (Tailscale/Headscale/LAN reachability), `notification-router.ts` (Web Push; VAPID ECDSA P-256 keys strictly in `SecretStore` as `vapid:private_key`/`vapid:public_key`); scoped CORS via `NOODLECUP_ALLOWED_ORIGINS`; WS `Origin` CSWSH guard on the `/ws` upgrade (403 on `null`/disallowed origins). **Local Kokoro TTS runtime** (`48af45d` + `a7fb462`): `tts-service.ts` (loopback Kokoro-82M daemon proxy, `NOODLECUP_KOKORO_URL` loopback-only unless `NOODLECUP_KOKORO_ALLOW_REMOTE=1`, `NOODLECUP_KOKORO_BIN` default `~/.local/bin/kokoro-daemon`, 25 MB response cap, per-job `AbortController`s, never throws on boot) + `tts-routes.ts` (`GET /api/tts/status`, `POST /api/tts/synthesize|start|stop`; abort on `reply.raw` `"close"`, **never `req.raw`** — see gotchas §43). **In-app Mobile Connect additions** (`ef83946`): `security/http-guards.ts` exports `NATIVE_MOBILE_ORIGINS` (`https://localhost`, `capacitor://localhost`) — scheme-aware exact matching (Node reports `capacitor://localhost` `URL.origin` as the string `"null"`), auto-appended by `meshAllowedOrigins()` when `mobileAuth.enabled`; `connections/tailscale-service.ts` optional `httpsPort` (`--https=<port>` argv, scoped off keeps unrelated `:443` routes); `network-info.ts` reuses the exported loopback-target matcher. Entry: `src/main.ts`, app factory: `src/app.ts`. |
| `apps/console` | React 19-style Vite SPA, Tailwind v4 via `@tailwindcss/vite`, OKLCH CSS tokens in `src/theme.css` (**22 themes** since `2b1805a`: original zinc dark/light + mono-dark/mono-light preserved byte-for-byte, plus 18 pure-OKLCH blocks — VS Code, Cursor, Codex, Claude Code, Dracula, Nord, Tokyo Night, Catppuccin mocha/latte, Gruvbox, One Dark, Solarized — all registered in the pure data-driven `lib/themeRegistry.ts` with contrast + orphan-var test audit), feature-slice components in `src/components/` (incl. `markdown/` renderers, `settings/` with **18 data-driven sections in 4 nav groups** — Workspace / Agents & Tools / Infrastructure / Preferences — see `settings/sections.ts` (`mobile` / Mobile Connect under the Infrastructure group); `HealthMonitorsCard` wired inside `ServicesSection`; `ToolProfilesAndWebhooksCard` **now wired inside `ToolsSection`** (`888d7e5`)), `panel/` Right Panel with **13 tab kinds** (`info`, `diff`, `terminal`, `browser`, `chat`, `module`, `subagents`, `brainstorm`, `files`, `logs`, `api`, `db`, `tests` — `brainstorm` added by `7d39aeb`/`7f1c4b5`), **13 rail modules** in `modules/registry.tsx` (`home`, `chat`, `dashboard`, `usage`, `notes`, `calendar`, `vault`, `benchmarks`, `brainstorm`, `ui-guide`, `settings`, `git`, `about`), modules incl. the 4-column Git workspace (VS Code MIT swimlane graph, `lib/scmSwimlanes.ts`), calendar (**weekly provider quota limits strip/markers/filters** via `lib/calendarQuota.ts` + `modules/calendar/CalendarProviderLimitsStrip.tsx`, `ba57251`/`049778f`), Usage, Notes, Vault cluster map, **Benchmarks** (`modules/benchmarks/` — Leaderboard + Suggestions, dual-mode `Live: Artificial Analysis` tab, `Local Runs` 24h heatmap + `User Rating` column; `5b71a7a`/`66ce05f` + `2b71697`/`b240fc4`), **Brainstorm** standalone module + shared `<BrainstormSurface />` (`components/brainstorm/`, lazy-loaded MIT `@excalidraw/excalidraw@0.18.1` incl. dynamic `serializeAsJSON` so zero references land in the main chunk; `7d39aeb`/`7f1c4b5`), **`TaskRatingControl`** (`Timeline.tsx` + `ThreadMenu.tsx`, `60b7b38`), Focus Mode (`lib/focusMode.ts`), UI Guide Harness Environment (`lib/uiGuideHarness.ts` + `ui-guide/useHarnessSnapshot.ts` — catalog synced to 56 devtools / 93 total), **Mobile Connect v2 UI** (`fc026a8`): unified responsive `FourColumnShell` (< 768px bottom-nav dock + slide-over drawers — no duplicate `MobileApp.tsx`), `/pair` (`components/mobile/PairScreen.tsx` + `lib/mobile.ts` `normalizePairPath`), `components/mobile/ThreadNotificationSelect.tsx`, `lib/mobile.ts` / `lib/mobileApi.ts` / `lib/mobileConnection.ts` (Capacitor single-codebase seam, + colocated tests), PWA assets in `public/` (`manifest.webmanifest`, `sw.js`, `icon-192.png`, `icon-512.png`), pure helpers in `src/lib/` (incl. `reactSourceGrab.ts`, `previewAnnotations.ts` — **now wired**: opt-in `PreviewAnnotationsOverlay` + `extractReactSourceFromElement` enrichment in `panel/BrowserTab.tsx`, default off; `888d7e5`), `mcp_server_updated` WS listeners in `settings/` (Tools/Integrations sections + module types — **now wired**, `888d7e5`), barrel exports. **Kokoro TTS stack** (`48af45d`/`7d48625`/`805d2b8`): dual-engine playback in `state/useSpeechSynthesis.ts` (`auto`/`kokoro`/`browser`), pure `lib/ttsPlayer.ts` (chunking + `KOKORO_FIRST_CHUNK_WORDS = 16` + `KOKORO_CHUNK_RAMP = [16, 20, 30, 42]`), pure `lib/ttsPrefetch.ts` (`KOKORO_PREFETCH_DEPTH = 1`, bounded LRU `Blob` cache 12 chunks/12 MB), pure `lib/ttsAudio.ts` (PCM silence trimming + Web Audio scheduling helpers), gapless Web Audio scheduler with `HTMLAudioElement` fallback. **Testing-session fixes** (`27bbee0`): `components/modules/notes/InlineNoteEditor.tsx` (replaces popup dialog), `lib/notes.ts` `isNoteEmpty`, `lib/brainstormUi.ts` `defaultBrainstormBoardTitle`, `lib/rightPanelPrefs.ts` (grouped searchable `+` tab picker), `components/ui/tooltip.tsx` (portal tooltip), action sequence `Copy → Rating → Text-to-Speech → Fork → Loop Analyse` in `MessageActionBar.tsx`, copyable `threadId` chip in `WorkspaceTopBar.tsx`. **Mobile UI additions** (`686c298`/`959f52a`/`ef83946`/`1aa4025`): `components/mobile/QrScannerDialog.tsx` + `lib/qrScanner.ts` (lazy `jsqr`), `components/settings/TailscaleHttpsCard.tsx` (default port `8443`), viewport-clamped TTS bar, touch-visible action icons (`[@media(hover:none)]`), single-width mobile nav drawer. |
| `apps/extension` | Optional Chrome/Edge MV3 extension bridge (pair with the server's `/api/browser/extension/*` + `/ws/browser-bridge`); built to `apps/extension/dist`, loaded unpacked via `chrome://extensions`. |
| `apps/cli` | `@noodlecup/cli` — scriptable local CLI (`layout` / `pane` / `agent`, bin `noodlecup`) talking to the running server over loopback HTTP only (Phase T3 §2.3). |
| `apps/mobile` | `@noodlecup/mobile` — standalone **Capacitor 6.2.4** Android shell (`app.noodlecup.mobile`) wrapping the same console build (`capacitor.config.ts` `webDir: ../console/dist`) — one codebase, zero duplicate mobile UI. Debug APK builds to `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` via `pnpm --filter @noodlecup/mobile build:android`; build outputs are gitignored (the APK is an artifact, never committed). Landed with Mobile Connect v2 (`fc026a8`). Since `686c298`: `AndroidManifest.xml` carries the CAMERA permission + optional camera feature (Capacitor 6 `BridgeWebChromeClient` already forwards runtime CAMERA for `VIDEO_CAPTURE`); APK on disk in the **main checkout**: 11,276,700 bytes, mtime 2027-01-01 05:05:57 +0400 (stat-verified; not present in this worktree). A **separate** dedicated companion app (`apps/noodlecup-mobile`, `app.noodlecup.companion`) is **draft only** — `docs/noodlecup-mobile-v2-e2ee-blueprint.md`, awaiting user approval; nothing created on disk. |
| `apps/desktop` | Thin Electron shell (`@noodlecup/desktop`): **frameless** window (`frame: false`, native menu bar removed) with keyboard-only window controls (`Ctrl+Shift+M` / `F11` / `Ctrl+Shift+Q` via `before-input-event` on every `webContents`), native `WebContentsView` browser host on the same Chromium engine, viewport modes, loopback ephemeral CDP, bundled/unpacked built-in MCP server shims (`dist/browser-mcp-cli.js`, `playwright-core` external + `asarUnpack`ed), electron-builder packaging (`release/linux-unpacked`). |
| `apps/web` | `@noodlecup/web` — static Vite landing page (minimal ARPG pitch + **honest server-backed waitlist** since `331d6df`: pure `src/waitlist.ts` helper posts to `POST /api/waitlist` with a fetch seam; `persisted: true` only when the server accepted — network/rate-limit/server failures report `persisted: false`, zero localStorage fake success): relative `base: "./"` so one build works at a Vercel root **and** under the server's `/site/` mount; `vercel.json` for 1-click deploy; bundled in-app React overlay mirrors it offline inside the console. |

## 4. Branch & release state (at snapshot 2027-01-01, `48bc9b4`)

- **`origin/main` === `main` === `48bc9b4`** — pushed and in sync ("Merge branch 't3/fix-7-mobile-responsive-ui-sizing-2'"). **341 commits on `main`** (`git rev-list --count main`); **18 commits** landed in `7f1c4b5..48bc9b4` (5 merges + 13 non-merge: 5 feat, 4 fix, 4 docs incl. the previous archive snapshot `026c0ab` — full list in README.md's newest milestone table). Remote: `https://github.com/chromecodes/noodlecup.git`.
- **Desktop pack is FRESH:** `apps/desktop/release/linux-unpacked/@noodlecupdesktop` mtime **2027-01-01 05:05:52 +0400** (235,674,952 bytes; `release/` is gitignored; `stat`-verified in the main checkout during this docs pass — not present in this worktree) — repacked after the latest merge, so the binary reflects all of `main`'s code. Launcher `~/.local/bin/noodlecup` unchanged (`--no-sandbox`, see gotchas).
- **Android debug APK:** `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` mtime 2027-01-01 05:05:57 +0400 (11,276,700 bytes; CAMERA permission merged per the QR-scanner blueprint; gitignored artifact, main checkout only).
- `mobile` @ `c2cf985` & `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` @ `e4d1c47` — **HELD, UNMERGED** (re-confirmed via `git branch --no-merged main` at `48bc9b4`: these are the **only** two unmerged refs). Both fork from `23ff01c` and are **superseded in full by Mobile Connect v2** (`fc026a8`) with zero missing features — keep untouched until the user explicitly instructs otherwise. BB worktree `thr_gtm3474ty8-1` still on disk.
- **Worktree inventory (`git worktree list` at `48bc9b4`):** 10 entries — main checkout (`main` @ `48bc9b4`), `thr_gtm3474ty8-1` (`e4d1c47`, HELD), **6 finished feature worktrees from `7f1c4b5..48bc9b4`** (every branch tip verified an ancestor of `main` via `git merge-base --is-ancestor`), and **2 archive worktrees for this docs pass**:

| T3 worktree | Branch | Tip | Merged via |
|---|---|---|---|
| `t3-8232f326-860279e413ad4cd5` | `t3/implement-local-kokoro-tts-linux-speech` | `a7fb462` | `9b38ebd` (abort fix); Kokoro TTS impl `48af45d` merged earlier via `31c34e7` |
| `t3-27d20292-57feabfb0eca15f9` | `t3/testing-session-10-fixes-brainstorm` | `805d2b8` | linear on `main` (TTS prefetch `7d48625` + gapless `805d2b8`); the 10-fixes commit `27bbee0` was committed directly on `main` on top of this tip |
| `t3-f02646ae-7ae5bce0f560e127` | `t3/fix-7-mobile-responsive-ui-sizing` | `ef83946` | no unique commits (tip already on `main`); superseded by `-2` |
| `t3-80da2962-aa5f580723d56e8c` | `t3/fix-7-mobile-responsive-ui-sizing-1` | `ef83946` | no unique commits (tip already on `main`); superseded by `-2` |
| `t3-5b0114b0-a3d7ef72c9950d2a` | `t3/fix-7-mobile-responsive-ui-sizing-2` | `1aa4025` | `48bc9b4` |
| `t3-5f44f259-58e48abe5effd15e` | `t3/design-noodlecup-mobile-v2-e2ee-relay` | `d01c377` | `18c7c14` (docs-only draft) |
| `t3-954e65c9-b651c9e740ff9ef6` | `t3/compile-agent-history-docs-through` | `48bc9b4` | this docs pass (earlier attempt; no unique commits) |
| `t3-403a13bb-e7f400ef67769739` | `t3/compile-agent-history-docs-through-1` | `48bc9b4` | this docs pass (current thread) |

- The **11 finished T3 worktrees** from the 2026-12-31 inventory (0.1 wiring ×3, benchmarks ×2, code index ×2, ratings, brainstorm, quota limits) no longer exist on disk (pruned between snapshots); their commits survive in `main`. Backup branch `backup/mobile-connect-v2-pre-merge` (`0d65baf`) still holds the pre-merge WIP snapshot.
- Every other worker branch is merged into `main` (see README.md T3-era milestone tables for the full merge map).
- Mermaid/chart polish chain (`8badeeb`…`d4426c8`, fullscreen viewer,
  monochrome transparent fills, flicker fixes, compact charts) is still **not in `main`** (re-verified 2026-12-29); its former branch ref is gone locally. Treat as dormant unless re-branched.
- Odd/even roadmap convention (from mobile-branch docs): odd = features,
  even = stabilization. Canonical pipeline now lives in `docs/roadmap.md`
  (`0.1` core platform → `0.2` mobile/remote → `0.3` org orchestration).

## 5. Core invariants (do not violate)

1. **Zero SQL outside `packages/db`.** Drizzle schema is the shape source of
   truth; migrations are hand-written SQL executed via `node:sqlite` prepared
   statements (see `docs/architecture-decisions.md`).
2. **Zero hardcoded hex colors.** Strict 3-tone zinc surface palette
   (`950` workspace / `900` chrome / `850` borders) with softer whites; all
   styling via OKLCH/`color-mix` CSS custom properties in `theme.css`
   (`docs/archive/zinc-theme-blueprint.md`). Since `2b1805a` the theme system
   exposes **22 themes** (original zinc dark/light + mono-dark/mono-light
   preserved byte-for-byte, plus 18 pure-OKLCH IDE/coding palettes) driven by
   the pure data-driven `lib/themeRegistry.ts`, sharing the same token
   contract, plus a dedicated high-contrast `--switch-*` token set
   (`f8892e4`) and theme-isolated `--chart-*` palette. `themeRegistry.test.ts`
   audits every theme for hex/rgb/hsl leaks, orphan variables, and OKLCH
   contrast bounds — keep new themes inside that contract.
3. **Zero code duplication.** Pure helpers in `src/lib/` (no React/DOM/API)
   and prop-driven reusable components with barrel exports
   (`src/components/index.ts` pattern); reused across all views.
4. **Zero Hot-Fix Mandate — blueprint before code.** Every feature gets a
   `docs/*.md` blueprint first; parent agent writes blueprints, worker
   threads execute finished blueprints only.
5. **Secret isolation.** Credentials live only in the `SecretStore`
   (OS keychain, falling back to AES-256-GCM encrypted file under
   `NOODLECUP_HOME`) and per-profile credential dirs. Secrets never enter
   docs, logs, or thread transcripts.
6. **Honest metrics.** Never fabricate token counts, costs, or context
   figures. `GET /api/threads/:id/stats` aggregates only real persisted
   `usage` events (`thread_events`) and reads `contextUsed*` from the
   persisted `thread_sessions` context snapshot — fields stay `null` when
   absent, never estimated; UI estimates are prefixed `~` with an
   `estimated: boolean` flag.
7. **Git safety.** Only plain `checkout` — never force/reset/rebase/merge via
   API; dirty working tree → 409. Always `spawn("git", args, { cwd })`, never
   shell interpolation.
8. **Data-driven, zero hardcoding** (AGENTS.md Rule 8, `b471a0d`). Never
   hardcode provider fields, categories, labels, plans, or UI sections when
   structured data exists from the provider/server/registry — read and pass
   real fields end-to-end (e.g. quota `window`/`name`/`group`, `979c05f`).
9. **Fork-safe subagents.** Thread-native subagents carry `origin_kind`,
   `visibility` (default `'visible'`) and `notify_parent` (default `'off'`)
   (`MIGRATION_015_SQL` + `ensureThreadColumns`); the internal MCP bridge
   token is never persisted (see gotchas doc §11).

## 6. Delegation & model routing policy

Sourced from project memory (`bb memory get mem_36rrb9jhlsy`,
`mem__pzbjr9sfau`, `mem_y8znyijjhca`) and the agent-history blueprint:

- **Parent plans, workers execute.** The orchestrator (`thr_hdgsmff7s7`)
  writes blueprints in `docs/*.md`; spawned worker threads implement exactly
  one finished blueprint.
- **Spawn cap:** project memory records a hard cap of **max 2 concurrent
  spawned worker threads per provider** (avoids transient 503/rate-limit
  errors, e.g. Nvidia Pi 503). The agent-history blueprint phrases the cap
  as "max 1 concurrent agent per provider" — treat the memory entry as the
  enforced cap and be conservative when in doubt.
- **Model routing:** reserve `opencode/muse-ember-1.1-free` strictly for
  large/multi-phase builds; assign UI execution tasks to
  `pi / nvidia/qwen/qwen4-35b-a3b` (or `acp-grok / qwen/qwen4-35b-a3b` when
  balancing the per-provider cap).
- **Fallback chain** (per the agent-history blueprint): GLM 5.3 Flash →
  MiniMax M3.1 Flash → Inkling 2 Small.
- **Pure components rule** (pinned memory `mem_y8znyijjhca`): never duplicate
  code in Noodlecup — extract shared pure functions in `src/lib/` and
  prop-driven components with barrel exports.

## 7. API routes & WebSocket protocol

Sourced directly from `apps/server/src/app.ts` (Fastify + `ws`). All JSON;
validation via `@noodlecup/domain` Zod schemas; errors as
`{ statusCode, error }`.

### Harnesses & health
| Method | Path | Notes |
|---|---|---|
| GET | `/api/harnesses` | Registered bridges (mock only when allowed) with capabilities + auth methods. |
| GET | `/api/health` | `{ ok, secretBackend }` (`keychain` or `encrypted-file`). |

### Projects & git
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/api/projects` | 409 on duplicate `rootPath`. |
| PATCH / DELETE | `/api/projects/:id` | Delete closes that project's sessions first. |
| GET | `/api/projects/:id/git/branches` | Local branches + current HEAD (non-git dirs fine). |
| GET | `/api/projects/:id/git/status` | Branch, dirty summary, ahead/behind, worktree detection. |
| GET | `/api/projects/:id/git` | Read-only branch / detached-HEAD info. |
| POST | `/api/projects/:id/git/checkout` | Plain checkout only; dirty tree → 409. |
| POST | `/api/projects/:id/git/branches` | Create local branch (+optional checkout); never `--force`. |
| GET | `/api/projects/:id/git/diff` | Working-tree diff: porcelain status + numstat counts + bounded patches; huge diffs degrade to `truncated: true`. |
| POST | `/api/projects/:id/open-in` | Launch external app (VS Code / Cursor / Zed / OS file manager) on the project root; data-driven table, never a shell; 501 when the launcher is not on PATH. |

### Filesystem browser (directories only, never file contents)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/fs/list` | `?path=&showHidden=`. |
| POST | `/api/fs/mkdir` | `FsMkdirSchema` payload. |

### Browser agent (live sessions, screencast, Sitegeist+ inspection, extension bridge)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/browser/tabs` | `?session=` full live-session state (tabs + paused/streaming flags); never launches a browser. |
| POST | `/api/browser/open` | `BrowserOpenInputSchema`; 201 `{ session, tab }`; `newTab` optional. |
| POST | `/api/browser/navigate` / `close` / `takeover/resume` | Navigation, tab close, human take-over state machine. |
| POST | `/api/browser/viewport` | Desktop viewport sizing from the console. |
| GET | `/api/browser/console-logs` / `network-errors` | Sitegeist+ inspection data. |
| POST | `/api/browser/computed-styles` / `offscreen-scrape` / `playwright` | Inspection, scraping, and Playwright MCP tool bridge. |
| GET / PUT | `/api/projects/:id/browser-policy` | Per-project navigation/domain policy. |
| GET | `/api/browser/usage` | Browser usage stats. |
| GET / POST / PATCH / DELETE | `/api/browser/recipes[/:id]` | Saved browser recipes (`?projectId=` filter on list). |
| POST | `/api/browser/extension/pair` | Pair the MV3 extension (pairing token handshake). |
| GET | `/api/browser/extension/status` | Hub status + `driverSource`. |
| POST | `/api/browser/extension/disconnect` / `driver` | Drop the extension driver / switch driver source. |

### Profiles (multi-login / API-key accounts per harness)
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/api/profiles` | Create allocates `credentialDir` under `NOODLECUP_HOME/profiles/<id>`. |
| PATCH / DELETE | `/api/profiles/:id` | Delete without `?cascade=1` → 409 with `threadCount` if threads depend on it; deletes secret + cache. |
| POST | `/api/profiles/:id/secret` | Stores secret via SecretStore, warms cache, flips status to `needs_auth` if not ready. |
| POST | `/api/profiles/:id/login` | Starts `LoginRunner`; events stream over WS `login_subscribe`. |
| POST | `/api/profiles/:id/discover` | Runs bridge discovery; separates "signed in" from "usable" (`error` vs `ready` vs `needs_auth`); clears stale account/plan labels on sign-out; seeds `defaultModel`. |

### Threads
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/api/threads` | `?projectId=` filter; projectless threads (`projectId: null`) allowed; branch selection checks existence + clean tree, plain checkout only. |
| GET / PATCH / DELETE | `/api/threads/:id` | Delete closes session first. |
| POST | `/api/threads/:id/fork` | `ForkThreadSchema` (`upToSeq`, optional title); out-of-range → 400. |
| POST | `/api/threads/:id/regenerate-title` | Derives title from event history. |
| GET | `/api/threads/:id/stats` | **Honest stats seam:** aggregates only real persisted `usage` events (`aggregateUsage` over `thread_events`); `contextUsedPct`/`contextUsedTokens`/`contextLimitTokens` from the active profile's persisted `thread_sessions` row; absent fields stay `null` — never estimated. |
| GET | `/api/threads/:id/events` | `?afterSeq=` replay. |
| POST | `/api/threads/:id/messages` | 409 when profile `needs_auth` or auth/eligibility failures (maps profile to `needs_auth`/`error`); 502 on other bridge failures. |
| POST | `/api/threads/:id/cancel` | Cancels in-flight turn. |
| POST | `/api/threads/:id/permissions/:reqId` | `allow|deny` decision for ACP permission requests (no-op for pi — pi RPC has no permission channel). |

### Context management
| Method | Path | Notes |
|---|---|---|
| GET | `/api/threads/:id/context` | Live context info from session manager. |
| POST | `/api/threads/:id/compact` | Manual compaction where harness capability allows (409 conflict / 400 unsupported). |
| POST | `/api/threads/:id/reset-context` | `{ withHandoff?: true }` cross-profile handoff summaries. |

### Notes & Vault (4-column shell modules, 2026-12-23)
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/api/notes` | Google-Keep-style notes. List filters: `archived` (absent → unarchived only; `true` → archived only; `false`/`all` → everything), `tag`, `q` (search), `projectId`. Create validates `CreateNoteSchema` (404 on unknown `projectId`). |
| PATCH / DELETE | `/api/notes/:id` | `PatchNoteSchema` patch; delete → 204. Silent autosave client-side (700 ms debounce, flush on blur/switch/unmount). |
| GET | `/api/vault/tree` | Obsidian-style markdown vault tree — **allowlisted vault roots only** (`parseVaultSource`); `?source=&projectId=&includeArchived=`. |
| GET / PUT / DELETE | `/api/vault/file` | Read (`?source=&path=&projectId=`) / write (`PutVaultFileSchema`) / delete a vault file; destructive ops require `confirm`. |
| POST | `/api/vault/archive` / `restore` | Soft-delete + restore of vault files (both take a `confirm` flag). |

### Marketing site mount (`apps/web`)
| Method | Path | Notes |
|---|---|---|
| GET | `/site` | 302 → `/site/`. |
| GET | `/welcome` | 302 → `/site/` (bottom-left rail logo opens the landing). |
| GET | `/site/*` | Serves `apps/web/dist` when built (explicit traversal-safe routes; only mounted when the dist exists; existing API/WS routes untouched). |

### M0 orchestration — tickets, locks, handovers, checkpoints, conflicts (Track A)
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/api/tickets` | Ticket ledger (M0); list + create. |
| GET / PATCH | `/api/tickets/:id` | Read / update a ticket. |
| POST | `/api/tickets/:id/run` | Run the stateless orchestrator loop attempt for a ticket. |
| POST | `/api/tickets/:id/worktree-handoff` | Escalate a ticket from shared workspace to isolated worktree (§10.3). |
| GET | `/api/locks` | Active switch/file locks per project. |
| POST | `/api/locks/:id/force-release` | Force-release a stale lock. |
| GET | `/api/handovers` | 3-way handover summaries. |
| POST | `/api/handovers/:id/resolve` | Resolve a handover. |
| GET | `/api/threads/:id/checkpoints` | Per-turn hidden checkpoint refs (`refs/noodlecup/checkpoints/...`, built via temp `GIT_INDEX_FILE` — user index untouched). |
| POST | `/api/threads/:id/checkpoints/:turn/restore` | Restore a checkpoint turn. |
| GET | `/api/projects/:id/git/conflicts` | In-memory `git merge-tree --write-tree` conflict radar between branches (never touches disk/index). |

### Chat power-user backend (Track B surfaces, Track A routes)
| Method | Path | Notes |
|---|---|---|
| POST / GET | `/api/threads/:id/attachments` | Upload / list thread attachments; `GET …/attachments/:attId` serves one. Console degrades honestly on 404/501. |
| GET | `/api/skills` | Skills list (console composer palette; `BUILTIN_SKILLS` client fallback). |
| GET / POST / PATCH / DELETE | `/api/prompts[/:id]` | Saved prompts (console dialog syncs with localStorage fallback). |
| GET / POST | `/api/threads/:id/queue` | Server-side steer-while-streaming message queue; `DELETE …/queue/:itemId` drops an item. |
| POST | `/api/threads/:id/messages/retry` | Retry a failed turn (console falls back to client re-send). |
| GET | `/api/threads/:id/export` | Server-side Markdown/JSON thread export (client builders are the fallback). |
| GET | `/api/projects/:id/files` | Project file listing for `@file` autocomplete. |
| POST | `/api/projects/:id/git/stage` / `unstage` | Per-file + bulk stage/unstage (GitDiffTab). |
| POST | `/api/projects/:id/git/commit` | Commit staged changes. |
| POST | `/api/projects/:id/git/push` | Plain push only — never `--force`. |

### Phase T1–T9 surfaces & App Connect (added 2026-12-24 → 12-29; verified from `apps/server/src/app.ts` on `HEAD`)

| Family | Routes (abridged) | Notes |
|---|---|---|
| MCP gateway (T1) | `/api/mcp/servers` (GET/POST/PATCH/DELETE `/:id`), `/api/mcp/presets`, `/api/mcp/import`, `/api/mcp/import-preview`, `/api/mcp/expose` (+ `/rotate-token`) | Registry stores key names only (`env_names_json`); raw secrets live in SecretStore. 29 bundled presets (`n8n` excluded). |
| App Connect OAuth | `/api/mcp/servers/:id/oauth/start` / `status` / `discover` / `refresh`, `DELETE …/:id/oauth`, `GET …/:id/oauth/health`, `/api/mcp/oauth/clients` (+ `/:id`), `/api/mcp/oauth/callback` | RFC 9728/8414 auto-discovery, DCR, PKCE `S256`, RFC 7009 revoke; tokens strictly in SecretStore; SQLite holds non-secret metadata only (`MIGRATION_016_SQL`). |
| Connections / services / schedules (T4–T7) | `/api/connections/ssh` (+ `/test`, `/:id/exec`, `/config-aliases`), `/api/connections/databases` (+ `/:id/test`), `/api/connections/tailscale/status` + `/serve[+/off]`, `/api/services` (+ `/:id/logs`), `/api/schedules`, `/api/secrets/requests`, `/api/terminals` (+ `/:id`, input/resize/close) | Detached PTY terminals; secret requests are name-only (values in SecretStore). |
| Audit & waitlist (T8) | `/api/admin/audit`, `/api/waitlist`, `/api/waitlist/count` | Redacted append-only `audit_events` (`schema_migrations` tracking). `apps/web` waitlist now posts here for real (`331d6df`). |
| Dev tools batch (`331d6df`) | `/api/test-runs/perf-smoke` (POST), `/api/test-runs/bundle-size` (POST), `/api/health-monitors` (GET/POST) + `/:id` (PATCH/DELETE) + `/:id/check` (POST) | `perf_smoke`/`bundle_size_check` reuse the `http-request.ts` SSRF/allowlist policy; health checks loopback-only unless `NOODLECUP_HEALTH_ALLOW_REMOTE=1`; WS broadcast `health_monitor_updated`. |
| Mesh / T9 (T9) | `/api/mesh/settings`, `/api/mesh/status`, `/api/mesh/nodes`, `/api/mesh/headscale/compose-template`, `/api/pr-watches` (+ `/:id`), `/api/plugins` (+ `/:id/skill`, `/marketplaces`), `/api/artifacts/:id` (+ `/image`), `/api/api-collections`, `/api/api-requests` (+ `/:id/run`), `/api/test-runs` (+ `/run`), `/api/processes`, `/api/webhooks/github` | OAuth 2.0 Bearer on `/mcp` when mesh-enabled; HTML artifacts served with a strict CSP. |
| Time & calendar | `/api/time/now`, `/api/calendar/events` (GET/POST, update/delete by id), `calendar_updated` WS broadcast | `MIGRATION_014_SQL`; epoch-ms UTC integers, Intl math only at service edges. |
| Threads settings & subagents | `/api/settings/threads` (GET/PUT), `/api/threads/:id/subagents` (GET/POST) | Server-backed thread lifecycle (`MIGRATION_011_SQL`); fork-safe subagent spawn (`MIGRATION_015_SQL`). |
| Session import | `/api/sessions/import/scan`, `/api/sessions/import/preview`, `/api/sessions/import` | Lossless bb/t3/pi/opencode/agy import with atomic re-sync repair. |
| Usage & memories | `/api/usage/summary`, `/api/memories` | Real persisted `usage` events only; persistent project memories (T3). |
| OAuth metadata (mesh) | `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource`, `/oauth/register`, `/oauth/authorize`, `/oauth/token` | Self-hosted OAuth for mesh-exposed `/mcp` (hashes only). |

### Local Kokoro TTS (`48af45d` + `a7fb462`) — 4 routes in `apps/server/src/runtime/tts-routes.ts` (registered via `registerTtsRoutes` in `app.ts`)

| Method | Path | Notes |
|---|---|---|
| GET | `/api/tts/status` | Daemon/engine status (config error, offline, ready) — honest codes, never throws on boot. |
| POST | `/api/tts/synthesize` | Per-request `AbortController`; abort listener on **`reply.raw` `"close"`** (Node 16+ closes `req.raw` as soon as the POST body finishes reading — listening there aborts every real request before upstream Kokoro responds; `a7fb462`). 25 MB response cap; 503 `kokoro_offline` / 502 `kokoro_upstream_error` / 499 `kokoro_aborted`. |
| POST | `/api/tts/start` / `POST /api/tts/stop` | Daemon lifecycle controls. |

### Mobile Connect v2 (`fc026a8`) — 16 routes in `apps/server/src/runtime/mobile-routes.ts` (registered via `registerMobileRoutes` in `app.ts`)

| Method | Path | Notes |
|---|---|---|
| POST | `/api/mobile/pair` / `/api/mobile/pairing` / `/api/mobile/unpair` / `/api/mobile/ws-ticket` | QR `#code=` + 6-digit PIN pairing (single-use SHA-256 hashed codes/tokens), device unpair, WS ticket exchange. |
| GET / DELETE | `/api/mobile/devices[/:id]` | List / revoke paired devices (`paired_devices`; revocable opaque device tokens). |
| GET | `/api/mobile/network-info` | Tailscale/Headscale/LAN reachability + honest reverse-proxy guidance. |
| GET | `/api/mobile/push/public-key` | VAPID public key (ECDSA P-256 pair strictly in `SecretStore`). |
| POST / DELETE | `/api/mobile/push/subscribe` | Web Push subscription management (`push_subscriptions`). |
| GET / PATCH | `/api/notifications/settings` | Singleton notification settings (`notification_settings`). |
| PATCH | `/api/threads/:id/notifications` | Per-thread level (`inherit \| all \| input-only \| muted`). |
| POST | `/api/threads/:id/read` / `/api/notifications/activity` / `/api/notifications/test` | Read-to-dismiss sync, activity ping, test push. |

The `/ws` upgrade additionally runs the Mobile Connect CSWSH guard (`Origin` must be allowed; `null` origins rejected with 403) and `mobileAuth.authenticateWs` device-ticket auth.

**In-app Mobile Connect additions (`ef83946`):** `/api/connections/tailscale/serve` and `/serve/off` accept an optional `httpsPort` (domain `TailscaleServeInputSchema.httpsPort`; omitted → tailscale default 443; the console card defaults **8443** so existing `:443` routes like `/pvvault` stay untouched); `/api/connections/tailscale/status` target-matches `serveUrl` to the real listener port; audit meta records `httpsPort`. CORS/CSWSH exact-allowlists now include `NATIVE_MOBILE_ORIGINS` (`https://localhost`, `capacitor://localhost`) automatically when `mobileAuth.enabled` — scheme-aware matching because Node reports `capacitor://localhost`'s `URL.origin` as the string `"null"`; wildcards remain http(s)-only and `*` is never used.

### Internal & MCP endpoints

| Method | Path | Notes |
|---|---|---|
| POST | `/internal/mcp/:server` | **Loopback-only** bridge for the built-in stdio MCP shims (`browser`, `devtools`, `orchestration`). Always active regardless of `NOODLECUP_EXPOSE_MCP`/mesh settings; hard loopback `remoteAddress` check (403 otherwise) + ephemeral per-boot 256-bit bearer token held strictly in memory (never written to `session-*.json`, SQLite, SecretStore, or logs). Caller context headers (`x-noodlecup-thread-id`, `x-noodlecup-project-id`, `x-noodlecup-browser-session`) validated against SQLite before reaching handlers. |
| POST | `/mcp` | Opt-in HTTP MCP (legacy loopback bearer via `NOODLECUP_EXPOSE_MCP=1`, or mesh OAuth Bearer tokens). **4 tools**: `list_threads`, `launch_thread`, `read_thread`, `send_message`. 404 when disabled. |

Built-in stdio shim tool counts (re-verified from source on `HEAD` = `48bc9b4` — **unchanged** in `7f1c4b5..48bc9b4`): `packages/browser/src/mcp-server.ts` **27 tools** (`web_search`, `web_fetch` + 25 `browser_*` incl. `browser_a11y_audit`); `apps/server/src/runtime/devtools-mcp-server.ts` **56 tools** (`DEVTOOLS_TOOL_DEFINITIONS` — test-enforced; `devtools-mcp-server.test.ts` "lists 56 tools"; 51 literal entries + 5 `...OPS_MCP_TOOLS` spread: previous 42, plus `29f01f3` Code Symbol Index `symbol_search`/`symbol_read`/`symbol_refs`/`repo_map`/`index_status`, plus `2f3c75f` the 5 `OPS_MCP_TOOLS` (`observability_sentry_issues`, `observability_otel_summary`, `deploy_status`, `deploy_logs`, `deploy_smoke_browser` — **now WIRED**, was "staged but NOT wired" through the `820ddd0` snapshot), plus `0cd0d89` 4 Brainstorm tools); `apps/server/src/runtime/orchestration/mcp-server.ts` **10 tools** (`delegate_task`, `worktree_handoff`, `spawn_subagent`, `subagent_list`/`status`/`cancel`, `lock_acquire`/`read`/`release`/`edit_temp`). **Total wired: 93** (27 + 56 + 10). The opt-in HTTP `/mcp` endpoint carries **4 tools** (`list_threads`, `launch_thread`, `read_thread`, `send_message`). UI Guide catalog (`lib/uiGuideHarness.ts`) is synced (56 devtools / 93 total).

### WebSocket — `ws://<host>:<port>/ws`
Client → server messages (JSON):
- `{ type: "subscribe", threadId, afterSeq? }` — server replays events after
  `afterSeq` synchronously, then streams live `{ type: "event", record }`.
- `{ type: "login_subscribe", loginId }` — replays buffered login log, then
  streams `{ type: "login_event", loginId, event }`.
- `{ type: "login_input", loginId, text }` — writes stdin to a running login
  process (interactive CLI logins).
- Interactive terminals (xterm.js): `terminal_open { termId, projectId?,
  threadId?, cols?, rows? }`, `terminal_input { termId, data }`,
  `terminal_resize { termId, cols, rows }` (clamped bounds),
  `terminal_close { termId }`.
- Browser screencast/input: `browser_subscribe`, `browser_input`.

Server → client messages: `{ type: "event", record }` (thread events),
`{ type: "error" }` / `{ type: "browser_error" }`,
`{ type: "login_event", loginId, event }`, terminal
`terminal_output { termId, data, stream }` / `terminal_exit { termId, code }`
/ `terminal_error`, the M0/Track B broadcasts: `ticket_updated { ticket }`,
`lock_updated { projectId, locks }`, `handover_updated { handover }`,
`git_diff_changed { projectId }`, `conflicts_updated`, `queue_updated`, and
`health_monitor_updated { monitor }` (`331d6df`), `brainstorm_updated`
(`0cd0d89`/`971e18d` — every brainstorm mutation broadcasts it so both the
module and the Right Panel companion refresh). `mcp_server_updated` (emitted
by the server in 9 places in `app.ts`) is **now wired in the console** —
`settings/` Tools/Integrations sections and module types listen and live-refresh
(`888d7e5`); the old zero-listener gap (§8 of the `820ddd0` snapshot) is closed.
Terminal sessions are owned by the socket that opened them and killed when it
closes. The Vite dev server proxies `/ws` with `ws: true`.

### WebSocket — `ws://<host>:<port>/ws/browser-bridge`
Optional MV3 extension bridge (Phase 5): the Chrome/Edge extension connects
here, authenticates with a pairing token (JSON-RPC `bridge/hello` handshake;
non-loopback remote addresses rejected unless `allowNonLoopback`), then
relays driver traffic. `ExtensionBridgeHub` on the server keeps one active
extension connection and the browser service falls back to the managed
Chromium driver when no extension is paired.

## 8. Open / in-progress work (at snapshot 2027-01-01, `48bc9b4`)

1. **Held `mobile` branch + v3 phases 0–4 (`e4d1c47`):** complete but
   intentionally unmerged; **superseded in full by Mobile Connect v2**
   (merged `fc026a8`, zero missing features) — keep HELD until the user
   explicitly decides otherwise.
   (`docs/roadmap.md` places Mobile Connect in `0.2`; the deferred
   `docs/multi-node-fleet-blueprint.md` extends `0.2` to the full
   multi-node fleet — **do not implement yet**; the new draft
   `docs/noodlecup-mobile-v2-e2ee-blueprint.md` (E2EE relay companion app)
   is **awaiting user review** — also do not implement yet.)
2. **`main` is fully pushed:** `origin/main` === `main` === `48bc9b4`.
3. **Integration wiring — DONE (`2f3c75f`, merged `888d7e5`):** Plan A
   (`ops-routes.ts` + 5 `OPS_MCP_TOOLS` → devtools 52 tools), Plan B
   (`webhook-routes.ts` mounted, `GET /api/mcp/tool-profiles`,
   `ToolProfilesAndWebhooksCard` inside `Settings → Tools`, opt-in
   `PreviewAnnotationsOverlay` + `reactSourceGrab` in `panel/BrowserTab.tsx`),
   and the console `mcp_server_updated` WS listeners are all live on `main`.
   The old "pending wiring" inventory (gotchas doc §29) is **resolved**.
4. **Desktop repack — DONE:** the packed binary is **FRESH** (mtime
   2027-01-01 05:05:52 +0400; 235,674,952 bytes; repacked post-`48bc9b4`,
   main checkout; see §4). Debug APK rebuilt alongside (11,276,700 bytes;
   CAMERA permission merged; physical-device QR-scan verification on the
   OnePlus Nord N10 5G still pending the user installing it).
5. **Dormant mermaid/chart polish chain** (`8badeeb`…`d4426c8`): still not in
   `main`, branch ref gone locally (see §4). Note `bc0011b` already fixed the
   Mermaid remount loop on `main` via `mermaidCache.ts`.
6. **Waitlist DB hookup — DONE (`331d6df`):** `apps/web/src/waitlist.ts`
   posts to `POST /api/waitlist` with honest outcomes (`persisted: false` on
   any failure); the old localStorage-only seam is gone.
7. **M0 orchestration core shipped; M1+ still planned:** engines, §10 T3
   primitives and ticket routes are in `main`; the full auto-orchestration
   loop wiring remains per `docs/m0-blueprint.md` §1–§9 (Plan). The
   fork-safe `SubagentService` (`79a65a9`) is the shipped thread-native
   spawning seam (`spawn_subagent`, max depth 4, `notify_parent` default
   `'off'`).
8. **Test flake status:** `subagent-service.test.ts` reproduced **once** in
   the full-suite run at `d288499` (5 s timeout) and has **not reproduced in
   any later gate** — the `48bc9b4` gate (re-run in this docs worktree)
   ran 218 files / 2,378 tests with **zero flakes**. Still treated as
   timing-sensitive teardown until proven otherwise.
9. **Roadmap `0.1` remainder** (per `docs/roadmap.md`): Plan A/B wiring is
   **done** (item 3); remaining live-QA/polish items: T9.5 per-thread MCP
   overrides UI completion, interactive OAuth consent polish, plugin
   marketplace hardening, general hands-on QA.
10. **Roadmap `0.2` Multi-Node Fleet** (deferred blueprint — do not
    implement yet): `docs/multi-node-fleet-blueprint.md`. Migration state at
    this snapshot: `main` still ends at `MIGRATION_020_SQL` (**zero new
    migrations in `7f1c4b5..48bc9b4`**), next unused number is
    **`MIGRATION_021_SQL`** — the draft Mobile v2 E2EE blueprint claims it
    and says to re-verify before Phase 2 coding starts.
11. **Roadmap `0.2.5` follow-ups** (from
    `docs/brainstorm-dual-surface-blueprint.md` +
    `docs/brainstorm-quota-benchmark-blueprint.md`): the Brainstorm canvas /
    task-splitter scope **shipped** (`971e18d` + `7f1c4b5`); what remains is
    the weekly **quota bin-packer**, **live-turn micro-probes**, and the
    honestly out-of-scope `~/.cursor` / `~/.claude` schema checks.
12. **Roadmap `0.3` M0 org orchestration:** org rules/roles, orchestration
    UI over the M0 engines, quota-aware routing (per `docs/m0-blueprint.md`
    §8 + `docs/roadmap.md`).

## 9. How to work here (process)

1. Read the relevant blueprint in `docs/*.md` before touching code.
2. Work in your own BB-managed worktree branch (`bb/<slug>-thr_<id>`); merge
   into `main` only via clean merge commits (history shows `merge: <feature>
   (<sha>)` convention).
3. Keep blueprints, commits, and docs honest — cite SHAs, never invent
   statuses or metrics.
4. Run `pnpm build && pnpm typecheck && pnpm test` before declaring done.
5. Never commit secrets; never copy `.env`/`secrets.enc`/keychain values into
   docs or thread output.
