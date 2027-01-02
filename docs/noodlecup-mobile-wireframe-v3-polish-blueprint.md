# Noodlecup Mobile — Wireframe v3 Polish Plan (Blueprint)

**Status:** Approved to execute
**Target:** `apps/noodlecup-mobile` (`app.noodlecup.companion`)
**Base:** `main` @ `f20fc86` (clean tree, Wireframe v2 live & verified on OnePlus Nord `AC2001`)

## 1. All 9 User Requirements (Exact Source of Truth)

| # | Requirement | Exact Implementation |
|---|---|---|
| 1 | **Live status dot only in Overview** | Show `ConnectionDot` (and its Connection Details `BottomSheet` trigger) in the top header **only when `tab === "overview"`** (and not inside `ThreadDetailView`). Hide it on Threads, Notes, and Settings views so those headers stay distraction-free. |
| 2 | **Priority/quick-action displays threads inline on Overview** | Instead of the Home banner rerouting to the Threads tab, render the **Priority** threads directly inside **Overview** (with status dot, reason badge `approval` / `question` / `error`, elapsed time, and direct tap straight into `ThreadDetailView` — zero extra hop!). |
| 3 | **Zero-friction Overview focused on Priority** | Put **Priority** (action-needed threads: approvals, questions, failed/error) right near the top of Overview for instant 1-tap access, followed by **Weekly Quota Ring + Stacked Remaining Bar**, then **Running agents**. |
| 4 | **Add Quota Ring indicator — Weekly only (hide session quotas)** | Add a crisp SVG **`QuotaRing`** primitive (strict OKLCH CSS tokens, `tabular-nums`, smooth stroke transition, `prefers-reduced-motion` safe) showing **weekly quota remaining %** (`limits.weekly`, **never** session quotas!). Hide session quota cards/windows in Overview (`limits.weekly` only; honest `—` if no weekly data reported). |
| 5 | **Remove individual profile listing & per-profile refresh; show Remaining on Stacked bar with 1 refresh** | Remove the individual profile list card and per-profile Refresh buttons from Overview. Keep **one** `StackedQuotaBar` card with **one** Refresh button (`RefreshCw` icon with spinner), showing **remaining %** (`leftPct`, NOT `usedPct`) across weekly-reporting profiles/accounts (honest `—` when null/unavailable). Also remove redundant separate quota refresh tile if consolidated cleanly into the single stacked-bar header (keep live `resets in <cd>` countdown + timeframe `SheetSelect` cleanly on that single card!). |
| 6 | **Remove the quick-action banner from Threads and Notes views** | Ensure the global Priority banner does **NOT** render on Threads or Notes (or Settings) — only Overview shows Priority (inline list per #2/#3)! Remove any duplicated banner above `<main>` in `App.tsx`. |
| 7 | **Smaller, truly fixed FAB that never scrolls away** | Shrink `Fab` from `56px` → **`48px`** (crisp sleek icon). Fix the containing-block bug where `.nc-view-in`'s `transform` caused `position: fixed` to scroll inside `<main>`! Render `Fab` **outside** `<main>` / `.nc-view-in` (e.g. via `createPortal(..., document.body)` inside `Fab`, or directly in `App.tsx` shell) so it stays rock-solid pinned above the frosted bottom dock regardless of scroll position. |
| 8 | **Google Keep-style New Note with auto-save** | Replace the explicit Save button workflow in the Note editor with a **clean, distraction-free Google Keep-style full-height sheet**: borderless title input, body textarea / `"List item"` checklist builder with inline check toggles, subtle tag pills, and **debounced auto-save** (e.g. `~500–700 ms` debounce after typing/toggling, plus flush-on-close when closing the sheet — shows quiet `"Saving…"` / `"Saved"` / error status text; creates the note lazily on first non-empty edit so opening & closing an empty note creates zero junk rows!). Keep conflict resolution (`Keep mine` / `Keep server`) intact. |
| 9 | **Remove "Create thread" form — follow traditional ChatGPT UI** | Remove the `"New thread"` modal form (`Profile` / `Project` / `Model` / `Effort` / `"Create thread"` button) from `ThreadsView`. Tapping the `+` FAB opens straight into a **clean ChatGPT-style empty chat screen** (`ThreadDetailView` supporting `threadId: string | null` draft mode!): subtle centered prompt greeting, compact optional model/profile pill at the top (defaults automatically to the last-used or first available profile — zero required setup!), and bottom composer pill. **Sending the first message creates the thread (`POST /api/threads`) and immediately sends the message (`POST /api/threads/:id/messages`)**, transitioning seamlessly into the live thread! |

## 2. Exact File Map
- `apps/noodlecup-mobile/src/components/ui/primitives.tsx`:
  - Add **`QuotaRing`** (SVG ring using OKLCH `--chart-*` / `--surface-recessed` tokens, `tabular-nums`, honest `—` for `null`).
  - Update **`StackedQuotaBar`** to show **remaining %** (`leftPct` — rename/accept `remainingPct` clearly so callers and labels honestly read `"left"` / `"remaining"`, never `"used"`!).
  - Update **`Fab`** to **`48px`** and render via `createPortal(..., document.body)` (safe check for `typeof document !== "undefined"`) so `.nc-view-in` transforms never trap `position: fixed`.
- `apps/noodlecup-mobile/src/App.tsx`:
  - Show `ConnectionDot` only when `tab === "overview" && !openThreadId`.
  - Remove the global `priorityCount > 0` banner above `<main>` (Overview renders Priority inline per #2/#3, and Threads/Notes/Settings stay clean per #6!).
  - Support draft/new-chat state (e.g. `newChatDraft: boolean` or `openThreadId === "__new__"`, cleaner: `chatOpen: boolean` + `openThreadId: string | null`) so tapping Threads' `+` FAB opens ChatGPT-style `ThreadDetailView` directly!
  - Pass `priorityIds` / `pendingApprovals` / `pendingQuestions` / `errorThreadIds` / `onRefreshPriority` cleanly into `OverviewView`.
- `apps/noodlecup-mobile/src/modules/OverviewView.tsx`:
  - Layout order (strictly top-to-bottom for zero friction):
    1. Header (`Overview` + `ConnectionDot` is in `App` header right).
    2. **Priority** inline section (when any approvals, pending questions, or error threads exist — direct tap opens `ThreadDetailView`!).
    3. **Weekly Quota** card: **`QuotaRing`** (`limits.weekly.leftPct`, **weekly only — zero session windows!**) + live `resets in <cd>` countdown + timeframe `SheetSelect`.
    4. **Stacked Weekly Profiles Remaining** card (`StackedQuotaBar` showing **remaining %**, **one** single `RefreshCw` button that discovers/refreshes all profiles, **NO individual profile listing card and NO per-profile refresh buttons**!).
    5. **Running agents** section (live count + subagent forest + stop confirm dialog).
  - **CRITICAL React rule:** Keep **ALL** hooks (`useState`, `useEffect`, `useMemo`, `useCallback`) strictly ABOVE every early `return` (avoid React error #310!).
- `apps/noodlecup-mobile/src/modules/ThreadsView.tsx`:
  - Remove `"New thread"` form sheet (`showNew` modal with Profile/Project/Model/Effort/"Create thread").
  - Remove any Priority/banner reroute card above the list if it duplicates Overview (keep clean `Working` / `General` / `Project` tabs + `ExpandableSearchHeader` — check #6: user specifically asked to *"remove the quick action reroute from the thread and note view"*!).
  - Tapping **`Fab`** (`48px`, truly fixed!) opens the empty ChatGPT-style new-chat screen directly via `onNewChat()`.
- `apps/noodlecup-mobile/src/modules/ThreadDetailView.tsx`:
  - Support **`threadId: string | null`** (draft/new-chat mode) with optional `onThreadCreated?: (id: string) => void`:
    - When `threadId === null`: fetch profiles (+ optional projects/models), default to last-used profile (`prefs` or first profile), render a clean calm ChatGPT-style empty state (`"What can I help with?"` + compact tappable profile/model pill if the user wants to switch — zero form walls!).
    - On send: lazily `POST /api/threads` with the active profile/project/model, call `onThreadCreated(created.id)`, then immediately dispatch the user message to that thread!
- `apps/noodlecup-mobile/src/modules/NotesView.tsx`:
  - Google Keep-style distraction-free editor sheet with **auto-save** (`~600 ms` debounce + flush on close, lazy create only when title/body/items are non-empty, quiet `"Saving…"` / `"Saved"` indicator, inline checklist toggles, conflict `Keep mine` / `Keep server` preserved).
  - Shrink/fixed `Fab` (`48px`, truly pinned).
- `apps/noodlecup-mobile/src/theme.css`: ensure `.nc-fab` / animation classes stay crisp, zero hex colors, `prefers-reduced-motion` safe.
- **Pure helper tests:** add/update colocated Vitest tests (`apps/noodlecup-mobile/src/lib/` if extracting auto-save/draft helpers or weekly-remaining mapping!).

## 3. Scope Guardrails
- **Do NOT touch:** `apps/noodlecup-mobile/src/transport/*`, `apps/noodlecup-mobile/android/*`, `packages/*`, `apps/server/*`, `apps/console/*`, `apps/relay/*`.
- Strict 3-tone OKLCH zinc (`950 / 900 / 850` + soft white). **ZERO hardcoded hex colors. ZERO native `<select>`. ZERO `window.confirm`/`window.alert`.** Monochrome `lucide-react` icons only.
- Honest metrics only (`null` stays `"—"`, estimates prefixed `~`, never fabricate session/weekly numbers).
- **Hooks rule:** Every `useState`/`useEffect`/`useMemo`/`useCallback` MUST appear before any early `return`!
- Do NOT commit, push, install APK, or touch held branches (`mobile` / `c2cf985`, `e4d1c47`).

## 4. Verification Plan
1. Static audits: 0 hex colors, 0 `<select>`, 0 `window.confirm`/`alert`, **0 hooks after early returns**.
2. `pnpm --filter @noodlecup/noodlecup-mobile typecheck && pnpm --filter @noodlecup/noodlecup-mobile build`
3. `pnpm exec vitest run apps/noodlecup-mobile`
4. `pnpm --filter @noodlecup/noodlecup-mobile run build:android`
5. Return concise summary covering items `1..9`, changed files, and exact outputs.
