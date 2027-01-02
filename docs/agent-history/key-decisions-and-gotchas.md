# Noodlecup — Key Decisions & Gotchas

Consolidated ADR digest and troubleshooting gotchas. Primary sources:
`docs/architecture-decisions.md` (living ADR), `docs/archive/model-discovery-filtering-blueprint.md`,
commit history, and project memory. Verified against code where noted.

---

## 1. Data layer & secrets

### `node:sqlite` + Drizzle schema split
- **Decision:** `packages/db` defines the Drizzle schema (`src/schema.ts`,
  source of truth for table shapes / future `drizzle-kit` migrations) but
  executes **hand-written migration SQL + synchronous repositories** via
  `node:sqlite` `DatabaseSync` prepared statements.
- **Why:** verified on Node v26.14.0 — `drizzle-orm@0.45.4` ships no
  `node-sqlite` driver subpath; its supported local driver is
  `better-sqlite3`, a native addon gated by pnpm `allowBuilds` and at risk
  on Node 26. `node:sqlite` is stdlib, no native build.
- **Invariants:** WAL + foreign keys + busy timeout set on open; repositories
  are synchronous; **zero SQL outside `packages/db`**; the server wraps repos
  without exposing SQL.

### SecretStore: OS keychain → AES-256-GCM fallback
- `apps/server/src/secrets/store.ts` exposes `SecretBackendName = "keychain"
  | "encrypted-file"`; `GET /api/health` reports which backend is live.
- Keychain is probed for availability; when unavailable (e.g. headless),
  the store falls back to an encrypted file using **`aes-256-gcm`**
  (`createDecipheriv("aes-256-gcm", …)`), auto-selecting a working backend
  without throwing.
- Secrets are resolved per profile into an in-memory `secretCache` keyed by
  `profile.envVarName ?? "API_KEY"`; deleting a profile deletes its secret
  and cache entry. Never write secret values into docs, logs, or transcripts.

### Mock harness gating
- `HarnessId` includes `"mock"` beyond the three live harnesses. The mock
  bridge registers **only** when `NOODLECUP_ALLOW_MOCK=1` or `NODE_ENV=test`;
  live harness lists never include it otherwise.
- Gotcha: the mock bridge persists a final `assistant_message` event **only
  when streamed deltas were skipped**, so server-side cross-profile handoff
  detection counts `assistant_delta`/`thinking` rows as prior-activity proof.

## 2. Harness CLI quirks (live findings)

### OpenCode: `opencode acp` rejects `--standalone`
- Verified on opencode v2.6.4: `opencode acp --standalone` fails in any
  position (`Unrecognized flag: --standalone in command opencode acp`,
  exit 1), while `opencode --standalone models` / `auth list` accept it.
- **Decision:** the bridge spawns plain `opencode acp` with isolated
  `XDG_DATA_HOME` / `XDG_CONFIG_HOME` / `XDG_STATE_HOME` / `XDG_CACHE_HOME`.
  Each profile then gets its own `opencode.db` (verified disjoint via
  `opencode debug paths`).
- **Caveat:** provider connections of type `env` (e.g. an inherited
  `NVIDIA_API_KEY`) appear in every profile because they come from the
  inherited process environment, not stored credentials; child env is
  constructed per profile with `resolvedSecrets` applied on top.

### Antigravity (`agy`): OS keyring is per-USER → slot HOME + file token storage
- agy 1.6.1 stores its OAuth token in the **OS keyring (per-user, not
  per-directory)** — the original Phase 2 design (sessions isolated,
  discover/login on ambient account) authenticated *every* profile as the
  ambient account. Superseded by the auth-isolation fix (`d196f0a`).
- **Decision:** every agy child process for a profile runs with:
  1. `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` — token becomes a file under the
     gemini dir instead of the per-user keyring (verified: with this flag
     and a foreign `HOME`, `agy login --status` reports "not signed in").
  2. `HOME=<credentialDir>/home` — a profile-owned slot home containing only
     profile state (`.gemini` link + real `.config` / `.local/share` /
     `.local/state` / `.cache` dirs with matching `XDG_*` overrides). The
     real home is deliberately NOT mirrored: symlinking `~/.config`,
     `~/.local`, `~/.cache`, `~/.ssh`, `~/.aws`, `~/.noodlecup` etc. would
     leak plugin secrets (`~/.config/antigravity/plugin-secrets.json`) and
     other credentials across concurrently running profiles.
- **Gotcha:** `--app-data-dir` must stay `antigravity-cli` (agy's default
  CLI app-data dir). An earlier version passed `--app-data-dir app-data`,
  so ACP never saw the profile's login token and every `session/new` failed
  with `Authentication required` even though `agy login --status` and
  `agy models` succeeded. Legacy `gemini/app-data` remnants are unused.
- **Gotcha:** `agy` 1.6.1 accepts `--gemini-dir`/`--app-data-dir` only on
  `agy acp`; `agy models`, `agy login`, `agy usage --json` reject them.
- **Consequence:** profiles start signed OUT even when the ambient CLI login
  exists; the ambient keyring token cannot be migrated automatically (not
  readable as a file), so pre-fix profiles need one re-login each.
- **Discovery honesty:** "signed in" ≠ "usable". Failed `agy models`
  (e.g. `Eligibility check failed`) populates `ProfileDiscovery.error` →
  profile status `error` (not `ready`); signed-out → `needs_auth` with stale
  account/plan labels cleared.

### Pi: lazy session ID + no permission channel + catalog seeding
- **Lazy session ID:** a brand-new `pi --mode rpc` process has no session ID
  until the first prompt. `PiSession` polls `get_state` at open and after
  every turn and fires `onSessionIdChange` so the server persists the real
  ID immediately.
- **No permission gating:** Pi RPC exposes no permission-request channel, so
  `permissionMode: "prompt"` cannot gate pi tool calls; `respondPermission`
  is a no-op for pi. ACP harnesses (agy/opencode) gate via
  `session/request_permission`.
- **Catalog seeding gotcha:** an isolated `--agent-dir` profile starts with
  an empty `models-store.json` (`{}`), so `pi --list-models` falls back to a
  stale built-in list (missing `qwen/qwen4-35b-a3b`, old context-window
  metadata). Fix (`cdd59c5`): seed the non-secret catalog from the host's
  `~/.pi/agent/models-store.json` / `models.json` during discovery.
- Pi capabilities verified (pi 1.10.0): native `compact` RPC,
  `get_session_stats` → `contextUsage {tokens, contextWindow, percent}`
  (tokens may be `null` right after a compaction), lazy session IDs via
  `get_state`, `--fork` support — all four capability flags true.
- Pi `compaction_end` events carry `aborted` / `errorMessage` / `result`;
  the bridge maps them to cancelled / failed / completed lifecycle rows and
  never surfaces summary prose.

### `Opencode782`: `ANTHROPIC_API_KEY` → `NVIDIA_API_KEY`
- `Opencode782` was saved in SQLite with `env_var_name = 'ANTHROPIC_API_KEY'`,
  so `childEnv` injected that key and **stripped `NVIDIA_API_KEY`**, making
  `anthropic/*` unusable and `nvidia/*` missing.
- Fix (`cdd59c5`): injectable probe helper
  `probeProviderModelsEndpoint(envVarName, apiKey, fetchImpl?)` (maps
  `ANTHROPIC_API_KEY` → `api.anthropic.com/v1/models`, `NVIDIA_API_KEY` →
  `integrate.api.nvidia.com/v1/models`, etc.) plus an `envVarName` editor in
  `ProvidersView.tsx` so users can switch the env var without manual DB edits.

## 3. Session / context quirks

- **Profile switch mid-thread must close the stale live session before the
  next turn**, or `getOrCreate` would reuse the previous profile's session
  and silently skip the handoff summary (found via live browser verification).
- **Capability flags must be real, never fabricated** (`capabilities()`):
  - opencode v2.6.4: gates `compaction_update` + `opencode/compaction`
    `_meta` behind `clientCapabilities.session.compaction`, registers a
    `compact` command → `manualCompaction: true`; no context-fill metadata
    in `session/update` → `contextUsage: false`.
  - agy 1.6.1: no compaction surface → all flags false until live probing
    proves otherwise; the shared ACP client maps compaction notifications
    defensively so a future agy version works without bridge changes.
- **Honest stats:** `GET /api/threads/:id/stats` aggregates only real
  persisted `usage` events (`repos.threadEvents.aggregateUsage` over
  `thread_events`; bridges such as pi/agy/opencode emit them) and reads
  `contextUsedPct`/`contextUsedTokens`/`contextLimitTokens` from the active
  profile's persisted `thread_sessions` row; every absent field stays `null`
  — never estimated or fabricated (Track A, `f0e5b8e`). It remains the
  stable seam — do not fabricate.
- **Honest estimates:** context UI must include `estimated: boolean` and
  prefix estimated values with `~` (never claim an estimate is
  harness-reported).

## 4. Frontend / build quirks

- **Vite dev server must be restarted after dependency installs** — new deps
  are not always picked up hot (recorded gotcha from the agent-history
  blueprint; keep in mind when a build behaves oddly after `pnpm add`).
- **Fresh worktrees require `pnpm -r build` before tests** — workspace
  packages (`@noodlecup/domain`, `-db`, `-bridges`) must be built so
  consumers resolve their `dist` output; `pnpm test` at root runs vitest
  with `--passWithNoTests`.
- **Mermaid styling:** diagram blocks use CSS `var(--…)` token styling
  (`apps/console/src/components/markdown/MermaidBlock.tsx` uses
  `var(--state-hover)`, `var(--muted-foreground)`, etc.) with BB-style
  transparent hairline wireframes — no hardcoded hex (commit `544174a`,
  unmerged polish branch).
- **Memoized markdown renderers stop streaming flicker:** `MathBlock`,
  `ChartBlock`, and `MermaidBlock` are wrapped in `React.memo` so heavy
  renderers don't re-render on every streamed token (fix `c4a60c4` "stop
  mermaid/chart flicker", unmerged polish branch). Keep new heavy renderers
  memoized.
- **Smooth streaming contract:** letter-by-letter reveal is
  `requestAnimationFrame`-paced and adaptive; historical/replayed messages
  render instantly; `prefers-reduced-motion` is honored. The 250ms server
  persistence coalescing was intentionally left untouched.
- **Vite allowedHosts** includes `.getbb.app` (commit `8f37ac4`) so BB
  proxied dev URLs work; `/api` and `/ws` proxy to `127.0.0.1:4317`
  (honoring `NOODLECUP_PORT`).

## 5. Git safety rules (server-enforced)

- Only **plain checkout** via API — never force-push, `reset --hard`,
  rebase, merge, or any destructive operation.
