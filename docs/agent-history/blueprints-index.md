# Noodlecup — Blueprints Index

> **Layout note (2026-12-24, updated 2026-12-29):** shipped/superseded blueprints listed below now live under **`docs/archive/`**, while active/living docs remain at **`docs/`**. Non-active reference folders moved to **`notes/{concepts,research,pitch}/`**. See root [`AGENTS.md`](../../AGENTS.md) for the routing table. Archive moves inside `b8e3395..2bd8622`: `9f236af` archived 47 pre-snapshot blueprints; `e1eca67` archived the Phase T1–T3 blueprints; `7c64c6b` archived `shell-layout-and-landing-fixes-blueprint.md`. **All blueprints added after `b8e3395` (the T3 Code era, sections below) still live in `docs/` — none were archived yet.**
>
> **Snapshot 2027-01-02:** `main` === `origin/main` === `4a9cabe` (363 commits, post Mobile v2 E2EE Relay Phases 0–4 + companion app + Keystore plugin + wireframes v2–v4 + thread/brainstorm MCP tools + Kokoro auto-start + full Thread-module parity; Mobile Connect transport strategy on hold). **85 active `docs/*.md` files** (70 at `48bc9b4`; 15 blueprints/notes added in `32523d9..4a9cabe` — all shipped, indexed below) + the new research doc `notes/research/mobile-connect-relay-vs-tunnel-research.md` (untracked at snapshot time). Worker threads moved from BB to T3 Code; T3 thread UUIDs are not recorded in git for merged/pruned worktrees, so those rows carry `—` plus the surviving worktree branch name where a blueprint header records one. Previous snapshots: 2027-01-01 @ `48bc9b4` (341 commits), 2026-12-31 @ `7f1c4b5` (323 commits), 2026-12-30 @ `820ddd0` (295 commits), 2026-12-30 @ `ce17dae` (290 commits), 2026-12-29 @ `2bd8622`.

Every `docs/*.md` blueprint/plan mapped to purpose, implementing thread(s),
commit SHA(s), and status. Sources: the blueprint files themselves,
`git log`, `git branch -vv`, and `bb thread list` (see [README.md](README.md)).

**Status legend:** `Shipped` = merged into `main` · `In Progress` = active
worker thread · `Held` = complete but deliberately unmerged · `Plan` = written,
not yet started · `Living` = continuously updated reference doc.

> Note: several blueprint headers still say "Plan only / ready for execution"
> because they were written before implementation started; the merge commits
> below are the source of truth for shipped status.

## Master blueprint

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `agent-history-and-handover-docs-blueprint.md` | Specs this `docs/agent-history/` archive (thread catalog, handover manual, blueprint index, decisions digest). | `thr_kbx6dhez3w` (pi) | `3622464` (blueprint), `627927a` (archive); merged `0ccf741` | Shipped |

## Foundation & roadmap

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `v1-blueprint.md` | Active v1.0 blueprint: bb-style chat UI + Pi/Antigravity/OpenCode + multi-login/API-key profiles. | `thr_a5w2wshrny` (acp-opencode) | phases `eaaa663`, `8be68c0`, `05fe663`, `c817161`, `13855ea`; merged `1bd402d` | Shipped |
| `m0-blueprint.md` | v1.1 orchestration/switch/handover engine layered on v1.0 (resolves 119 grill-me questions from `concepts/decision-brief.md`). Gains a **§10 addendum** (2026-12-24, `b8e3395`): T3 Code patterns adopted into M0/M1 (`delegate_task` MCP tool, hidden checkpoint refs, `worktree_handoff`, `git merge-tree --write-tree` conflict radar, config knobs). | orchestrator (§10); Track A implemented the §10 primitives | `b8e3395` (+64 lines §10); §10 primitives shipped in `f0e5b8e` | §1–§9 Plan; §10 addendum written & its primitives Shipped via Track A |
| `architecture-decisions.md` | Living ADR doc: `node:sqlite` + Drizzle split, mock harness gating, OpenCode `--standalone` rejection, agy auth isolation, Pi permission gating, SecretStore, harness capability declarations. | multiple (phases 1–3 + context mgmt) | updated across `8be68c0`…`183b27c` era | Living |
| `v2-fixes-blueprint.md` | v2 stabilization: 6 queued code-review/launch bugs across db, secrets, bridges, server; avoids mobile-phase files. | — (branch work, no dedicated tracked thread) | `f62e2aa` on `v2-fixes` (merged) | Shipped |
| `v2-chat-onboarding-fix.md` | Fix `+ New Thread` silently jumping to Providers when only a project is missing; separate missing-project vs missing-profile onboarding. | `thr_wrfcvbbw7g` (branch tip) | `a1e1b7d` on `fix/chat-onboarding`; merged `23ff01c` | Shipped |

## Modular console UI

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `console-modular-ui-blueprint.md` | Break monolithic `App.tsx` into feature slices (80–250 lines), pure lib helpers, Base UI + lucide-react primitives bound to OKLCH tokens. | — (refactor branch) | `94abe16` on `refactor/console-modular-ui` | Shipped |
| `bb-theme-and-thinking-blueprint.md` | BB-style semantic theme tokens (`--canvas`/`--ink`, OKLCH `color-mix` ramp), monochrome icons, live thought stream. | `thr_jx9b9vnq96` era debugging | `02718a9`, `d196f0a` on `feat/bb-theme-thinking` (merged) | Shipped |
| `composer-redesign-blueprint.md` | Move model selection into the composer; `+` attach/prompts/skills menu, voice input, send/stop. | — | `5be76b9` | Shipped |
| `topbar-removal-and-status-bar-blueprint.md` | Remove in-chat top bar; thread actions into sidebar popup; permissions/project/git/token/context-donut status bar below composer. | blueprint: `thr_zuzped528m`; impl: `thr_tf4mubr95h` | `775bfda` (docs), `203633e` (impl); merged `d08deb2` | Shipped |
| `fresh-new-thread-and-sidebar-blueprint.md` | Fresh centered new-thread start page, projectless threads (`projectId: null`), collapsible all-projects sidebar. | `thr_nyekdtear4` (acp-opencode) | `cc2e795` (docs), `01ac105` (impl); merged `1aed509` | Shipped |
| `bb-thread-sidebar-blueprint.md` | Rebuild sidebar to BB's documented thread-list concept/hierarchy. | `thr_7vhz8jifjj` (pi) | `6017df7` (docs), `a4f05ab` (impl); merged `56072d6` | Shipped |
| `bb-sidebar-visual-match-blueprint.md` | Remove remaining visual boxes/badges/folder icons/loud borders from `Sidebar.tsx`. | `thr_brq7pb6yee` (acp-grok) | `5deab10` (docs); impl in `0614f4b` | Shipped |
| `home-page-ui-polish-blueprint.md` | Drop composer top border, fixed-width selector pills, reuse `PermissionSelector` dropdown. | `thr_b7jt3z5y7a` (acp-opencode) | `c40cf55` (docs), `afa5437` (impl); merged `0bda5a4` | Shipped |
| `workspace-ui-loop-and-status-bar-blueprint.md` | One collapsible outer loop block + individually collapsible steps; exact status-bar left-to-right layout. | `thr_g7hqwfmr7x` (acp-grok) | `8afe5fe` (docs), `6e75c05` (impl); merged `812b93e` | Shipped |
| `bb-process-loop-readability-blueprint.md` | Calm BB-style log format for `ProcessLoopBlock`/`ThoughtBlock`/`ToolRow`. | `thr_c3zu4v697y` (pi), retry `thr_yymx7q4pmy` (error) | `f7c4421` (docs); impl in `0614f4b` | Shipped |
| `workspace-clean-loops-and-shimmer-blueprint.md` | Shimmering Working…/Cooking… loader; remove loop/turn backgrounds & borders onto zinc-950 canvas. | `thr_5z8npq3w3p` (acp-grok) | `a969c52` (docs), `c7225dc` (impl) | Shipped |
| `zinc-theme-blueprint.md` | Strict 3-tone zinc surface palette (950/900/850), softer whites, dark + light modes. | `thr_fhh2bpgf3a` (pi) | `41c28d6` (docs), `4b566e1` (impl); merged `af22dde` | Shipped |
| `t3-provider-settings-ui-blueprint.md` | T3 Code-style Providers settings rebuild (P0+P1): harness-grouped sections, expandable detail inspector (status/credentials/defaults incl. `defaultEffort`/model catalog), resumable `SigninDialog` + shared `LoginFlowPanel`, 409-driven cascade `DeleteProfileDialog`, client-only model favorites; `apps/console/src/**` only, zero backend changes. | T3 thread `c10604dc` (delegated impl) | blueprint `ad9b647`; impl `9745f7a` (merged `ca34bc1`) + two-pane follow-up `fb4ea11` (merged `513e45f`) | Shipped |

