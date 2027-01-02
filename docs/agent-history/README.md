# Noodlecup — BB Agent History Archive

Master index of every BB agent thread in project `proj_3u84kkfke6`, grouped by
milestone. Companion docs:

- [handover-and-architecture.md](handover-and-architecture.md) — onboarding manual, workspace map, branch/release state, API & WS summary
- [blueprints-index.md](blueprints-index.md) — every `docs/*.md` blueprint mapped to thread, commit, status
- [key-decisions-and-gotchas.md](key-decisions-and-gotchas.md) — ADR digest and troubleshooting gotchas

All data below was collected directly from `bb thread list`
(`--project proj_3u84kkfke6 --include-archived --json` and
`--parent-thread thr_hdgsmff7s7 --json`), `git log`, `git branch -vv`,
`pnpm test` runs, and the repo's own `docs/*.md` blueprints. Nothing is
fabricated; where a fact could not be verified it is marked as such.

- **Repo:** https://github.com/chromecodes/noodlecup.git (`origin`)
- **Snapshot date:** 2027-01-02 (363 commits on `main`; `origin/main` === `main` === `4a9cabe`, pushed and in sync — post Mobile v2 E2EE Relay Phases 0–4, companion app, Keystore plugin, wireframes v2–v4, thread/brainstorm MCP tools, Kokoro auto-start & full Thread-module parity; Mobile Connect transport strategy **on hold** for reflection). Previous snapshots: 2027-01-01 @ `48bc9b4` (341 commits), 2026-12-31 @ `7f1c4b5` (323 commits), 2026-12-30 @ `820ddd0` (295 commits), 2026-12-30 @ `ce17dae` (290 commits), 2026-12-29 @ `2bd8622` (archive commit `549b8dc`), 2026-12-24 @ `b8e3395`.
- **Thread statuses** in the BB-era milestones below are BB-reported (`idle` / `error` / `active`) at the 2026-12-24 snapshot time.
- **2026-12-24 → 12-29 milestone (bottom of this file):** worker agent work moved from BB threads to **T3 Code** threads. T3 thread UUIDs are not recorded in git history or blueprint headers for merged/pruned worktrees, so those rows carry `—` (not recorded in git) plus the surviving worktree branch name where one exists. Sources: `git log`, `git show`, `git branch -vv`, `git worktree list`, and blueprint headers on `HEAD`.

---

## Milestone: Foundations & Orchestration (2026-12-18 → 12-20, `main`)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_c7j28ytnz3` | Session title generation from plugin | acp-grok | idle | `main` | Early exploration of plugin-based thread title generation on the main checkout. |
| `thr_qhj8wwatwb` | Review project plan | acp-antigravity | idle | `main` | Reviewed the Noodlecup project plan. |
| `thr_hdgsmff7s7` | Initialize project and spawn agent | acp-antigravity | idle | `main` | **Orchestrator / parent thread.** Spawned most worker threads; wrote the planning blueprints; source of the project memory policies (model routing, worker-spawn cap). |
| `thr_nqy6cd8fd4` | v1.0 build — remote & scaffold | acp-grok | idle | `main` | Early v1.0 scaffold discussion on the main checkout. |
| `thr_x6dmjxxx2t` | *(empty title)* | pi | idle | `main` | Empty-title thread on `main`; no worktree branch; no recorded outcome. |

Baseline commit: `25ff8f5` — "chore: initial baseline of noodlecup planning and blueprints".

## Milestone: v1.0 — Chat UI + 3 Harnesses + Multi-Profile Auth (2026-12-20)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_a5w2wshrny` | Build Noodlecup v1.0 (Phases 1–4) | acp-opencode | idle | `bb/build-noodlecup-v1-0-phases-1-4-thr_a5w2wshrny` @ `13855ea` | Phases 0–4: pnpm workspace scaffold (`eaaa663`), domain schemas + Drizzle-modeled SQLite WAL db + SecretStore (`8be68c0`), ACP client + pi/antigravity/opencode/mock bridges (`05fe663`), Fastify+WS server + lazy session manager + login runner (`c817161`), BB-style React console + Providers wizard (`13855ea`). Merged into `main` via `1bd402d`. |
| `thr_wrfcvbbw7g` | Output specific confirmation string | antigravity-pool | error | `bb/output-specific-confirmation-string-thr_wrfcvbbw7g` @ `23ff01c` | Branch tip `23ff01c` is the merge of the chat-onboarding & error-visibility fix (`a1e1b7d` on `fix/chat-onboarding`). Thread ended in `error` status; the onboarding fix itself shipped. |

## Milestone: v2 Stabilization (2026-12-20)

Branch `v2-fixes` @ `f62e2aa` — "fix(v2): resolve 6 queued bugs across db,
secrets, bridges, and server" — is merged into `main`. **No dedicated
worktree thread for this work appears in the project thread list**; it was
committed outside the tracked worker worktrees (honest gap in the record).

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_jx9b9vnq96` | Debug agy auth system | acp-opencode | idle | `main` | Debugged the Antigravity auth flow on the main checkout; preceded the auth-isolation fix `d196f0a` ("fix(antigravity): isolate profile auth and repair login/ACP session flow", branch `feat/bb-theme-thinking`, merged). |
| `thr_x3z3dspa7p` | Fix agy account configuration issue | pi | idle | `main` | Fixed an agy account-configuration issue (pinned thread on `main`). |

## Milestone: v3 Mobile Connect — HELD, UNMERGED (2026-12-20)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_gtm3474ty8` | Build Noodlecup v3 Mobile Connect (Phases 0–4) | acp-opencode | idle | `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` @ `e4d1c47` | Model: `opencode/muse-ember-1.1-free`. Phase 0 versioned migrations + mobile domain schemas (`4f93881`), phase 1 pairing/device-auth/WS guard (`2032251`), phase 2 notification router + Web Push/VAPID (`407123d`), phase 3 single-port static serving + network discovery + pairing UI (`1d11065`), phase 4 mobile PWA shell/pair screen/service worker/manifest (`e4d1c47`). Built on `mobile` @ `c2cf985`. **Held unmerged** — see handover doc. |

`mobile` branch @ `c2cf985` carries the v3 blueprints/roadmap docs
(`8d1e3bc`, `f49d654`, `8901495`) plus the chat-onboarding sync merge; also
unmerged. The v3 mobile blueprint files exist only on that branch, not in
`main`'s `docs/`.

## Milestone: Modular UI & Workspace (2026-12-20 → 12-21)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_zuzped528m` | Remove Topbar, Thread Menu & Status Bar | acp-opencode | idle | `bb/remove-topbar-thread-menu-status-bar-thr_zuzped528m` @ `775bfda` | Wrote the topbar-removal/thread-menu/status-bar blueprint (`775bfda`); implementation split to the thread below. |
| `thr_tf4mubr95h` | Remove Topbar, Thread Menu & Status Bar | pi | idle | `bb/remove-topbar-thread-menu-status-bar-thr_tf4mubr95h` @ `203633e` | Implemented topbar removal, sidebar thread menu, composer status bar. Merged via `d08deb2`. |
| `thr_nyekdtear4` | Fresh New-Thread Page, Projectless Threads & Collapsible Sidebar | acp-opencode | error | `bb/fresh-new-thread-page-projectless-threads-collap-thr_nyekdtear4` @ `01ac105` | Fresh centered start page, `projectId: null` threads, collapsible sidebar. Merged via `1aed509`; thread status `error`. |
| `thr_i8ygwj52va` | Build Context Management (Phases 0–3) | acp-grok | idle | `bb/build-context-management-phases-0-3-thr_i8ygwj52va` @ `63d0378` | Context contracts + `thread_sessions` store (`701096d`), per-(thread,profile) sessions/handoff summaries/context API (`183b27c`), context meter pill + compaction rows (`63d0378`). Merged via `59966a3`. |
| `thr_32cehs2vj7` | Build BB-Style Custom Project Selector (UI) | pi | idle | `bb/build-bb-style-custom-project-selector-ui-thr_32cehs2vj7` @ `c940040` | Sidebar project-selector popover. Merged via `095ea46`. |
| `thr_v8dnftmpbm` | Build Custom Model Selector (UI) | pi | error | `bb/build-custom-model-selector-ui-thr_v8dnftmpbm` @ `6dd3e93` | Cross-provider search + effort levels popover. Merged via `1bcbc41`; later redesigned by the 4-tier thread. Thread status `error`. |
| `thr_vr8imumv8d` | Build Device Folder Browser & Project Manager | pi | idle | `bb/build-device-folder-browser-project-manager-thr_vr8imumv8d` @ `178f240` | Server-backed folder browser + project manager (browsers hide absolute paths from `webkitdirectory`). Merged via `11d8ca2`. |
| `thr_ewwp3tjz2w` | Deduplicate Model Efforts & Wire Effort Level | pi | idle | `bb/deduplicate-model-efforts-wire-effort-level-thr_ewwp3tjz2w` @ `90fa131` | Deduped `agy` effort-variant rows; propagated effort end-to-end. Merged via `6395232`. |
| `thr_7vhz8jifjj` | Rebuild BB-Style Thread Sidebar | pi | idle | `bb/rebuild-bb-style-thread-sidebar-thr_7vhz8jifjj` @ `a4f05ab` | Calm BB thread-list sidebar rebuild. Merged via `56072d6`. |
| `thr_b7jt3z5y7a` | Polish Home Page UI (Composer & Selectors) | acp-opencode | idle | `bb/polish-home-page-ui-composer-selectors-thr_b7jt3z5y7a` @ `afa5437` | Dropped composer top border, fixed-width selector pills, PermissionSelector dropdown. Merged via `0bda5a4`. |
| `thr_brq7pb6yee` | Match BB Sidebar UI Visually | acp-grok | error | `bb/match-bb-sidebar-ui-visually-thr_brq7pb6yee` @ `5deab10` | Sidebar visual-match blueprint (`5deab10`); implementation shipped in `0614f4b` on `refactor/console-modular-ui`. Thread status `error`. |
| `thr_c3zu4v697y` | BB-Style Readable Process Loops | pi | idle | `bb/bb-style-readable-process-loops-thr_c3zu4v697y` @ `f7c4421` | Readable process-loops blueprint (`f7c4421`); implementation shipped in `0614f4b`. |
| `thr_yymx7q4pmy` | BB-Style Readable Process Loops (Inkling) | acp-opencode | error | `bb/bb-style-readable-process-loops-inkling-thr_yymx7q4pmy` @ `f7c4421` | Inkling-model retry of the same blueprint (same tip `f7c4421`); thread status `error`. |
| `thr_5z8npq3w3p` | Clean Process Loops & Shimmer Loader | acp-grok | error | `bb/clean-process-loops-shimmer-loader-thr_5z8npq3w3p` @ `a969c52` | Blueprint `a969c52`; implementation `c7225dc` (borderless clean loops + shimmering Working/Cooking loader) shipped. Thread status `error`. |

