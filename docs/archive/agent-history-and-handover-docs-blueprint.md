# Agent History & Handover Documentation Blueprint

## Goal
Create a permanent, repo-local documentation archive in `docs/agent-history/` summarizing every BB agent thread, architectural plan, decision, gotcha, and handover instruction so any future developer or agent can understand Noodlecup instantly without digging through old BB transcripts.

## Strict Safety & Scope Rules
- **Docs only:** ONLY create/edit files inside `docs/agent-history/`. Do NOT touch any source code, tests, `package.json`, or existing `docs/*.md` blueprints (a parallel `acp-grok` agent owns the Top Bar & Right Panel implementation).
- **Zero secrets:** NEVER copy raw API keys, OAuth tokens, `.env` values, or `secrets.enc` contents into docs.
- **Honest facts only:** Derive every thread ID, commit SHA, branch name, status, and metric directly from `bb thread list/show/history`, `git log`, `git branch`, and existing `docs/*.md` files. Never fabricate durations, token counts, or statuses.

## Files to Create (`docs/agent-history/`)
1. **`docs/agent-history/README.md`** — Master index of every BB thread in project `proj_3u84kkfke6` (`bb thread list --project proj_3u84kkfke6 --include-archived --json`):
   - Group chronologically / by milestone (v1.0, v2 fixes, v3 Mobile [held], Modular UI, Git Flow, Sidebar & Process Loops, Zinc Theme, Official Logos, 4-Tier Model Selector, Discovery Fix, Smooth Streaming, Activity Rail & Modules, Enhanced Response Rendering, Top Bar & Right Panel).
   - Columns: Thread ID, Title, Provider, Status, Branch / Commit SHA, Summary / Outcome.
2. **`docs/agent-history/handover-and-architecture.md`** — Complete onboarding & handover manual for any new agent or human:
   - Quick start commands (install, build, typecheck, test, start API server w/o mock, start Vite on LAN `192.168.1.18:5173`).
   - Workspace map (`packages/domain`, `packages/db`, `packages/bridges`, `apps/server`, `apps/console`).
   - Branch & release state (`main` pushed to `origin`, `mobile` / `bb/build-noodlecup-v3-mobile-connect-phases-0-4-thr_gtm3474ty8` held unmerged).
   - Core invariants: zero SQL outside `packages/db`, zero hardcoded hex colors (strict 3-tone zinc `950`/`900`/`850`), zero code duplication (pure helpers in `src/lib/`, prop-driven components with barrel exports), Zero Hot-Fix Mandate (blueprint before code), secret isolation.
   - Delegation & model routing policy (max 1 concurrent agent per provider; fallback chain `GLM 5.3 Flash → MiniMax M3.1 Flash → Inkling 2 Small`; reserve `opencode/muse-ember-1.1-free` for big tasks).
   - Active API routes & WS protocol summary (sourced directly from `apps/server/src/app.ts`).
   - Open/in-progress work (`thr_3kr82p5psn` Top Bar & Docked Right Panel, held `mobile` branch).
3. **`docs/agent-history/blueprints-index.md`** — Complete table mapping every `docs/*.md` blueprint file to its purpose, implementing thread(s), commit SHA(s), and status (`Shipped` / `In Progress` / `Held` / `Plan`).
4. **`docs/agent-history/key-decisions-and-gotchas.md`** — Consolidated troubleshooting & ADR digest covering:
   - `node:sqlite` + Drizzle schema split, OS keychain → AES-256-GCM fallback.
   - CLI quirks (`opencode acp` rejects `--standalone`, `agy` slot HOME + file token storage, Pi lazy session ID + non-secret `models-store.json` seeding, `Opencode782` `ANTHROPIC_API_KEY` → `NVIDIA_API_KEY`).
   - Frontend quirks (Vite restart after dep installs, Mermaid CSS `var()` styling & transparent hairline wireframes, memoized `MarkdownRenderer` components to stop streaming flicker, fresh-worktree `pnpm -r build` requirement before tests).

## Verification Checklist
- Confirm every file in `docs/agent-history/` exists, is well-structured markdown, and links cleanly to existing `docs/*.md` files.
- Verify zero secrets/tokens via grep (`sk-`, `nvapi-`, `AIza`, `ghp_`).
- `git diff --stat` confirms ONLY `docs/agent-history/*.md` added.
- Commit cleanly on the worktree branch (do NOT push, do NOT merge into `main`).