## Selectors, projects & git

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `custom-model-selector-blueprint.md` | Custom model selector popover above composer model button; cross-provider search + effort levels; no backend changes. | `thr_v8dnftmpbm` (pi) | `4c014a4` (docs), `6dd3e93` (impl); merged `1bcbc41` | Shipped (superseded by 4-tier redesign) |
| `model-selector-4-tier-blueprint.md` | 4-tier fixed-height selector (provider icons → config names → models → search) with provider dedup. | `thr_hq4d7js2mz` (pi) | `34ee193` (docs), `ba49adc` (impl); merged `bfdc04e` | Shipped |
| `model-dedup-and-effort-blueprint.md` | Dedupe `agy` effort-variant rows; propagate effort end-to-end (fixes `SessionManager` caching + ACP `opts.effort` forwarding). | `thr_ewwp3tjz2w` (pi) | `028c824` (docs), `90fa131` (impl); merged `6395232` | Shipped |
| `model-discovery-filtering-blueprint.md` | Fix missing `qwen/qwen4-35b-a3b` under Pi (empty isolated `models-store.json`) and unusable `anthropic/*` under `Opencode782` (`env_var_name='ANTHROPIC_API_KEY'` strips `NVIDIA_API_KEY`); add key probing + `envVarName` editor. | `thr_8t2eix4exf` (acp-opencode) | `f7f5405` (docs), `cdd59c5` (impl); merged `ed0d0bf` | Shipped |
| `project-selector-blueprint.md` | BB-style custom Project Selector popover in sidebar. | `thr_32cehs2vj7` (pi) | `6f38770` (docs), `c940040` (impl); merged `095ea46` | Shipped |
| `project-folder-browser-blueprint.md` | Server-backed device folder browser + project manager (browsers hide absolute paths from `webkitdirectory`; agents need real host `cwd`). | `thr_vr8imumv8d` (pi) | `6b66934` (docs), `178f240` (impl); merged `11d8ca2` | Shipped |
| `git-flow-blueprint.md` | Complete safe read/write git interface per project root + BB-style `GitBranchSelector` popover; no destructive ops, no shell interpolation. | `thr_4d49uyh4f4` (acp-grok) | `8afe5fe` (docs), `841c97e` (impl); merged `98c7027`; wired `5453ff6` | Shipped |

## Context management

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `context-management-blueprint.md` | Never fight the CLI harness: capability-gated compaction, `compaction_update` handling, BB-aligned context meter, multi-profile handoff. | `thr_i8ygwj52va` (acp-grok) | `0df5842` (docs), `701096d` + `183b27c` + `63d0378` (impl); merged `59966a3` | Shipped (Phases 0–3) |
| `context-limit-and-estimate-blueprint.md` | Context donut always shows window limit + usage + live %, honest `estimated` flags with `~` prefix. | blueprint: `thr_w35p9qe53b` (error) / `thr_nir9k6r8d8`; impl: `thr_rfd4yaswy9` (acp-opencode) | `73af323` (docs), `3863eba` (impl); merged `7ef7a57` | Shipped |

## Icons & logos

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `provider-icons-blueprint.md` | One shared `<ProviderIcon>` with distinctive `currentColor` marks for pi/antigravity/opencode/mock + safe fallback. | `thr_wzhx5kgz8i` (pi) | `35791a4` (docs), `35c9d5f` (impl); merged `1c568d1` | Shipped |
| `provider-real-logos-blueprint.md` | Use actual official downloaded SVG logos stored locally in `apps/console/src/assets/logos/` (zero runtime fetches, no hand-drawn approximations). | `thr_jtgnrdjcgv` (pi, docs) + `thr_35fh4md6ii` (acp-opencode, impl) | `7d66fd0`, `71a90a0` (docs/spec), `ffbf6bb` (impl, merged `2779ed0`), `f47d12a` (official SVGs) | Shipped |

## Rendering, streaming & activity

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `smooth-letter-streaming-blueprint.md` | RAF-paced adaptive letter-by-letter reveal replacing 250ms chunk pops; instant history replay; `prefers-reduced-motion`. | `thr_hsysg2gvua` (pi) | `d44e410` (docs), `c407fed` (impl); merged `bc55553` | Shipped |
| `enhanced-response-rendering-plan.md` | Rich markdown renderers, CopyButton, TTS speaker, chat fork, per-loop analysis; lazy-loaded heavy renderers; prerequisite: streaming merge first. | `thr_2kuyqj687g` (acp-opencode) | `5286a46` + `d6f8d2c` (docs), `b0380c0` (impl, merged `b8721ec`), `36aadb3` (wiring + polish) | Shipped (5 polish commits verified identical in `main`) |
| `copy-button-and-user-action-blueprint.md` | HTTP LAN clipboard fallback (`execCommand` fallback) and user message Copy button placed below bubble. | — (orchestrator) | `51a8273` | Shipped |
| `tts-floating-player-blueprint.md` | Classic + Compact floating TTS player, chunked playback with ±15s seek, shared `TtsSettingsSection`. | `thr_hd4bpe29qd` (acp-opencode) | `304e5bc` (docs), `2522f76` (impl); merged `63ce1ca` | Shipped |
| `activity-rail-and-modules-plan.md` | Mini activity rail + customizable modules, 3-pane shell, strict zinc alignment. | `thr_t7mfx6mxku` (acp-opencode) | `0c85bea` (docs), `ed91a3e` (impl); merged `f7af49a` | Shipped |

## Workspace surfaces

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `workspace-topbar-and-right-panel-blueprint.md` | Minimal workspace top bar (thread title + existing `ThreadMenu` reuse) and docked right panel reusing shared components. | blueprint: `thr_3kr82p5psn` (acp-grok, stopped); retries `thr_8gmgyj4xry` (stopped), `thr_3nvtzu3t9e` (error); impl: `thr_zqpuujjh28` (pi) | `0c17c24` (blueprint), `10cd2bc` + `a001fb8` (impl); merged `ea6d009` | Shipped |
| `settings-page-blueprint.md` | Cleaner 2-pane settings page (`w-[260px]` sidebar, 6 sections) wrapping `ProvidersView`. | `thr_z2pqar2g53` (pi) | `1a0818f` (blueprint), `eddeb3e` (impl); merged `ee2fdfe` | Shipped |