## Milestone: Git Flow & Workspace UI Loops (2026-12-20)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_4d49uyh4f4` | Build Git Flow & Branch Selector | acp-grok | error | `bb/build-git-flow-branch-selector-thr_4d49uyh4f4` @ `841c97e` | Full git status/worktree/branch API + `GitBranchSelector` popover (`841c97e`, merged via `98c7027`; wired `5453ff6`). Thread status `error`. |
| `thr_g7hqwfmr7x` | Build Workspace UI Loops & Status Bar | acp-grok | idle | `bb/build-workspace-ui-loops-status-bar-thr_g7hqwfmr7x` @ `6e75c05` | Collapsible process loops, permission selector, donut context meter, status-bar order. Merged via `812b93e`. |

## Milestone: Strict 3-Tone Zinc Theme (2026-12-20)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_fhh2bpgf3a` | Apply 3-Tone Zinc Theme (950/900/850) | pi | idle | `bb/apply-3-tone-zinc-theme-950-900-850-thr_fhh2bpgf3a` @ `4b566e1` | Strict 3-tone zinc surface palette + softer whites. Merged via `af22dde`. |

## Milestone: Official Logos & Unified Icons (2026-12-21)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_jtgnrdjcgv` | Replace Provider Icons With Real Logos | pi | idle | `bb/replace-provider-icons-with-real-logos-thr_jtgnrdjcgv` @ `7d66fd0` | Wrote the authentic-brand-logos blueprint (`7d66fd0`); implementation continued in the thread below. |
| `thr_35fh4md6ii` | Fix Provider Icons With Exact Logos | acp-opencode | idle | `bb/fix-provider-icons-with-exact-logos-thr_35fh4md6ii` @ `ffbf6bb` | Authentic brand logo silhouettes (`ffbf6bb`, merged via `2779ed0`), then official downloaded SVGs (`f47d12a`) + Pi logo spec fix (`71a90a0`). |
| `thr_wzhx5kgz8i` | Add Unified Provider Icons | pi | idle | `bb/add-unified-provider-icons-thr_wzhx5kgz8i` @ `35c9d5f` | Shared `<ProviderIcon>` component with `currentColor` marks + safe fallback. Merged via `1c568d1`. |

## Milestone: 4-Tier Model Selector (2026-12-21)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_hq4d7js2mz` | Fix Model Selector 4-Tier Layout & Dedup | pi | idle | `bb/fix-model-selector-4-tier-layout-dedup-thr_hq4d7js2mz` @ `ba49adc` | 4-tier fixed-height selector (provider icons → config names → models → search), deduped providers/merged models. Merged via `bfdc04e`. |

## Milestone: Model Discovery & Context-Limit Fixes (2026-12-21)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_8t2eix4exf` | Fix Missing Pi Qwen & Unusable Anthropic Models | acp-opencode | idle | `bb/fix-missing-pi-qwen-unusable-anthropic-models-thr_8t2eix4exf` @ `cdd59c5` | Provider-key probing, Pi catalog seeding (`models-store.json`), `envVarName` editor in ProvidersView. Merged via `ed0d0bf`. |
| `thr_w35p9qe53b` | Fix Context Limit & Live Usage Calculation | acp-grok | error | `bb/fix-context-limit-live-usage-calculation-thr_w35p9qe53b` @ `73af323` | Wrote the context-limit blueprint (`73af323`) only; thread status `error`; implementation retried below. |
| `thr_nir9k6r8d8` | Fix Context Limit & Live Usage (GLM Flash) | acp-grok | idle | `bb/fix-context-limit-live-usage-glm-flash-thr_nir9k6r8d8` @ `73af323` | GLM Flash retry; branch tip identical to above (`73af323`, blueprint only). |
| `thr_rfd4yaswy9` | Fix Context Limit & Live Usage (OpenCode Qwen) | acp-opencode | idle | `bb/fix-context-limit-live-usage-opencode-qwen-thr_rfd4yaswy9` @ `3863eba` | Context-limit fallback + honest live-usage estimates (`3863eba`). Merged via `7ef7a57`. |

## Milestone: Smooth Letter-by-Letter Streaming (2026-12-21)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_hsysg2gvua` | Add Smooth Letter-by-Letter Streaming | pi | idle | `bb/add-smooth-letter-by-letter-streaming-thr_hsysg2gvua` @ `c407fed` | `requestAnimationFrame`-paced adaptive reveal, instant replay for history, `prefers-reduced-motion` honored. Merged via `bc55553`. |

## Milestone: Mini Activity Rail & Customizable Modules (2026-12-21)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_t7mfx6mxku` | Build Mini Activity Rail & Customizable Modules | acp-opencode | idle | `bb/build-mini-activity-rail-customizable-modules-thr_t7mfx6mxku` @ `ed91a3e` | Mini activity rail + customizable modules (`ed91a3e`). Merged via `f7af49a`. |

## Milestone: Enhanced Response Rendering, TTS, Fork & Loop Analysis (2026-12-21)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_2kuyqj687g` | Build Enhanced Response Rendering, TTS, Fork & Loop Analysis | acp-opencode | idle | `bb/build-enhanced-response-rendering-tts-fork-loop-thr_2kuyqj687g` @ `d4426c8` | Rich markdown renderers, CopyButton, TTS, chat fork & per-loop analysis (`b0380c0`, merged via `b8721ec`) + App.tsx wiring/fullscreen Mermaid/collapsible headings (`36aadb3`). Follow-up mermaid/chart polish commits (`8badeeb`…`d4426c8`) verified byte-for-byte identical in `main` (empty `git diff` across touched files). |

## Milestone: Floating TTS Player & Settings (2026-12-22)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_hd4bpe29qd` | Build Floating TTS Player & Settings | acp-opencode | idle | `bb/build-floating-tts-player-settings-thr_hd4bpe29qd` @ `2522f76` | Pure `ttsPlayer.ts` (+26 tests), upgraded chunked `useSpeechSynthesis.ts` (±15s seek, live prefs sync), Classic + Compact floating `TtsPlayer.tsx`, shared `TtsSettingsSection.tsx` in popover & `ProvidersView`, auto-start on completed streaming replies. Merged into `main` via `63ce1ca`. |

## Milestone: Workspace Top Bar & Docked Right Panel (2026-12-22)

Four attempts shared one worktree branch (`bb/build-workspace-top-bar-docked-right-panel-thr_3kr82p5psn`); the branch carries exactly two implementation commits (`10cd2bc`, `a001fb8`), so the failed retries left no surviving commits.

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_3kr82p5psn` | Build Workspace Top Bar & Docked Right Panel | acp-grok | idle (stopped) | `bb/build-workspace-top-bar-docked-right-panel-thr_3kr82p5psn` @ `0c17c24` | Wrote the blueprint (`0c17c24`); stopped by the orchestrator after a porcelain loop (orchestrator-reported; BB shows `idle`). Superseded. |
| `thr_8gmgyj4xry` | Top Bar & Right Panel (GLM 5.3 Flash) | acp-opencode | idle (stopped) | same shared branch | Retry; stopped after a header timeout (orchestrator-reported); no commits on the branch. Superseded. |
| `thr_3nvtzu3t9e` | Top Bar & Right Panel (MiniMax M3.1 Flash) | pi | **error** | same shared branch | Retry; ended in `error` on a connection timeout (orchestrator-reported); no commits on the branch. Superseded. |
| `thr_zqpuujjh28` | Top Bar & Right Panel (Pi Qwen) | pi | idle | same shared branch @ `a001fb8` | Shipped: project git diff, open-in-app launcher, and terminal WS runtime (`10cd2bc`) + workspace top bar & docked resizable right panel (`a001fb8`). Merged via `ea6d009`. |

## Milestone: Cleaner 2-Pane Settings Page (2026-12-22)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_z2pqar2g53` | Build Cleaner 2-Pane Settings Page | pi | idle | `bb/build-cleaner-2-pane-settings-page-thr_z2pqar2g53` @ `eddeb3e` | Blueprint (`1a0818f`), then the cleaner 2-pane settings page with 6 data-driven sections (`w-[260px]` sidebar, `eddeb3e`). Merged via `ee2fdfe`. |

## Milestone: Agent History Archive (2026-12-22)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_kbx6dhez3w` | Archive BB Agent History & Handover Docs | pi | idle | `bb/archive-bb-agent-history-handover-docs-thr_kbx6dhez3w` @ `627927a` | Blueprint `3622464`; produced `docs/agent-history/` (docs-only, no code changes). Merged into `main` via `0ccf741`. |

## Milestone: Browser Agent & Unified Web Search — Phases 1–3 (2026-12-22)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_tvaemfxu2q` | Build Browser Agent Core & Web Search Fix (Phases 1–2) | acp-opencode | idle | `bb/build-browser-agent-core-web-search-fix-phases-1-thr_tvaemfxu2q` @ `19a668c` | Browser agent core + MCP server and OpenCode web-search bridge fixes (Phases 1–2, `19a668c`). Merged via `e735816`. Blueprint: `c705c97`. |
| `thr_et8szcn96t` | Build Browser Agent Phase 3 (Live Tab & Auto-MCP) | pi | idle | `bb/build-browser-agent-phase-3-live-tab-auto-mcp-thr_et8szcn96t` @ `21eda76` | Phase 3: live right-panel browser tab, server wiring, auto-attach MCP, HTTP/WS screencast (`21eda76`). Merged via `a6c0691`. |

## Milestone: Browser Agent Phase 5 — Chrome/Edge MV3 Extension Bridge (2026-12-22)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_8w3q3w2qig` | Build Phase 5 Chrome/Edge MV3 Extension Bridge | acp-opencode | idle | `bb/build-phase-5-chrome-edge-mv3-extension-bridge-thr_8w3q3w2qig` @ `907aefe` | Optional, strictly opt-in Manifest V3 extension bridge reusing the `BrowserDriver` interface (`907aefe`). Merged via `dc6a0e2`. Blueprint: `3e676bf`. |

## Milestone: Full Interactive PTY Terminal (2026-12-22)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_q7h4tvw5bg` | Build Full Interactive PTY Terminal (xterm.js) | acp-grok | idle (stopped) | `bb/build-full-interactive-pty-terminal-xterm-js-thr_q7h4tvw5bg` @ `75f8ae3` | Wrote the blueprint (`75f8ae3`); stopped after a double-fork loop (orchestrator-reported). One untracked draft remains in its worktree: `apps/server/src/runtime/pty-bridge.py` (verified via `git status`). Superseded. |
| `thr_fwfxmhuzdc` | Build Full Interactive PTY Terminal (xterm.js, DeepSeek) | acp-opencode | idle | `bb/build-full-interactive-pty-terminal-xterm-js-dee-thr_fwfxmhuzdc` @ `ee1c339` | Real interactive PTY bridge + full-bleed xterm.js terminal (`ee1c339`). Merged via `3a42fec`. |

## Milestone: Browser Phase 4, /ws/browser-bridge, clickAt, Live Rail Prefs (2026-12-22 → 12-23)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_jc8x85dczv` | Finish Phase 4, /ws/browser-bridge, clickAt & Live Rail Prefs | acp-opencode | **error** | `bb/finish-phase-4-ws-browser-bridge-clickat-live-ra-thr_jc8x85dczv` | Hit the 429 free-tier limit (orchestrator-reported); work resumed on the same branch/env by the thread below. Blueprint: `d4db71f`. |
| `thr_m6pnsquc6b` | Finish Phase 4 & Integration (Pi Qwen, resuming env_gvpvyj9if2) | pi | idle | same shared branch @ `95b0206` | Phase 4 extraction UI + `/ws/browser-bridge` mount with pairing token, real coordinate clicks (`clickAt`), browser recipes, live rail prefs sync, and 3 bug fixes (`95b0206`). Merged via `ca5b29c`. |

