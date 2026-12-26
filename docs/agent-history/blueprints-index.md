# Noodlecup — Blueprints Index

> **Layout note (2026-12-24):** shipped/superseded blueprints listed below now live under **`docs/archive/`**, while active/living docs remain at **`docs/`**. Non-active reference folders moved to **`notes/{concepts,research,pitch}/`**. See root [`AGENTS.md`](../../AGENTS.md) for the routing table.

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
| `t3-provider-settings-ui-blueprint.md` | T3 Code-style Providers settings rebuild (P0+P1): harness-grouped sections, expandable detail inspector (status/credentials/defaults incl. `defaultEffort`/model catalog), resumable `SigninDialog` + shared `LoginFlowPanel`, 409-driven cascade `DeleteProfileDialog`, client-only model favorites; `apps/console/src/**` only, zero backend changes. | T3 thread `c10604dc` (delegated impl) | blueprint `ad9b647`; impl on `t3/b5560404` | In Progress |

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

## Held (mobile branch only — not in `main`'s `docs/`)

| File (on `mobile`) | Purpose | Thread(s) | Commits | Status |
|---|---|---|---|---|
| mobile-branch roadmap/blueprint docs (odd/even roadmap; v3 PWA + Tailscale + QR + VAPID + BB notification UX) | v3 Mobile Connect plan: pairing, device auth, Web Push/VAPID, PWA shell, network discovery. | `thr_gtm3474ty8` (acp-opencode) | `8d1e3bc`, `f49d654`, `8901495` (docs); impl `4f93881`…`e4d1c47` | **Held** — complete, unmerged on `mobile` + worktree branch |