## Browser Agent & Unified Web Search (2026-12-22 → 12-23)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `noodlecup-browser-agent-blueprint.md` | 5-phase Sitegeist-style browser agent + unified web search across Pi/OpenCode/Antigravity through one shared MCP server; clean-room (zero Sitegeist AGPL code); Phases 1–4 need no extension. | Phases 1–2: `thr_tvaemfxu2q` (acp-opencode); Phase 3: `thr_et8szcn96t` (pi) | `c705c97` (blueprint), `19a668c` (Phases 1–2, merged `e735816`), `21eda76` (Phase 3, merged `a6c0691`) | Shipped (Phases 1–3; Phases 4–5 split into follow-up blueprints below) |
| `browser-extension-bridge-blueprint.md` | Optional, strictly opt-in Chrome/Edge Manifest V3 extension bridge controlling the user's already-open, logged-in tabs via the same `BrowserDriver` interface. | `thr_8w3q3w2qig` (acp-opencode) | `3e676bf` (blueprint), `907aefe` (impl); merged `dc6a0e2`; `/ws/browser-bridge` mount landed in `95b0206` | Shipped |
| `browser-phase-4-and-integration-blueprint.md` | Phase 4 extraction UI (`RichTable`/`ChartBlock`/CSV/JSON/TSV/XLSX-safe exports, `ScreenshotLightbox`, per-project `browser_recipes`, usage tracking) + `clickAt` coordinate clicks on screencast frames + `/ws/browser-bridge` mount with pairing token + live rail-prefs sync + 3 bug fixes. | `thr_jc8x85dczv` (acp-opencode, error — 429 free limit, resumed); `thr_m6pnsquc6b` (pi, resumed on same branch/env) | `d4db71f` (blueprint), `95b0206` (impl); merged `ca5b29c` | Shipped |

## Terminal, fonts & console primitives (2026-12-22 → 12-23)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `full-pty-terminal-blueprint.md` | Replace the piped `<pre>` terminal runner with a real interactive PTY: xterm.js frontend + true POSIX PTY server-side (ANSI/truecolor, resize, signals, TUI support). | `thr_q7h4tvw5bg` (acp-grok, stopped — double-fork loop; 1 untracked draft `apps/server/src/runtime/pty-bridge.py`); impl: `thr_fwfxmhuzdc` (acp-opencode) | `75f8ae3` (blueprint), `ee1c339` (impl); merged `3a42fec` | Shipped |
| `font-management-blueprint.md` | Settings → General font management split into App vs Workbench scopes: independent family/size/color per scope, live apply, zinc defaults preserved. | `thr_imuthe3es6` (acp-opencode) | `4c35069` (blueprint), `3cecd1e` (impl); merged `057e44e` | Shipped |
| `shadcn-select-blueprint.md` | Replace native OS `<select>` dropdowns with a theme-inheriting shadcn-style `Select` built on the installed `@base-ui/react/select` primitive. | `thr_ir396xxq79` (acp-grok) | `2193871` (blueprint), `9a74a2b` (impl); merged `fb3cc32` | Shipped |

## Desktop shell (2026-12-23)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `electron-desktop-and-webview-blueprint.md` | Thin Electron desktop shell (`apps/desktop/`) with one Chromium engine via native `WebContentsView` (zero-latency browsing, no duplicate Playwright Chromium), Mobile/Desktop/Fullscreen viewport switcher, CDP bridge, Sitegeist+ inspection + Playwright MCP tools, electron-builder packaging. | `thr_6ancgcie9w` (acp-opencode, error — 429 free limit); `thr_hg3rjk74jj` (acp-opencode, attempt 2) | `fb05d30` + `a41fbcd` (blueprint), `34ff264` (D1), `2c51c16` (D2), `9faaadf` (D3), `6bdbad4` (D4-lite); merged `af384c5` | Shipped (D1–D4-lite) |

## 4-Column Shell, Notes & Vault (2026-12-23)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `four-column-shell-ui-guide-notes-vault-blueprint.md` | Permanent 4-column shell architecture + shared terminology; remove the native Electron menu bar; fold Settings into the shell (never a separate page); 3 first-class modules: UI Guide, Notes (Google-Keep-simple), Vault (Obsidian-style markdown tree + preview + archive/delete). | `thr_w53b66fvr3` (acp-opencode/muse) | blueprint `1a0c084` (predates the 2026-12-23 archive snapshot but was never indexed until now); impl `6f63013`, `8d61a01`, `d76cfb8`, `9240d32`, `84f1af3`, `016ddac`, `094b9e7`; merged `9024426` | Shipped |

## Global frameless UI, landing page & Notes UX (2026-12-23)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `global-ui-landing-and-notes-ux-blueprint.md` | Keyboard-first frameless shell for tiling WMs (Arch/Omarchy), universal 4-column uniformity, self-hosted + Vercel-ready `apps/web/` landing, frictionless Notes UX; locked-in decisions + zero-overlap Dispatch A/B split. | orchestrator (blueprint `ba3c99b`); Dispatch A: `thr_ffeinjigvf` (acp-opencode/muse); Dispatch B: `thr_uxkmkkxjba` (pi) | `95c4036` + `2dd9b00` + `0820005` (A, merged `32c168b`); `de04176` (B, merged `df64b82`) | Shipped |

## M0 Orchestration & Chat Backend — parallel master blueprints (2026-12-23 → 12-24)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `m0-and-chat-backend-master-blueprint.md` | Track A master blueprint: M0 orchestration core (switch/handover/diff-guard/lease/checkpoint/conflict-radar + §10 T3 primitives) and chat P0–P2 backend; strict backend/domain/db/bridges/server scope, zero overlap with Track B. | `thr_axqmvzupcx` (acp-opencode/deepseek, **error** — 3× HTTP 429 after ~95% written); finisher `thr_df2mvn22vi` (pi, stopped cleanly, no edits); parent finished tests & merged | `14b5148` (blueprint), `f0e5b8e` (impl, 41 files +7615/−52); merged `01ea8a6` | Shipped |
| `chat-ui-upgrades-master-blueprint.md` | Track B master blueprint: power-user chat workbench, `apps/console/**` only — drafts, steer-while-streaming queue, composer palette, thread search/filter, timeline search, retry/export, GitDiffTab, command palette; zero overlap with Track A. | `thr_w9pm4wbuwx` (acp-grok, stopped cleanly after `api.ts` + `draftStore` + `messageQueue`); finisher `thr_5ds9jvhsaw` (pi) completed & committed | `14b5148` (blueprint), `459aac7` (impl, 34 files +3682/−160); merged `dc239a8` | Shipped |

## Landing page, pitches & M0 §10 addendum (2026-12-24, orchestrator `b8e3395`)

All rows below landed in the single orchestrator commit `b8e3395` (12 files, +1209/−130) — no dedicated worker thread.

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `landing-page-copy-and-concept-blueprint.md` | Minimal ARPG pitch landing for `apps/web/` + waitlist email input with a one-function swap-ready DB seam (`submitWaitlistEmail()`); blueprint **and** its execution shipped in the same commit. | orchestrator | `b8e3395` (blueprint + `apps/web` trim + seam) | Shipped |
| `landing-page-marketing.md` | Founder-voice ARPG/Freeloader marketing copy ("ARPG — WORKSPACE. Not an action game. It's agentic."). | orchestrator | `b8e3395` | Living (reference copy) |
| `project-overview.md` | Project overview: local-first agentic orchestration console, pnpm monorepo (9 workspaces), v1 console shipped / M0–M1 next, domain `noodlecup.app`. | orchestrator | `b8e3395` | Living |
| `what-is-it.md` | Plain-language explainer: "command center for AI agents", not an IDE; verified code reaches main only after verification. | orchestrator | `b8e3395` | Living |
| `README.md` (repo root) | Repo front page: one-liner ("Orchestrate coding agents. Never break main."), what's in the repo, workspace map, quick start. | orchestrator | `b8e3395` | Living |
| `pitch/01-arpg-freeloader-pitch.md` | ARPG/Freeloader/MMORPG pitch — one-liner + pitch points; primary voice source for the landing page (cross-reference). | orchestrator | `b8e3395` | Reference |
| `pitch/02-full-product-pitch.md` | Full product pitch, concept & architecture edition — local-first anchor; cross-references `docs/agent-history/handover-and-architecture.md` and `docs/global-ui-landing-and-notes-ux-blueprint.md`. | orchestrator | `b8e3395` | Reference |
| `research/t3code-orchestration.md` | Research comparison of `pingdotgg/t3code` multi-agent orchestration (delegate_task, orchestrator V2, checkpoints, conflict radar) vs Noodlecup's shipped codebase; source of the `m0-blueprint.md` §10 addendum (cross-reference). | orchestrator | `b8e3395` | Reference |

## T3 Code era — blueprints added in `b8e3395..2bd8622` (2026-12-24 → 12-29)

