# Noodlecup Mobile — Wireframe v2 UI Plan (Blueprint)

**Status:** Approved to execute
**Source:** Noodlecup thread `30ee72f5-46ef-471d-b467-a28a7ed8872a` & Brainstorm board `628e501f-abde-4b16-9609-f4bd55d205ac` (*"Mobile UI Wireframe - noodlecup-mobile"*, `v178`, 57 nodes, 8 edges, 7 decisions)
**Target:** `apps/noodlecup-mobile` (`app.noodlecup.companion`) + minimal `packages/mobile-core/src/threads.ts` update
**Base:** `main` @ `60aba63`

## 1. All 7 Decisions from the Brainstorm Board (Source of Truth)

| # | Decision | Status | Exact Requirement |
|---|---|---|---|
| 1 | **Header status dot** | Decided | Replace text status pill with a compact, tappable 4-state **status dot** in the header top-right: **green pulse** = connected, **amber pulse** = connecting / reconnecting / handshaking, **red solid** = error / revoked / host offline, **gray solid** = unpaired. Tapping opens a compact Connection Details `BottomSheet` (state label, relay host, SAS, RTT, device ID). |
| 2 | **Expanding search icon** | Decided | On **Threads** and **Notes**, replace the always-visible search bar with a clean **Search icon** button in the header. Tapping expands it to a **full-width search input**, smoothly hiding the left-side header title/controls; includes clear/close button (`X` / Escape). |
| 3 | **Threads filter taxonomy** | Accepted | Three tabs: **`Working`** (currently processing / running threads) · **`General`** (**ALL** threads, **including archived**) · **`Project`** (**ALL** threads in the selected project, **including archived**, with a project `SheetSelect` picker). |
| 4 | **No Archived tab** | Accepted | Archived threads are folded into `General` and `Project` — remove the separate `Archived` filter/tab. Update `filterThreads` in `packages/mobile-core/src/threads.ts` so `General`/`Project` include `archivedAt != null` (keeping `Archived` badge/subtle muted tag on archived rows so they stay honestly distinguishable). |
| 5 | **Priority section (Home + Threads)** | Accepted | Merge approvals + failed/timed-out threads into **one unified Priority surface**: (a) **Home banner** (`"N threads need action"` — questions, approvals, failed / limit-timeout / error threads) that taps through to the Threads Priority section; (b) **Threads top Priority card** listing those action-needed items clearly with status dot, reason badge (`approval`, `error`, `question` when present in data), elapsed time, and quick tap-through into the thread. |
| 6 | **FAB-only create entries** | Accepted | Remove `+ New` buttons from **Threads** and **Notes** headers. Use a single floating **`+` FAB** (bottom-right above the frosted dock, safe-area aware, `>= 52px` round touch target) as the **only** create entry on both **Threads** (new thread sheet) and **Notes** (new note sheet). *(No stray `+` on Settings — per Q6 the Settings-frame `+` in the rough sketch was meant to be the Notes new-note button.)* |
| 7 | **Quota refresh tile & timeframe** | Accepted | Show a **stacked Profiles quota bar** overview + per-profile discover refresh rows. The refresh tile displays a **live countdown** (`resets in <countdown>` from real window reset timestamps, or spinner while refreshing — **never** a hardcoded `48h` literal!). Include a user-updatable refresh timeframe preference (`quotaRefreshWindowHours` or auto-refresh interval in `prefs.ts` — honest label, never fabricating provider reset windows). |

## 2. Screen-by-Screen Implementation Plan

### 2.1 `packages/mobile-core/src/threads.ts` (+ `threads.test.ts`)
- Keep `ThreadFilter` backward-compatible where practical, **or** update `filterThreads` semantics cleanly:
  - Support `"working"` (alias `"active"` — `status === "running"` or in `pendingPermissionThreadIds`, non-archived).
  - `"all"` (`General` in UI) and `"project"` (`Project` in UI) **now include archived threads** (`archivedAt != null`), matching Decision #4/#7!
  - Check all existing tests in `packages/mobile-core/src/threads.test.ts` and `apps/console` callers (grep before changing any exported signature!). If `apps/console` relies on `"all"` excluding archived, add an explicit `includeArchived?: boolean` option (default `false` for console compatibility, passed `true` from `apps/noodlecup-mobile`) — **zero breaking change to console!**

### 2.2 `apps/noodlecup-mobile/src/lib/prefs.ts` (+ `prefs.test.ts`)
- Add user-updatable quota refresh timeframe pref (e.g., `quotaWindowHours: number | null` or `quotaRefreshHours: 24 | 48 | 72 | 168 | null`, default `null` = follow real live window data) so the user can update the display/filter timeframe honestly without hardcoding `48h`.

### 2.3 `apps/noodlecup-mobile/src/components/ui/primitives.tsx` & `src/theme.css`
- Keep strict 3-tone OKLCH zinc (`950` canvas / `900` raised / `850` recessed + soft white), **ZERO hardcoded hex colors**, **ZERO native `<select>`**, **ZERO `window.confirm`/`window.alert`**, monochrome `lucide-react` icons only.
- Add minimal reusable primitives (no duplication):
  - **`Fab`** — round `52px+` floating action button positioned cleanly above the frosted bottom dock (`calc(84px + env(safe-area-inset-bottom))`, `right: 16px`, press scale `active:scale-[0.96]`, soft elevation token).
  - **`ExpandableSearchHeader`** — header row whose title/right controls smoothly swap to a full-width search `input` when the Search icon is tapped, with Escape/close button, auto-focus, and `prefers-reduced-motion` support.
  - **`StackedQuotaBar`** — sleek slim horizontal multi-segment bar using CSS tokens (`--primary`, `--warning`, `--destructive`, `--success`, `--surface-recessed`) with `tabular-nums` legend for profile quota usage (honest `null` → `"—"`).
  - **`ConnectionDot`** — 4-state tappable header dot (green pulse / amber pulse / red solid / gray solid) with accessible `aria-label` (`>= 44px` hit target around the small visual dot!).