- Dirty working tree on checkout → **409** ("Commit or stash before
  switching branches"), never discard changes.
- Branch creation never uses `--force`; git's duplicate-name error surfaces
  as 400.
- Thread creation with `branchName` checks branch existence (409 if missing)
  and clean tree (409 if dirty) before plain-checking out.
- All git calls use `spawn("git", args, { cwd, windowsHide: true })` —
  never shell interpolation.

## 6. Process decisions (how the team works)

- **Zero Hot-Fix Mandate:** blueprint in `docs/*.md` first, then a worker
  thread executes it. Merge commits follow the
  `merge: <feature> (<sha>)` convention visible in `git log`.
- **Parent plans / workers execute:** orchestrator `thr_hdgsmff7s7` writes
  blueprints; spawned workers implement one finished blueprint each.
- **Spawn cap:** max 2 concurrent spawned worker threads per provider
  (project memory `mem_36rrb9jhlsy`; avoids Nvidia Pi 503-style transient
  overload). The agent-history blueprint phrases it as "max 1 concurrent per
  provider" — be conservative when the two differ.
- **Model routing:** `opencode/muse-ember-1.1-free` reserved for big
  multi-phase builds (it built v3 Mobile); UI execution goes to
  `pi / nvidia/qwen/qwen4-35b-a3b` or `acp-grok / qwen/qwen4-35b-a3b`.
  Fallback chain recorded in the agent-history blueprint: GLM 5.3 Flash →
  MiniMax M3.1 Flash → Inkling 2 Small.
- **Pure components / no duplication** (pinned memory `mem_y8znyijjhca`):
  shared pure functions in `src/lib/` (zero React/DOM/API), prop-driven
  reusable components with barrel exports, reused across all views.
- **Retry pattern in practice:** several blueprints were attempted by one
  provider/model, errored, and were retried on another (e.g. context-limit
  fix: `thr_w35p9qe53b` error → `thr_nir9k6r8d8` GLM Flash → `thr_rfd4yaswy9`
  OpenCode Qwen shipped; process loops: pi → Inkling retry). An `error`
  thread status does not always mean the feature failed — check the branch
  commits and merge state first.

## 7. Electron desktop shell & browser agent

### Single-Chromium desktop architecture (`af384c5`, D1–D4)
- **Decision:** the desktop app (`apps/desktop`) is a thin Electron shell,
  not a second browser stack. Pages render in **native `WebContentsView`s on
  the same Chromium engine** as the console (`browser-host.ts`: "one Chromium
  engine, lazy WebContentsView per tab", warm pool capped at 6), so the agent
  and the human see identical rendering.
- **CDP:** main process launches with
  `remote-debugging-address=127.0.0.1` + `remote-debugging-port=0`
  (ephemeral loopback port), then parses Chromium's `DevToolsActivePort`
  file (`cdp-port.ts`) to get `http://127.0.0.1:<port>`. Never hardcode a
  CDP port.
- **Screencast:** event-driven CDP **`Page.startScreencast`**
  (`managed-driver.ts`) pushes frames on paint — **0 polling**. The old
  200 ms interval poll (`DEFAULT_FRAME_INTERVAL_MS = 200` in
  `browser-service.ts`) survives only as the fallback for fake/legacy
  drivers; both paths stop immediately when the last WS watcher leaves.
  Don't reintroduce unconditional polling.

### Viewport modes & the native-view z-index fix
- Three viewport modes (`VIEWPORT_MODES` in `browser-host.ts`):
  `desktop` (fills the HTML slot rect), `mobile` (**390×844** device frame
  centered in the slot, `Emulation.setDeviceMetricsOverride` via
  `mobileEmulationParams()`, 12px border radius), `fullscreen` (covers the
  window; **Escape exits** back to desktop — handled on `keyDown` in the
  view's input handler).
- **Gotcha:** native `WebContentsView`s paint **above** the HTML DOM, so
  modals/menus/popovers/selects would hide behind a live browser slot.
  Fix: `useOverlayOcclusion()` (`apps/console/src/state/`) watches the
  document (MutationObserver + resize/scroll) for any visible overlay
  (`OVERLAY_SELECTOR`: dialog/alertdialog/menu/listbox roles,
  `data-slot` popover/dialog/menu/select content, `[data-noodlecup-overlay]`)
  and the native slot calls `browser.setVisible(false)` while one is open.
  Any new overlay component must match the selector contract.

### Unpacked Electron on Ubuntu: `chrome-sandbox` SUID → `--no-sandbox`
- The packaged binary
  (`apps/desktop/release/linux-unpacked/@noodlecupdesktop`) ships a
  `chrome-sandbox` helper that must be **setuid root** to work; on this
  Ubuntu host it is not (`-rwxr-xr-x`), so Electron refuses to start.
- **Fix:** the launcher `~/.local/bin/noodlecup` execs the unpacked binary
  with `--no-sandbox "$@"` (plus a `~/.local/share/applications/noodlecup.desktop`
  entry pointing at it). Keep `--no-sandbox` in the wrapper — do not try to
  chmod the sandbox binary without root intent.

### `ExtensionBridgeHub.cleanup()` flag fix (`95b0206`)
- The bridge transport's `close()` is guarded: `close: () => { if (closed)
  return; … }`. `cleanup()` therefore sets `closed = true` **first** (to stop
  listener noise) — which would make a subsequent `transport.close()` a
  no-op and leave the extension socket dangling.
- **Fix:** `cleanup()` explicitly calls
  `closeQuietly(socket, 1000, "bridge_closed")` after setting the flag
  (see the comment in `extension-bridge-hub.ts`). Rule: never rely on
  `transport.close()` after the `closed` flag is set.

## 8. Runtime process & tooling gotchas

### Single-process `pty-bridge.py` (`ee1c339`)
- `apps/server/src/runtime/pty-bridge.py` runs **one process per terminal**:
  `pty.fork()` → parent loops on `select.select()` over the master fd with a
  timeout, reaping the child with `os.waitpid(pid, os.WNOHANG)` each pass.
- **Never add a double-fork reaper** (classic daemon trick): the bridge must
  stay attached so `terminal_resize` (TIOCSWINSZ) and exit-status reporting
  work; a reaping grandparent breaks `waitpid` and leaks the PTY.

### `git-info.ts` output handling (`10cd2bc`)
- `runGit` trims stdout by default, but **`out.trim()` destroys the leading
  space of porcelain's first line** (` M file` → `M file`), corrupting the XY
  status pair. Multi-line, whitespace-significant outputs (porcelain,
  numstat, patches) must pass `{ leadingWhitespace: true }`, which strips
  only the trailing newline.
- **Platform detection must use `platform()` from `node:os`**, not
  `process.platform` string reads scattered inline — see
  `terminal-manager.ts` / `open-in-app.ts` (`import { platform } from
  "node:os"`; win32 → powershell/python, darwin → `open`, else `xdg-open`).

### OpenCode `websearch` root cause (`19a668c`)
- Isolated per-profile OpenCode runs use their own XDG dirs, so the profile's
  `opencode.db` (`<credentialDir>/xdg/data/opencode/opencode.db`) had **no
  `kv["websearch:provider"]` row** — web search then failed or prompted.
- **Fix 1 (seed):** `seedOpencodeWebSearchIfUnset()` inserts
  `kv["websearch:provider"] = "random"` (JSON-quoted) when the `kv` table
  exists and the key is missing; best-effort, never touches
  `credential`/`account` tables, never throws.
- **Fix 2 (tolerant elicitation):** OpenCode asks provider choice via ACP
  `ask()`/elicitation requests. The shared ACP client
  (`packages/bridges/src/acp/client.ts`) normalizes
  `elicitation/create|request|ask` and `ask` methods instead of failing the
  turn with "unsupported method": **auto mode** answers websearch choice/
  provider forms with valid accept content; **prompt mode** cancels cleanly
  with a structured notice (no crash).

## 9. Console UI primitives & theming

### shadcn-style Base UI Select (`9a74a2b`)
- **Decision:** replace every native `<select>` with a shadcn-style
  `@base-ui/react/select` primitive. Verified: **zero `<select` occurrences
  in `apps/console/src`**. Native selects render OS widgets that break the
  zinc theme and cannot be styled with the OKLCH tokens.

### Font Management: App vs Workbench scopes (`3cecd1e`)
- Two independent font scopes configured in General Settings:
  **App** (chrome: `--nc-app-font-family/-size/-color`) and **Workbench**
  (content: `--nc-workbench-font-family/-size/…`) — CSS custom properties in
  `theme.css` consumed by the respective component trees. Settings sections
  are data-driven (`FontSettingsSection.tsx`); add new font knobs as
  `--nc-*` vars, never per-component inline styles.

## 10. Frameless shell, M0 orchestration & Track A/B seams (2026-12-23 → 12-24)

### Frameless Electron window, keyboard-only controls (`95c4036`, `6f63013`)
- `apps/desktop/src/main.ts` creates the window with **`frame: false`** and
  the native menu bar removed (`Menu.setApplicationMenu(null)`); window
  control is **keyboard-only by design** — clickable window buttons were
  deliberately deferred.
- Shortcuts are handled in `before-input-event` on **every** `webContents`,
  including native `WebContentsView`s, so focus inside a live browser tab
  never strands them: `Ctrl+Shift+M` minimize, `F11` toggle
  maximize/fullscreen, `Ctrl+Shift+Q` close. Chosen to avoid Arch/Hyprland/
  Omarchy `Super+Q` / `Super+F` / `Alt+F4` WM conflicts; app shortcuts
  (`B`/`J`/`1–9`) keep passing through.
- Every column top bar shares one **`h-10`** height (`WorkspaceTopBar.tsx`).
  **Gotcha:** after Dispatch B moved module titles into the Workspace column
  headers, the Module Nav column header slots intentionally render `null` —
  the empty Nav strip is by design, keeping `h-10` uniformity via
  `ColumnHeader`. Do not "fix" it by adding content.

### M0 orchestration core + §10 T3-inspired primitives (`f0e5b8e`)
All live in `apps/server/src/runtime/orchestration/` (each module with a
colocated `*.test.ts`; blueprint `docs/m0-blueprint.md` §10 addendum,
informed by `research/t3code-orchestration.md`):
- `switch-engine` — per-project switch locks; `handover-engine` — 3-way
  handover summaries; `diff-guard` — pre-merge diff checks;
  `lease-watchdog` — heartbeat leases for dispatched work.
- `checkpoint-service` — per-turn checkpoint refs via `git` using a
  **temporary `GIT_INDEX_FILE`** so the user's real index is never touched
  (`refs/noodlecup/checkpoints/...`, §10.2).
- `worktree-handoff` — escalation from shared workspace to isolated
  worktree (§10.3).
- `conflict-radar` — in-memory **`git merge-tree --write-tree --name-only
  <a> <b>`** between branches; never touches disk or index (§10.4).
- `mcp-server` — stdio MCP server exposing **`delegate_task`**
  (cross-profile/cross-project child dispatch; requires an explicit
  `projectId` or `parentTicketId`) alongside the lock tools (§10.1).
- `orchestrator-loop` — **stateless**: dispatch/verify/now/lease callbacks
  are injected; no hidden scheduler state.
- Server surfaces: `/api/tickets*` (+ `/run`, `/worktree-handoff`),
  `/api/locks*` (+ `force-release`), `/api/handovers*` (+ `resolve`),
  `/api/threads/:id/checkpoints*` (+ `restore`),
  `/api/projects/:id/git/conflicts`; WS broadcasts `ticket_updated`,
  `lock_updated`, `handover_updated`, `conflicts_updated`,
  `git_diff_changed`, `queue_updated`.

### Track B degradation & `apps/web` seam
- Every Track A route is consumed in `apps/console` through
  `optional()`/`isMissingEndpoint` guards: **404/501 degrade quietly**
  (hidden badges/sections, honest inline notes) — zero crashes or toast
  spam on mount. Keep new Track A consumers behind the same guards.
- **8 pure helpers** in `apps/console/src/lib/`, each with a Vitest suite:
  `draftStore`, `messageQueue`, `composerPalette`, `threadFilter`,
  `timelineSearch`, `commandPalette`, `notifications`, `threadExport` —
  zero React/DOM/API per the pinned no-duplication rule.
- `apps/web/src/main.ts` `submitWaitlistEmail()` is a **local-only** seam:
  a deduplicated `localStorage["noodlecup:waitlist"]` array with honest
  status copy ("waitlist DB connects later"); swapping in
  `POST /api/waitlist` is a one-function change (blueprint
  `docs/archive/landing-page-copy-and-concept-blueprint.md` §4, `TODO(db)` marker).
- **Gotcha (Vite `crossorigin` + `file://`):** Vite's built
  `apps/web/dist/index.html` tags its module script and stylesheet with
  `crossorigin` (verified in the built output). Module scripts carrying
  `crossorigin` fail under the `file://` protocol (opaque origin), so never
  load `dist/` via `file://` — it ships over HTTP (server `/site/` mount or
  Vercel), and the in-app experience is a bundled React overlay in the
  console, not a `file://` load.

---

# Part II — T3 Code era (2026-12-24 → 12-29, `b8e3395..2bd8622`)

All decisions below verified from `git log`/`git show` and the live files on
`HEAD` (`2bd8622`). Worker threads moved from BB to T3 Code in this window;
thread UUIDs are not recorded in git for merged/pruned worktrees (see
[README.md](README.md)).

## 11. Loopback internal MCP bridge & fork-safe thread-native subagents (`79a65a9`)

Blueprint: `docs/mcp-bridge-and-thread-subagents-blueprint.md`.

### `POST /internal/mcp/:server` (loopback-only)
- **Decision:** built-in stdio MCP shims (`browser`, `devtools`,
  `orchestration`) execute against the **live server singletons** through an
  in-memory loopback bridge instead of spawning duplicate MCP processes with
  missing wiring. Always active regardless of `NOODLECUP_EXPOSE_MCP` or
  `mesh_settings`.
- **Security invariants (non-negotiable):**
  - `NOODLECUP_INTERNAL_MCP_TOKEN` is a random **256-bit per-boot token**
    (`randomBytes(32).toString("hex")`) held **strictly in memory** — never
    written to `session-*.json`, SQLite, `SecretStore`, or logs; injected
    exclusively into child process environments via `resolvedSecrets`/`spawn`
    env.
  - `buildSessionConfig(thread)` emits **only non-secret** env vars on disk
    (`NOODLECUP_HOME`, `NOODLECUP_DB`, project/thread/browser-session ids,
    `ELECTRON_RUN_AS_NODE` in Electron). The token key is **omitted entirely**
    from `session-*.json` — omitting it avoids literal `${VAR}` shadowing in
    MCP clients that don't interpolate placeholders.
  - Hard loopback `remoteAddress` check (403 otherwise) + constant-time
    bearer check (`verifyBearerToken`, 401 on missing/invalid).
  - Caller context headers (`x-noodlecup-thread-id`,
    `x-noodlecup-project-id`, `x-noodlecup-browser-session`) are validated
    against SQLite before reaching handlers.
  - `forwardMcpMessageToBridge` POSTs JSON-RPC with a generous abort timeout
    (default `600_000` ms).
- **Tool counts on `HEAD` (verified from source):** browser **27**
  (`packages/browser/src/mcp-server.ts` `TOOL_NAMES`), devtools **38**
  (`DEVTOOLS_TOOL_DEFINITIONS`), orchestration **10** (`TOOL_DEFINITIONS`:
  `delegate_task`, `worktree_handoff`, `spawn_subagent`,
  `subagent_list`/`status`/`cancel`, `lock_acquire`/`read`/`release`/
  `edit_temp`). The opt-in HTTP `/mcp` endpoint carries **4** thread tools
  (`list_threads`, `launch_thread`, `read_thread`, `send_message`).

### Fork-safe subagents (`SubagentService`)
- `spawn_subagent` creates **thread-native** subagents (real `threads` rows,
  not ephemeral processes): `DEFAULT_SUBAGENT_MAX_DEPTH = 4`, wait-completion
  timeout default 120 s (clamp 1 s–600 s), optional worktree provisioning via
  `WorktreeHandoff`.
- **`MIGRATION_015_SQL`** adds `idx_threads_origin_kind` +
  `idx_threads_visibility`; the columns themselves (`visibility` default
  `'visible'`, `notify_parent` default **`'off'`**, `origin_kind` nullable)
  are added idempotently via `ensureThreadColumns` in `client.ts` **before**
  the index SQL runs, so upgrades never fail on duplicate columns.
- **Rule:** `notify_parent` defaults to `'off'` — a subagent never silently
  notifies its parent; `origin_kind` distinguishes spawned vs imported
  threads (console `SubagentTree` renders monochrome `Spawned`/`Imported`/
  `Hidden` badges from `visibility`).

## 12. Desktop packaging: MCP bundling & the `playwright-core` ESM fix (`7242510`, `cc718c4`)

- Built-in MCP server shims are **bundled and unpacked** in the desktop app
  (`apps/desktop/dist/browser-mcp-cli.js`, `asarUnpack`ed) so packaged builds
  keep working.
- **Gotcha (root cause, `cc718c4`):** `playwright-core` is a **CommonJS**
  package that resolves `package.json`, `lib/`, `bin/` and `webp_codec.wasm`
  relative to its **own `__dirname`**. esbuild bundling it into ESM
  `main.mjs` produced bare `__dirname` calls; shimming `__dirname` alone
  would still break the relative lookups. **Decision:** keep
  `playwright-core` in `external: ["electron", "playwright-core"]`, declare
  it directly in `apps/desktop/package.json` dependencies, and add
  `node_modules/playwright-core/**/*` to `electron-builder.json` `asarUnpack`.
  `main.mjs` carries a `createRequire(import.meta.url)` banner for the few
  CJS requires that remain.
- **Product awareness (`7242510`):** `buildNoodlecupEnvironmentContext()`
  injects a one-shot, **strictly data-driven** preamble telling the agent
  which project and which MCP servers are *actually attached*
  (`attachedMcpServers` from live config). Never claim a tool is present when
  its server is absent.

## 13. App Connect MCP — OAuth auto-discovery, DCR & revoke (`cbc8a34`, `3cbdb4e`)

Blueprint: `docs/app-connect-mcp-blueprint.md` (roadmap `0.1` Step 6).

- **29 verified presets** in `apps/server/src/runtime/mcp-presets.ts`
  (airtable … vercel); **`n8n` intentionally excluded** (comment in source).
- One-click Connect: OAuth metadata **auto-discovery (RFC 9728 / RFC 8414)**
  → **Dynamic Client Registration** when advertised (clean prompt for Client
  ID otherwise; never bundle vendor client secrets in the repo) → system/in-app
  browser consent → loopback callback with **PKCE `S256`** → tokens strictly
  in `SecretStore` → auto-test `tools/list` → live status. Token lifecycle:
  honest expiry, manual Refresh, Reconnect, **Disconnect = best-effort
  RFC 7009 revoke** + delete all SecretStore refs.
- **Zero secrets outside SecretStore:** tokens, client secrets and DCR
  `client_secret` never touch SQLite, `session-*.json`, logs, or API
  responses. **`MIGRATION_016_SQL`** indexes `mcp_servers(oauth_connected)`;
  the OAuth metadata columns (`oauth_issuer`, `oauth_registration_url`,
  `oauth_revocation_url`, `oauth_resource_url`, `oauth_last_error`,
  `oauth_last_tested_at`, `last_tool_count`) are ensured via
  `ensureMcpServerColumns` — non-secret metadata only.
- **29 official vendor SVG logos** bundled at
  `apps/console/src/assets/logos/integrations/` (`3cbdb4e`) — zero runtime
  fetches, per the official-logos rule (brand logos stay full-color).
- UI: **Settings → Integrations** (`IntegrationsSection.tsx`, registered in
  `sections.ts` under the "Agents & Tools" group; the registry is now 17
  sections in 4 groups).

## 14. Steer-while-streaming & queue dedupe (`44cc2d3`)

Blueprint: `docs/steer-while-streaming-fix-blueprint.md` (supersedes §4.1.2/
§4.2.2 queue mechanics of the archived chat-ui-upgrades master blueprint —
behavior fix only).

- The **pi bridge always sends `streamingBehavior:"steer"`** (never
  `followUp`); concurrent turn waiters resolve on **one** `agent_end`; the
  event accumulator only resets on a new run.
- The **console stopped syncing user-queued drafts to the server queue**,
  removing the double-flush race that surfaced pi's rejection.
- Gotcha: mid-turn user input is now *steered into the running turn*; do not
  reintroduce a second flush path (client + server) for queued drafts.

## 15. Resume, cold-start & shutdown semantics (`71ec651`, `074ab0a`, `98f08a6`)

Blueprint: `docs/resume-where-left-off-blueprint.md`.

- `lib/workspacePrefs.ts` persists the last active thread/module and restores
  it on startup; running threads/subagents **auto-resume**.
- **Running status is preserved across shutdown** (`session-manager.ts` +
  `thread-lifecycle.ts`): a restart mid-turn does not erase the running
  state; status/error notices render as **system notices** in the timeline
  (never as user messages).
- **Cold-start gotcha:** the server must **await `SecretStore` hydration**
  before resume logic touches credentials (`98f08a6`) — racing the resume
  path against an unhydrated store produced false auth failures on boot.

## 16. Data-driven, zero hardcoding (AGENTS.md Rule 8, `b471a0d`, `979c05f`)

- **Rule:** never hardcode provider fields, categories, labels, plans, or UI
  sections/functions when structured data exists from the provider, server,
  or registry. Read and pass real structured fields end-to-end; inspect live
  schemas before designing parsers or fallbacks.
- Applied concretely by `979c05f`: provider quota rows preserve the real
  **`window`/`name`/`group`** fields and stale snapshots are refreshed —
  Limits/Usage UIs render whatever the provider reports, never a fixed set.

## 17. Font scaling & Focus Mode (`e12550a`, `6adf301`, `6819ea0`, `2bd8622`)

- **App Components font knob** scales Tailwind text tokens **and** chrome px
  utilities (`e12550a`); slider range fixed to **8px–20px** (`6adf301`).
  **Workbench** timeline text utilities scale with the knob too (`6819ea0`).
  New text-bearing components must use the scaled tokens, not fixed px.
- **Focus Mode (`2bd8622`):** `Settings → Appearance` group with a live
  mini-shell preview; **`Ctrl/Cmd+Shift+Z`** toggles (ignored inside
  inputs). Pure helper `lib/focusMode.ts`: `effectiveFocusLayout()` masks
  layout **non-destructively** (saved `shellPrefs`/`rightPanelPrefs` are never
  mutated while focus is on), `applyFocusModeToElement()` sets
  `data-focus-mode`/`data-focus-dim`/`data-focus-width` on `<html>`, storage
  `localStorage["noodlecup:focus-mode"]` with corrupt-storage recovery. An
  "Exit focus" affordance renders **only** when focus is enabled, so users
  can never get trapped with all columns hidden.

## 18. File links, VS Code icons & the swimlane Git graph

### Filesystem-verified file links (`4dbcad6`, `c5b3c7b`, `728c307`)
- A path in an LLM response renders as a **clickable pill only after an
  exist-on-disk check** (`4dbcad6`); file references across responses render
  and open (`c5b3c7b`), with tightened guards and icons/links for plain paths
  and panel tabs (`728c307`).

### VS Code icon themes (`af0e331`, `0b1c735`, `2a25463`)
- Extensible file/folder icon-theme registry + plugin-SDK contract
  (`af0e331`, merged `c316c37`).
- **Root cause of missing md/ts/js/css/py icons:** `vscodeIconData.ts` never
  imported `vscode-icons-js`' `LanguagesToIcon` (409 language entries) — the
  generated `FileExtensions1/2ToIcon` maps alone don't carry core language
  extensions. Fix (`0b1c735`): import `LanguagesToIcon` as the **lowest**
  extension tier (mirroring `dist/Index.js` resolution), unwrap CJS
  dynamic-import exports, **fail loudly** with missing map names instead of a
  silent destructure TypeError; prefer `file_type_light_*` bodies on
  light/mono-light surfaces where the pack ships both variants.
- Strict-TS gotcha (`2a25463`): guard regex capture groups in
  `pickVariantIconFile` (possible-undefined groups).

### Git graph — VS Code MIT swimlane engine (`b00b6a7` → `6539b83`)
- Git module rebuilt as a 4-column workspace (git-only nav, graph, branches,
  worktrees, `b00b6a7`), then five Graph+ iterations (`f809ada`, `e8a27b1`,
  `65c5456`, `65179c1`) culminating in `6539b83` (merged `7da0813`): a
  **clean port of the layout model of VS Code's Source Control History graph**
  (`microsoft/vscode`, `scmHistory.ts`, **MIT**). Dense swimlanes (previous
  row's output lanes become the next row's input lanes verbatim; a consumed
  lane is replaced by the commit's first parent or dropped), 22px decluttered
  UI. Lives in pure `apps/console/src/lib/scmSwimlanes.ts` (React/DOM-free;
  rendering in `GitGraphRowSvg.tsx`). **No AGPL-3.0 code is used.**

## 19. Monochromatic theme, high-contrast switches & chart palette (`f88a3dc`, `f8892e4`)

- `ThemeMode` extends to **`mono-dark`/`mono-light`**: zero-chroma OKLCH
  `.theme-mono` palette (52 pure-neutral tokens + restrained neutral-tinted
  status) in `theme.css`; new `--border-strong` token on all 4 themes;
  corrupt-safe theme pref fallback to dark.
- **Switches:** shared `<Switch />` primitive on dedicated
  `--switch-{track,border,thumb}-{on,off}` tokens defined in all four theme
  blocks, guaranteeing **|L_thumb − L_track| ≥ 0.55 in both on AND off
  states** everywhere. Replaced every duplicated inline `role="switch"` pill.
- **Charts:** dedicated `--chart-*` tokens as concrete OKLCH literals,
  **theme-isolated** (round-trip verified) — chart colors never inherit a
  theme's status tints.

## 20. Session importers: lossless, batched, repairable (`dac55a6` → `efd0c3e`)

Blueprint: `docs/bb-and-t3-fork-import-blueprint.md`.

- **Root cause of the original crash:** unbatched per-event SQLite
  transactions — importing a large bb tree (2,517 parent events + 85,464 raw
  child events across 9 subagents) ran thousands of individual
  `BEGIN IMMEDIATE`/`COMMIT` cycles synchronously on the Fastify event loop,
  spiking Electron scope memory to ~639 MB and crashing mid-import.
  **Decision:** batched transactions + yielding (`36b8320` made subagent sync
  non-blocking with adaptive lazy loading).
- **Atomic re-sync repair (`efd0c3e`):** a previously-truncated imported root
  is now **repaired**, not skipped — `importSessions` compares imported
  history against the source instead of treating any existing root as
  `skippedAlreadyImported`.
- **Honesty rule:** verification against real `~/.bb/bb.db` was a **read-only
  dry-run** comparing before/after per-type counts; live SQLite databases
  (`~/.noodlecup/noodlecup.db`, `~/.bb/bb.db`) are never mutated by tests or
  doc work.
- Old Session Importer (`dac55a6`) covers Pi `.jsonl`, OpenCode `opencode.db`
  and Antigravity `transcript.jsonl`; Settings → Threads
  (`03c90c3`/`fd15337`, `MIGRATION_011_SQL`) makes lifecycle/snooze/settle/
  auto-resume/workspace-mode runtime-enforced (zero stub badges).

## 21. Vault GraphRAG, clusters & menu cleanup (`65391f1`, `cd3efa1`)

- Obsidian-style **Vault Cluster Map** (project graph clustering) grounded in
  `docs/graph-rag-and-vault-graph-research.md`; `cd3efa1` added circular
  cluster layout, vault **gitignore/venv ignores**, and the GraphRAG MCP
  tools **`graph_overview` / `graph_context`** (devtools server) backed by
  `project-graph.ts`.
- ThreadMenu trimmed to essentials in the same commit.

## 22. Misc runtime & tooling gotchas (this window)

- **npm harness updates under nvm (`c847cc6`):** self-update must pin to the
  **owning binary's prefix**, else EACCES when the binary lives under nvm.
- **Harness update notices (`07cefb0`):** notices from CLI checks and live
  session stderr are persisted (`harness_update_notices`,
  `MIGRATION_013_SQL`) — zero secrets, parsed update metadata only — with
  global badges and a release check.
- **Usage honesty:** Usage module charts/heatmaps aggregate only real
  persisted `usage` events (SQLite + read-only local harness scans); trend/
  cost charts use AreaChart with an **honest zero baseline** (`8a7f350`).
- **Limits accuracy (`adaeb75`):** weekly/5h accumulated limits computed from
  real quota snapshots with 3-tier remaining thresholds; quota
  `window`/`name`/`group` preserved (`979c05f`).
- **Known test flake at `2bd8622`:** `subagent-service.test.ts` ("wait:true
  completion…" test) fails on **full-suite** runs with an unhandled rejection
  `database is not open` (`ThreadsRepository.patch` via
  `SubagentService.spawnSubagent`, `ERR_INVALID_STATE`) after the test DB has
  been torn down; it **passes in isolation** (4/4). Reproduced 3× on
  2026-12-29; left unfixed (docs-only scope) — treat as a timing-sensitive
  teardown race, not a logic failure, until proven otherwise.
- **Test baseline moved:** 84 files/855 tests (`b8e3395`) → **170 files/
  1,793 tests** (`2bd8622`); full-suite run 169/170 + the flake above.
  Typecheck passes (exit 0).

---

# Part III — T3 Code era, window 2 (`2bd8622..ce17dae`, 2026-12-29 → 12-30)

All decisions below verified from `git log`/`git show` and the live files on
`HEAD` (`ce17dae`; `main` === `origin/main` === `ce17dae`, 290 commits).
14 commits in range: 9 non-merge + 5 merge, every feature merged via a T3
worktree branch (`Merge commit '<sha>': <subject>` convention).

## 23. UI Guide Harness Environment — live data, honest catalogs (`20a2a04`, `b2f9370`, `ce17dae`)

Blueprint: `docs/ui-guide-harness-environment-blueprint.md` (header cites the
pre-merge worktree commit `61995f4`, which is **not** in `main` history — the
merged commit is `20a2a04` via `e5d773d`; a small header-drift gotcha).

- **4 live sections** in a new `harness` group (`UI_GUIDE_SECTION_GROUPS`):
  `harnesses` (Harnesses & Runtime), `tools-mcp` (Tools & MCP Catalog),
  `agent-playbook` (Agent Access & How-To), `env-snapshot` (Live Environment).
  Components in `components/modules/ui-guide/`, shared loader in
  `ui-guide/useHarnessSnapshot.ts`, pure helpers + catalogs in
  `lib/uiGuideHarness.ts` (+colocated tests).
- **Catalogs are verified counts, never guesses:** browser **27** /
  devtools **42** / orchestration **10**; unknown counts stay em-dash and
  unavailable sources render honest notices — zero fabricated data.
- **Catalog-sync discipline (gotcha):** the UI Guide tool catalog is a
  *snapshot* of the live MCP servers. `331d6df` grew devtools 38 → 42 without
  touching the catalog; `ce17dae` exists solely to sync it (38 → 42). Earlier,
  `b2f9370` added the missing `browser_a11y_audit` entry (26 → 27). **Rule:
  every new built-in MCP tool must update `lib/uiGuideHarness.ts` in the same
  change** — the test suite enforces parity.

## 24. Priority dev tools batch — honest drivers, perf & health monitors (`331d6df`, merged `72442d1`)

Blueprint: `docs/priority-dev-tools-blueprint.md` (worktree
`t3/build-priority-dev-tools-pg-mysql2`, base `2bd8622`).

- **Live `pg@^8` + `mysql2@^3`** added to `packages/db` dependencies;
  `external-readonly.ts` loads both via ESM interop. **Honesty rule:** tests
  accept either `driver_not_installed` (absent) or a real connection/auth
  error (present) — never fake success. Live verification reached the real
  local Postgres and honestly reported `password authentication failed` (the
  probe holds no credentials); no live MySQL server exists on the host, so
  mysql2 was verified at driver-load/interop level only.
- **`perf_smoke`:** bounded (1..50 requests, concurrency 1..10, timeout
  500..15000 ms, GET|HEAD) reusing the `http-request.ts` SSRF/allowlist
  policy. Percentiles (nearest-rank min/p50/p95/max/avg) describe **completed
  HTTP responses only**; transport failures count under `statusCounts.error`
  and never fabricate latencies; percentiles stay `null` when nothing
  completed. First hop only (`redirect: "manual"`).
- **`bundle_size_check`:** bounded, traversal-safe dist sweep with real raw +
  `zlib.gzipSync(level 6)` bytes; exact deltas vs a baseline snapshot, `null`
  when no baseline exists.
- **Health monitors (`MIGRATION_017_SQL`, `health_monitors`):** loopback-only
  checks unless `NOODLECUP_HEALTH_ALLOW_REMOTE=1`; the scheduler
  **self-pauses under `NODE_ENV=test`/`VITEST`**; WS broadcast
  `health_monitor_updated`. UI: `HealthMonitorsCard` inside `ServicesSection`
  (ui/select primitives, two-step Dialog delete — zero `window.confirm`,
  zero native select).
- **Honest waitlist (`apps/web`):** pure `waitlist.ts` (fetch seam, DOM-free)
  posts to `POST /api/waitlist`; `persisted: true` **only** when the server
  accepted; 429/network/server errors report `persisted: false` with a
  machine-readable reason. **The localStorage fake-success seam was removed** —
  a signup that did not reach the database is never reported as saved.

## 25. 22-theme registry — pure OKLCH blocks + mathematical audits (`2b1805a`, merged `4017fda`)

Blueprint: `docs/editor-and-coding-themes-blueprint.md` (worktree
`t3/extend-console-themes-vs-code-cursor`).

- **Registry-first:** `lib/themeRegistry.ts` is the single pure data source —
  22 `ThemeDefinition`s (original 4 preserved **byte-for-byte** + 18 new:
  vscode-dark/light, cursor-dark/light, codex-dark/light, claude-dark/light,
  dracula, nord, tokyo-night, catppuccin-mocha/latte, gruvbox-dark/light,
  one-dark, solarized-dark/light); `ThemeMode` is derived from the literal
  data via `as const satisfies`. `prefs.ts` derives `THEME_MODES`,
  `parseThemeMode`, `isLightThemeMode`, `themeRootClasses` and
  `applyThemeToElement` from the registry — switching themes leaves **zero
  stale `theme-*` classes**, and light-polarity themes automatically get light
  file icons.
- **`theme.css`:** 18 new pure-OKLCH blocks appended after the untouched
  original 4; chart/SCM-graph palettes stay inherited everywhere.
- **Test-enforced contract (`themeRegistry.test.ts`):** per-polarity block
  existence, **zero hex/rgb/hsl** in new blocks, **no orphan variable names**,
  and mathematical OKLCH contrast bounds (fg vs bg/canvas/raised ≥ 0.55;
  switch thumb vs track ≥ 0.45 in both states) for all 22 themes. Keep new
  themes inside this contract.
- Settings → Appearance catalog is data-driven, grouped **Core / IDE & AI
  Styles / Coding Themes** with an All/Dark/Light polarity filter.

## 26. Plan A — observability & deploy modules, wiring deliberately deferred (`03e56d4`, merged `c1b40be`)

Blueprint: `docs/observability-and-deploy-tools-blueprint.md` (worktree
`t3/plan-a-observability-deploy-connectors`). Blueprint §8 guarantees
zero-overlap file ownership: `app.ts`, `devtools-mcp-server.ts` and
`internal-mcp-bridge.ts` were **not touched** — integration wiring lives in
§7 and is **still pending on `main`**.

- **Honest Sentry fetch:** SecretStore token ref, HTTPS-enforced base URL,
  bounded limit 1..50, token-redacted errors. **OTel summaries:** OTLP
  resourceSpans + Jaeger `data[]` + flat arrays; nearest-rank p50/p95;
  **nulls stay null**; loopback-only endpoints unless `allowRemote`.
- **Deploy connectors:** data-driven Vercel/Cloudflare/Fly/Railway; API mode
  (SecretStore token, injectable fetch) and CLI fallback via explicit argv
  (`runSpawnCapture`, bounded capture) with honest
  `'<cli> CLI not installed'` results.
- **Browser `deploy_smoke`:** injectable runner seam (open/consoleLogs/
  networkErrors/perfMetrics/closeTab; tab always closed in `finally`);
  vitals never fabricated; SSRF policy reused from `http-request.ts`.
- **`ops-mcp-tools.ts`:** 5 tool definitions (schemas derived from zod v4 via
  `z.toJSONSchema`) + `createOpsMcpHandler`; **`ops-routes.ts`:**
  `registerOpsRoutes(app, ctx)` → `/api/ops/observability/sentry`,
  `/api/ops/observability/otel`, `/api/ops/deploys/status`,
  `/api/ops/deploys/logs`, `/api/ops/deploys/smoke`. 400 for invalid input &
  SSRF-rejected targets; 200 with honest `ok:false` engine results otherwise.
- Same commit refreshed `docs/roadmap.md` to the `b2f9370` state and **fixed
  the broken T9 blueprint link** that earlier snapshots flagged.

## 27. Plan B — HMAC webhooks, tool budget profiles & UI debug polish (`42e0fe9`, merged `d2a55b8`)

Blueprint: `docs/webhooks-tool-profiles-and-ui-debug-blueprint.md` (worktree
`t3/plan-b-hmac-webhooks-tool-budget`). Fully self-contained; **no integration
wiring** — none of it is registered on `main` yet (see §29 inventory).

- **Webhook sources:** `generic` / `github` / `sentry` providers with
  `timingSafeEqual` HMAC verification (sentry = raw hex, no `sha256=`
  prefix), ±5-minute replay window for `generic`, event allowlist,
  sliding-window rate limiter, **256 KB payload cap**.
- **Secret handling:** sources persist as an **atomic JSON file** (temp file
  in the same directory, **mode `0600`**, then rename) holding **`secretRef`
  only** — plaintext secrets live in `SecretStore` and never touch disk;
  client-facing views never expose secret values or refs.
- **Routes (unmounted):** `/api/webhooks/sources` CRUD (zod-validated,
  `hasSecret` views) + `/api/webhooks/ingest/:sourceId` verifying exact raw
  body bytes via encapsulated buffer parsers.
- **Tool profiles:** `minimal` / `frontend` / `backend_infra` / `full`
  context-budget profiles; `filterToolsByProfile` with layered include/exclude
  overrides; token estimates are honestly marked `~` (chars/4 heuristic).
- **UI debug polish:** `reactSourceGrab.ts` (React-runtime-free fiber walker
  with honest `null` degradation), `previewAnnotations.ts` (percent coords,
  clamp/create/markdown/serialize), `PreviewAnnotationsOverlay.tsx`
  (stopPropagation pinning, inline edit card, two-step delete,
  `onSendToComposer` seam), `ToolProfilesAndWebhooksCard.tsx` (standalone,
  props-injected — **not registered in `settings/sections.ts`**).

## 28. Deferred fleet & brainstorm blueprints (`ad6dd12`, docs-only)

- **`docs/multi-node-fleet-blueprint.md` — Draft, Deferred (`0.2`):**
  zero-config fault-isolated fleet from the MacBook Pro app — MacBook Pro,
  Mac Studio ×2, 4× DGX Spark, 512 GB VPS, iPhone/Android. Core invariants:
  **no mandatory hub** (every machine runs autonomous `apps/server`),
  brokered introduction + direct runtime (orchestrator steps out of the data
  path), separate `control` vs strictly-scoped `service` tokens,
  loopback-by-default security, re-sync resume (`?sinceSeq=<n>`), held
  branches untouched. Grounded in
  `notes/research/multi-device-networking-and-fleet-research.md` (estimates
  explicitly marked `~`).
- **`docs/brainstorm-quota-benchmark-blueprint.md` — Draft, Deferred (`0.2.5`,
  slot added to `docs/roadmap.md`):** Brainstorm Canvas (MIT Excalidraw or
  custom SVG — never AGPL) → task splitter with calibrated `~` P50–P90 token
  ranges → weekly quota-reset Calendar packer → 24h TTFT / tokens-per-sec /
  429 heatmap (empty cells stay `—`).
- **Do not implement either blueprint yet** — both headers say
  "DO NOT implement yet"; migration note (written at `ad6dd12`): next unused
  number after `MIGRATION_017_SQL` was `MIGRATION_018_SQL`. **Update at the
  `820ddd0` snapshot:** `MIGRATION_018_SQL` is now taken by Mobile Connect v2
  — the next unused number is **`MIGRATION_019_SQL`** (see Part IV).

## 29. Pending integration wiring inventory (NOT wired on `820ddd0` — re-verified 2026-12-30 — honest!)

> **RESOLVED (`2f3c75f`, merged `888d7e5`, 2026-12-31):** every row below is
> now wired on `main` — see §39. Kept for history.

Modules merged with full test coverage but **zero live wiring**; wire these
in a dedicated pass (then repack the desktop app):

| Module | From | What is missing |
|---|---|---|
| `ops-routes.ts` + 5 `OPS_MCP_TOOLS` | `03e56d4` | Not registered in `app.ts`; not exposed via `devtools-mcp-server.ts` / `internal-mcp-bridge.ts`. |
| `webhook-routes.ts`, `event-webhooks.ts` | `42e0fe9` | No `/api/webhooks/*` routes mounted in `app.ts`. |
| `tool-profiles.ts` | `42e0fe9` | No profile selection applied to MCP tool lists. |
| `ToolProfilesAndWebhooksCard.tsx` | `42e0fe9` | Not registered in `settings/sections.ts`. |
| `PreviewAnnotationsOverlay.tsx`, `reactSourceGrab.ts`, `previewAnnotations.ts` | `42e0fe9` | Not consumed by any component. |
| `mcp_server_updated` WS listener | — | Server emits in **9 places** in `app.ts`; **zero listeners** in `apps/console/src/`. |

## 30. Test baseline & gate at `ce17dae`

- **Verified in a fresh worktree (2026-12-30):** `pnpm -r build` exit 0,
  `pnpm -r typecheck` exit 0, `pnpm test` — **185 test files / 2,010 tests,
  all passed**.
- Baseline progression: 84 files/855 tests (`b8e3395`) → 170/1,793 (`2bd8622`,
  1 flake) → **185/2,010 (`ce17dae`, clean)**.
- The `subagent-service.test.ts` full-suite flake recorded at `2bd8622`
  (§22) **did not reproduce** at `ce17dae` — still treat it as
  timing-sensitive teardown until proven otherwise.
- Held branches untouched throughout: `mobile` (`c2cf985`) &
  `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` (`e4d1c47`),
  both forked from `23ff01c` (merge-base re-verified).

---

# Part IV — Mobile Connect v2 merge (`0d65baf` → `d288499` → `fc026a8`, snapshot `820ddd0`, 2026-12-30)

All facts below verified from `git log` / live files at `main` ===
`origin/main` === `820ddd0` (295 commits, `git rev-list --count main`).

## 31. Reconciliation decisions

- **Why the held `mobile` (`c2cf985`) and `e4d1c47` refs are superseded:**
  Mobile Connect v2 (`docs/mobile-connect-blueprint.md`, built on
  `mobile-connect-v2` from `44cc2d3`) re-implemented the full v3 scope on
  current `main` — QR+PIN pairing, device auth, WS guard, notification
  router, Web Push/VAPID, PWA shell, pair screen, network discovery — plus
  the v2 additions (reconciled onto `MIGRATION_001..017`, modular Settings,
  22-theme registry, Focus Mode, strict zinc tokens). **Zero v3 features are
  missing from the merge.** Both held refs fork from `23ff01c`
  (merge-base re-verified at `820ddd0`) and remain **HELD, UNMERGED** — the
  only two unmerged refs (`git branch --no-merged main`) — until the user
  explicitly decides otherwise.
- **Migration renumbering (`016` → `018`):** the WIP snapshot (`0d65baf`)
  carried the mobile tables as `MIGRATION_016_SQL`, colliding with `main`'s
  shipped `016` (App Connect OAuth index, `cbc8a34`) and `017`
  (`health_monitors`, `331d6df`). The reconcile merge (`d288499`) renumbered
  them to **`MIGRATION_018_SQL`** — append-only rule preserved; `016`/`017`
  were never rewritten. `MIGRATION_018_SQL` adds `paired_devices`,
  `pairing_tokens`, `push_subscriptions`, `notification_settings` (+3
  indexes). **Next unused number: `MIGRATION_019_SQL`.**
- **Merge shape:** `d288499` merged `main` (`05bfde6`) into
  `mobile-connect-v2`; `fc026a8` merged `d288499` into `main` with `--no-ff`
  (parents `05bfde6` + `d288499`). Backup branch
  `backup/mobile-connect-v2-pre-merge` (`0d65baf`) preserves the pre-merge WIP
  snapshot; `mobile-connect-v2` + worktree `noodlecup-mobile-v2` are clean and
  prunable after user confirmation.

## 32. Key security & platform invariants (Mobile Connect v2)

- **Unified responsive shell:** one `FourColumnShell
  (apps/console/src/components/shell/FourColumnShell.tsx)` renders desktop
  (≥ 768px) and mobile (< 768px, or `?view=mobile`; `?view=desktop` forces
  desktop — `App.tsx`) — bottom navigation dock + slide-over drawers with
  safe-area insets. There is **no duplicate `MobileApp.tsx`** (verified absent
  via `find`); `apps/mobile` is a thin **Capacitor 6.2.4** wrapper
  (`app.noodlecup.mobile`, `webDir: ../console/dist`) over the same console
  build — one codebase.
- **No silent APNs dismiss pushes:** Web Push never sends
  `{ action: "dismiss" }` to Apple endpoints (`*.push.apple.com` / iOS) —
  APNs forces a visible banner and throttles/blacklists silent pushes.
  iOS dismissal goes through the live WS `thread_read` → SW `postMessage`
  + Badging API `clearAppBadge()`.
- **Push permission is user-gesture-only:** `PairScreen` never calls
  `Notification.requestPermission()` after `await api.pair(...)`; an explicit
  "Enable Push Notifications" button (plus iOS Share → Add-to-Home-Screen
  hint when not standalone) is required.
- **`#code=` URL scrubbing:** the pair screen reads `location.hash`, captures
  the code in memory, and immediately `history.replaceState(null, "",
  "/pair")` — the pairing secret never lingers in history or URL bars.
- **WS `Origin` CSWSH guard:** the `/ws` upgrade handler validates `Origin`
  via `isOriginAllowed()` (`security/http-guards.ts`) against
  `NOODLECUP_ALLOWED_ORIGINS` + mesh origins; `null` origins and disallowed
  origins get **403 before upgrade** (`app.ts`).
- **Proxy-header anti-spoofing:** `runtime/mobile-auth.ts` never trusts
  `X-Forwarded-*`/`Tailscale-*` headers on non-loopback requests (leftmost
  `X-Forwarded-For` spoofing blocked — reading the leftmost entry would let
  attackers spoof `127.0.0.1`); forwarding headers force "remote" unless
  `NOODLECUP_TRUST_PROXY=1` explicitly opts in.
- **Scoped CORS:** `NOODLECUP_ALLOWED_ORIGINS` (`app.ts`) scopes the allowed
  origin list for the mobile/mesh surfaces.
- **Headscale guidance:** `network-info.ts` inspects `tailscale status
  --json` and `mesh_settings` and surfaces honest reverse-proxy (e.g. Caddy
  DNS-01 wildcard) guidance — self-hosted Headscale does not auto-provision
  node-level certs; `tailscale serve` (SaaS) does.
- **VAPID strictly in `SecretStore`:** lazily generated ECDSA P-256 pair
  stored as `vapid:private_key` / `vapid:public_key` (refs in
  `notification-router.ts`); never logged; subject defaults to a valid
  `mailto:` (`mailto:noodlecup@example.com`, APNs validates it).
- **Capacitor single-codebase seam:**
  `apps/console/src/lib/mobileConnection.ts` is the only
  platform-detection/native seam; Android build outputs
  (`apps/mobile/android/app/build/...`, debug APK at
  `.../outputs/apk/debug/app-debug.apk`) are gitignored — artifacts, never
  committed.
- **SW cache hygiene:** only `res.ok && res.type === "basic"` static assets
  are cached; `/api/*`, `/ws*`, `/mcp*`, `/sw.js` and non-GET requests are
  never cached; server sends `Cache-Control: no-cache` on `/sw.js` and
  `/index.html` and `application/manifest+json` for `.webmanifest`.

## 33. Worktree, flake & pack status at the merge

- **Worktrees (5, verified `git worktree list` at `820ddd0`):** main checkout
  (`820ddd0`); `noodlecup-mobile-v2` (`d288499`, merged at `fc026a8`, clean —
  prunable after user confirmation); `t3-491aa1c9-27a238d343c9b933` (`7242510`,
  merged; only untracked older draft `docs/mcp-bridge-and-thread-subagents-
  blueprint.md`, superseded by `main`'s newer copy); `thr_wrfcvbbw7g-1`
  (`23ff01c`, merged, clean); `thr_gtm3474ty8-1` (`e4d1c47`, HELD, clean).
- **Test flake:** `subagent-service.test.ts` reproduced **once** in the
  full-suite run at `d288499` (5 s timeout; full run 192/193 files,
  2,095/2,096 tests) and passed **4/4 (1.1 s)** in isolation — same
  timing-sensitive teardown class as §22; still unfixed (docs-only scope).
  Baseline: **193 test files / 2,096 tests** at `d288499` (file count
  re-verified via `git ls-tree`; 2,096 is the recorded run count). `pnpm -r
  build` + `pnpm -r typecheck` passed across all 12 workspaces; on `fc026a8` /
  `main`: `pnpm install --frozen-lockfile` + `pnpm -r build` +
  `pnpm --filter @noodlecup/desktop run pack` passed.
- **Desktop pack FRESH:** `@noodlecupdesktop` mtime 2026-12-30 04:20:53
  +0400, 235,674,952 bytes — repacked post-`fc026a8` (commit 04:20:34;
  `820ddd0` is `AGENTS.md`-only, 1 file). The stale-pack note from Part III
  no longer applies. (Superseded by the 2026-12-31 repack — see §42.)

---

# Part V — Window `820ddd0..7f1c4b5` (2026-12-30 → 12-31)

All facts below verified from `git log`/`git show` and the live files on
`HEAD` (`main` === `origin/main` === `7f1c4b5`, **323 commits**, 28 commits in
window: 8 merges + 20 non-merge). Gate numbers marked
**orchestrator-reported** come from the orchestrator's verification run at
`7f1c4b5`; this docs pass re-verified file counts, SHAs, tool counts, table
 counts, mtimes, and worktree state directly from disk/git.

## 34. Unified Token & Context Accounting (`6a4e624`, refactor `d39a206`)

Blueprint: `docs/token-and-context-accounting-blueprint.md`. Single source of
truth is **`packages/domain/src/usage.ts`** (pure, React-free — not a server
runtime file): `CANONICAL_USAGE_FIELDS`, `normalizeUsagePayload`,
`dedupeUsageKey`, `computeUsageTotals`, `computeContextUsedFromTurn`,
`estimateTokens`.

- **Disjoint cache subsets are the core rule:** Anthropic/Pi shapes report
  `cacheReadTokens`/`cacheWriteTokens` disjoint from input; OpenAI/Codex
  shapes report **`cached_input_tokens` as a subset of total input** — the
  normalizer subtracts it so `inputTokens` is **always disjoint from cache**
  in every shape. Never double-count cached tokens.
- **`reasoningTokens` is a subset of `outputTokens`** (where the provider
  defines it so) — rendered separately, **never added to totals**.
- **Zero fabrication invariant:** every unreported field stays absent/`null`
  — never defaulted to 0.
- `d39a206`: `code-index` reuses `estimateTokens` from `usage.ts` instead of
  its own chars/4 heuristic (no duplication).
- Zero DB migrations, zero API-shape breaks — `/api/threads/:id/stats` and
  ThreadMenu consume the same canonical fields.

## 35. Calendar Weekly Provider Quota Limits (`ba57251`, merged `049778f`)

Blueprint: `docs/calendar-provider-quota-limits-blueprint.md`. Pure console
change (`lib/calendarQuota.ts` + colocated tests, `CalendarProviderLimitsStrip.tsx`,
reset markers on month/agenda views, data-driven filters) — **zero DB
migrations, zero server changes**.

- **Data-driven, zero hardcoded providers:** the strip renders whatever the
  live provider/profile quota rows report (`window`/`name`/`group` per Rule 8).
- **Honest derived ranges:** the 7-day weekly range is *derived* from quota
  snapshot timestamps and labeled as such — never presented as a
  provider-reported reset time.

## 36. Benchmarks v1 (`5b71a7a`, merged `66ce05f`) + Local Session Benchmarks (`2b71697`, merged `b240fc4`)

Blueprints: `docs/benchmark-module-blueprint.md`,
`docs/local-session-benchmark-blueprint.md`.

- **Benchmarks module** (`apps/console/src/components/modules/benchmarks/`):
  OpenRouter public API (zero key) + Artificial Analysis API v2 (optional
  `SecretStore` key via `ArtificialAnalysisKeyDialog`), honest data-driven
  **Suggestions** matched against configured profiles, dual-mode **Live:
  Artificial Analysis** tab (iframe `X-Frame-Options: SAMEORIGIN` handled
  honestly — verified live 2026-12-30), **Local Runs** 24h heatmap +
  **User Rating** column fed by §38 ratings.
- **Local Session Benchmarks — 9 sources** (`LOCAL_BENCHMARK_SOURCES` in
  `packages/domain/src/local-benchmarks.ts`): `bb_agent_metrics`, `bb`, `t3`,
  `opencode`, `pi`, `noodlecup`, `codex`, `claude`, `antigravity`. Every
  SQLite connection opens strictly `{ readOnly: true }`
  (`packages/db/src/local-benchmark-reader.ts`, `external-session-reader.ts`);
  JSONL collectors parse timestamps/usage only. **Zero prose, prompts,
  thinking text, tool outputs, titles, or secrets retained** — numeric &
  categorical samples only; 5-minute in-memory TTL cache.
- **Schema realities (verified in readers):** OpenCode v2 has **no `session`
  table** — timing/usage come from `session_v2` + `session_message` (+
  `session_part`), with real TTFT `firstToken - created`; T3 telemetry lives
  in `orchestration_v2_projection_runs` /
  `orchestration_v2_projection_provider_turns` (`~/.t3/userdata/statev2.sqlite`).
- Heatmap: 24 columns in user local timezone, empty cells strictly `—`;
  Best/Congested Hours cards require **≥ 3 samples per hour** (honest notice
  otherwise). **Orchestrator-reported:** the local scan verified **25,140
  live samples** across the 9 stores on this machine at implementation time.

## 37. Code Symbol Index MCP Phase 1 (`29f01f3`, merged `db94fec`) + the Desktop ESM `typescript` fix (`3cda95f`)

Blueprint: `docs/code-symbol-index-mcp-blueprint.md`.

- **5 new devtools tools** (42 → 47 at the time): `symbol_search`,
  `symbol_read`, `symbol_refs`, `repo_map`, `index_status`. TS/JS/TSX/JSX
  parsed with the **`typescript` AST API** (`^5.8.0`, already in root
  `package.json` — zero new dependencies, zero native addon risk on Node 26):
  `code-index/{parsers,scanner,service}.ts`.
- **Disposable per-project index DB:** `<NOODLECUP_HOME>/indexes/<safeProjectId>.db`
  (WAL + FTS5/trigram), rebuilt from source on demand; project id sanitized
  against traversal (`sanitizeProjectIndexKey`). Fully separate from
  `noodlecup.db` — main-DB migration discipline untouched.
- **Gotcha — Desktop ESM `typescript` externalization (`3cda95f`):**
  `typescript` is **CommonJS** and references `__filename` at module load;
  esbuild-bundling it into the ESM `main.mjs` / devtools bundle threw
  `ReferenceError: __filename is not defined`. **Same root cause and same
  fix shape as `playwright-core` (§12):** keep `typescript` in esbuild
  `external`, declare it in `apps/desktop/package.json` `dependencies`, and
  add it to `electron-builder.json` `asarUnpack`. **Rule: any CJS package
  touching `__dirname`/`__filename` at load time must stay external +
  unpacked in the desktop bundles.**

## 38. Thread Task-Completion Ratings (`60b7b38`, merged `aac8c1b`)

Blueprint: `docs/thread-rating-feedback-loop-blueprint.md`. **`MIGRATION_019_SQL`**
adds `model_ratings`; calm monochrome **1–5 rating UI** (`TaskRatingControl`)
with optional `taskKind` + short `note`, mounted in `Timeline.tsx` and
`ThreadMenu.tsx`.

- **Anti-spoofing invariant:** `harnessId` and `model` are derived
  **server-side strictly from the real `threads` + `profiles` rows**
  (`rating-routes.ts`) — client payloads can never claim a different harness
  or model.
- Ratings feed straight back into the Benchmarks module (Local Runs
  leaderboard `User Rating` + ratings summary API) — real user signal, never
  fabricated.

## 39. `0.1` Integration Wiring (`2f3c75f`, merged `888d7e5`) — §29 RESOLVED

Blueprint: `docs/0-1-integration-wiring-blueprint.md` (base `d39a206`).
Completes the core `0.1` integration gap with **zero DB migrations, zero new
dependencies**:

- **Plan A wired:** `registerOpsRoutes` mounted in `app.ts` (`/api/ops/*`);
  the 5 `OPS_MCP_TOOLS` wired into `devtools-mcp-server.ts` /
  `internal-mcp-bridge.ts` (devtools 47 → **52**); UI Guide catalog synced
  47 → 52 / 84 → 89 total in the same pass.
- **Plan B wired:** `registerWebhookRoutes` mounted (`/api/webhooks/*`);
  new read-only **`GET /api/mcp/tool-profiles`** returning live
  `summarizeToolProfiles` over the real built-in definitions (zero hardcoded
  counts); `ToolProfilesAndWebhooksCard` registered inside `ToolsSection`
  (Settings → Tools — 18 sections unchanged);
  `PreviewAnnotationsOverlay` + `extractReactSourceFromElement` wired into
  `panel/BrowserTab.tsx` as an **opt-in** layer (default off — existing
  preview interaction unchanged).
- **Console WS gap closed:** `mcp_server_updated` listeners in the settings
  Tools/Integrations sections + module types (live refresh on server
  broadcast).
- Gate recorded in the blueprint header: `pnpm -r build` ✓,
  `pnpm -r typecheck` ✓, `pnpm test` **2,232/2,232** (worktree pass at base
  `d39a206`; pre-Brainstorm count).

## 40. Dual-Surface Brainstorm — Wave 1 backend (`0cd0d89`, merged `971e18d`) + Wave 2 frontend (`7d39aeb`, merged `7f1c4b5`)

Blueprint: `docs/brainstorm-dual-surface-blueprint.md` (supersedes the canvas
scope of draft `docs/brainstorm-quota-benchmark-blueprint.md`; weekly
quota bin-packing & 24h passive micro-probes stay in `0.2.5` follow-ups).

- **`MIGRATION_020_SQL`:** `brainstorm_boards`, `brainstorm_decisions`,
  `brainstorm_tasks` (+ `BrainstormRepository` in `packages/db`).
- **License & bundle discipline:** MIT `@excalidraw/excalidraw@0.18.1`
  (verified react `^17||^18||^19` support vs console `react@^19.3.1`; zero
  AGPL). The canvas is **lazy-loaded**, and `serializeAsJSON` is reached via
  **dynamic import only** (`BrainstormCanvasAdapter.tsx`) so **zero
  Excalidraw references land in the main chunk**.
- **One shared surface:** `<BrainstormSurface />` renders both the standalone
  **Brainstorm module** and the Right Panel **`brainstorm` tab** (the 13th
  tab kind); both pulse only on their own board via WS `brainstorm_updated`.
- **Compiler invariant:** raw Excalidraw stroke/coordinate JSON **never
  leaves the domain module to an LLM** (`packages/domain/src/brainstorm.ts`);
  agent patches preserve human node positions, place new nodes on a clean
  non-overlapping grid, and log decisions/tasks with honest `~` P50–P90 token
  estimates (`null` when unknown — never fabricated).
- **Optimistic concurrency:** every mutation increments board `version`;
  a stale write returns **409 "board version conflict"** → UI offers Reload
  (no silent overwrite).
- **4 new MCP tools** → devtools 52 → **56**, total wired 89 → **93**.

## 41. Operational lesson — GLM 5.3 Flash congestion windows (**orchestrator-reported**, 2026-12-30)

Live telemetry observed by the orchestrator on `nvidia/z-ai/glm-5.3-flash`
(not recorded in git; treat as orchestrator-reported): **congested hours
09:00–14:00 UTC+4 (~30.79% errors)** vs **golden window 00:00–03:00 UTC+4
(~1.78% errors)**. Schedule heavy multi-phase builds inside the golden
window; mid-day is retry/fallback-provider territory (fallback chain per §6).

## 42. Migration, gate & pack state at `7f1c4b5`

- **`main` ends at `MIGRATION_020_SQL` (20 total, append-only); next unused
  number is `MIGRATION_021_SQL`** — applies to the deferred
  `docs/multi-node-fleet-blueprint.md` (`0.2`) and any future migration.
- **Gate at `7f1c4b5` (orchestrator-verified):** `pnpm -r build` ✓,
  `pnpm -r typecheck` ✓ across all **12 workspaces**, `pnpm test` —
  **213 test files / 2,282 tests passed, zero flakes** (the 213-file count
  independently re-verified via `git ls-tree -r main`; the
  `subagent-service.test.ts` flake did not reproduce).
- **Desktop pack FRESH:** `@noodlecupdesktop` mtime 2026-12-31 03:54:14
  +0400, 235,674,952 bytes (stat-verified) — repacked post-`7f1c4b5`.
- **Held branches untouched:** `mobile` (`c2cf985`) &
  `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` (`e4d1c47`)
  remain the only unmerged refs (`git branch --no-merged main` at `7f1c4b5`).
- **11 finished T3 worktrees** on disk, all merged (tips verified ancestors
  of `main`) — ready to prune on user confirmation; `thr_gtm3474ty8-1`
  (HELD) stays.

---

# Part VI — Window `7f1c4b5..48bc9b4` (2026-12-31 → 2027-01-01)

Snapshot 2027-01-01: `main` === `origin/main` === `48bc9b4` (341 commits).
18 commits in range (5 merges + 13 non-merge). Full workstream table in
[README.md](README.md); blueprint rows in [blueprints-index.md](blueprints-index.md).

## 43. Local Kokoro TTS daemon proxy, dual-engine playback & the Linux speech-dispatcher fix (`c00559e`, `48af45d`, merged `31c34e7`; abort fix `a7fb462`, merged `9b38ebd`)

Blueprint: `docs/local-kokoro-tts-blueprint.md` (Shipped).

- **Linux Electron Web Speech is silent by default:** Chromium disables the
  `speech-dispatcher` bridge unless `--enable-speech-dispatcher` is passed
  **before `app.whenReady()`**. Fix: `apps/desktop/src/main.ts` calls
  `app.commandLine.appendSwitch("enable-speech-dispatcher")` on
  `process.platform === "linux"`.
- **Server proxy (`tts-service.ts` + `tts-routes.ts`):** loopback
  Kokoro-82M daemon proxy. `NOODLECUP_KOKORO_URL` (default
  `http://127.0.0.1:8756`) is **loopback-only unless
  `NOODLECUP_KOKORO_ALLOW_REMOTE=1`**; daemon binary
  `NOODLECUP_KOKORO_BIN` defaults to `~/.local/bin/kokoro-daemon`, spawned
  with zero shell interpolation; 25 MB response cap; the service **never
  throws on boot** for invalid/missing config — it reports honest status
  via `GET /api/tts/status` instead.
- **Console dual-engine playback:** `useSpeechSynthesis.ts` engine selector
  `auto` / `kokoro` / `browser` (`auto` falls back to browser Web Speech
  when Kokoro goes offline); dynamic voice list in `TtsSettingsSection.tsx`.
- **⚠️ Node `req.raw` `"close"` trap (`a7fb462`):** in Node.js 16+, the
  request stream emits `"close"` **as soon as the POST JSON body finishes
  reading** — long before the response is sent. The first implementation
  bound the synthesis `AbortController` to `req.raw.on("close")`, aborting
  **every** real `POST /api/tts/synthesize` before upstream Kokoro
  responded. Fix: listen on **`reply.raw`** instead. Rule of thumb for this
  codebase: request-lifetime aborts belong on the response stream.

## 44. Kokoro TTS lookahead prefetch, Blob cache & gapless Web Audio playback (`7d48625`, `805d2b8` — both linear on `main`)

Blueprint + addendum: `docs/kokoro-tts-prefetch-and-cache-blueprint.md`.

- **Prefetch depth is deliberately 1** (`KOKORO_PREFETCH_DEPTH = 1`,
  `lib/ttsPrefetch.ts`): single-worker daemons queue anyway, and deeper
  lookahead wastes synthesis on early Stop. Prefetch triggers only after
  chunk `N` **begins playing**; in-flight promises are reused across chunk
  transitions.
- **Bounded LRU `Blob` cache** (`TtsAudioCache`): stores raw `Blob` +
  `synthSpeed` + `bytes` (never long-lived `URL.createObjectURL` strings),
  capped at `MAX_CACHE_CHUNKS = 12` / `MAX_CACHE_BYTES = 12 MB`, reused
  across playback rates `[0.5, 2.0]`.
- **Fast opening chunk:** `KOKORO_FIRST_CHUNK_WORDS = 16` drops
  time-to-first-audio while chunk `1` synthesizes.
- **Gapless root causes (live-benchmarked on `127.0.0.1:8756`, sr 24 kHz,
  `805d2b8`):** (1) chunk-size cliff — a 16-word opener plays ~1.4–6.2 s
  while a 42-word chunk takes ~7.9 s to synthesize (RTF ≈ 0.43), leaving
  1.6–6.5 s of dead silence; (2) each Kokoro WAV carries 27–57 ms leading +
  264–273 ms trailing baked-in silence (~300–330 ms per boundary); (3)
  `HTMLAudioElement` src-swapping inside `onended` adds 50–200 ms per
  transition.
- **Fixes:** progressive `KOKORO_CHUNK_RAMP = [16, 20, 30, 42]` greedy
  packing (short openers merge with following sentences up to 16 w);
  pure `lib/ttsAudio.ts` PCM trimming (`findTrimBounds` ~−40 dBFS +
  20/60 ms pads; `findMultiChannelTrimBounds`; `computeNextScheduledStart`)
  + sample-accurate `AudioBufferSourceNode.start(when, offset, duration)`
  scheduling on one lazy `AudioContext` (0 ms seams; `HTMLAudioElement`
  fallback when `AudioContext`/`decodeAudioData` unavailable). Rate changes
  update `playbackRate.value` on the playing node and reschedule pending
  nodes; teardown stops/disconnects all scheduled nodes and best-effort
  `api.cancelTts(jobId)`.

## 45. Testing-session 10 fixes — esp. the ACP/McpGateway MCP registration root cause (`27bbee0`, committed directly on `main`)

Blueprint: `docs/testing-session-10-fixes-blueprint.md` (Implemented; gate
217 files / 2,355 tests). Verified **empirically against live
`opencode v2.6.7 acp`** — not theoretical:

- **ACP stdio `env` schema:** `loadMcpServers()` forwarded `env` as a plain
  object; the ACP spec requires **`EnvVariable[]` (`[{ name, value }]`)**.
  Live probe: object shape → server silently **NOT spawned, zero errors**;
  array shape → spawned. Silent omission is the worst failure mode here —
  `McpGateway.buildSessionConfig()` now returns honest non-secret
  `warnings: string[]` that `SessionManager` logs.
- **ACP HTTP schema:** HTTP servers need the **`type: "http"` discriminator**
  and **`HttpHeader[]` (`[{ name, value }]`)**, not object headers.
  Live probe: old shape → **0 HTTP requests sent**; new shape → connects
  with the exact `Authorization` header.
- **`${VAR}` placeholders:** resolved secrets were never forwarded, so
  servers received literal `"${OBSIDIAN_API_KEY}"` / `"Bearer
  ${Authorization}"`. Fix: `expandEnvPlaceholders()` in
  `packages/bridges/src/util.ts` expands **strictly in memory** (never
  logged/written to disk); built-in stdio servers also receive
  `NOODLECUP_SERVER_URL` / `NOODLECUP_INTERNAL_MCP_TOKEN` so they reach the
  internal bridge even when an ACP worker sanitizes its ambient env.
- **Double `Bearer Bearer <token>`:** `buildSessionConfig()` emitted
  `"Bearer ${Authorization}"` while `resolveHeaderSecrets()` already
  returned `"Bearer <token>"`. Removed the extra prefix.
- **Header collision:** two HTTP servers using `Authorization` (e.g. GitHub
  + Notion) overwrote each other via `Object.assign`; now disambiguated
  with deterministic per-server keys.
- **Playwright MCP ↔ side-panel browser:** `@playwright/mcp` without
  `--cdp-endpoint` always spawns a standalone window. `McpGateway` now
  injects `--cdp-endpoint <loopback url>` (or `--headless` when no desktop
  CDP) via pure `resolvePlaywrightMcpArgs()`; `ManagedCdpDriver.ensureContext()`
  always validates `NOODLECUP_CDP_URL` through `resolveDesktopCdpUrl()`
  (loopback only, never `0.0.0.0`).
- Other shipped items: Brainstorm tab inherits thread name/project
  (`lib/brainstormUi.ts`); action sequence `Copy → Rating → Text-to-Speech
  → Fork → Loop Analyse` + portal `ui/tooltip.tsx` (no native `title`);
  inline archive icon removed from `Sidebar.tsx` (ThreadMenu keeps it);
  `InlineNoteEditor.tsx` replaces the popup note dialog; `isNoteEmpty`
  guard (zero HTTP 400 on empty saves); taller New Note input; copyable
  `threadId` chip in `WorkspaceTopBar.tsx`; grouped searchable Right Panel
  `+` tab picker (`lib/rightPanelPrefs.ts`).

## 46. In-app QR scanner + the camera-startup mount race (`686c298`, merged `708a2ea`; `959f52a`)

Blueprint: `docs/mobile-qr-scanner-blueprint.md` (Implemented; 90/90
console files, 1,121/1,121 tests incl. 18 new scanner tests with real
synthetic QR round-trips; debug APK 10.5 MiB with CAMERA merged,
aapt2-verified).

- `lib/qrScanner.ts` reuses the existing pairing policy verbatim
  (`parsePairingInput` / `normalizePairPath` / `isInsecureRemoteContext` —
  https any host, http loopback only, `/pair` path policy, `?code=`
  fallback, code-only mode for web/PWA). Decoder: **lazy-imported
  `jsqr`** (Apache-2.0, own Vite chunk) with a native `BarcodeDetector`
  seam and **permanent jsqr downgrade** on failure — no half-native state.
- **⚠️ Camera mount race (`959f52a`):** unmounting/remounting the `<video>`
  element while `getUserMedia` is starting breaks playback on some Android
  WebViews. Fix: keep the video element **mounted for the whole dialog
  lifetime**; only the stream/timer are torn down (guaranteed on
  success/close/Escape/unmount).
- Android: `AndroidManifest.xml` CAMERA permission + optional camera
  feature; **`MainActivity.java` needed no change** — Capacitor 6
  `BridgeWebChromeClient` already forwards runtime CAMERA for
  `VIDEO_CAPTURE` (verified in `node_modules`).
- Physical-camera verification on the OnePlus Nord N10 5G is **pending the
  user installing the rebuilt APK** (honest open item, recorded in the
  blueprint §7).

## 47. In-app Mobile Connect — native CORS origins & 1-click Tailscale HTTPS (`ef83946`, linear on `main`)

Blueprint: `docs/in-app-mobile-connect-tailscale-blueprint.md`
(Implemented; gate recorded in-commit: 218 files / 2,378 tests).

- **⚠️ `capacitor://localhost` has `URL.origin === "null"` in Node.** The
  exact-allowlist matcher now honors **any scheme** for the two
  `NATIVE_MOBILE_ORIGINS` (`https://localhost`, `capacitor://localhost`)
  across preflight, non-OPTIONS CORS reflection, the mutating CSRF guard,
  and `/ws` upgrades. Wildcards stay http(s)-only; `*` is never used.
  Origins are appended automatically when `mobileAuth.enabled` — zero
  `NOODLECUP_ALLOWED_ORIGINS` env vars for users.
- **Tailscale `httpsPort`:** optional field on
  `TailscaleServeInputSchema` / `TailscaleServeOffInputSchema`; spawned as
  `--https=<port>` argv (never shell). Scoped `--https=<port> off`
  preserves unrelated `:443` routes (e.g. `/pvvault`). Console card defaults
  to **8443** so existing `:443` routes stay untouched; status target-matches
  `serveUrl` to the real listener port; the loopback-target matcher is
  exported and shared with `network-info.ts` (dedupe).

## 48. Noodlecup Mobile v2 — E2EE relay blueprint (**DRAFT**, `d01c377`, merged `18c7c14`)

`docs/noodlecup-mobile-v2-e2ee-blueprint.md` — **status: Draft, awaiting
user review before implementation. Zero code shipped from it.** Key locked
facts for when (if) it is approved:

- New dedicated workspace **`apps/noodlecup-mobile`**
  (`@noodlecup/noodlecup-mobile`), Capacitor appId **`app.noodlecup.companion`**
  (distinct installable companion app; Android `applicationId` is
  effectively immutable after release signing — locked in Open Decision #1).
- Crypto: **ECDH P-256 + HKDF-SHA256 + AES-256-GCM via WebCrypto** as the
  primary suite (suite id `p256-hkdf-sha256-aes256gcm`); X25519 via
  `@noble/curves` is a fallback suite decided by a **Phase 0 Android WebView
  device-matrix spike** (no such package exists in the repo today — any
  addition needs a license audit). ECDSA P-256 transcript signing; host
  identity key in the existing `SecretStore`; directional subkeys +
  key-confirmation MAC; `pairCode` mixed into first-pairing confirmation.
- **`MIGRATION_021_SQL`** noted as next unused (re-verified on disk: `main`
  ends at `MIGRATION_020_SQL`); blueprint says re-verify again before Phase
  2 coding.

## 49. 7 mobile responsive UI fixes for 360–412px (`1aa4025`, merged `48bc9b4`)

Blueprint: `docs/mobile-responsive-ui-fixes-blueprint.md` (Implemented;
in-commit gate: console 90 files / 1,128 tests; full-suite gate re-verified
at `48bc9b4`: 218/2,378).

- Single-width mobile nav drawer (`max-w-full overflow-x-hidden`; `Sidebar`
  renders fluid `w-full` when no width prop is passed — App passes width
  only on desktop).
- Viewport-clamped TTS bar: `w/max-w calc(100vw-2rem)` below `sm:`,
  `min-w-0` title truncation, elapsed-only timer on narrow screens.
- **Touch-visible action icons:** hover-reveal controls
  (`sm:opacity-0 sm:group-hover/focus-within`) need
  `[@media(hover:none)]:opacity-100` or they are invisible on phones —
  applied to `MessageActionBar`, Timeline user-message row + raw-events
  toggle, and Sidebar section actions (cascade verified in built CSS).
- `ThreadNotificationSelect` removed from `WorkspaceTopBar` (component file
  kept; `ThreadMenu` still uses `onPatch`; Settings notifications
  untouched).
- Calendar month grid drops the rigid 560px scroll strip (7 fractional
  columns fit 360px); Git header/toolbar wrap instead of clipping; Settings
  fixed widths (`ConnectionsSection`, `SecretsSection`,
  `MobileConnectSection` `break-all`).

## 50. Migration, gate & pack state at `48bc9b4`

- **`main` still ends at `MIGRATION_020_SQL` (20 total, append-only); zero
  new migrations in `7f1c4b5..48bc9b4`; next unused number is
  `MIGRATION_021_SQL`** (claimed by the draft E2EE blueprint — re-verify
  before its Phase 2).
- **Gate at `48bc9b4` (re-run in this docs worktree):** `pnpm -r build` ✓,
  `pnpm -r typecheck` ✓ across all **12 workspaces**, `pnpm test` —
  **218 test files / 2,378 tests passed, zero flakes** (exit 0).
  Baseline progression: 213/2,282 (`7f1c4b5`) → 215/2,302 (`48af45d`) →
  217/2,355 (`27bbee0`) → **218/2,378 (`48bc9b4`, re-verified)**.
- **MCP tool counts unchanged:** built-in wired **93** = browser **27** +
  devtools **56** (51 literal + 5 `...OPS_MCP_TOOLS` spread;
  test-enforced `toHaveLength(56)`) + orchestration **10**; opt-in HTTP
  `/mcp` **4**. No new tools in this window.
- **Desktop pack FRESH:** `@noodlecupdesktop` mtime 2027-01-01 05:05:52
  +0400, 235,674,952 bytes (main checkout, stat-verified); debug APK
  11,276,700 bytes, mtime 2027-01-01 05:05:57 +0400 (CAMERA merged).
- **Held branches untouched:** `mobile` (`c2cf985`) &
  `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8`
  (`e4d1c47`) remain the only unmerged refs
  (`git branch --no-merged main` at `48bc9b4`).
- **10 worktrees** on disk at this snapshot (see README inventory): main
  checkout, `thr_gtm3474ty8-1` (HELD), 6 finished feature worktrees (all
  tips verified ancestors of `main`; two responsive-fix worktrees carry no
  unique commits), and 2 archive worktrees for this docs pass.
- **Out-of-scope doc drift observed (NOT fixed here):** root `README.md`
  (line 107) and `docs/project-overview.md` (line 5) still describe a
  "9-workspace" monorepo; `docs/roadmap.md` has no pointer to the draft
  Mobile v2 E2EE blueprint yet. *(Since fixed in the `4a9cabe` docs pass —
  both now say 16 workspaces; see §56.)*

## 51. Mobile v2 E2EE Relay — Phases 0–4 shipped; Mobile Connect on hold (`32523d9..4a9cabe`)

The draft `docs/noodlecup-mobile-v2-e2ee-blueprint.md` (§48) is now
**implemented**: Phase 0 `packages/relay-protocol` (`7c38872`), Phase 4
opt-in hardening modules (`78d4eab`), Phase 2 host relay bridge +
`MIGRATION_021_SQL` + desktop Relay card (`b5173c4`, merged `08a3b9a`),
Phase 3 `packages/mobile-core` + `apps/noodlecup-mobile` companion app
(`7bf8520`, merged `d3ed2cc`), Phase 1 zero-knowledge relay service
`apps/relay` (`6078e2d`, merged `ed8ca4c`), migration test sync (`946c812`),
then Keystore/default-URL/UI-rework/pairing fixes (`b4ef4b2`), wireframes
v2–v4 (`1f87c78`, `59ecdca`, `64f8dfa`), keepalive watchdog (`147d51b`),
overflow fix (`69eaf68`), event-batch storm + back gesture (`d03d05b`),
sync-storm/`?lazy=1`/413 (`0fa747a`), full Thread-module parity (`4a9cabe`).

**Hold decision:** at `4a9cabe` the Mobile Connect transport strategy is
**held for reflection & product alignment** — the companion app grew from a
quick-triage pager into full desktop-style parity, which collides with the
CF Free DO relay limits (§54). Grounded in
`notes/research/mobile-connect-relay-vs-tunnel-research.md` (E2EE relay vs
Cloudflare Tunnel vs Tailscale vs alternatives; recommended 3-tier launch
architecture). Do not resume Mobile Connect work without the user's
explicit decision.

## 52. `relay-bridge.ts` gotchas — allowlist, sync, 413, serialization (`b5173c4`…`0fa747a`)

- **Strict path-template RPC allowlist:** phone RPCs are dispatched only
  through a fixed `(method, path)` allowlist via `app.inject()` — no
  passthrough, no arbitrary routes (`relay-bridge.ts` §3 surface).
- **Sync replay storm:** unbounded WS event replay on join/reconnect
  trips the relay's `30 msg/s` limiter. Fix (`0fa747a`): replay capped at
  `MAX_SYNC_REPLAY_EVENTS = 100` and coalesced batches at
  `MAX_SYNC_BATCH_BYTES = 64_000`; larger gaps emit `resync-required` and
  the client switches to `?lazy=1` tail paging.
- **413 frame guard:** one encrypted `rpc-res` payload is capped at
  `MAX_RPC_RESPONSE_BYTES = 180_000` raw JSON bytes so base64url (~1.34×)
  + JSON envelope stay under the relay's `256 KiB` frame limit
  (`MAX_FRAME_BYTES = 262_144` in `packages/relay-protocol`); oversized
  responses surface as honest `413`, never a silently truncated frame.
- **Serialized E2EE sends:** `sendChain`/`sendSeq` are serialized per
  session (head-of-line blocking by design); concurrent unsent writes used
  to trigger disconnects — `64f8dfa` serializes them.
- **Keepalive watchdog:** static pings every 45 s
  (`DEFAULT_KEEPALIVE_INTERVAL_MS`), 15 s inbound watchdog
  (`DEFAULT_KEEPALIVE_TIMEOUT_MS`); Cloudflare idle hibernation is kept
  awake via a `WebSocketRequestResponsePair` static edge auto-response
  (zero-wake, `147d51b`); mobile wake-reconnect in `relayClient.ts`.
- **Epoch:** relay config carries an `epoch` that invalidates previously
  paired devices; epoch mismatch → `epoch_mismatch` → re-pair required
  (pairing/epoch fixes in `b4ef4b2`). Pairing codes are single-use with a
  5-min TTL; only `code_hash` is stored.

## 53. Android Keystore plugin — `minSdkVersion 23` + `allowBackup="false"` (`b4ef4b2`)

- First-party Capacitor plugin `KeystoreStoragePlugin` (+
  `KeystoreStorageEnvelope`) in
  `apps/noodlecup-mobile/android/app/src/main/java/app/noodlecup/companion/`
  backs companion-app secret storage with Android Keystore AES-GCM
  (`KeyGenParameterSpec`); registered in `MainActivity.java`.
- **`minSdkVersion = 23`** (Marshmallow) in `apps/noodlecup-mobile/android/variables.gradle`:
  AndroidKeyStore `KeyGenParameterSpec` + AES-GCM key generation require
  API 23 (see `docs/mobile-android-keystore-blueprint.md` §4).
- **`allowBackup="false"`** on the companion `AndroidManifest.xml` —
  Keystore-wrapped secrets must not ride an auto-backup transfer to
  another device. Note the deliberate split: `apps/mobile`
  (`app.noodlecup.mobile`) keeps `allowBackup="true"` — it stores no
  Keystore secrets.

## 54. Cloudflare relay limits & the Tailscale/VPN conflict (`apps/relay`)

Verified in `apps/relay/src/protocol.ts` + the research doc
(`notes/research/mobile-connect-relay-vs-tunnel-research.md`):

- **CF Free DO relay limits:** `MAX_FRAME_BYTES = 262,144` (256 KiB total
  JSON frame → ~180 KiB raw plaintext after padding + AES-256-GCM +
  base64url), `MAX_MESSAGES_PER_SECOND = 30` per 1,000 ms sliding window
  per socket, `MAX_CLIENTS_PER_ROOM = 8`, `MAX_JOIN_ATTEMPTS_PER_WINDOW =
  10`/10 s, Workers Free `100k` req/day shared across all rooms.
- **Tailscale blocks a user's personal/corporate VPN** — stock Android &
  iOS allow only **one active system VPN slot**. The E2EE WS relay and
  Cloudflare Tunnel both ride normal outbound HTTPS/WSS and **coexist with
  personal VPNs**; direct Tailscale does not. This constraint is a primary
  input to the Mobile Connect hold decision (§51).
- The relay is **zero-knowledge by construction:** it validates outer
  routing fields, tracks room membership, enforces size/rate limits, and
  forwards opaque `payload` strings verbatim — it holds no keys.

## 55. Kokoro TTS auto-start (`60aba63`)

The local Kokoro daemon now **auto-starts on launch**; the manual
Start/Stop controls were removed from the console
(`TtsSettingsSection`, `GeneralSection`, `TtsPlayer`,
`useSpeechSynthesis`) and from `tts-routes.ts` (`app.ts` wires the
auto-start). Blueprint: `docs/kokoro-default-autostart-blueprint.md`.
Loopback-only policy unchanged (`NOODLECUP_KOKORO_URL` loopback unless
`NOODLECUP_KOKORO_ALLOW_REMOTE=1`).

## 56. Migration, gate & pack state at `4a9cabe`

- **`main` ends at `MIGRATION_021_SQL` (21 total, append-only); next
  unused number is `MIGRATION_022_SQL`.** `MIGRATION_021` adds
  `relay_config`, `relay_devices`, `relay_pairing_tokens` (+2 indexes).
  Schema now has **51 `sqliteTable` definitions**.
- **16 workspaces** (7 packages + 9 apps, verified via `ls packages apps`);
  AGENTS.md / README.md / project-overview.md synced in this docs pass.
- **MCP tool counts:** built-in wired **95** = browser **27** + devtools
  **58** (test-enforced `toHaveLength(58)`; `brainstorm_list` +
  `brainstorm_create` added by `dd72a6e`) + orchestration **10**; opt-in
  HTTP `/mcp` **5** (`wait_thread` added; `read_thread` gains
  `compact`/`includeThinking`). UI Guide catalog comment still says "56"
  (code-side drift, out of scope for a docs-only pass).
- **Gate:** no full-suite `pnpm test` re-run for this docs pass (honest
  note). In-commit gates in `32523d9..4a9cabe`: 92 tests (`7c38872`),
  77 conformance tests (`6078e2d`). Last full-suite gate on record:
  218 files / 2,378 tests at `48bc9b4`.
- **Desktop pack FRESH:** `@noodlecupdesktop` mtime 2027-01-02 14:19:35
  +0400, 235,674,952 bytes (repacked immediately post-`4a9cabe`,
  main checkout, stat-verified). Companion debug APK 4,253,920 bytes
  (mtime 2027-01-02 14:18:13 +0400); `apps/mobile` APK unchanged
  (11,276,700 bytes, 2027-01-01).
- **Held branches untouched:** `mobile` (`c2cf985`) &
  `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8`
  (`e4d1c47`) remain the only unmerged refs
  (`git branch --no-merged main` at `4a9cabe`). **3 worktrees** on disk
  (main, `thr_gtm3474ty8-1` HELD, `t3-27d20292-…` @ `805d2b8` merged).
- **Mobile Connect transport strategy on hold** pending the research-doc
  review (§51) — `notes/research/mobile-connect-relay-vs-tunnel-research.md`
  was untracked (new) at snapshot time.
