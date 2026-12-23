# Noodlecup — Handover & Architecture Manual

Complete onboarding guide for any new agent or human joining this project.
Every fact here is sourced from the repo itself (`package.json`,
`apps/server/src/main.ts`, `apps/console/vite.config.ts`,
`apps/server/src/app.ts`, `git branch`, project memory). See
[README.md](README.md) for the full thread catalog and
[key-decisions-and-gotchas.md](key-decisions-and-gotchas.md) for pitfalls.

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
```

Test baseline at this snapshot: **57/57 files, 683/683 tests passing**
(`pnpm build` first in fresh worktrees, then `pnpm test`).

Gotcha: after installing new dependencies, **restart the Vite dev server**
(it does not always pick up new deps hot). See gotchas doc.

## 3. Workspace map (pnpm monorepo)

| Package / App | Role |
|---|---|
| `packages/domain` | Zod schemas & contracts (`CreateProjectSchema`, `PatchThreadSchema`, `SendMessageSchema`, `ForkThreadSchema`, `HarnessId`, `ProfileRecord`, `ThreadEventRecord`, …). Single source of truth for API payload shapes. |
| `packages/db` | Drizzle-modeled schema (`src/schema.ts`) + hand-written migration SQL + synchronous repositories on `node:sqlite` `DatabaseSync`. **Zero SQL anywhere else in the repo.** |
| `packages/bridges` | Harness bridges: `pi` (RPC), `antigravity` (agy ACP), `opencode` (ACP), `mock` (test-only). Includes shared ACP client (with elicitation/`ask()` handling) and provider-key probe helpers. |
| `packages/browser` | Browser-agent core: managed Chromium driver (CDP), extension bridge protocol (`extension-protocol.ts`), policy, recipes, extraction, Playwright MCP server, event-driven screencast (`Page.startScreencast`). |
| `apps/server` | Fastify HTTP + `ws` WebSocket server, `SessionManager` (lazy sessions, per-(thread,profile) keys), `LoginRunner`, `SecretStore` (keychain → AES-256-GCM encrypted-file fallback), fs directory browser, git-info runtime, browser service + `/ws/browser-bridge` extension hub, PTY terminal runtime (`pty-bridge.py`), thread title derivation. Entry: `src/main.ts`, app factory: `src/app.ts`. |
| `apps/console` | React 19-style Vite SPA, Tailwind v4 via `@tailwindcss/vite`, BB OKLCH CSS tokens in `src/theme.css`, feature-slice components in `src/components/` (incl. `markdown/` renderers), pure helpers in `src/lib/`, barrel exports. |
| `apps/extension` | Optional Chrome/Edge MV3 extension bridge (pair with the server's `/api/browser/extension/*` + `/ws/browser-bridge`); built to `apps/extension/dist`, loaded unpacked via `chrome://extensions`. |
| `apps/desktop` | Thin Electron shell (`@noodlecup/desktop`): native `WebContentsView` browser host on the same Chromium engine, viewport modes, loopback ephemeral CDP, electron-builder packaging (`release/linux-unpacked`). |

## 4. Branch & release state (at snapshot 2026-12-23)

- `origin/main` @ `af384c5` — pushed through the Electron desktop shell /
  native WebContentsView / viewport modes / Sitegeist+ CDP merge (D1–D4).
  Remote: `https://github.com/chromecodes/noodlecup.git`.
- Local `main` @ `0291a3a` — **1 commit ahead of `origin/main`** (app icon
  for launcher & electron-builder; unpushed at snapshot time).
- `mobile` @ `c2cf985` — **HELD, unmerged.** v3 mobile roadmap/blueprint docs
  + chat-onboarding sync merge.
- `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` @ `e4d1c47`
  — **HELD, unmerged.** v3 Mobile Connect phases 0–4 (migrations, device
  pairing/auth, Web Push/VAPID, single-port static serving + discovery, PWA
  shell) built on `mobile`.
- Mermaid/chart polish chain (`8badeeb`…`d4426c8`, fullscreen viewer,
  monochrome transparent fills, flicker fixes, compact charts) is **not in
  `main`**; its former branch ref is gone locally (commits only reachable
  while referenced). Treat as dormant unless re-branched.
- Odd/even roadmap convention (from mobile-branch docs): odd = features,
  even = stabilization. v1.0 shipped; v2 stabilization merged; v3 mobile held.

## 5. Core invariants (do not violate)

1. **Zero SQL outside `packages/db`.** Drizzle schema is the shape source of
   truth; migrations are hand-written SQL executed via `node:sqlite` prepared
   statements (see `docs/architecture-decisions.md`).
2. **Zero hardcoded hex colors.** Strict 3-tone zinc surface palette
   (`950` workspace / `900` chrome / `850` borders) with softer whites; all
   styling via OKLCH/`color-mix` CSS custom properties in `theme.css`
   (`docs/zinc-theme-blueprint.md`).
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
   figures. `GET /api/threads/:id/stats` deliberately returns all `null`
   until bridges emit real usage; UI estimates are prefixed `~` with an
   `estimated: boolean` flag.
7. **Git safety.** Only plain `checkout` — never force/reset/rebase/merge via
   API; dirty working tree → 409. Always `spawn("git", args, { cwd })`, never
   shell interpolation.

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
| GET | `/api/threads/:id/stats` | **All-null honest stats** (no bridge emits usage yet). |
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

Server → client messages: `{ type: "event", record }` (thread events),
`{ type: "login_event", loginId, event }`, and terminal
`terminal_output { termId, data, stream }` / `terminal_exit { termId, code }`
/ `terminal_error`. Terminal sessions are owned by the socket that opened
them and killed when it closes. The Vite dev server proxies `/ws` with
`ws: true`.

### WebSocket — `ws://<host>:<port>/ws/browser-bridge`
Optional MV3 extension bridge (Phase 5): the Chrome/Edge extension connects
here, authenticates with a pairing token (JSON-RPC `bridge/hello` handshake;
non-loopback remote addresses rejected unless `allowNonLoopback`), then
relays driver traffic. `ExtensionBridgeHub` on the server keeps one active
extension connection and the browser service falls back to the managed
Chromium driver when no extension is paired.

## 8. Open / in-progress work (at snapshot)

1. **Held `mobile` branch + v3 phases 0–4 (`e4d1c47`):** complete but
   intentionally unmerged pending a decision; contains PWA shell, pairing,
   VAPID push, discovery. Merge requires reconciling with `main` drift.
2. **`main` unpushed commit:** `0291a3a` (app icon) sits ahead of
   `origin/main` at `af384c5`.
3. **Dormant mermaid/chart polish chain** (`8badeeb`…`d4426c8`): fullscreen
   Mermaid viewer, monochrome transparent fills, flicker fixes, compact
   charts — not in `main`, branch ref gone locally (see §4).
4. Workspace Top Bar & Docked Right Panel (`thr_3kr82p5psn`) **merged**
   (`10cd2bc`, `a001fb8` via `ea6d009`) — no longer in progress.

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