### 2.4 `apps/noodlecup-mobile/src/App.tsx`
- Header right: replace text status badge with **`ConnectionDot`** (tapping opens a clean Connection Details `BottomSheet`: state, relay host, SAS code, device ID, RTT ping button, quick link to Settings).
- Home banner (when `priorityCount > 0`): unified **`N threads need action`** warning/destructive strip with `BellRing` icon (`approvals + failed/error/question` threads combined) that taps straight into **Threads → Priority**.
- Keep frosted floating bottom dock (Overview / Threads / Notes / Settings, `>= 44px` targets, active pill, `tabular-nums` priority badge count on Threads).

### 2.5 `apps/noodlecup-mobile/src/modules/OverviewView.tsx`
- Compact **Quota refresh tile** with live countdown (`resets in <cd>` computed from real window reset timestamps — never hardcoded `48h`), `RefreshCw` spinner button, and a tappable timeframe chip (`SheetSelect`) bound to `prefs.quotaRefreshHours` (honest label).
- **Stacked Profiles quota bar** card (`StackedQuotaBar` summarizing reporting profiles/windows, honest `—` when null/unavailable) above individual profile quota rows with name, plan, status, slim bar, and per-profile discover refresh.
- **Full-width Running agents** section (`Running agents · N` derived strictly from live data) with pulsing status dots and indent-guided subagent rows tapping into `ThreadDetailView`.

### 2.6 `apps/noodlecup-mobile/src/modules/ThreadsView.tsx`
- Header uses **`ExpandableSearchHeader`** (title `Threads` + Search icon that expands full-width, hiding `Threads` — **NO `+ New` button in header**!).
- **Segmented tabs:** `Working` · `General` · `Project` (no `Archived` tab!). `Project` reveals a compact project `SheetSelect` picker.
- **Unified Priority card** at top (when any thread needs approval, has a pending question, or has `status === "error"` / timeout): warning/destructive surface, status dot, title, elapsed time, concise reason badge, tap opens thread.
- **List area:**
  - `Working`: currently processing / running threads.
  - `General`: **all** threads (including archived — subtle `Archived` muted badge on archived rows).
  - `Project`: **all** threads in the selected project (including archived).
- Single bottom-right **`Fab`** (`+`) opens the New Thread `BottomSheet` (Profile / Project / Model `SheetSelect`s + Effort + Create thread).

### 2.7 `apps/noodlecup-mobile/src/modules/NotesView.tsx`
- Header uses **`ExpandableSearchHeader`** (title `Notes` + Search icon expanding full-width, `#label` hint inside expanded search — **NO `+ New` button in header**!).
- Compact label filter `SheetSelect` / chips (`All labels (N)`).
- **Google Keep-style responsive 2-column masonry/grid** of tinted note cards (single column on very narrow `< 360px` screens, `2` columns on typical `360–430px` phones), showing title, clamped body preview or interactive inline checklist items (`n/m done` + real inline toggle patching), pinned indicator, and compact tag chips.
- Single bottom-right **`Fab`** (`+`) opens the full-height Note editor `BottomSheet` (Title, body / `"New item..."` checklist, tags, conflict `Keep mine` / `Keep server` preserved).

### 2.8 `apps/noodlecup-mobile/src/modules/SettingsView.tsx` & `PairScreen.tsx` & `ThreadDetailView.tsx`
- **Settings:** No `+` FAB here. Keep grouped inset cards (Connection & E2EE with SAS/device ID/copy/RTT ping/unpair confirm sheet, Appearance Theme/Font/Density, Audio/TTS incl. Kokoro default note & cellular guard, Alerts/Behavior, Diagnostics). Add the optional **Quota refresh timeframe** `SheetSelect` row in sync with Overview!
- **PairScreen / ThreadDetailView:** Keep all reworked styling and functionality intact; ensure `ThreadDetailView` header stays clean (back, title, pulsing status dot, Stop turn / actions sheet) and preserves user bubbles right / flat assistant markdown / permission card / pill composer.

## 3. Scope Guardrails
- **Do NOT touch:** `apps/noodlecup-mobile/src/transport/*`, `apps/noodlecup-mobile/android/*`, `apps/server/*`, `apps/console/*`, `apps/relay/*`, `packages/relay-protocol/*`.
- Only touch `packages/mobile-core/src/threads.ts` (+ `threads.test.ts`) if adding backward-compatible `includeArchived` option or `"working"` helper — verify `packages/mobile-core` build + tests + zero breakage to `apps/console`.
- Do NOT commit, push, or touch held branches (`mobile` / `c2cf985`, `e4d1c47`). Do NOT install onto the phone — just build & verify.

## 4. Verification Plan
1. Static audits: 0 hex colors (`grep -rnE "#[0-9a-fA-F]{3,8}" apps/noodlecup-mobile/src apps/noodlecup-mobile/index.html`), 0 native `<select>`, 0 `window.confirm`/`window.alert`.
2. `pnpm --filter @noodlecup/mobile-core build && pnpm --filter @noodlecup/mobile-core typecheck && pnpm --filter @noodlecup/noodlecup-mobile typecheck && pnpm --filter @noodlecup/noodlecup-mobile build`
3. `pnpm exec vitest run packages/mobile-core apps/noodlecup-mobile`
4. `pnpm --filter @noodlecup/noodlecup-mobile run build:android`
5. Report exact changed files, decision-by-decision checklist (`1..7`), and exact verification outputs.
