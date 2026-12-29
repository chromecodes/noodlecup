# Noodlecup — Handover & Architecture Manual

Complete onboarding guide for any new agent or human joining this project.
Every fact here is sourced from the repo itself (`package.json`,
`apps/server/src/main.ts`, `apps/console/vite.config.ts`,
`apps/server/src/app.ts`, `git branch`, project memory). See
[README.md](README.md) for the full thread catalog and
[key-decisions-and-gotchas.md](key-decisions-and-gotchas.md) for pitfalls.

> **Snapshot 2026-12-29:** `main` === `origin/main` === `2bd8622` (276 commits,
> `git rev-list --count main`). Previous snapshot 2026-12-24 @ `b8e3395`.
> Build/typecheck/test re-verified in a fresh worktree at `2bd8622` (see §2).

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

Test baseline at this snapshot (2026-12-29): **170 test files / 1,793 tests**.
Verified in a fresh worktree at `2bd8622` (`pnpm install` → `pnpm -r build`
→ `pnpm typecheck` exit 0 → `pnpm test`): full-suite run **169/170 files,
1,792/1,793 tests** — the single failure is a reproducible parallel-run flake
in `apps/server/src/runtime/subagent-service.test.ts` ("supports wait:true
completion, non-destructive timeout, and worktree provisioning": unhandled
rejection `database is not open` from `ThreadsRepository.patch` via
`SubagentService.spawnSubagent` after teardown; **passes in isolation**,
4/4). Reproduced 3× on full runs; not fixed here (docs-only scope). Previous
baseline for reference: 84/84 files, 855/855 at `b8e3395` (2026-12-24).

Gotcha: after installing new dependencies, **restart the Vite dev server**
(it does not always pick up new deps hot). See gotchas doc.

## 3. Workspace map (pnpm monorepo — **11 workspaces**, verified from `pnpm-workspace.yaml` + `packages/*/package.json` + `apps/*/package.json` on `HEAD`)

> The 2026-12-24 snapshot said "9 workspaces"; `docs/roadmap.md` says
> "10-workspace". The verified count on `HEAD` is **11** (5 packages + 6 apps)
> after `packages/plugin-sdk` and `apps/cli` landed in the T1–T9 window.