All rows below verified against `git log`/`git show` and the live files on `HEAD` (`2bd8622`). `—` = worker thread ID not recorded in git (T3-era); branch names come from blueprint headers where they survive.

### Docs, shell & Phase T1–T3 (2026-12-24 → 12-25)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `shell-layout-and-landing-fixes-blueprint.md` *(now `docs/archive/`)* | Shell layout: About workspace, seamless bars, shared widths with locks. | `—` | `9108541` (blueprint), impl `099d13a` (merged `b13a66a`); archived `7c64c6b` | Shipped (archived) |
| `shell-settings-and-module-width-lock-blueprint.md` | ActivityRail Settings/Customize pinned at bottom + per-module width locks (console-only). | `—` | `48f78c2` (blueprint + impl) | Shipped |
| `phase-t1-mcp-gateway-blueprint.md` *(now `docs/archive/`)* | Unified MCP Gateway, Pi `mcpConfigPath` & built-in skills (header: unlocked 30 MCP tools across browser + orchestration after Phase T2). | `—` | `84bbe1f` (blueprint), impl `dedb115`; archived `e1eca67` | Shipped (archived) |
| `phase-t2-ui-and-review-loop-blueprint.md` *(now `docs/archive/`)* | Frontend UI feedback loop & code review (`browser_preview_verify`, `browser_a11y_audit`, Element Picker, inline Diff Annotator, Multi-Model Review Gate). | `—` | `84bbe1f`, impl `dedb115`; archived `e1eca67` | Shipped (archived) |
| `phase-t3-backend-deploy-and-cli-blueprint.md` *(now `docs/archive/`)* | Backend, deploy, memory & 3-primitive CLI (`noodlecup-devtools` MCP, `MIGRATION_007_SQL` `project_memories` + Settings → Memory, `apps/cli`). | `—` | `84bbe1f`, impl `dedb115`; archived `e1eca67` | Shipped (archived) |

### Phase T4–T9 & roadmap (2026-12-26)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `phase-t4-t7-backend-tools-and-connections-blueprint.md` | Track A backend: tools, connections, secrets, DB, services, schedules, terminals (`MIGRATION_008_SQL`). | `—` (header targets `opencode/deepseek-v4.1-flash-free`) | `0194d7a` (blueprint), impl `c64b348` (merged `50452e8`) | Shipped |
| `phase-t4-t7-settings-ui-blueprint.md` | Track B frontend: Settings UI for connections, services, automations, secrets & MCP gateway. | `—` (header targets `pi/nvidia/qwen/qwen4-35b-a3b`) | `0194d7a` (blueprint), impl `0bd6a43` (merged `ec30484`) | Shipped |
| `phase-t8-backend-security-and-database-blueprint.md` | Security hardening, DB completeness, audit log, waitlist, MCP OAuth PKCE (`MIGRATION_009_SQL`). | `—` | `6235fb2` (blueprint), impl `1a9de95` (merged `fd370c4`) | Shipped |
| `roadmap.md` | Canonical `0.1 → 0.2 → 0.3` product pipeline; status rule: `Done` only when merged on `main` and verified. | `—` | `5a71eab` | Living |
| `phase-t9-backend-full-plan.md` | T9.1–T9.5 + D1–D8 backend: artifacts, mesh/Headscale + OAuth `/mcp`, PR watches, plugins, overrides, API collections, test runs, process monitor (`MIGRATION_010_SQL`). Header still says "Draft for user review"; implementation merged. | `—` | `5a71eab` (plan), impl `1f0c613` (merged `4dd5987`) | Shipped (header stale) |
| `phase-t9-frontend-ui-full-plan.md` | T9 frontend: artifacts, mesh, PR watch, plugins, overrides, IDE/Dev tabs & Process Monitor. Header stale; implementation merged. | `—` | `5a71eab` (plan), impl `01ecd55` (merged `c8f23b1`) | Shipped (header stale) |

Note: `docs/roadmap.md` linked `phase-t9-visuals-mesh-pr-watch-plugins-blueprint.md`, which does not exist on `main` — a broken cross-link that was **fixed in `03e56d4`** (roadmap refresh). The shipped plans are the two files above.

### Bug-bash & console fixes (2026-12-26 → 12-28)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `fix-8-bugs-blueprint.md` | 8 reported UI/markdown/file-manager/handoff/unread bugs. | `—` | `5d5ca2b` (blueprint + impl); merged `b8024c4` | Shipped |
| `fix-thread-navigation-and-read-state-blueprint.md` | Thread nav hopping, read/unread state & notification regressions (`updatedAt` preservation). | `—` | `f4e3637` (blueprint + impl); merged `227ba9d` | Shipped |
| `fix-15-ui-and-bugs-blueprint.md` | 15 reported UI/stream/OpenCode-model/syntax-highlight/updater issues. | `—` | `07e2833` (blueprint + impl); merged `779e98c`; follow-up `c847cc6` | Shipped |
| `fix-provider-discovery-and-desktop-path-blueprint.md` | GUI PATH augmentation for CLI discovery, discover-error surfacing, stale-cache shadowing. Header says "Executing"; all commits on `main`. | `—` | `c983e26` (blueprint + impl) | Shipped |
| `inline-tool-screenshots-blueprint.md` | Inline tool screenshot previews in the chat timeline. Header says "Executing"; on `main`. | `—` | `c16d6a7` (blueprint + impl) | Shipped |
| `fix-right-panel-files-and-tab-isolation-blueprint.md` | Right Panel Files tab normalization, native panel-tab isolation, inactive-browser hiding. Header says "Executing"; on `main`. | `—` | `8519bd7` (blueprint + impl) | Shipped |
| `browser-tab-cleanup-blueprint.md` | Remove redundant "Simple Preview" mode from BrowserTab. | `—` | `1e15c22` (blueprint + impl) | Shipped |
| `in-app-browser-links-blueprint.md` | Open `http(s)://` links from Timeline/ParallelChat/Subagents in the Right Panel Browser tab. | `—` | `bc0011b` (blueprint + impl) | Shipped |
| `mermaid-rerender-fix-blueprint.md` | Stop the Mermaid remount loop (`mermaidCache.ts`, component-map identity churn). | `—` | `bc0011b` (blueprint + impl) | Shipped |

### Modules: Notes, Usage, Threads, importers (2026-12-27)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `session-import-blueprint.md` | Old Session Importer — scan/preview/import Pi, OpenCode & Antigravity sessions. | `—` | `dac55a6` (blueprint + impl); merged `db906c8` | Shipped |
| `notes-google-keep-ui-blueprint.md` | Google Keep-style Notes module rebuild. Header says "active"; merged. | `—` (header branch `t3/rebuild-notes-module-ui-google-keep`) | `93f4e8a` (blueprint + impl); merged `f0ca6ae`; autosave follow-up `1ac9f6e` | Shipped |
| `usage-module-t3-popup-blueprint.md` | T3 Code-style Usage module (Tokens/Cost/Limits, timelines, Recharts trends, heatmaps, SQLite aggregation). Superseded by the wireframe layout below. | `—` | `77f56cc` (blueprint + impl); merged `9f65250` | Shipped (superseded) |
| `fix-usage-data-visibility-blueprint.md` | Usage data visibility: sparse bars, heatmap padding, local harness scan, honest zero baseline. | `—` | `51e7903` + `8a7f350`; merged `27ef247` | Shipped |
| `usage-module-wireframe-layout-blueprint.md` | Exact wireframe layout + real Thinking/Cache-read breakdown. | `—` (header branch `t3/rebuild-usage-module-to-exact-wireframe`) | `f1ae815` (blueprint + impl); merged `cab22b9` | Shipped |
| `unified-updates-and-limits-ui-blueprint.md` | Unified overall updater + accumulated Limits tab with privacy toggle; accurate weekly/5h limits + 3-tier thresholds. Header says "In progress"; all commits merged. | `—` | `a93e26d`, `adaeb75`, `07cefb0` | Shipped (header stale) |
| `threads-settings-and-import-redesign-blueprint.md` | Settings → Threads complete server-backed runtime (`MIGRATION_011_SQL`) + session importer redesign. | `—` | `03c90c3` (blueprint), impl `fd15337` | Shipped |
| `bb-and-t3-fork-import-blueprint.md` | BB & T3 Code thread-tree fork importer: lossless import, batched transactions, atomic re-sync repair, subagent backfill, Subagents UI. | `—` (header branch `t3/implement-bb-t3-code-thread-tree-fork`; repair branch `t3/fix-lossless-thread-import-bb-t3-code`) | `1d2c913` (blueprint); impl `2008b7e`, `07a6563`, `0d7ebc7`, `896ea1a`, `6ae1a1c`, `efd0c3e` (merged `97b08e6`), `36b8320` | Shipped |

