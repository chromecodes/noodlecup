# Noodlecup — BB Agent History Archive

Master index of every BB agent thread in project `proj_3u84kkfke6`, grouped by
milestone. Companion docs:

- [handover-and-architecture.md](handover-and-architecture.md) — onboarding manual, workspace map, branch/release state, API & WS summary
- [blueprints-index.md](blueprints-index.md) — every `docs/*.md` blueprint mapped to thread, commit, status
- [key-decisions-and-gotchas.md](key-decisions-and-gotchas.md) — ADR digest and troubleshooting gotchas

All data below was collected directly from `bb thread list --project
proj_3u84kkfke6 --include-archived --json`, `git log`, `git branch -vv`, and
the repo's own `docs/*.md` blueprints. Nothing is fabricated; where a fact
could not be verified it is marked as such.

- **Repo:** https://github.com/chromecodes/noodlecup.git (`origin`)
- **Snapshot date:** 2026-12-22 (thread catalog, 90 commits on the current history)
- **Thread statuses** are BB-reported (`idle` / `error` / `active`) at snapshot time.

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

## Milestone: Workspace Top Bar & Docked Right Panel (2026-12-22, ACTIVE)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_3kr82p5psn` | Build Workspace Top Bar & Docked Right Panel | acp-grok | **active** | `bb/build-workspace-top-bar-docked-right-panel-thr_3kr82p5psn` @ `0c17c24` | Blueprint committed (`0c17c24`); implementation in progress by a parallel agent. Do not touch its files from other threads. |

## Milestone: Cleaner 2-Pane Settings Page (2026-12-22, ACTIVE)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_z2pqar2g53` | Build Cleaner 2-Pane Settings Page | pi | **active** | `bb/build-cleaner-2-pane-settings-page-thr_z2pqar2g53` @ `1a0818f` | Blueprint committed (`1a0818f`); 2-pane settings (`w-[260px]` sidebar, 6 sections) implementation in progress. |

## Milestone: Agent History Archive (2026-12-22)

| Thread ID | Title | Provider | Status | Branch / Commit | Summary / Outcome |
|---|---|---|---|---|---|
| `thr_kbx6dhez3w` | Archive BB Agent History & Handover Docs | pi | idle | `bb/archive-bb-agent-history-handover-docs-thr_kbx6dhez3w` @ `627927a` | Blueprint `3622464`; produced `docs/agent-history/` (docs-only, no code changes). Merged into `main` via `0ccf741`. |

---

## Unmerged branches at snapshot time (`git branch --no-merged main`)

| Branch | Tip | State |
|---|---|---|
| `mobile` | `c2cf985` | **HELD** — v3 blueprints/roadmap docs + onboarding sync; unmerged. |
| `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` | `e4d1c47` | **HELD** — v3 Mobile Connect phases 0–4 on top of `mobile`; unmerged. |
| `bb/build-enhanced-response-rendering-tts-fork-loop-thr_2kuyqj687g` | `d4426c8` | Code verified identical in `main` (`36aadb3`); branch ancestry only differs from copy-commit. |

## Merged feature branches (for reference)

`feat/bb-theme-thinking` (`d196f0a`), `v2-fixes` (`f62e2aa`),
`fix/chat-onboarding` (`a1e1b7d`), `feat/context-management` (`0df5842`),
`feat/project-folder-browser` (`6b66934`), `feat/project-selector` (`6f38770`),
`feat/topbar-removal` (`775bfda`) — all merged into `main`.