## Milestone: Font Management — App vs Workbench (2026-12-23)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_imuthe3es6` | Add Font Management (App vs Workbench) in General Settings | acp-opencode | idle | `bb/add-font-management-app-vs-workbench-in-general-thr_imuthe3es6` @ `3cecd1e` | Separate font family/size/color for App vs Workbench scopes in Settings → General (`3cecd1e`). Merged via `057e44e`. Blueprint: `4c35069`. |

## Milestone: shadcn-Style Base UI Select (2026-12-23)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_ir396xxq79` | Replace Native Select With shadcn-Style Base UI Select | acp-grok | idle | `bb/replace-native-select-with-shadcn-style-base-ui-thr_ir396xxq79` @ `9a74a2b` | Theme-inheriting `Select` on `@base-ui/react/select` replacing native `<select>` across the console (`9a74a2b`). Merged via `fb3cc32`. Blueprint: `2193871`. |

## Milestone: Electron Desktop Shell, WebContentsView & Viewports D1–D4-lite (2026-12-23)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_6ancgcie9w` | Build Electron Desktop Shell, Native WebContentsView & Viewport Modes (D1–D4) | acp-opencode | **error** | `bb/build-electron-desktop-shell-native-webcontentsv-thr_6ancgcie9w` | Hit the 429 free-tier limit (orchestrator-reported); retried below on the same branch/env. |
| `thr_hg3rjk74jj` | Electron Desktop Shell, WebContentsView & Viewports (D1–D4, Attempt 2) | acp-opencode | idle | same shared branch @ `6bdbad4` | Thin Electron shell + server start/staticDir (`34ff264`, D1), native `WebContentsView` browser host + viewport switcher + CDP bridge (`2c51c16`, D2), Sitegeist+ inspection + Playwright MCP tools (`9faaadf`, D3), electron-builder packaging + asar unpack (`6bdbad4`, D4-lite). Merged via `af384c5`. Blueprints: `fb05d30`, `a41fbcd`. |

Post-merge chore on `main`: `0291a3a` — "chore(desktop): add Noodlecup app icon for launcher & electron-builder" (`apps/desktop/assets/icon.png`, `electron-builder.json`).

## Milestone: 4-Column Shell, Notes & Vault (2026-12-23)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_w53b66fvr3` | Build 4-Column Shell, UI Guide, Notes & Vault (opencode/muse) | acp-opencode | idle | `bb/build-4-column-shell-ui-guide-notes-vault-openco-thr_w53b66fvr3` @ `094b9e7` | Implemented `docs/four-column-shell-ui-guide-notes-vault-blueprint.md` (blueprint itself written earlier at `1a0c084`, before the previous archive snapshot): native menu bar removal + shortcuts extended to 1–9 (`6f63013`), notes persistence/REST + safe vault service with routes (`8d61a01`, incl. `MIGRATION_004_SQL` notes table), canonical 4-column shell with per-module layout prefs and Settings folded in (`d76cfb8`), Google-Keep-style Notes module (`9240d32`), Obsidian-style Vault module with preview/split/edit + file inspector (`84f1af3`), interactive UI Guide catalog (`016ddac`, copy fix `094b9e7`). Merged via `9024426`. |

## Milestone: Global Frameless UI & apps/web Landing — Dispatches A/B (2026-12-23)