### Theme, Git, icons, calendar, vault (2026-12-28)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `settings-revamp-and-mono-theme-blueprint.md` | Monochromatic theme (`mono-dark`/`mono-light`) + complete Settings UI revamp; addendum: high-contrast switch tokens + theme-isolated `--chart-*` palette. | `—` (header branch `t3/complete-settings-ui-revamp`) | `f88a3dc` (blueprint + impl); merged `a6f4534`; addendum `f8892e4` | Shipped |
| `file-links-and-icons-end-to-end-blueprint.md` | End-to-end file links, file-type icons & click-to-open across LLM responses. Header says "Executing"; all commits on `main`. | `—` | `c5b3c7b`, `728c307` | Shipped |
| `verified-file-links-blueprint.md` | Filesystem-verified file links (exist-on-disk check before clickable pills). | `—` | `4dbcad6` (blueprint + impl) | Shipped |
| `vscode-file-icon-themes-blueprint.md` | VS Code-style file & folder icon themes, extensible registry + plugin-SDK contract; `LanguagesToIcon` tier fix + variant-aware icons. | `—` (header branch `t3/add-vs-code-style-extensible-file-folder`) | `af0e331` (blueprint + impl); merged `c316c37`; fixes `0b1c735` (merged `eb28892`), `2a25463` | Shipped |
| `git-module-rebuild-blueprint.md` | Git module rebuild: 4-column workspace, git-only nav, graph/branches/worktrees. Header says "in progress"; merged. | `—` (header worktree `t3/rebuild-git-module-git-only-nav-graph`) | `b00b6a7` (blueprint + impl); merged `3995724`; Graph+ chain `f809ada`→`6539b83` (merges `7473234`, `dfa5a0e`, `bdc5706`, `531dbe9`, `7da0813`) | Shipped |
| `time-date-calendar-blueprint.md` | Time, Date & Calendar module with agent awareness (`MIGRATION_014_SQL`). | `—` | `c7d40c9` (blueprint), impl `4b2441b`; merged `f9d3424` | Shipped |
| `graph-rag-and-vault-graph-research.md` | Graph RAG & graph-datasets research grounding the Vault Cluster Map (research phase doc). | `—` | `65391f1` | Living (research) |
| `vault-cluster-map-blueprint.md` | Obsidian-style Vault Cluster Map (Graph RAG Phase 1/2 contract). | `—` | `65391f1` (blueprint + impl); merged `030a764` | Shipped |
| `vault-graphrag-and-menu-cleanup-blueprint.md` | ThreadMenu trim, vault gitignore/venv ignores, circular clusters & GraphRAG MCP tools (`graph_overview`, `graph_context`). | `—` | `cd3efa1` (blueprint + impl) | Shipped |
| `timeline-raw-inspector-blueprint.md` | Raw/Processed thread UI processing toggle + clean transcript view + scroll-driven auto-loading. | `—` | `27a4aed` (blueprint); impl `543b444`, `662a530`, `12f34e6` | Shipped |

### Runtime, MCP, fonts & Focus Mode (2026-12-28 → 12-29)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `resume-where-left-off-blueprint.md` | Restore last active thread/module, auto-resume running threads/subagents, running-status preservation across shutdown, cold-start `SecretStore` await. | `—` | `71ec651` (blueprint + impl), `074ab0a`, `98f08a6` | Shipped |
| `app-font-size-fix-blueprint.md` | Scale Tailwind text tokens + chrome px utilities with the App Components font knob; slider 8px–20px. | `—` | `e12550a` (blueprint + impl), `6adf301` | Shipped |
| `workbench-font-size-blueprint.md` | Scale workbench timeline text utilities with the font knob. Header says "uncommitted"; committed. | `—` | `6819ea0` (blueprint + impl) | Shipped |
| `agent-product-awareness-and-mcp-bundle-blueprint.md` | Bundle/unpack built-in MCP servers in the desktop app + data-driven product-awareness preamble. | `—` | `7242510` (blueprint + impl) | Shipped |
| `mcp-bridge-and-thread-subagents-blueprint.md` | Loopback internal MCP bridge (`POST /internal/mcp/:server`, ephemeral 256-bit in-memory token) + fork-safe thread-native subagents (`MIGRATION_015_SQL`); addendum §5: desktop `playwright-core` ESM fix. | `—` (header branch `t3/implement-loopback-mcp-bridge-fork-safe-1`) | `79a65a9` (blueprint + impl), `cc718c4` (addendum) | Shipped |
| `steer-while-streaming-fix-blueprint.md` | Steer mid-turn input instead of erroring + queue-flush dedupe. Header says "active"; merged. | `—` | `44cc2d3` (blueprint + impl) | Shipped |
| `app-connect-mcp-blueprint.md` | App Connect MCP: OAuth auto-discovery (RFC 9728/8414), DCR, PKCE `S256`, RFC 7009 revoke; **29 verified presets** (excluding `n8n`); Settings → Integrations; `MIGRATION_016_SQL`; tokens strictly in `SecretStore`. | `—` | `cbc8a34` (blueprint + impl), `3cbdb4e` (29 bundled official SVG logos) | Shipped |
| `focus-mode-blueprint.md` | Focus Mode UI in Settings → Appearance with live mini-shell preview; `Ctrl+Shift+Z` toggle; non-destructive prefs. | `—` | `2bd8622` (blueprint + impl) | Shipped |

### Living docs touched in the window

| File | Notes | Commits |
|---|---|---|
| `AGENTS.md` (repo root) | Router table + mandatory rules; Rule 8 (data-driven, zero hardcoding) added. | `9f236af`, `c64ad5a`, `b471a0d` |
| `m0-blueprint.md` | Unchanged scope (§1–§9 still Plan); §10 primitives shipped earlier via Track A. | touched by `9f236af` (docs hygiene only) |
| `architecture-decisions.md`, `project-overview.md`, `what-is-it.md` | Living; no content changes in `b8e3395..2bd8622`. | — |

## T3 Code era — blueprints added in `2bd8622..ce17dae` (2026-12-29 → 12-30)