| Package / App | Role |
|---|---|
| `packages/domain` | Zod schemas & contracts (`CreateProjectSchema`, `PatchThreadSchema`, `SendMessageSchema`, `ForkThreadSchema`, `HarnessId`, `ProfileRecord`, `ThreadEventRecord`, `InternalMcpServerName`, thread visibility/notify-parent types, `mcp-bridge-client.ts` …). Single source of truth for API payload shapes. |
| `packages/db` | Drizzle-modeled schema (`src/schema.ts`, 39 `sqliteTable` definitions) + hand-written migration SQL + synchronous repositories on `node:sqlite` `DatabaseSync`. **Zero SQL anywhere else in the repo.** Migrations run through **`MIGRATION_016_SQL`** (16 total, append-only — earlier migrations are never rewritten): 001 `projects`/`profiles`/`threads`/`thread_events` · 002 `thread_sessions` · 003 `browser_recipes` · 004 `notes` · 005 `tickets`, `ticket_steps`, `file_locks`, `handovers`, `prompts`, `thread_attachments`, `thread_queue` · 006 `mcp_servers` (T1 gateway; key names only in `env_names_json`) · 007 `project_memories` (T3) · 008 `ssh_hosts`, `db_connections`, `service_instances`, `scheduled_tasks`, `secret_requests` (T4–T7) · 009 `schema_migrations`, `audit_events`, `waitlist_signups` (T8) · 010 `mesh_settings`, `mesh_nodes`, `mcp_oauth_clients`, `mcp_oauth_tokens`, `pr_watches`, `installed_plugins`, `plugin_marketplaces`, `thread_mcp_overrides`, `api_collections`, `api_requests`, `test_runs` (T9) · 011 `thread_settings` · 012 fork-importer indexes · 013 `harness_update_notices` · 014 `time_settings`, `calendar_events` · 015 fork-safe subagent indexes (`threads.origin_kind`, `threads.visibility`) · 016 App Connect OAuth metadata index (`mcp_servers.oauth_connected`). Idempotent column adds run through `ensureThreadColumns` / `ensureMcpServerColumns` in `client.ts` before the index SQL, so upgrades never fail on duplicate columns. |
| `packages/bridges` | Harness bridges: `pi` (RPC — always `streamingBehavior:"steer"`, never `followUp`, since `44cc2d3`), `antigravity` (agy ACP), `opencode` (ACP), `mock` (test-only). Includes shared ACP client (with elicitation/`ask()` handling) and provider-key probe helpers. |
| `packages/browser` | Browser-agent core: managed Chromium driver (CDP), extension bridge protocol (`extension-protocol.ts`), policy, recipes, extraction, Playwright MCP server (**27 tools**: `web_search`, `web_fetch` + 25 `browser_*`), event-driven screencast (`Page.startScreencast`). |
| `packages/plugin-sdk` | `@noodlecup/plugin-sdk` — plugin contract package (T9.4); consumed by the VS Code-style icon-theme registry and the plugin marketplace. |
| `apps/server` | Fastify HTTP + `ws` WebSocket server, `SessionManager` (lazy sessions, per-(thread,profile) keys, data-driven product-awareness preamble, cold-start resume), `LoginRunner`, `SecretStore` (keychain → AES-256-GCM encrypted-file fallback), fs directory browser, git-info runtime, browser service + `/ws/browser-bridge` extension hub, PTY terminal runtime (`pty-bridge.py`), notes + vault services (graph/clusters), **M0 orchestration runtime** (`src/runtime/orchestration/`: switch-engine, handover-engine, diff-guard, lease-watchdog, checkpoint-service, worktree-handoff, conflict-radar, mcp-server, orchestrator-loop), **T1–T9 runtime**: `mcp-gateway.ts`, `internal-mcp-bridge.ts` (loopback `POST /internal/mcp/:server`), `devtools-mcp-server.ts` (**38 tools**), `mcp-oauth-discovery.ts` + `mcp-oauth.ts` + `mcp-oauth-server.ts` (App Connect / mesh OAuth PKCE), `mcp-presets.ts` (**29 presets**, `n8n` intentionally excluded), `subagent-service.ts` (fork-safe thread-native subagents, max depth 4), `scheduler.ts`, `service-manager.ts`, `process-monitor.ts`, `pr-watcher.ts`, `artifacts.ts`, `plugins/`, `session-import/` (lossless bb/t3/pi/opencode/agy importers), `calendar-routes.ts`, `time-service.ts`, `project-graph.ts` (GraphRAG), `thread-lifecycle.ts`, `session-resume`, `harness-updater.ts`. Entry: `src/main.ts`, app factory: `src/app.ts`. |
| `apps/console` | React 19-style Vite SPA, Tailwind v4 via `@tailwindcss/vite`, OKLCH CSS tokens in `src/theme.css` (**4 themes**: zinc dark/light + mono-dark/mono-light), feature-slice components in `src/components/` (incl. `markdown/` renderers, `settings/` with **17 data-driven sections in 4 nav groups** — Workspace / Agents & Tools / Infrastructure / Preferences — see `settings/sections.ts`), `panel/` Right Panel with **12 tab kinds** (`info`, `diff`, `terminal`, `browser`, `chat`, `module`, `subagents`, `files`, `logs`, `api`, `db`, `tests`), modules incl. the 4-column Git workspace (VS Code MIT swimlane graph, `lib/scmSwimlanes.ts`), calendar, Usage, Notes, Vault cluster map, Focus Mode (`lib/focusMode.ts`), pure helpers in `src/lib/`, barrel exports. |
| `apps/extension` | Optional Chrome/Edge MV3 extension bridge (pair with the server's `/api/browser/extension/*` + `/ws/browser-bridge`); built to `apps/extension/dist`, loaded unpacked via `chrome://extensions`. |
| `apps/cli` | `@noodlecup/cli` — scriptable local CLI (`layout` / `pane` / `agent`, bin `noodlecup`) talking to the running server over loopback HTTP only (Phase T3 §2.3). |
| `apps/desktop` | Thin Electron shell (`@noodlecup/desktop`): **frameless** window (`frame: false`, native menu bar removed) with keyboard-only window controls (`Ctrl+Shift+M` / `F11` / `Ctrl+Shift+Q` via `before-input-event` on every `webContents`), native `WebContentsView` browser host on the same Chromium engine, viewport modes, loopback ephemeral CDP, bundled/unpacked built-in MCP server shims (`dist/browser-mcp-cli.js`, `playwright-core` external + `asarUnpack`ed), electron-builder packaging (`release/linux-unpacked`). |
| `apps/web` | `@noodlecup/web` — static Vite landing page (minimal ARPG pitch + waitlist seam with local-only `submitWaitlistEmail()`): relative `base: "./"` so one build works at a Vercel root **and** under the server's `/site/` mount; `vercel.json` for 1-click deploy; bundled in-app React overlay mirrors it offline inside the console. |

## 4. Branch & release state (at snapshot 2026-12-29)

- **`origin/main` === `main` === `2bd8622`** — pushed and in sync ("feat(console): add Focus Mode UI, preview, and Ctrl+Shift+Z toggle"). **276 commits on `main`** (`git rev-list --count main`); 119 commits landed since the 2026-12-24 snapshot `b8e3395` (89 non-merge + 30 merge). Remote: `https://github.com/chromecodes/noodlecup.git`.
- **Desktop repacked 2026-12-29 14:38 local** (mtime-verified; exact source commit not recorded — it sits between `3cbdb4e` 14:20 and `2bd8622` 15:10): `apps/desktop/release/linux-unpacked/@noodlecupdesktop` binary is **235,674,952 bytes (~225 MiB)**, whole `linux-unpacked` dir ≈ **334M** (`release/` is gitignored). Launcher `~/.local/bin/noodlecup` unchanged since 2026-12-23 (`--no-sandbox`, see gotchas).
- `mobile` @ `c2cf985` — **HELD, UNMERGED** (re-confirmed 2026-12-29 via `git branch --no-merged main`). v3 mobile roadmap/blueprint docs + chat-onboarding sync merge.
- `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` @ `e4d1c47` — **HELD, UNMERGED** (re-confirmed). v3 Mobile Connect phases 0–4 built on `mobile`; BB worktree `thr_gtm3474ty8-1` still on disk. These two are the **only** unmerged refs.
- `mobile-connect-v2` @ `44cc2d3` — label on a commit already merged into `main` (steer-while-streaming fix); not an unmerged branch.
- **Active T3 Code worktrees (parallel work, 2026-12-29):** `t3/implement-loopback-mcp-bridge-fork-safe` @ `7242510` (ancestor of `main`), `t3/build-priority-dev-tools-pg-mysql2` @ `2bd8622`, `t3/update-ui-guide-module-with-harness` @ `2bd8622`. **Orchestrator-reported (not verifiable from git):** 38 merged T3 worktrees were pruned on 2026-12-29 — their commits all survive in `main`; this is why most T3-era worktree branches from that day are gone locally.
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
   (`docs/archive/zinc-theme-blueprint.md`). Since `f88a3dc` the theme system
   exposes **4 themes** (zinc dark/light + mono-dark/mono-light) sharing the
   same token contract, plus a dedicated high-contrast `--switch-*` token set
   and theme-isolated `--chart-*` palette (`f8892e4`).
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
| Audit & waitlist (T8) | `/api/admin/audit`, `/api/waitlist`, `/api/waitlist/count` | Redacted append-only `audit_events` (`schema_migrations` tracking). |
| Mesh / T9 (T9) | `/api/mesh/settings`, `/api/mesh/status`, `/api/mesh/nodes`, `/api/mesh/headscale/compose-template`, `/api/pr-watches` (+ `/:id`), `/api/plugins` (+ `/:id/skill`, `/marketplaces`), `/api/artifacts/:id` (+ `/image`), `/api/api-collections`, `/api/api-requests` (+ `/:id/run`), `/api/test-runs` (+ `/run`), `/api/processes`, `/api/webhooks/github` | OAuth 2.0 Bearer on `/mcp` when mesh-enabled; HTML artifacts served with a strict CSP. |
| Time & calendar | `/api/time/now`, `/api/calendar/events` (GET/POST, update/delete by id), `calendar_updated` WS broadcast | `MIGRATION_014_SQL`; epoch-ms UTC integers, Intl math only at service edges. |
| Threads settings & subagents | `/api/settings/threads` (GET/PUT), `/api/threads/:id/subagents` (GET/POST) | Server-backed thread lifecycle (`MIGRATION_011_SQL`); fork-safe subagent spawn (`MIGRATION_015_SQL`). |
| Session import | `/api/sessions/import/scan`, `/api/sessions/import/preview`, `/api/sessions/import` | Lossless bb/t3/pi/opencode/agy import with atomic re-sync repair. |
| Usage & memories | `/api/usage/summary`, `/api/memories` | Real persisted `usage` events only; persistent project memories (T3). |
| OAuth metadata (mesh) | `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource`, `/oauth/register`, `/oauth/authorize`, `/oauth/token` | Self-hosted OAuth for mesh-exposed `/mcp` (hashes only). |

### Internal & MCP endpoints

| Method | Path | Notes |
|---|---|---|
| POST | `/internal/mcp/:server` | **Loopback-only** bridge for the built-in stdio MCP shims (`browser`, `devtools`, `orchestration`). Always active regardless of `NOODLECUP_EXPOSE_MCP`/mesh settings; hard loopback `remoteAddress` check (403 otherwise) + ephemeral per-boot 256-bit bearer token held strictly in memory (never written to `session-*.json`, SQLite, SecretStore, or logs). Caller context headers (`x-noodlecup-thread-id`, `x-noodlecup-project-id`, `x-noodlecup-browser-session`) validated against SQLite before reaching handlers. |
| POST | `/mcp` | Opt-in HTTP MCP (legacy loopback bearer via `NOODLECUP_EXPOSE_MCP=1`, or mesh OAuth Bearer tokens). **4 tools**: `list_threads`, `launch_thread`, `read_thread`, `send_message`. 404 when disabled. |

Built-in stdio shim tool counts (verified from source on `HEAD`): `packages/browser/src/mcp-server.ts` **27 tools** (`web_search`, `web_fetch` + 25 `browser_*`); `apps/server/src/runtime/devtools-mcp-server.ts` **38 tools** (calendar, read-only DB, docker/k8s, services, memory, time, GraphRAG `graph_overview`/`graph_context`, `html_preview`/`html_render`, PR watch, http_request, git_pr, plugin_scaffold, run_checks, deploy_smoke, env_check, processes, logs_tail, schedule_task, request_secret, watch/unwatch PR); `apps/server/src/runtime/orchestration/mcp-server.ts` **10 tools** (`delegate_task`, `worktree_handoff`, `spawn_subagent`, `subagent_list`/`status`/`cancel`, `lock_acquire`/`read`/`release`/`edit_temp`).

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
/ `terminal_error`, and the M0/Track B broadcasts: `ticket_updated { ticket }`,
`lock_updated { projectId, locks }`, `handover_updated { handover }`,
`git_diff_changed { projectId }`, `conflicts_updated`, `queue_updated`.
Terminal sessions are owned by the socket that opened them and killed when it
closes. The Vite dev server proxies `/ws` with `ws: true`.

### WebSocket — `ws://<host>:<port>/ws/browser-bridge`
Optional MV3 extension bridge (Phase 5): the Chrome/Edge extension connects
here, authenticates with a pairing token (JSON-RPC `bridge/hello` handshake;
non-loopback remote addresses rejected unless `allowNonLoopback`), then
relays driver traffic. `ExtensionBridgeHub` on the server keeps one active
extension connection and the browser service falls back to the managed
Chromium driver when no extension is paired.

## 8. Open / in-progress work (at snapshot 2026-12-29)

1. **Held `mobile` branch + v3 phases 0–4 (`e4d1c47`):** complete but
   intentionally unmerged pending a decision; contains PWA shell, pairing,
   VAPID push, discovery. Merge requires reconciling with `main` drift.
   (`docs/roadmap.md` places Mobile Connect in `0.2`.)
2. **`main` is fully pushed:** `origin/main` === `main` === `2bd8622`.
3. **Dormant mermaid/chart polish chain** (`8badeeb`…`d4426c8`): still not in
   `main`, branch ref gone locally (see §4). Note `bc0011b` already fixed the
   Mermaid remount loop on `main` via `mermaidCache.ts`.
4. **Waitlist DB hookup pending:** `apps/web/src/main.ts`
   `submitWaitlistEmail()` is a local-only localStorage seam with a
   `TODO(db)` marker; the `POST /api/waitlist` + `/api/waitlist/count`
   routes now exist (T8, `MIGRATION_009_SQL`) — connecting is still a
   one-function swap (blueprint `docs/archive/landing-page-copy-and-concept-blueprint.md` §4).
5. **M0 orchestration core shipped; M1+ still planned:** engines, §10 T3
   primitives and ticket routes are in `main`; the full auto-orchestration
   loop wiring remains per `docs/m0-blueprint.md` §1–§9 (Plan). The
   fork-safe `SubagentService` (`79a65a9`) is the shipped thread-native
   spawning seam (`spawn_subagent`, max depth 4, `notify_parent` default
   `'off'`).
6. **Known test flake:** `subagent-service.test.ts` fails on full-suite runs
   (unhandled rejection `database is not open` after teardown) but passes in
   isolation — reproduced 3× at `2bd8622` (see §2). Not fixed (docs-only scope).
7. **Roadmap `0.1` remainder** (per `docs/roadmap.md`): live `pg`/`mysql2`
   drivers, Kubernetes read-mostly tools wiring, production monitoring,
   benchmarks/perf checks, real-browser `deploy_smoke`, waitlist DB hookup,
   interactive OAuth consent polish.
8. **Active parallel T3 worktrees** (do not touch): `t3/build-priority-dev-tools-pg-mysql2`,
   `t3/update-ui-guide-module-with-harness` (both @ `2bd8622`), and
   `t3/implement-loopback-mcp-bridge-fork-safe` (@ `7242510`, already an
   ancestor of `main`).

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