Blueprint `docs/global-ui-landing-and-notes-ux-blueprint.md` (orchestrator, `ba3c99b`), split into zero-overlap **Dispatch A** (`acp-opencode/muse`) and **Dispatch B** (`pi/qwen`).

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_ffeinjigvf` | Global Frameless UI, Shortcuts, Footer Order & apps/web Landing Page (Dispatch A) | acp-opencode | idle | `bb/global-frameless-ui-shortcuts-footer-order-apps-thr_ffeinjigvf` @ `0820005` | Frameless Electron window with keyboard-only window controls (`95c4036`), uniform `h-10` top bars + rail footer order + universal Sub Actions (`2dd9b00`), `@noodlecup/web` Vite landing page + Vercel config + server `/site/` mount (`0820005`). Merged via `32c168b`. |
| `thr_uxkmkkxjba` | Module UI Updates: Universal Workspace Title & Frictionless Notes UX (Dispatch B) | pi | idle | `bb/module-ui-updates-universal-workspace-title-fric-thr_uxkmkkxjba` @ `de04176` | Universal workspace title rule (module titles moved onto Workspace column headers; Nav header slots render null, `h-10` uniformity kept), Notes Nav-footer search, frictionless Notes canvas with silent 700 ms-debounce autosave (`de04176`). Merged via `df64b82`. |

## Milestone: M0 Orchestration Core & Chat UI Upgrades — Parallel Tracks A/B (2026-12-23 → 12-24)

Orchestrator wrote both master blueprints in `14b5148` ("docs: add parallel master blueprints for M0+chat backend and chat UI upgrades"): **Track A** `docs/m0-and-chat-backend-master-blueprint.md` (backend/domain/db/bridges/server only) and **Track B** `docs/chat-ui-upgrades-master-blueprint.md` (`apps/console/**` only) — zero overlap.

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_axqmvzupcx` | Track A: M0 Orchestration Core & Chat Backend (DeepSeek) | acp-opencode | **error** | `bb/track-a-m0-orchestration-core-chat-backend-deeps-thr_axqmvzupcx` @ `f0e5b8e` | Wrote the full Track A implementation (41 files, +7615/−52: orchestration core, §10 T3 upgrades, chat P0–P2 backend) but hit **HTTP 429 (`provider.free-limit`) 3× after ~95% written** (429 confirmed by the thread's BB-reported fallback; count/progress orchestrator-reported); thread ended in `error`. The parent finished tests & verification and merged `f0e5b8e` via `01ea8a6`. |
| `thr_df2mvn22vi` | Track A Finish: M0 Orchestration Tests, Verify & Commit (Pi Qwen) | pi | idle (stopped cleanly — orchestrator-reported) | same shared branch/env, tip still `f0e5b8e` | Spawned as finisher for the 429'd DeepSeek thread; stopped cleanly while idle — **no edits, no new commits** (worktree verified clean, branch tip unchanged). |
| `thr_w9pm4wbuwx` | Track B: Chat UI Upgrades & Power-User Workbench (Grok Qwen) | acp-grok | idle (stopped cleanly — orchestrator-reported) | `bb/track-b-chat-ui-upgrades-power-user-workbench-gr-thr_w9pm4wbuwx` @ `459aac7` | Stopped cleanly after writing `api.ts` + `draftStore` + `messageQueue` (stopped for moving too slowly, per the thread's own fallback text); remaining Track B scope completed by the finisher below on the same branch/env. |
| `thr_5ds9jvhsaw` | Track B Finish: Chat UI Upgrades & Power-User Workbench (Pi Qwen) | pi | idle | same shared branch @ `459aac7` | Completed Track B (34 files, +3682/−160): 8 pure lib helpers with Vitest suites, draft persistence, steer-while-streaming queue, composer palette, thread search/filter, timeline Ctrl+F search, retry/export, GitDiffTab stage/unstage/commit/push, Ctrl+K command palette, graceful 404/501 degradation of all Track A routes. Committed `459aac7`, merged via `dc239a8`. |

Post-merge, the orchestrator committed `b8e3395` ("docs(web+pitch+m0): minimal ARPG landing + waitlist seam, pitches, T3 research & §10 addendum") directly on `main` — 12 files, +1209/−130: root `README.md`, `apps/web` landing trimmed to the minimal ARPG pitch with the `submitWaitlistEmail()` localStorage seam, `docs/landing-page-copy-and-concept-blueprint.md`, `docs/landing-page-marketing.md`, `docs/project-overview.md`, `docs/what-is-it.md`, `docs/m0-blueprint.md` §10 addendum, `pitch/01-arpg-freeloader-pitch.md`, `pitch/02-full-product-pitch.md`, `research/t3code-orchestration.md`. No dedicated thread.

---

## Milestone: T3 Code era — docs router, Phase T1–T3 & shell fixes (2026-12-24 → 12-25)

Worker agent work moved from BB threads to **T3 Code** threads in this window. No BB thread IDs are recorded for it; rows cite the surviving worktree branch name and commits. `—` = thread ID not recorded in git.

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Docs router & archive hygiene | `9f236af`, `c64ad5a` (on `main`) | `—` | Root `AGENTS.md` router added; **47 shipped blueprints moved to `docs/archive/`**; `notes/{concepts,pitch,research}` folders moved; AGENTS.md rule cleanups (dropped phase-specific "local-first", clarified universal Rule 3/4 scope). |
| Shell layout, About workspace & width locks | `9108541` (blueprint `shell-layout-and-landing-fixes`), `099d13a` (impl, merged `b13a66a`), `7c64c6b` (blueprint archived), `48f78c2` (Settings/Customize pin + per-module width locks, own blueprint) | `—` | Full-screen About workspace, seamless shell bars, shared widths with locks, ActivityRail Settings/Customize pinned at bottom. MIT `LICENSE` added (`2c0abdc`). |
| Phase T1–T3 (MCP gateway, UI review loop, devtools MCP, project memory, CLI) | `84bbe1f` (blueprints), `dedb115` (impl), `e1eca67` (archive) | `—` | Unified `McpGateway` (`MIGRATION_006_SQL`), UI review loop, `devtools` MCP server, persistent `project_memories` (`MIGRATION_007_SQL`), `@noodlecup/cli` (`layout`/`pane`/`agent` loopback primitives). Blueprints archived same day. |

## Milestone: T3 Code era — Phase T4–T9 & bug-bash wave (2026-12-26)

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Phase T4–T7 backend (tools, connections, secrets, DB, services, schedules, terminals) | `0194d7a` (blueprint), `c64b348` (impl, merged `50452e8`) | `—` | SSH hosts, read-only DB connections, managed services, scheduler, secret requests (`MIGRATION_008_SQL`), detached PTY terminals. |
| Phase T8 backend (security, DB completeness, audit, waitlist, OAuth PKCE) | `6235fb2` (blueprint), `1a9de95` (impl, merged `fd370c4`) | `—` | `schema_migrations` tracking, redacted `audit_events`, waitlist signups (`MIGRATION_009_SQL`), MCP OAuth 2.0 PKCE server. |
| Phase T4–T7 Settings UI (Track B) | `0bd6a43` (impl, merged `ec30484`) | `—` | Connections, Services, Automations, Secrets & MCP gateway sections in Settings. |
| T3 Code-style Provider Settings UI (P0+P1) | `ad9b647` (blueprint), `9745f7a` (impl, merged `ca34bc1`), `fb4ea11` (two-pane follow-up, merged `513e45f`) | T3 thread `c10604dc` (recorded in the 2026-12-24 index) | Harness-grouped two-pane Providers settings, resumable `SigninDialog` + shared `LoginFlowPanel`, 409-driven cascade `DeleteProfileDialog`, client-only model favorites. Console-only, zero backend changes. |
| Roadmap & Phase T9 plans | `5a71eab` | `—` | `docs/roadmap.md` (`0.1 → 0.2 → 0.3` pipeline) + consolidated T9 backend/frontend plans. |
| Phase T9 full backend | `1f0c613` (impl, merged `4dd5987`) | `—` | T9.1–T9.5 + D1–D8: HTML artifacts, mesh/Headscale settings + OAuth `/mcp` (`MIGRATION_010_SQL`), PR watches, plugin marketplace, per-thread MCP overrides, API collections, test runs, process monitor. |
| Phase T9 full frontend UI | `01ecd55` (impl, merged `c8f23b1`) | `—` | Artifacts, mesh, PR watch, plugins, overrides, IDE/Dev tabs & Process Monitor UI. |
| Provider discovery & desktop PATH fix | `c983e26` (on `main`) | `—` | Augment GUI PATH for CLI discovery, surface discover errors, fix stale cache shadowing. |
| Inline tool screenshots | `c16d6a7` (on `main`) | `—` | Render inline tool screenshot previews in the chat timeline. |
| Right Panel Files tab & native tab isolation | `8519bd7` (on `main`) | `—` | Normalize `projectFiles` response, isolate panel tabs, hide inactive native browser. |
| Fix 8 reported bugs | `5d5ca2b` (impl, merged `b8024c4`) | `—` | Markdown, file tree, sidebar, handoff, read/unread fixes (blueprint shipped in the same commit). |
| Thread nav hopping & read/unread state | `f4e3637` (impl, merged `227ba9d`) | `—` | Preserve `updatedAt` on metadata patches; stabilize read/unread + notifications. |
| Fix 15 UI issues & bugs | `07e2833` (impl, merged `779e98c`), `c847cc6` (nvm EACCES follow-up) | `—` | Stream error, OpenCode model, Connections freeze, syntax highlight, harness updater; npm harness updates pinned to owning binary prefix. |

## Milestone: T3 Code era — importers, Notes, Usage, Threads settings (2026-12-27)

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Old Session Importer (Pi, OpenCode, Antigravity) | `dac55a6` (impl, merged `db906c8`) | `—` | Scan/preview/import legacy local harness sessions into threads. |
| Notes module — Google Keep UI | `93f4e8a` (impl, merged `f0ca6ae`), `1ac9f6e` (autosave flush) | `—` (blueprint header records worktree branch `t3/rebuild-notes-module-ui-google-keep`) | Keep-style Notes rebuild; immediate autosave flush on focus-out/window leave. |
| Usage module — T3 Code-style | `77f56cc` (impl, merged `9f65250`) | `—` | Tokens/Cost/Limits tabs, multi-range timelines, Recharts trends, heatmaps, SQLite aggregation over real `usage` events. |
| Usage data visibility fixes | `51e7903` + `8a7f350` (merged `27ef247`) | `—` | Sparse bar chart, full heatmap padding, read-only local Pi/OpenCode/Antigravity scan; AreaChart with honest zero baseline. |
| Usage wireframe layout + Thinking/Cache strip | `f1ae815` (impl, merged `cab22b9`) | `—` (blueprint header records branch `t3/rebuild-usage-module-to-exact-wireframe`) | Exact wireframe layout + real Thinking/Cache-read breakdown; supersedes the T3-popup analytics layout. |
| Multi-provider AreaCharts + Notes autosave fix | `9429d77` (on `main`) | `—` | Tokens & cost AreaCharts across providers; Notes autosave fix. |
| Unified updater & accumulated Limits tab | `a93e26d`, `adaeb75`, `07cefb0` (on `main`) | `—` | Unified overall updater, accumulated Limits tab with privacy toggle, accurate weekly/5h limits + 3-tier thresholds, persisted harness update notices + live stderr capture + global badges. |
| Data-driven zero-hardcoding rule | `b471a0d` (on `main`) | `—` | AGENTS.md Rule 8: never hardcode provider fields/labels/plans when structured data exists. |
| Provider quota honesty fix | `979c05f` (impl, merged `5ea1dde`) | `—` | Preserve provider quota `window`/`name`/`group` end-to-end; refresh stale snapshots. |
| Settings → Threads runtime + importer redesign | `03c90c3`, `fd15337` (on `main`) | `—` | Server-backed thread settings (`MIGRATION_011_SQL`): lifecycle, snooze/settle, auto-resume, workspace mode — all runtime-enforced. |
| BB & T3 thread-tree fork importer + subagent tree | `1d2c913` (blueprint), `2008b7e`, `07a6563`, `0d7ebc7`, `896ea1a`, `6ae1a1c` (on `main`) | `—` | Lossless fork-tree import of BB/T3 Code sessions, batch fork imports, subagent backfill, recursive Subagents tab + Right Panel Subagents tab. |

## Milestone: T3 Code era — mono theme, Git module, icons, calendar, vault, resume & MCP bridge (2026-12-28)

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Monochromatic theme + Settings revamp | `f88a3dc` (impl, merged `a6f4534`), `f8892e4` (addendum) | `—` (blueprint header records branch `t3/complete-settings-ui-revamp`) | `mono-dark`/`mono-light` zero-chroma OKLCH themes (4 total), `--border-strong`, complete Settings UI revamp; high-contrast switch tokens (`|ΔL| ≥ 0.55`) + theme-isolated `--chart-*` palette. |
| Lossless bb + t3 import repair | `efd0c3e` (impl, merged `97b08e6`) | `—` (blueprint header records branch `t3/fix-lossless-thread-import-bb-t3-code`) | Atomic re-sync repair of truncated imports; batched transactions (verified read-only dry-run against `~/.bb/bb.db`; no live DB mutation). |
| File links & icons end-to-end | `c5b3c7b`, `728c307` (on `main`) | `—` | Render and open file references across LLM responses; tightened guards, icons/links for plain paths & panel tabs. |
| Time, Date & Calendar module | `c7d40c9` (blueprint), `4b2441b` (impl, merged `f9d3424`) | `—` | `MIGRATION_014_SQL` (`time_settings`, `calendar_events`), Settings → Time & Date, calendar module, agent `time_now`/`calendar_*` awareness. |
| VS Code-style file & folder icon themes | `af0e331` (impl, merged `c316c37`), `0b1c735` + `2a25463` (merged `eb28892`) | `—` (blueprint header records branch `t3/add-vs-code-style-extensible-file-folder`) | Extensible icon-theme registry + plugin-SDK contract; `LanguagesToIcon` tier restored (409 language entries), variant-aware icons, regex capture-group guard for strict TS. |
| Git module rebuild | `b00b6a7` (impl, merged `3995724`) | `—` (blueprint header records worktree `t3/rebuild-git-module-git-only-nav-graph`) | 4-column Git workspace: git-only nav, graph, branches, worktrees. |
| Git Graph+ chain (5 iterations) | `f809ada` (merged `7473234`), `e8a27b1` (merged `dfa5a0e`), `65c5456` (merged `bdc5706`), `65179c1` (merged `531dbe9`), `6539b83` (merged `7da0813`) | `—` | Per-lane colors, tabular graph, commit detail drawer, branch legends, lineage highlight, worktrees & PRs, separate lanes + 12-color palette, and finally the **VS Code MIT `scmHistory.ts` swimlane engine** (`scmSwimlanes.ts`, clean-room port, zero AGPL code) with decluttered 22px UI. |
| Vault Cluster Map + Graph RAG research | `65391f1` (impl, merged `030a764`), `cd3efa1` (follow-up) | `—` | Obsidian-style project cluster map, Graph RAG research doc, circular clusters, vault gitignore/venv ignores, `graph_overview`/`graph_context` GraphRAG MCP tools, trimmed ThreadMenu. |
| Timeline raw inspector + transcript view | `27a4aed`, `543b444`, `662a530`, `12f34e6` (on `main`) | `—` | Raw/Processed processing toggle, clean Pi-style transcript view replacing the JSON wall, scroll-driven auto-loading, lazy-loading controls. |
| In-app browser links + Mermaid remount fix | `bc0011b` (on `main`) | `—` | Thread links open in the Right Panel Browser tab; `mermaidCache.ts` stops the MarkdownRenderer remount loop. |
| Browser tab cleanup | `1e15c22` (on `main`) | `—` | Removed redundant "Simple Preview" mode from BrowserTab. |
| Resume where left off + cold-start fixes | `71ec651`, `074ab0a`, `98f08a6` (on `main`) | `—` | Restore last active thread/module, auto-resume running threads/subagents on startup, preserve running status across shutdown, await `SecretStore` on cold-start, auto-resume prompt as system notice. |
| Filesystem-verified file links | `4dbcad6` (on `main`) | `—` | File links verified to exist on disk before rendering as clickable pills. |
| App font scaling | `e12550a`, `6adf301` (on `main`) | `—` | Tailwind text tokens + chrome px utilities scale with the App Components font knob; slider range 8px–20px. |
| Desktop MCP bundling + product awareness | `7242510` (on `main`) | `—` | Built-in MCP servers bundled/unpacked in the desktop app; data-driven one-shot environment preamble (never claims absent tools). |
| Loopback internal MCP bridge + fork-safe subagents | `79a65a9` (on `main`) | `—` (blueprint header records branch `t3/implement-loopback-mcp-bridge-fork-safe-1`; live worktree `t3-491aa1c9-27a238d343c9b933`) | `POST /internal/mcp/:server` loopback bridge (ephemeral 256-bit in-memory token), `SubagentService` (`spawn_subagent`/`subagent_*` tools), `MIGRATION_015_SQL` fork-safe thread columns. |
| Steer-while-streaming fix | `44cc2d3` (on `main`) | `—` | Pi bridge always sends `streamingBehavior:"steer"`; console stops double-flushing queued drafts; queue-flush dedupe. |

## Milestone: T3 Code era — App Connect, desktop packaging & Focus Mode (2026-12-29)

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Desktop `playwright-core` ESM fix | `cc718c4` (on `main`) | `—` | `playwright-core` kept external + `asarUnpack`ed (CJS package resolving `package.json`/`lib`/`bin`/wasm relative to its own `__dirname`); `createRequire` banner in `main.mjs`. |
| Workbench font scaling | `6819ea0` (on `main`) | `—` | Workbench timeline text utilities scale with the font knob. |
| App Connect MCP (OAuth auto-discovery, DCR, revoke) | `cbc8a34` (on `main`) | `—` | **29 verified presets** (explicitly excluding `n8n`), RFC 9728/8414 auto-discovery, DCR, PKCE `S256` consent, RFC 7009 revoke, `MIGRATION_016_SQL` OAuth metadata indexes, Settings → Integrations; tokens strictly in `SecretStore`, zero in SQLite. |
| 29 bundled official integration SVGs | `3cbdb4e` (on `main`) | `—` | Official vendor logos bundled at `apps/console/src/assets/logos/integrations/` (zero runtime fetches). |
| Focus Mode | `2bd8622` (on `main`) | `—` | Focus Mode UI in Settings → Appearance with live mini-shell preview; `Ctrl+Shift+Z` toggle; non-destructive `shellPrefs`/`rightPanelPrefs`; pure `lib/focusMode.ts` + tests. |

Also on `main` in this window (no dedicated blueprint): `5e46efd` (the previous archive snapshot itself), `9745f7a`/`fb4ea11` provider-settings follow-ups, and the merge commits listed inline above (30 merges in `b8e3395..2bd8622`).

## Milestone: T3 Code era — UI Guide Harness, priority dev tools, 22 themes, Plan A/B (2026-12-29 → 12-30, `2bd8622..ce17dae`)

14 commits in range (`2bd8622..ce17dae`): 9 non-merge + 5 merge. All feature work landed via T3 Code worktree branches merged with the `Merge commit '<sha>': <subject>` convention. Thread UUIDs are not recorded in git (honest gap, as before); rows cite the surviving worktree branch names (`git worktree list`).

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Archive snapshot through `2bd8622` | `549b8dc` (on `main`) | `—` (worktree `t3/update-agent-history-archive-with`) | Previous `docs/agent-history/` refresh (T3 era: Phases T1–T9, MCP bridge & subagents, App Connect, mono theme, Focus Mode). |
| UI Guide — Harness Environment group | `20a2a04` (merged `e5d773d`), `b2f9370` (catalog parity), `ce17dae` (catalog sync 38→42) | `—` (worktree `t3/update-ui-guide-module-with-harness`) | 4 live sections (Harnesses & Runtime, Tools & MCP Catalog, Agent Access & How-To, Live Environment) + pure `lib/uiGuideHarness.ts` (+tests) + `ui-guide/useHarnessSnapshot.ts`; `b2f9370` added the missing `browser_a11y_audit` catalog entry (26→27 parity); `ce17dae` synced the devtools catalog after `331d6df` grew the server to 42 tools. Blueprint: `docs/ui-guide-harness-environment-blueprint.md`. |
| Fleet research + deferred blueprints | `ad6dd12` (docs-only, on `main`) | `—` | `notes/research/multi-device-networking-and-fleet-research.md`; `docs/multi-node-fleet-blueprint.md` (**Draft — Deferred**, roadmap `0.2`); `docs/brainstorm-quota-benchmark-blueprint.md` (**Draft — Deferred**, roadmap `0.2.5`); `docs/roadmap.md` gained the `0.2.5` slot. |
| Priority dev tools batch | `331d6df` (merged `72442d1`) | `—` (worktree `t3/build-priority-dev-tools-pg-mysql2`) | Live `pg@^8` + `mysql2@^3` drivers in `packages/db` (honest outcomes — never fake success), `perf_smoke` + `bundle_size_check` (MCP + REST), `MIGRATION_017_SQL` (`health_monitors`) + uptime health monitors (loopback-only unless `NOODLECUP_HEALTH_ALLOW_REMOTE=1`) + `HealthMonitorsCard` (wired in `ServicesSection`), and the **honest server-backed waitlist** (`apps/web/src/waitlist.ts` + `main.ts` rewire — `persisted: true` only when the server accepted; zero localStorage fake success). Blueprint: `docs/priority-dev-tools-blueprint.md`. |
| Extended 22-theme registry | `2b1805a` (merged `4017fda`) | `—` (worktree `t3/extend-console-themes-vs-code-cursor`) | Pure data-driven `lib/themeRegistry.ts`: **22 themes** (original 4 preserved byte-for-byte + 18 new pure-OKLCH blocks: VS Code, Cursor, Codex, Claude Code dark/light, Dracula, Nord, Tokyo Night, Catppuccin mocha/latte, Gruvbox, One Dark, Solarized dark/light); `prefs.ts` derives all theme logic from the registry; `themeRegistry.test.ts` audits contrast bounds + orphan CSS vars; Settings → Appearance catalog grouped Core / IDE & AI Styles / Coding Themes. Blueprint: `docs/editor-and-coding-themes-blueprint.md`. |
| Plan A — observability, deploy connectors & browser `deploy_smoke` | `03e56d4` (merged `c1b40be`) | `—` (worktree `t3/plan-a-observability-deploy-connectors`) | Self-contained server modules: `observability-tools` (honest Sentry issues + OTel/Jaeger/Tempo span summaries), `deploy-connectors` (data-driven Vercel/Cloudflare/Fly/Railway, API mode + CLI fallback), `deploy-smoke-browser` (injectable runner seam, vitals never fabricated), `ops-mcp-tools` (**5 `OPS_MCP_TOOLS`** + dispatcher), `ops-routes` (`/api/ops/*`). **Integration wiring deferred** (not registered in `app.ts` / `devtools-mcp-server.ts` / `internal-mcp-bridge.ts`). Roadmap refreshed + broken T9 blueprint link fixed. Blueprint: `docs/observability-and-deploy-tools-blueprint.md`. |
| Plan B — HMAC webhooks, tool budget profiles & UI debug polish | `42e0fe9` (merged `d2a55b8`) | `—` (worktree `t3/plan-b-hmac-webhooks-tool-budget`) | `event-webhooks.ts` (generic/github/sentry HMAC verification, timingSafeEqual, replay window, rate limiter, 256 KB cap), `webhook-routes.ts` (`/api/webhooks/sources` CRUD + `/ingest/:sourceId`), atomic `0600` JSON source store (**secretRef-only**, plaintext secrets stay in SecretStore), `tool-profiles.ts` (`minimal`/`frontend`/`backend_infra`/`full` context-budget profiles, honest `~` token estimates), console `reactSourceGrab.ts` + `previewAnnotations.ts` + `PreviewAnnotationsOverlay.tsx` + `ToolProfilesAndWebhooksCard.tsx`. **Integration wiring deferred** (card not registered in `sections.ts`; no routes/profile wired into `app.ts`). Blueprint: `docs/webhooks-tool-profiles-and-ui-debug-blueprint.md`. |
| UI Guide devtools catalog sync | `ce17dae` (on `main`) | `—` (this thread's predecessor worktree) | `uiGuideHarness.ts` devtools catalog 38 → 42 + test + blueprint touch-up, keeping the UI Guide honest after `331d6df`. |

**MCP tool counts at `ce17dae` (verified from source):** built-in wired **79** = browser **27** (`packages/browser/src/mcp-server.ts` `TOOL_NAMES`, incl. `browser_a11y_audit`) + devtools **42** (`DEVTOOLS_TOOL_DEFINITIONS`) + orchestration **10**; opt-in HTTP `/mcp` **4** (`list_threads`, `launch_thread`, `read_thread`, `send_message`); **5 `OPS_MCP_TOOLS` staged but NOT wired** (`observability_sentry_issues`, `observability_otel_summary`, `deploy_status`, `deploy_logs`, `deploy_smoke_browser`). UI Guide catalog matches (27/42/10).

**Test gate at `ce17dae` (re-verified in a fresh worktree):** `pnpm -r build` exit 0, `pnpm -r typecheck` exit 0, `pnpm test` — **185 test files / 2,010 tests, all passed** (the `subagent-service.test.ts` full-suite flake from the `2bd8622` snapshot did **not** reproduce in this run).

## Milestone: T3 Code era — Mobile Connect v2 merge (2026-12-30, `ce17dae..820ddd0`)

5 commits in range: `05bfde6` (archive snapshot through `ce17dae`), `0d65baf` (WIP snapshot), `d288499` (reconcile merge), `fc026a8` (merge into `main`), `820ddd0` (AGENTS.md count fix). Thread UUIDs not recorded in git (honest gap, as before); worktree branches from `git worktree list`.

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Mobile Connect v2 snapshot | `0d65baf` (on `mobile-connect-v2`) | `—` (worktree `noodlecup-mobile-v2`) | WIP snapshot: responsive shell, Web Push/VAPID, Capacitor Android shell. Migration renumbered `016` → `MIGRATION_018_SQL` during reconcile to preserve `main`'s `016`/`017`. |
| Mobile Connect v2 reconcile | `d288499` (merge of `main` `05bfde6` into `mobile-connect-v2`) | `—` (same worktree) | Reconciled onto `main`: `MIGRATION_018_SQL` (`paired_devices`, `pairing_tokens`, `push_subscriptions`, `notification_settings`), **18 settings sections** (`mobile` under Infrastructure), unified responsive `FourColumnShell` (< 768px bottom nav + drawers, no duplicate `MobileApp.tsx`), `/pair` (`PairScreen.tsx`) + `ThreadNotificationSelect.tsx`, `lib/mobile.ts`/`mobileApi.ts`/`mobileConnection.ts`, PWA assets, `apps/mobile` Capacitor 6.2.4 shell (`app.noodlecup.mobile`, shares `apps/console/dist`). Test baseline at this tip: **193 files / 2,096 tests** (full run 192/193 — `subagent-service.test.ts` 5 s timeout flake, passed 4/4 in isolation, 1.1 s). |
| Merge into `main` | `fc026a8` (`--no-ff`, parents `05bfde6` + `d288499`) | `—` | Mobile Connect v2 merged; held `mobile` (`c2cf985`) & `e4d1c47` superseded in full, kept HELD. `pnpm install --frozen-lockfile && pnpm -r build && pnpm --filter @noodlecup/desktop run pack` passed; desktop pack repacked (mtime 2026-12-30 04:20:53 +0400, 235,674,952 bytes — **FRESH**). |
| AGENTS.md workspace count | `820ddd0` (on `main`) | `—` | Workspace count 9 → 12 (5 packages + 7 apps incl. `apps/mobile`). |

Backup branch `backup/mobile-connect-v2-pre-merge` (`0d65baf`) preserves the pre-merge WIP snapshot. Blueprint: `docs/mobile-connect-blueprint.md` (Shipped).

## Milestone: T3 Code era — token accounting, benchmarks, code index, ratings, 0.1 wiring & Brainstorm (2026-12-30 → 12-31, `820ddd0..7f1c4b5`)

28 commits in range: 8 merges + 20 non-merge (9 feat, 1 fix, 1 refactor, 9 docs). All feature work landed via T3 Code worktree branches merged with the `merge: <feature> (<branch>)` convention. Thread UUIDs are not recorded in git (honest gap, as before); worktree branches from `git worktree list` — all 11 T3 worktree tips verified ancestors of `main`.

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Docs compiled through `820ddd0` | `3ffae5d` (on `main`) | `—` | Previous `docs/agent-history/` refresh (Mobile Connect v2, 12 workspaces, `MIGRATION_018_SQL`, roadmap sync). |
| Unified Token & Context Accounting | `3ccc0a1` (blueprint), `6a4e624` (impl), `d39a206` (code-index reuses `estimateTokens`) | `—` (worktree lineage via `t3/wire-0-1-integration-pass-*` bases) | `packages/domain/src/usage.ts` single source of truth: disjoint Anthropic/Pi vs OpenAI/Codex `cached_input_tokens` subsets, `reasoningTokens` ⊆ `outputTokens` never added to totals, unreported fields stay `null`. Zero migrations. |
| Calendar weekly provider quota limits | `6d259b0` (blueprint), `ba57251` (impl); merged `049778f` | `—` (worktree `t3/add-weekly-provider-quota-limits-filters`) | `lib/calendarQuota.ts` + limits strip + reset markers + fully data-driven filters; derived 7d ranges labeled honestly; zero server/DB changes. |
| Benchmarks module (public APIs) | `0ed5523` (blueprint), `5b71a7a` (impl); merged `66ce05f` | `—` (worktree `t3/build-benchmarks-module-public-apis`) | Standalone **Benchmarks** module: OpenRouter (zero key) + Artificial Analysis v2 (optional SecretStore key), honest Suggestions vs configured profiles, dual-mode Live tab (SAMEORIGIN handled honestly). |
| Desktop ESM `typescript` fix | `3cda95f` (on `main`) | `—` | `typescript` (CJS, `__filename` at load) external + unpacked for ESM main/devtools bundles — same root cause/fix shape as `playwright-core` (gotchas §12/§37). |
| Local Session Benchmarks & 24h heatmap | `f8f7ca2` (blueprint), `2b71697` (impl); merged `b240fc4` | `—` (worktree `t3/build-local-session-benchmarks-24h`) | 9 strictly `{ readOnly: true }` sources (bb_agent_metrics/bb/t3/opencode/pi/noodlecup/codex/claude/antigravity), zero prose retained, OpenCode `session_v2`/`session_message` `firstToken` TTFT, T3 `orchestration_v2_projection_provider_turns`, 24h local-tz heatmap (empty cells `—`); orchestrator-verified 25,140 live samples on this machine. |
| Code Symbol Index & Repo-Map MCP Phase 1 | `cf5f043` (blueprint), `29f01f3` (impl); merged `db94fec` | `—` (worktrees `t3/implement-code-symbol-index-mcp-phase-1` / `-1-1`) | 5 devtools tools (`symbol_search`/`symbol_read`/`symbol_refs`/`repo_map`/`index_status`; 42→47), `typescript` AST parsing, disposable per-project `<NOODLECUP_HOME>/indexes/<safeProjectId>.db` (WAL + FTS5/trigram). |
| Thread task-completion ratings | `ccfa44f` (blueprint), `60b7b38` (impl); merged `aac8c1b` | `—` (worktree `t3/add-thread-task-completion-rating`) | `MIGRATION_019_SQL` `model_ratings`; `TaskRatingControl` in Timeline + ThreadMenu; server-derived `harnessId`/`model` (anti-spoofing); feeds Benchmarks Local Runs `User Rating`. |
| `0.1` integration wiring | `846b4ab` (blueprint), `2f3c75f` (impl); merged `888d7e5` | `—` (worktrees `t3/wire-0-1-integration-pass-plan-a-plan-b` / `-pi782` / `-opencode-glm`) | Plan A (ops routes + 5 `OPS_MCP_TOOLS` → devtools 52) + Plan B (webhooks, `GET /api/mcp/tool-profiles`, `ToolProfilesAndWebhooksCard` in Settings → Tools, opt-in annotations + `reactSourceGrab` in BrowserTab) + console `mcp_server_updated` listeners — **§29 pending-wiring inventory RESOLVED**. Gate: build/typecheck ✓, `pnpm test` 2,232/2,232 (blueprint-recorded). |
| Brainstorm Wave 1 (backend/compiler) | `f621756` (blueprint), `0cd0d89` (impl); merged `971e18d` | `—` (worktree `t3/brainstorm-wave-1-backend-db-compiler-4`) | `MIGRATION_020_SQL` (`brainstorm_boards`/`brainstorm_decisions`/`brainstorm_tasks`), deterministic compiler (raw canvas JSON never sent to LLMs), routes + WS `brainstorm_updated`, 4 MCP tools (devtools 52→56, total 89→**93**). |
| Brainstorm Wave 2 (dual-surface frontend) | `7d39aeb` (impl); merged `7f1c4b5` | `—` (worktree `t3/brainstorm-wave-2-dual-surface-frontend`) | Lazy-loaded MIT `@excalidraw/excalidraw@0.18.1` (dynamic `serializeAsJSON`, zero main-chunk refs), shared `<BrainstormSurface />`, standalone module + Right Panel `brainstorm` tab (13th kind), optimistic `version` → 409 Reload. |

**MCP tool counts at `7f1c4b5` (verified from source):** built-in wired **93** = browser **27** + devtools **56** (`DEVTOOLS_TOOL_DEFINITIONS` test-enforced; incl. 5 Code Symbol Index, 5 wired `OPS_MCP_TOOLS`, 4 Brainstorm) + orchestration **10**; opt-in HTTP `/mcp` **4**. UI Guide catalog synced (56/93).

**Test gate at `7f1c4b5` (orchestrator-verified):** `pnpm -r build` ✓, `pnpm -r typecheck` ✓ (12 workspaces), `pnpm test` — **213 test files / 2,282 tests passed, zero flakes** (213-file count re-verified via `git ls-tree -r main` in this docs pass).

**Desktop pack:** repacked 2026-12-31 03:54:14 +0400 (235,674,952 bytes; stat-verified) — **FRESH**.

## Milestone: T3 Code era — Kokoro TTS, testing-session fixes, QR scanner, in-app Mobile Connect & mobile responsive fixes (2026-12-31 → 2027-01-01, `7f1c4b5..48bc9b4`)

18 commits in range: 5 merges + 13 non-merge (5 feat, 4 fix, 4 docs — the docs commits include the previous archive snapshot `026c0ab` itself). Feature work landed via T3 Code worktree branches merged with the `Merge branch '...'` / `Merge commit '<sha>'` convention, plus five linear mainline commits (the TTS prefetch → gapless → 10-fixes chain `7d48625` → `805d2b8` → `27bbee0`, the QR camera-race fix `959f52a`, and Mobile Connect `ef83946`). Thread UUIDs are not recorded in git (honest gap, as before); worktree branches from `git worktree list` — all 6 feature-worktree tips verified ancestors of `main` via `git merge-base --is-ancestor`.

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Docs compiled through `7f1c4b5` | `026c0ab` (on `main`) | `—` (worktree `t3/update-agent-history-archive-with`, pruned) | Previous `docs/agent-history/` refresh (323 commits, `MIGRATION_020_SQL`, 93 MCP tools, Brainstorm dual-surface); also refreshed `docs/roadmap.md` + `docs/multi-node-fleet-blueprint.md`. |
| Local Kokoro TTS daemon proxy & dual-engine playback | `c00559e` (blueprint), `48af45d` (impl, 14 files +1,873/−160); merged `31c34e7`; shipped-mark `c5606a6` | `—` (worktree `t3/implement-local-kokoro-tts-linux-speech`, tip `a7fb462`) | Loopback Kokoro-82M daemon proxy (`tts-service.ts` + `tts-routes.ts`: `GET /api/tts/status`, `POST /api/tts/synthesize|start|stop`; `NOODLECUP_KOKORO_URL` loopback-only unless `NOODLECUP_KOKORO_ALLOW_REMOTE=1`; 25 MB response cap; never throws on boot), console dual-engine playback (`auto`/`kokoro`/`browser` in `useSpeechSynthesis.ts` + dynamic voice UI in `TtsSettingsSection.tsx`), Linux Electron speech-dispatcher fix (`app.commandLine.appendSwitch("enable-speech-dispatcher")` on Linux before `whenReady()`). Blueprint: `docs/local-kokoro-tts-blueprint.md` (Shipped). |
| `POST /api/tts/synthesize` premature-abort fix | `a7fb462`; merged `9b38ebd` | `—` (same worktree `t3/implement-local-kokoro-tts-linux-speech`) | Abort listener moved from `req.raw` to `reply.raw`: Node 16+ emits `req.raw` `"close"` as soon as the POST JSON body finishes reading, aborting every real synthesis before upstream Kokoro responds. |
| Kokoro TTS lookahead prefetch & Blob cache | `7d48625` (6 files +884/−83; linear on `main`) | `—` (worktree `t3/testing-session-10-fixes-brainstorm`, tip `805d2b8`) | Fast opening chunk (`KOKORO_FIRST_CHUNK_WORDS = 16`), single-slot lookahead prefetch (`KOKORO_PREFETCH_DEPTH = 1`, `lib/ttsPrefetch.ts`), bounded LRU `Blob` cache (`MAX_CACHE_CHUNKS = 12` / `MAX_CACHE_BYTES = 12 MB`, raw `Blob` + `synthSpeed` + `bytes`, playback-rate-compatible reuse over `[0.5, 2.0]`). Blueprint: `docs/kokoro-tts-prefetch-and-cache-blueprint.md`. |
| Gapless Kokoro TTS (Web Audio) | `805d2b8` (6 files +1,035/−74; linear on `main`) | `—` (same worktree) | Sample-accurate Web Audio scheduler (`lib/ttsAudio.ts`: `findTrimBounds` ~−40 dBFS + 20/60 ms pads, `findMultiChannelTrimBounds`, `computeNextScheduledStart`), progressive `KOKORO_CHUNK_RAMP = [16, 20, 30, 42]` chunk packing (kills the 16w→42w cliff; live RTF ≈ 0.43), PCM silence trimming of baked-in WAV silence, seamless `HTMLAudioElement` fallback, zero `URL.createObjectURL` on the Web Audio path. Blueprint addendum in `docs/kokoro-tts-prefetch-and-cache-blueprint.md`. |
| 10 testing-session fixes (MCP, CDP, console & notes) | `27bbee0` (27 files +1,662/−213; committed directly on `main` on top of `805d2b8` — no merge commit, branch not preserved) | `—` | Brainstorm tab inherits thread name & project (`lib/brainstormUi.ts`); Playwright MCP ↔ side-panel loopback CDP wiring (`resolvePlaywrightMcpArgs`, `--cdp-endpoint`/`--headless` injection, CDP-ready badge) + **root-cause MCP registration fix** (ACP `EnvVariable[]` / `type: "http"` / `HttpHeader[]` shapes, memory-only `${VAR}` expansion, double `Bearer Bearer` fix, per-server header-collision disambiguation, honest `warnings[]`); response action sequence `Copy → Rating → Text-to-Speech → Fork → Loop Analyse` + portal `ui/tooltip.tsx`; inline archive icon removed from `Sidebar.tsx`; `InlineNoteEditor.tsx` replaces the popup dialog; `isNoteEmpty` guard (zero HTTP 400 on empty saves); taller New Note input; visible copyable `threadId` chip in `WorkspaceTopBar.tsx`; grouped searchable Right Panel `+` tab picker (`lib/rightPanelPrefs.ts`). Blueprint: `docs/testing-session-10-fixes-blueprint.md` (Implemented). |
| In-app QR scanner | `686c298` (8 files +1,005); merged `708a2ea`; camera-mount-race fix `959f52a` (linear) | `—` (feature branch name not preserved locally; merge commit is the record) | `lib/qrScanner.ts` (`resolveScannedPairingPayload` reusing `parsePairingInput`/`normalizePairPath`/`isInsecureRemoteContext`; lazy-imported Apache-2.0 `jsqr`; native `BarcodeDetector` seam with permanent downgrade) + `QrScannerDialog.tsx` (rear-camera viewfinder, honest denied/unavailable/insecure alerts, photo/file fallback through the same decode path, guaranteed teardown) + `PairScreen.tsx` Scan QR button; `AndroidManifest.xml` CAMERA permission. `959f52a` keeps the video element mounted during camera startup (mount race). Blueprint: `docs/mobile-qr-scanner-blueprint.md` (Implemented; physical-camera scan on the OnePlus Nord N10 5G pending user APK install). |
| In-app Mobile Connect (native CORS + Tailscale HTTPS) | `ef83946` (14 files +966/−83; linear on `main`) | `—` (worktrees `t3/fix-7-mobile-responsive-ui-sizing` / `-1` sit at this tip with no unique commits) | `NATIVE_MOBILE_ORIGINS` (`https://localhost`, `capacitor://localhost`) exact-allowlisted automatically when `mobileAuth.enabled` — fixes Node's `capacitor://localhost` `URL.origin === "null"` (scheme-aware exact matching; wildcards stay http(s)-only); optional `httpsPort` in `tailscale-service.ts` (`--https=<port>` argv, scoped `--https=<port> off` preserves unrelated `:443` routes); 1-click `TailscaleHttpsCard.tsx` (default `8443` so `:443` routes stay untouched). Gate recorded in-commit: 218 files / 2,378 tests. Blueprint: `docs/in-app-mobile-connect-tailscale-blueprint.md` (Implemented). |
| Noodlecup Mobile v2 E2EE relay blueprint (DRAFT) | `d01c377` (docs-only, 1 file +368); merged `18c7c14` | `—` (worktree `t3/design-noodlecup-mobile-v2-e2ee-relay`) | `docs/noodlecup-mobile-v2-e2ee-blueprint.md` — permanent E2EE WebSocket relay design for a dedicated companion app (`apps/noodlecup-mobile`, `app.noodlecup.companion`), P-256 ECDH + HKDF-SHA256 + AES-256-GCM primary suite (X25519 fallback decision deferred to Phase 0 device-matrix spike), `MIGRATION_021_SQL` noted as next unused. **Status: Draft — awaiting user review before implementation; zero code shipped from it.** |
| 7 mobile responsive UI fixes (360–412px) | `1aa4025` (15 files +278/−65); merged `48bc9b4` | `—` (worktree `t3/fix-7-mobile-responsive-ui-sizing-2`; two superseded worktrees `t3/fix-7-mobile-responsive-ui-sizing{,-1}` @ `ef83946` carry no unique commits) | Single-width mobile nav drawer, viewport-clamped TTS bar (`calc(100vw-2rem)` below `sm:`), touch-visible action icons (`opacity-100` + `[@media(hover:none)]:opacity-100`), `ThreadNotificationSelect` removed from `WorkspaceTopBar` (component kept; `ThreadMenu` still uses it), Calendar month-grid clamp (fractional 7-column fit at 360px), Git header/toolbar wrap, Settings fixed-width fixes. Gate recorded in-commit: console 90 files / 1,128 tests. Blueprint: `docs/mobile-responsive-ui-fixes-blueprint.md` (Implemented). |

**MCP tool counts at `48bc9b4` (re-verified from source — unchanged this window):** built-in wired **93** = browser **27** (`packages/browser/src/mcp-server.ts` `TOOL_NAMES`) + devtools **56** (`DEVTOOLS_TOOL_DEFINITIONS`: 51 literal entries + 5 `...OPS_MCP_TOOLS` spread; test-enforced — `devtools-mcp-server.test.ts` "lists 56 tools") + orchestration **10**; opt-in HTTP `/mcp` **4**. No new MCP tools landed in `7f1c4b5..48bc9b4`.

**Test gate at `48bc9b4` (re-run in this docs worktree):** `pnpm -r build` ✓, `pnpm -r typecheck` ✓ (12 workspaces), `pnpm test` — **218 test files / 2,378 tests passed, zero flakes** (exit 0). This matches the gate recorded in the `ef83946` commit message and supersedes the in-commit console-only run of `1aa4025` (90/1,128). Baseline progression: 213/2,282 (`7f1c4b5`) → 215/2,302 (`48af45d`, blueprint-recorded) → 217/2,355 (`27bbee0`, blueprint-recorded) → **218/2,378 (`48bc9b4`, re-verified here)**.

**Desktop pack & APK (main checkout, stat-verified 2027-01-01):** `apps/desktop/release/linux-unpacked/@noodlecupdesktop` mtime **2027-01-01 05:05:52 +0400** (235,674,952 bytes) — repacked post-`48bc9b4`, **FRESH**; debug APK `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` mtime 2027-01-01 05:05:57 +0400 (11,276,700 bytes, CAMERA permission merged). Both are gitignored build artifacts in the main checkout (not present in this worktree).

## Milestone: T3 Code era — Mobile v2 E2EE Relay, companion app, Thread parity & Mobile Connect hold (2027-01-01 → 01-02, `32523d9..4a9cabe`)

21 commits in range: 3 merges + 18 non-merge (verified via `git log --oneline 32523d9..4a9cabe`). The previous archive snapshot is `32523d9` ("compile docs through `48bc9b4`"). Thread UUIDs are not recorded in git (honest gap, as before). The draft `docs/noodlecup-mobile-v2-e2ee-blueprint.md` (formerly "Draft — awaiting user review") is now **implemented** through Phases 0–4 plus hardening; the **Mobile Connect transport strategy is on hold** at `4a9cabe` for reflection & product alignment (see `notes/research/mobile-connect-relay-vs-tunnel-research.md`, untracked at snapshot time).

| Workstream | Branch / Commits | Thread | Summary / Outcome |
|---|---|---|---|
| Mobile v2 E2EE Relay **Phase 0** — `packages/relay-protocol` | `7c38872` | `—` | Pure E2EE relay wire protocol package: Zod-strict v1 frames (`strictObject` — unknown fields rejected), suite constants, `DEFAULT_RELAY_URL`. Gate recorded in-commit: **92 vitest tests green**, build + strict typecheck exit 0. |
| **Phase 4** opt-in hardening modules | `78d4eab` | `—` | Opus codec, wake-ping, multi-node hardening modules (committed chronologically before Phases 2–3; notes: `docs/mobile-v2-phase4-hardening-notes.md`). |
| **Phase 2** — host relay bridge | `b5173c4`; merged `08a3b9a` | `—` | `apps/server/src/runtime/relay-bridge.ts` (strict path-template RPC allowlist via `app.inject()`, host ECDSA identity in SecretStore, single-use pairing codes) + `relay-routes.ts` (**5 routes**: `GET /api/relay/status`, `PATCH /api/relay/config`, `POST /api/relay/pair`, `GET /api/relay/devices`, `DELETE /api/relay/devices/:id`), **`MIGRATION_021_SQL`** (`relay_config`, `relay_devices`, `relay_pairing_tokens` + 2 indexes), desktop Relay card. |
| **Phase 3** — companion app | `7bf8520`; merged `d3ed2cc` | `—` | `packages/mobile-core` + `apps/noodlecup-mobile` (`@noodlecup/noodlecup-mobile`, `app.noodlecup.companion`) standalone 4-tab Capacitor app with strict OKLCH tokens & mobile primitives; Android debug APK builds. |
| **Phase 1** — zero-knowledge relay service | `6078e2d`; merged `ed8ca4c` | `—` | `apps/relay` (`@noodlecup/relay`): room membership + opaque frame forwarding only, never sees plaintext; one `RelayRoomRouter` powering both the Node `ws` adapter and the Cloudflare Workers + SQLite DO adapter (WebSocket Hibernation). Gate recorded in-commit: conformance suite + **77 tests green**; Cloudflare adapter verified against fake DO state, not yet live-deployed. |
| Migration test sync | `946c812` | `—` | `t8-routes.test.ts` appliedMigrations expectation includes `MIGRATION_021`. |
| Keystore plugin, default relay URL, UI rework, pairing/epoch fixes | `b4ef4b2` | `—` | First-party `KeystoreStoragePlugin` (Android Keystore AES-GCM envelope; `minSdkVersion 23`, `allowBackup="false"`), `DEFAULT_RELAY_URL` (`wss://noodlecup-relay.noodlecup-relay.workers.dev/room`) as built-in default with custom override, companion UI rework, pairing/epoch fixes. Blueprints: `mobile-android-keystore`, `default-relay-url`, `noodlecup-mobile-ui-rework`, `relay-pairing-bugfix`. |
| Thread/Brainstorm MCP + sketches | `dd72a6e` | `—` | HTTP `/mcp` **4 → 5 tools** (`wait_thread` added; `read_thread` gains `compact`/`includeThinking`); devtools **56 → 58** (`brainstorm_list`, `brainstorm_create`; test-enforced `toHaveLength(58)`); project sketches in the side panel + inline sketch thread. Blueprint: `mcp-brainstorm-thread-bridge`. |
| Kokoro TTS auto-start | `60aba63` | `—` | Kokoro daemon auto-starts on launch; manual Start/Stop controls removed from the console. Blueprint: `kokoro-default-autostart`. |
| Wireframe v2 UI | `1f87c78` | `—` | 7 brainstorm decisions implemented. Blueprint: `noodlecup-mobile-wireframe-v2`. |
| Keepalive watchdog & CF zero-wake | `147d51b` | `—` | 45s ping / 15s watchdog (`DEFAULT_KEEPALIVE_INTERVAL_MS`/`DEFAULT_KEEPALIVE_TIMEOUT_MS`), Cloudflare `WebSocketRequestResponsePair` static edge auto-response (zero-wake idle keepalives), mobile wake reconnect. Blueprint: `relay-keepalive-watchdog`. |
| `OverviewView` hook fix | `f20fc86` | `—` | `useMemo` hooks moved above early returns (React #310). |
| Wireframe v3 polish | `59ecdca` | `—` | 9 UX changes. Blueprint: `noodlecup-mobile-wireframe-v3-polish`. |
| E2EE send serialization + Wireframe v4 | `64f8dfa` | `—` | Serialized E2EE sends stop disconnects; v4 UI fixes. Blueprint: `noodlecup-mobile-wireframe-v4-fixes`. |
| BottomSheet portal & overflow | `69eaf68` | `—` | Portal `BottomSheet`, fix nested overflow scrolling & notes grid. Blueprint: `noodlecup-mobile-drawer-overflow-fix`. |
| Event-batch/RPC storm, back gesture, chatbar, UI parity | `d03d05b` | `—` | E2EE event-batch/RPC storm fix, Android back gesture, custom chatbar & thread UI parity. Blueprint: `noodlecup-mobile-thread-parity`. |
| Sync-storm, `?lazy=1` paging, 413 guard | `0fa747a` | `—` | Eliminate sync replay storm (`MAX_SYNC_REPLAY_EVENTS = 100`, `MAX_SYNC_BATCH_BYTES = 64_000` → `resync-required` → client `?lazy=1` tail paging), 413 frame guard (`MAX_RPC_RESPONSE_BYTES = 180_000` keeps base64url + envelope < 256 KiB), desktop parity. Blueprint: `noodlecup-mobile-sync-storm-and-lazy-paging`. |
| Full Thread module parity | `4a9cabe` | `—` | Projects, model picker, compact/handoff, composer extras, right panel (Info / Subagents / Browser / Terminal / Files). Blueprint: `noodlecup-mobile-full-thread-module`. |

**MCP tool counts at `4a9cabe` (re-verified from source):** built-in wired **95** = browser **27** (`packages/browser/src/mcp-server.ts` `TOOL_NAMES`) + devtools **58** (`DEVTOOLS_TOOL_DEFINITIONS`; test-enforced `toHaveLength(58)` — 53 literal entries + 5 `...OPS_MCP_TOOLS` spread) + orchestration **10**; opt-in HTTP `/mcp` **5** (`list_threads`, `launch_thread`, `read_thread`, `wait_thread`, `send_message`). Note: `apps/console/src/lib/uiGuideHarness.ts` catalog comment still says "56 tools" — code-side drift, not fixed in this docs-only pass.

**Migration state at `4a9cabe`:** `main` ends at **`MIGRATION_021_SQL`** (**21 total**, append-only); next unused number is **`022`**.

**Workspace count at `4a9cabe`:** **16** (7 packages + 9 apps — verified via `ls packages apps`; `apps/noodlecup-mobile`, `apps/relay`, `packages/mobile-core`, `packages/relay-protocol` landed in this window).

**Gates:** no full-suite `pnpm test` gate was re-run for this docs pass (honest note); in-commit gates recorded in the window: 92 tests (`7c38872`), 77 conformance tests (`6078e2d`). Last full-suite gate on record remains 218 files / 2,378 tests at `48bc9b4`.

**Desktop pack & companion APK (main checkout, stat-verified 2027-01-02):** `apps/desktop/release/linux-unpacked/@noodlecupdesktop` mtime **2027-01-02 14:19:35 +0400** (235,674,952 bytes) — repacked immediately post-`4a9cabe`, **FRESH**; companion debug APK `apps/noodlecup-mobile/android/app/build/outputs/apk/debug/app-debug.apk` mtime 2027-01-02 14:18:13 +0400 (4,253,920 bytes). `apps/mobile` debug APK unchanged since 2027-01-01 (11,276,700 bytes). All gitignored build artifacts.

**Branches & worktrees at `4a9cabe` (re-verified):** `origin/main` === `main` === `4a9cabe` (pushed and in sync). Unmerged refs unchanged: `mobile` (`c2cf985`) & `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` (`e4d1c47`) — the only two (`git branch --no-merged main`). **3 worktrees** on disk (`git worktree list`): main checkout, `thr_gtm3474ty8-1` (HELD), and `t3-27d20292-57feabfb0eca15f9` (`t3/testing-session-10-fixes-brainstorm` @ `805d2b8`, merged) — the six finished feature worktrees and two archive worktrees from the 2027-01-01 inventory have been pruned.

---

## Unmerged branches at snapshot time (`git branch --no-merged main`, re-verified 2027-01-01 @ `48bc9b4`)

| Branch | Tip | State |
|---|---|---|
| `mobile` | `c2cf985` | **HELD, UNMERGED** — v3 blueprints/roadmap docs + onboarding sync; still unmerged at the `48bc9b4` snapshot; **superseded in full by Mobile Connect v2** (merged `fc026a8`), zero missing features. |
| `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` | `e4d1c47` | **HELD, UNMERGED** — v3 Mobile Connect phases 0–4 on top of `mobile` (BB worktree `thr_gtm3474ty8-1`); still unmerged; superseded in full by `fc026a8`. |

Both HELD branches branch from `23ff01c` (merge-base with `main`) and remain the **only** unmerged refs (`git branch --no-merged main`, re-verified at `48bc9b4`). Everything else in `7f1c4b5..48bc9b4` is merged, and `origin/main` === `main` === `48bc9b4` (pushed and in sync).

### Worktree inventory at the 2027-01-01 snapshot (`git worktree list` @ `48bc9b4`)

10 worktrees on disk (verified live; every feature-worktree tip re-verified an ancestor of `main` via `git merge-base --is-ancestor`):

- Main checkout: `main` @ `48bc9b4`.
- `thr_gtm3474ty8-1` — branch `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` @ `e4d1c47`, **HELD, UNMERGED** (superseded in full by `fc026a8`); keep untouched.
- **6 finished feature worktrees from `7f1c4b5..48bc9b4` — all merged, ready to prune once the user confirms:**
  - `t3-8232f326-860279e413ad4cd5` — `t3/implement-local-kokoro-tts-linux-speech` @ `a7fb462` (merged `9b38ebd`; Kokoro TTS impl `48af45d` merged earlier via `31c34e7`)
  - `t3-27d20292-57feabfb0eca15f9` — `t3/testing-session-10-fixes-brainstorm` @ `805d2b8` (TTS prefetch `7d48625` + gapless `805d2b8` linear on `main`; the 10-fixes commit `27bbee0` was committed directly on `main` on top of this tip)
  - `t3-f02646ae-7ae5bce0f560e127` — `t3/fix-7-mobile-responsive-ui-sizing` @ `ef83946` (**no unique commits** — tip is the already-merged Mobile Connect commit; superseded by `-2`)
  - `t3-80da2962-aa5f580723d56e8c` — `t3/fix-7-mobile-responsive-ui-sizing-1` @ `ef83946` (**no unique commits** — same as above; superseded by `-2`)
  - `t3-5b0114b0-a3d7ef72c9950d2a` — `t3/fix-7-mobile-responsive-ui-sizing-2` @ `1aa4025` (merged `48bc9b4`)
  - `t3-5f44f259-58e48abe5effd15e` — `t3/design-noodlecup-mobile-v2-e2ee-relay` @ `d01c377` (merged `18c7c14`; docs-only draft blueprint)
- **2 archive worktrees for this docs pass:** `t3-954e65c9-b651c9e740ff9ef6` — `t3/compile-agent-history-docs-through` @ `48bc9b4` (no unique commits) and `t3-403a13bb-e7f400ef67769739` — `t3/compile-agent-history-docs-through-1` @ `48bc9b4` (this thread).
- The **11 finished T3 worktrees** from the 2026-12-31 inventory (0.1 wiring, benchmarks, code index, ratings, brainstorm, quota limits) no longer exist on disk (pruned between snapshots); their commits survive in `main`. Backup branch `backup/mobile-connect-v2-pre-merge` (`0d65baf`) still holds the pre-merge WIP snapshot.

### Worktree inventory at the 2026-12-31 snapshot (`git worktree list` @ `7f1c4b5`) — superseded

13 worktrees on disk (verified live at the time; every T3 tip re-verified an ancestor of `main` via `git merge-base --is-ancestor`):

- Main checkout: `main` @ `7f1c4b5`.
- `thr_gtm3474ty8-1` — branch `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` @ `e4d1c47`, **HELD, UNMERGED** (superseded in full by `fc026a8`); keep untouched.
- **11 finished T3 worktrees — all merged, ready to prune once the user confirms:**
  - `t3-10085806-da592c5073c08db4` — `t3/wire-0-1-integration-pass-plan-a-plan-b` @ `846b4ab` (merged `888d7e5`)
  - `t3-225e8bc3-9235d48694033396` — `t3/wire-0-1-integration-pass-pi782` @ `846b4ab` (merged `888d7e5`)
  - `t3-53f92e8f-3d8e4e84ff24ff65` — `t3/build-local-session-benchmarks-24h` @ `2b71697` (merged `b240fc4`)
  - `t3-7c00095d-7fede00d0f52e884` — `t3/implement-code-symbol-index-mcp-phase-1` @ `3ccc0a1` (merged `db94fec`)
  - `t3-86ec7244-51795f58c8aacc95` — `t3/add-thread-task-completion-rating` @ `60b7b38` (merged `aac8c1b`)
  - `t3-8f6d0d4a-ec5b847caa33987b` — `t3/brainstorm-wave-1-backend-db-compiler-4` @ `0cd0d89` (merged `971e18d`)
  - `t3-9df74721-8e8814c99eef3572` — `t3/brainstorm-wave-2-dual-surface-frontend` @ `7d39aeb` (merged `7f1c4b5`)
  - `t3-ad4347cf-2d54a176246132cc` — `t3/wire-0-1-integration-pass-opencode-glm` @ `2f3c75f` (merged `888d7e5`)
  - `t3-d44b6221-66ee18b8f954068f` — `t3/build-benchmarks-module-public-apis` @ `5b71a7a` (merged `66ce05f`)
  - `t3-ee2c9618-2e0de3df9bd359f1` — `t3/implement-code-symbol-index-mcp-phase-1-1` @ `29f01f3` (merged `db94fec`)
  - `t3-fd685491-2bdfa91e369a46d5` — `t3/add-weekly-provider-quota-limits-filters` @ `ba57251` (merged `049778f`)
- The earlier `noodlecup-mobile-v2`, `t3-491aa1c9-27a238d343c9b933`, and `thr_wrfcvbbw7g-1` worktrees no longer exist on disk (pruned between snapshots); their commits survive in `main`. Backup branch `backup/mobile-connect-v2-pre-merge` (`0d65baf`) still holds the pre-merge WIP snapshot.
- **Desktop pack is FRESH:** `apps/desktop/release/linux-unpacked/@noodlecupdesktop` mtime 2026-12-31 03:54:14 +0400 (235,674,952 bytes; `release/` gitignored; stat-verified) — repacked post-`7f1c4b5`. No repack required.

### Other local refs & worktrees at the 2026-12-29 snapshot (`git branch -vv` / `git worktree list`)

- `mobile-connect-v2` @ `44cc2d3` — a label on a commit that is already an ancestor of `main` (the steer-while-streaming fix); not an unmerged branch.
- Active T3 Code worktrees (parallel work, untouched by this archive update): `t3/implement-loopback-mcp-bridge-fork-safe` @ `7242510` (ancestor of `main`), `t3/build-priority-dev-tools-pg-mysql2` @ `2bd8622`, `t3/update-ui-guide-module-with-harness` @ `2bd8622`, plus this archive thread's own worktree `t3/update-agent-history-archive-with`.
- BB worktrees still on disk: `thr_gtm3474ty8-1` (`e4d1c47`, HELD) and `thr_wrfcvbbw7g-1` (`23ff01c`, merged).
- **Orchestrator-reported (not verifiable from git):** 38 merged T3 worktrees were pruned on 2026-12-29, which is why most T3-era worktree branches from that day no longer exist locally; their commits all survive in `main`.

(Superseded by the 2026-12-31 worktree listing above; kept for history.)

Note: the `bb/build-enhanced-response-rendering-tts-fork-loop-thr_2kuyqj687g` branch listed in the 2026-12-22 snapshot has since been deleted; its code remains in `main` (`36aadb3`). Every worker branch in `dba539a..b8e3395` is merged (4-column shell `9024426`, Dispatch A `32c168b`, Dispatch B `df64b82`, Track A `01ea8a6`, Track B `dc239a8`).

## Merged feature branches (for reference)

`feat/bb-theme-thinking` (`d196f0a`), `v2-fixes` (`f62e2aa`),
`fix/chat-onboarding` (`a1e1b7d`), `feat/context-management` (`0df5842`),
`feat/project-folder-browser` (`6b66934`), `feat/project-selector` (`6f38770`),
`feat/topbar-removal` (`775bfda`) — all merged into `main`.

T3-era branches merged into `main` within `b8e3395..2bd8622` (where the branch name survives in a blueprint header): `t3/rebuild-notes-module-ui-google-keep`, `t3/rebuild-usage-module-to-exact-wireframe`, `t3/complete-settings-ui-revamp`, `t3/implement-bb-t3-code-thread-tree-fork`, `t3/fix-lossless-thread-import-bb-t3-code`, `t3/add-vs-code-style-extensible-file-folder`, `t3/rebuild-git-module-git-only-nav-graph`, `t3/implement-loopback-mcp-bridge-fork-safe(-1)`, `t3/b5560404` (provider settings UI). Their thread UUIDs are not recorded in git — see the honest-gap note in the header.