All rows below verified against `git log`/`git show` and the live files on `HEAD` (`ce17dae`). `—` = worker thread ID not recorded in git (T3-era); branch names come from `git worktree list` and blueprint headers.

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `ui-guide-harness-environment-blueprint.md` | UI Guide **Harness Environment** group: 4 live sections (Harnesses & Runtime, Tools & MCP Catalog, Agent Access & How-To, Live Environment) built from real API data; pure `lib/uiGuideHarness.ts` catalogs (browser 27 / devtools 42 / orchestration 10) + colocated tests. Header cites pre-merge worktree commit `61995f4` (not in `main` history — the merged commit is `20a2a04`). | `—` (worktree `t3/update-ui-guide-module-with-harness`) | `20a2a04` (merged `e5d773d`); catalog parity fix `b2f9370` (`browser_a11y_audit`); catalog sync `ce17dae` (devtools 38→42) | Shipped |
| `priority-dev-tools-blueprint.md` | Priority dev tools batch: live `pg@^8`/`mysql2@^3` drivers (honest outcomes), `perf_smoke` + `bundle_size_check`, uptime health monitors (`MIGRATION_017_SQL` `health_monitors`, loopback-only by default), `HealthMonitorsCard`, honest server-backed waitlist. | `—` (worktree `t3/build-priority-dev-tools-pg-mysql2`, base `2bd8622`) | `331d6df`; merged `72442d1` | Shipped |
| `editor-and-coding-themes-blueprint.md` | 22-theme registry (`lib/themeRegistry.ts`): original 4 preserved + 18 pure-OKLCH blocks (VS Code, Cursor, Codex, Claude Code, Dracula, Nord, Tokyo Night, Catppuccin, Gruvbox, One Dark, Solarized); contrast + orphan-var test audit; data-driven Settings → Appearance catalog (Core / IDE & AI Styles / Coding Themes). | `—` (worktree `t3/extend-console-themes-vs-code-cursor`) | `2b1805a`; merged `4017fda` | Shipped |
| `observability-and-deploy-tools-blueprint.md` | **Plan A:** honest Sentry issue fetch + OTel/Jaeger/Tempo span summaries, data-driven Vercel/Cloudflare/Fly/Railway deploy connectors (API + CLI fallback), browser-backed `deploy_smoke` seam, 5 `OPS_MCP_TOOLS` + `ops-routes` (`/api/ops/*`). Blueprint §7 documents the **deferred integration wiring** (`app.ts` / `devtools-mcp-server.ts` / `internal-mcp-bridge.ts` untouched). | `—` (worktree `t3/plan-a-observability-deploy-connectors`) | `03e56d4`; merged `c1b40be` | Shipped (modules; **integration wiring pending**) |
| `webhooks-tool-profiles-and-ui-debug-blueprint.md` | **Plan B:** generic/github/sentry HMAC webhooks (timingSafeEqual, replay window, rate limit, 256 KB cap), atomic `0600` JSON source store (secretRef-only), MCP tool context-budget profiles (`minimal`/`frontend`/`backend_infra`/`full`), console debug polish (`reactSourceGrab`, `previewAnnotations` + overlay, `ToolProfilesAndWebhooksCard`). §Integration Wiring documents the **deferred wiring** — none of it is registered on `main` yet. | `—` (worktree `t3/plan-b-hmac-webhooks-tool-budget`) | `42e0fe9`; merged `d2a55b8` | Shipped (modules; **integration wiring pending**) |
| `multi-node-fleet-blueprint.md` | **Deferred `0.2` blueprint:** independent multi-node fleet (MacBook Pro, Mac Studio ×2, 4× DGX Spark, 512 GB VPS, iPhone/Android) — no mandatory hub, brokered introduction + direct runtime, separate `control` vs `service` scopes, loopback-by-default, re-sync resume. Grounded in `notes/research/multi-device-networking-and-fleet-research.md`. | `—` (docs-only commit on `main`) | `ad6dd12` | **Plan — Draft, Deferred (DO NOT implement yet)** |
| `brainstorm-quota-benchmark-blueprint.md` | **Deferred `0.2.5` blueprint:** Brainstorm Canvas (MIT Excalidraw or custom SVG — never AGPL) → task splitter with calibrated `~` P50–P90 token ranges → weekly quota-reset Calendar packer → 24h TTFT / tokens-per-sec / 429 heatmap. | `—` (docs-only commit on `main`) | `ad6dd12` | **Partially shipped** — canvas/task-splitter scope superseded & shipped by `brainstorm-dual-surface-blueprint.md` (`971e18d` + `7f1c4b5`); weekly quota bin-packer, 24h passive micro-probes & `~/.cursor`/`~/.claude` schema checks remain **Deferred `0.2.5` follow-ups** |
| `notes/research/multi-device-networking-and-fleet-research.md` | Research archive accompanying the fleet blueprint: SSH bottleneck analysis, low-bandwidth streaming, wireless WebSocket/casting, failure-probability & fleet-topology research; estimates explicitly marked `~`. | `—` | `ad6dd12` | Living (research) |
| `roadmap.md` (updates) | `03e56d4`: roadmap refresh to `b2f9370` state (75 built-in MCP tools, App Connect 29 presets, UI Guide Harness, Focus Mode) + **fixed the broken T9 blueprint link**. `ad6dd12`: added the `0.2.5` slot (after `0.2`, before `0.3`). | `—` | `03e56d4`, `ad6dd12` | Living |

## T3 Code era — blueprints added in `ce17dae..820ddd0` (2026-12-30, Mobile Connect v2)

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `mobile-connect-blueprint.md` | **Mobile Connect v2** (reconciled on `main`): dark-first PWA (`manifest.webmanifest` + `sw.js`), QR `#code=` + 6-digit PIN pairing (single-use hashed, `#code=` scrubbing), revocable device tokens, Web Push/VAPID (keys strictly in `SecretStore`; no silent APNs dismiss pushes; user-gesture permission), `network-info` Tailscale/Headscale guidance, proxy-header anti-spoofing, WS `Origin` CSWSH guard, scoped CORS (`NOODLECUP_ALLOWED_ORIGINS`), unified responsive `FourColumnShell` (< 768px), `MIGRATION_018_SQL` (`paired_devices`, `pairing_tokens`, `push_subscriptions`, `notification_settings`), Settings → Mobile Connect (18th section), Capacitor 6.2.4 Android shell `apps/mobile` (`app.noodlecup.mobile`). | `—` (worktree `noodlecup-mobile-v2`, branch `mobile-connect-v2`) | `0d65baf` (WIP snapshot), `d288499` (reconcile merge), `fc026a8` (merge into `main`); backup `backup/mobile-connect-v2-pre-merge` (`0d65baf`) | **Shipped** (merged `fc026a8`; next unused migration at the time was `MIGRATION_019_SQL`, since taken — `main` now ends at `MIGRATION_020_SQL`) |

## T3 Code era — blueprints added in `820ddd0..7f1c4b5` (2026-12-30 → 12-31)

All rows below verified against `git log`/`git show` and the live files on `HEAD` (`7f1c4b5`). `—` = worker thread ID not recorded in git (T3-era); branch names come from `git worktree list`. Several blueprint headers still say "ready for execution" (written before implementation); the merge commits below are the source of truth.

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `token-and-context-accounting-blueprint.md` | Unified Token & Context Accounting: `packages/domain/src/usage.ts` single source of truth (`normalizeUsagePayload`/`computeUsageTotals`/`estimateTokens`), disjoint Anthropic/Pi vs OpenAI/Codex `cached_input_tokens` subsets, `reasoningTokens` ⊆ `outputTokens` never added to totals, zero fabricated fields; zero DB migrations. | `—` | `3ccc0a1` (blueprint), `6a4e624` (impl), `d39a206` (code-index reuses `estimateTokens`) | **Shipped** (header stale — "ready for execution") |
| `calendar-provider-quota-limits-blueprint.md` | Calendar weekly provider quota ranges, limits strip & fully data-driven filters (`lib/calendarQuota.ts` + `CalendarProviderLimitsStrip.tsx` + month/agenda markers); derived 7d ranges labeled honestly; zero server/DB changes, zero hardcoded providers. | `—` (worktree `t3/add-weekly-provider-quota-limits-filters`) | `6d259b0` (blueprint), `ba57251` (impl); merged `049778f` | **Shipped** (header stale) |
| `benchmark-module-blueprint.md` | Benchmarks module: OpenRouter public API (zero key) + Artificial Analysis API v2 (optional SecretStore key), honest Suggestions vs configured profiles, dual-mode Live tab (SAMEORIGIN handled honestly); deferred local telemetry passed to the blueprint below. | `—` (worktree `t3/build-benchmarks-module-public-apis`) | `0ed5523` (blueprint), `5b71a7a` (impl); merged `66ce05f` | **Shipped** (header stale) |
| `local-session-benchmark-blueprint.md` | Local Session Benchmarks & 24h Traffic Heatmap: 9 strictly `{ readOnly: true }` sources, zero prose retained, OpenCode `session_v2`/`session_message` `firstToken` TTFT, T3 `orchestration_v2_projection_provider_turns`, empty heatmap cells `—`; replaces the Benchmarks `Local Runs` placeholder. | `—` (worktree `t3/build-local-session-benchmarks-24h`) | `f8f7ca2` (blueprint), `2b71697` (impl); merged `b240fc4` | **Shipped** (header stale) |
| `code-symbol-index-mcp-blueprint.md` | Enterprise Code Symbol Index & Repo-Map MCP Phase 1: 5 devtools tools (`symbol_search`/`symbol_read`/`symbol_refs`/`repo_map`/`index_status`), `typescript` AST parsing (zero new deps), disposable per-project `<NOODLECUP_HOME>/indexes/<safeProjectId>.db` (WAL + FTS5/trigram). Addendum: desktop ESM `typescript` externalization fix (`3cda95f` — same CJS `__filename` root cause as `playwright-core`). | `—` (worktrees `t3/implement-code-symbol-index-mcp-phase-1` / `-1-1`) | `cf5f043` (blueprint), `29f01f3` (impl); merged `db94fec`; fix `3cda95f` | **Shipped** (Phase 1) |
| `thread-rating-feedback-loop-blueprint.md` | Thread task-completion ratings: `MIGRATION_019_SQL` `model_ratings`, `TaskRatingControl` (Timeline + ThreadMenu), server-derived `harnessId`/`model` anti-spoofing, feedback loop into Benchmarks Local Runs `User Rating`. | `—` (worktree `t3/add-thread-task-completion-rating`) | `ccfa44f` (blueprint), `60b7b38` (impl); merged `aac8c1b` | **Shipped** (header stale) |
| `0-1-integration-wiring-blueprint.md` | `0.1` integration wiring pass: Plan A (ops routes + 5 `OPS_MCP_TOOLS` → devtools 52), Plan B (webhooks, `GET /api/mcp/tool-profiles`, `ToolProfilesAndWebhooksCard` in Settings → Tools, opt-in annotations + `reactSourceGrab` in BrowserTab), console `mcp_server_updated` listeners; zero migrations, zero new deps. Resolves the gotchas §29 pending-wiring inventory. | `—` (worktrees `t3/wire-0-1-integration-pass-plan-a-plan-b` / `-pi782` / `-opencode-glm`) | `846b4ab` (blueprint), `2f3c75f` (impl); merged `888d7e5` | **Shipped** (header: "Wired — gate green", 2,232/2,232) |
| `brainstorm-dual-surface-blueprint.md` | Dual-Surface Brainstorm: Wave 1 backend (`MIGRATION_020_SQL` `brainstorm_boards`/`brainstorm_decisions`/`brainstorm_tasks`, deterministic compiler — raw canvas JSON never sent to LLMs, routes + WS `brainstorm_updated`, 4 MCP tools → 93 total) + Wave 2 frontend (lazy MIT `@excalidraw/excalidraw@0.18.1` incl. dynamic `serializeAsJSON`, shared `<BrainstormSurface />`, module + Right Panel `brainstorm` tab, optimistic `version` → 409 Reload). Supersedes the canvas scope of `brainstorm-quota-benchmark-blueprint.md`. | `—` (worktrees `t3/brainstorm-wave-1-backend-db-compiler-4`, `t3/brainstorm-wave-2-dual-surface-frontend`) | `f621756` (blueprint), `0cd0d89` (Wave 1); merged `971e18d`; `7d39aeb` (Wave 2); merged `7f1c4b5` | **Shipped** (header stale) |

## T3 Code era — blueprints added in `7f1c4b5..48bc9b4` (2026-12-31 → 2027-01-01)

All rows below verified against `git log`/`git show` and the live files on `HEAD` (`48bc9b4`). `—` = worker thread ID not recorded in git (T3-era); branch names come from `git worktree list`. The previous archive snapshot `026c0ab` also refreshed `docs/roadmap.md` and `docs/multi-node-fleet-blueprint.md` (no other doc edits outside `docs/agent-history/` and the blueprints below).

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `local-kokoro-tts-blueprint.md` | Local Kokoro TTS & Linux Speech-Dispatcher: loopback Kokoro-82M daemon proxy (`tts-service.ts` + `tts-routes.ts`; `GET /api/tts/status`, `POST /api/tts/synthesize|start|stop`; loopback-only unless `NOODLECUP_KOKORO_ALLOW_REMOTE=1`; 25 MB cap; never throws on boot), console dual-engine playback (`auto`/`kokoro`/`browser`), dynamic voice UI, Linux Electron `--enable-speech-dispatcher` fix. Zero DB migrations, zero new npm deps. | `—` (worktree `t3/implement-local-kokoro-tts-linux-speech`, tip `a7fb462`) | `c00559e` (blueprint), `48af45d` (impl, 14 files +1,873/−160); merged `31c34e7`; shipped-mark `c5606a6`; abort fix `a7fb462` (`reply.raw` vs `req.raw` close) merged `9b38ebd` | **Shipped** (header: "Shipped — merged via `48af45d`", gate recorded 215 files / 2,302 tests) |
| `kokoro-tts-prefetch-and-cache-blueprint.md` | Kokoro TTS lookahead prefetch (`KOKORO_PREFETCH_DEPTH = 1`), fast opening chunk (`KOKORO_FIRST_CHUNK_WORDS = 16`), bounded LRU `Blob` cache (`lib/ttsPrefetch.ts`; 12 chunks / 12 MB, rate-compatible reuse `[0.5, 2.0]`). **Addendum:** gapless Web Audio scheduler (`lib/ttsAudio.ts` trim/schedule helpers), progressive `KOKORO_CHUNK_RAMP = [16, 20, 30, 42]`, PCM silence trimming, `HTMLAudioElement` fallback — live RTF ≈ 0.43 benchmarked on `127.0.0.1:8756`. | `—` (worktree `t3/testing-session-10-fixes-brainstorm`, tip `805d2b8`) | `7d48625` (prefetch/cache, 6 files +884/−83), `805d2b8` (gapless addendum, 6 files +1,035/−74); both linear on `main` | **Shipped** (header: "Implemented") |
| `testing-session-10-fixes-blueprint.md` | 10 systematic fixes: Brainstorm tab inherits thread name/project; Playwright MCP ↔ side-panel loopback CDP + badge; response action sequence `Copy → Rating → Text-to-Speech → Fork → Loop Analyse` + portal `ui/tooltip.tsx`; inline archive icon removed from `Sidebar.tsx`; **ACP/McpGateway MCP registration root-cause fix** (`EnvVariable[]`, `type: "http"`, `HttpHeader[]`, memory-only `${VAR}` expansion, double `Bearer Bearer` fix, per-server header-collision disambiguation, honest `warnings[]` — verified empirically against live `opencode v2.6.7 acp`); `InlineNoteEditor.tsx`; `isNoteEmpty` guard; taller New Note input; copyable `threadId` chip; grouped searchable Right Panel `+` tab picker. Zero migrations. | `—` | `27bbee0` (27 files +1,662/−213); committed directly on `main` on top of `805d2b8` (no merge commit; branch not preserved) | **Shipped** (header: "Implemented"; gate recorded 217 files / 2,355 tests) |
| `mobile-qr-scanner-blueprint.md` | In-app pairing QR scanner: `lib/qrScanner.ts` (`resolveScannedPairingPayload`; lazy Apache-2.0 `jsqr`; native `BarcodeDetector` seam with permanent downgrade), `QrScannerDialog.tsx` (rear-camera viewfinder, honest alerts, photo/file fallback, guaranteed teardown), `PairScreen.tsx` Scan button, `AndroidManifest.xml` CAMERA permission. | `—` (feature branch name not preserved locally; merge commit is the record) | `686c298` (8 files +1,005); merged `708a2ea`; camera-startup mount-race fix `959f52a` (linear on `main`) | **Shipped** (header: "Implemented — CI verification complete"; 90/90 console files, 1,121/1,121 tests incl. 18 new scanner tests; physical-camera scan on OnePlus Nord N10 5G pending user APK install) |
| `in-app-mobile-connect-tailscale-blueprint.md` | In-app Mobile Connect: auto-allowlisted exact `NATIVE_MOBILE_ORIGINS` (`https://localhost`, `capacitor://localhost`) when `mobileAuth.enabled` (scheme-aware exact matching fixes Node's `capacitor://localhost` `URL.origin === "null"`; wildcards stay http(s)-only), optional `httpsPort` in `tailscale-service.ts` (scoped `--https=<port> off` preserves unrelated `:443` routes), 1-click `TailscaleHttpsCard.tsx` (default `8443`). | `—` (worktrees `t3/fix-7-mobile-responsive-ui-sizing{,-1}` sit at this tip with no unique commits) | `ef83946` (14 files +966/−83; linear on `main`) | **Shipped** (header: "Implemented"; gate recorded in-commit 218 files / 2,378 tests) |
| `noodlecup-mobile-v2-e2ee-blueprint.md` | **Draft:** permanent E2EE WebSocket relay for a dedicated companion app — `apps/noodlecup-mobile` (`@noodlecup/noodlecup-mobile`), `app.noodlecup.companion`, P-256 ECDH + HKDF-SHA256 + AES-256-GCM primary suite (suite id `p256-hkdf-sha256-aes256gcm`; X25519 `@noble/curves` fallback decided by a Phase 0 Android WebView device-matrix spike), ECDSA P-256 transcript signing, `MIGRATION_021_SQL` noted as next unused (re-verify before coding). | `—` (worktree `t3/design-noodlecup-mobile-v2-e2ee-relay`) | `d01c377` (docs-only, 1 file +368); merged `18c7c14` | **Draft — awaiting user review before implementation** (zero code shipped from it) |
| `mobile-responsive-ui-fixes-blueprint.md` | 7 mobile responsive UI sizing & visibility fixes for 360–412px: single-width nav drawer, viewport-clamped TTS bar, touch-visible action icons (`[@media(hover:none)]`), `ThreadNotificationSelect` removed from `WorkspaceTopBar` (component kept), Calendar month-grid clamp, Git header/toolbar wrap, Settings fixed-width fixes. | `—` (worktree `t3/fix-7-mobile-responsive-ui-sizing-2`; two superseded worktrees @ `ef83946` carry no unique commits) | `1aa4025` (15 files +278/−65); merged `48bc9b4` | **Shipped** (header: "Implemented"; gate recorded in-commit: console 90 files / 1,128 tests; full-suite gate re-verified at `48bc9b4`: 218/2,378) |

## T3 Code era — blueprints added in `32523d9..4a9cabe` (2027-01-01 → 01-02, Mobile v2 E2EE Relay)

All rows verified against `git log --diff-filter=A` (blueprint-add commit) and the live files on `HEAD` (`4a9cabe`). `—` = worker thread ID not recorded in git (T3-era). The draft `noodlecup-mobile-v2-e2ee-blueprint.md` (indexed in the `7f1c4b5..48bc9b4` section) is now **implemented** through Phases 0–4 plus hardening — status superseded from Draft to Shipped.

| File | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| `mobile-android-keystore-blueprint.md` | First-party `KeystoreStoragePlugin` Capacitor plugin — Android Keystore AES-GCM envelope for companion-app secrets; `minSdkVersion 23` (KeyGenParameterSpec requires API 23), `allowBackup="false"` on the companion manifest. | `—` | `b4ef4b2` | **Shipped** |
| `default-relay-url-blueprint.md` | Built-in `DEFAULT_RELAY_URL` (`wss://noodlecup-relay.noodlecup-relay.workers.dev/room` in `packages/relay-protocol/src/schemas.ts`) as the default relay with custom-override seam. | `—` | `b4ef4b2` | **Shipped** |
| `noodlecup-mobile-ui-rework-blueprint.md` | Companion-app UI rework shipped with the Keystore/default-relay/pairing batch. | `—` | `b4ef4b2` | **Shipped** |
| `relay-pairing-bugfix-blueprint.md` | Relay pairing/epoch fixes (single-use pairing codes, epoch mismatch → re-pair). | `—` | `b4ef4b2` | **Shipped** |
| `mcp-brainstorm-thread-bridge-blueprint.md` | Thread/Brainstorm MCP bridge: `wait_thread` + `read_thread` `compact`/`includeThinking` (HTTP `/mcp` 4→5), `brainstorm_list`/`brainstorm_create` (devtools 56→58), project sketches in the side panel, inline sketch thread. | `—` | `dd72a6e` | **Shipped** |
| `kokoro-default-autostart-blueprint.md` | Kokoro TTS daemon auto-starts on launch; manual Start/Stop controls removed. | `—` | `60aba63` | **Shipped** |
| `noodlecup-mobile-wireframe-v2-blueprint.md` | Wireframe v2 UI — 7 brainstorm decisions. | `—` | `1f87c78` | **Shipped** |
| `relay-keepalive-watchdog-blueprint.md` | 45s ping / 15s keepalive watchdog, Cloudflare `WebSocketRequestResponsePair` zero-wake auto-response, mobile wake reconnect. | `—` | `147d51b` | **Shipped** |
| `noodlecup-mobile-wireframe-v3-polish-blueprint.md` | Wireframe v3 polish — 9 UX changes. | `—` | `59ecdca` | **Shipped** |
| `noodlecup-mobile-wireframe-v4-fixes-blueprint.md` | Wireframe v4 fixes + serialized E2EE sends (stop disconnects). | `—` | `64f8dfa` | **Shipped** |
| `noodlecup-mobile-drawer-overflow-fix-blueprint.md` | Portal `BottomSheet`; nested overflow scrolling & notes grid fixes. | `—` | `69eaf68` | **Shipped** |
| `noodlecup-mobile-thread-parity-blueprint.md` | E2EE event-batch/RPC storm fix, Android back gesture, custom chatbar & thread UI parity. | `—` | `d03d05b` | **Shipped** |
| `noodlecup-mobile-sync-storm-and-lazy-paging-blueprint.md` | Sync replay-storm elimination (`MAX_SYNC_REPLAY_EVENTS = 100`, `MAX_SYNC_BATCH_BYTES = 64_000` → `resync-required` → `?lazy=1` tail paging), 413 frame guard (`MAX_RPC_RESPONSE_BYTES = 180_000`), desktop parity. | `—` | `0fa747a` | **Shipped** |
| `noodlecup-mobile-full-thread-module-blueprint.md` | Full Thread module parity: projects, model picker, compact/handoff, composer extras, right panel (Info / Subagents / Browser / Terminal / Files). | `—` | `4a9cabe` | **Shipped** |
| `mobile-v2-phase4-hardening-notes.md` | Phase 4 opt-in hardening notes (opus, wake-ping, multi-node; `78d4eab`). | `—` | `78d4eab` | **Shipped** |
| `notes/research/mobile-connect-relay-vs-tunnel-research.md` | Mobile Connect research: E2EE relay vs Cloudflare Tunnel vs Tailscale vs alternatives — verified CF Free limits (`256 KiB` frame / `30 msg/s` / `100k req/day` / `8` clients per room), Tailscale-blocks-personal-VPN constraint, 3-tier launch architecture; grounds the **Mobile Connect hold** at `4a9cabe`. | `—` | untracked at snapshot time (new, not yet committed) | Living (research) |

## Held (mobile branch only — not in `main`'s `docs/`)

| File (on `mobile`) | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| mobile-branch roadmap/blueprint docs (odd/even roadmap; v3 PWA + Tailscale + QR + VAPID + BB notification UX) | v3 Mobile Connect plan: pairing, device auth, Web Push/VAPID, PWA shell, network discovery. | `thr_gtm3474ty8` (acp-opencode) | `8d1e3bc`, `f49d654`, `8901495` (docs); impl `4f93881`…`e4d1c47` | **Held** — complete, unmerged on `mobile` (`c2cf985`) + worktree branch (`e4d1c47`); **superseded in full by Mobile Connect v2** (merged `fc026a8`, zero missing features); refs kept HELD per instruction |
