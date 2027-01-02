# Noodlecup Mobile — Drawer (`BottomSheet`) & Overflow Fix Blueprint

**Target app:** `apps/noodlecup-mobile` (`app.noodlecup.companion`)
**Base commit:** `main` @ `64f8dfa`
**Scope:** Fix trapped/broken bottom-sheet drawers, nested implicit scroll containers, multi-column notes layout glitches, unscrollable pairing screen, and missing `ListRow` hairline dividers.

## 1. Root Causes (Verified at `64f8dfa`)

1. **`BottomSheet` not portaled out of `.nc-view-in`** (`src/components/ui/primitives.tsx:383-406`):
   - `Fab` already uses `createPortal(..., document.body)` to avoid `.nc-view-in` creating a containing block. `BottomSheet` does not.
   - Every view-level drawer (`SheetSelect`, `NotesView` editor/actions, `ThreadsView` project picker, `ThreadDetailView` profile/actions/info sheets, `ConfirmDialog`) mounts inside `<div className="nc-view-in">` inside `<main>` (`src/App.tsx:208-212`).
   - `.nc-view-in` runs a `transform` animation with `animation-fill-mode: both` (`src/theme.css:168`, `195`), trapping/clipping `position: fixed; inset: 0` inside `<main>` instead of overlaying the full viewport above the bottom dock.
2. **`BottomSheet` inner scroll container missing `flex: 1; minHeight: 0`** (`src/components/ui/primitives.tsx:402`):
   - Tall sheets (e.g., `NotesView` editor at `maxHeight="96dvh"`) and sheets opened with the Android soft keyboard need `flex: 1; minHeight: 0` so the body shrinks and scrolls cleanly inside the sheet frame.
   - Also keep `SheetHeader` non-shrinking (`flexShrink: 0`) and footer non-shrinking (`flexShrink: 0`).
3. **`.nc-view-in` uses `animation-fill-mode: both` on a `transform` animation** (`src/theme.css:168`):
   - Retaining `fill-mode` after the animation finishes risks keeping a lingering containing/stacking context on the wrapper div. Use `backwards` so the element still starts cleanly from `opacity: 0; translateY(8px)` and releases its `transform` completely when finished.
4. **Implicit nested scroll containers from `overflowX: "hidden"` on view roots**:
   - `src/modules/OverviewView.tsx:136`
   - `src/modules/ThreadsView.tsx:148`
   - `src/modules/NotesView.tsx:287`
   - `src/modules/SettingsView.tsx:66`
   - Per the CSS Overflow spec, `overflow-x: hidden` computes `overflow-y` to `auto`, creating nested scroll containers inside `<main>`. Change all four to `overflowX: "clip"` so `<main>` remains the single scroll container.
5. **`.nc-notes-grid` uses CSS multi-column (`columns: 2`)** (`src/theme.css:160-165`):
   - Multi-column fragmentation with `break-inside: avoid` causes overflow, clipping, and scroll-jump bugs on Android WebView (especially when toggling inline checklists). Replace with CSS Grid: `display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; align-items: start;` (1 column under `360px`).
6. **`PairScreen` wrapper unscrollable when taller than viewport** (`src/App.tsx:111`):
   - `html, body, #root` are locked to `height: 100%; overflow: hidden` (`src/theme.css:89`), while the `PairScreen` container uses `minHeight: "100dvh"` without scrolling. Change to `height: "100dvh", overflowY: "auto", overflowX: "hidden", overscrollBehavior: "contain", WebkitOverflowScrolling: "touch"`.
7. **Interactive `ListRow` overwrites `borderTop`** (`src/components/ui/primitives.tsx:427`):
   - `border: "none"` after `...base` wipes out `base.borderTop`, removing hairline dividers on clickable rows (including inside drawers). Set `border: "none"` *before* `borderTop`, keeping `borderTop: borderTop ? "1px solid var(--border-hairline)" : "none"`.

## 2. Exact Changes

| File | Change |
|---|---|
| `apps/noodlecup-mobile/src/components/ui/primitives.tsx` | Portal `BottomSheet` to `document.body` (SSR-safe `typeof document === "undefined"` guard matching `Fab`); add `flex: 1, minHeight: 0` on its scroll area and `flexShrink: 0` on `SheetHeader` / footer wrapper; ensure `ListRow` keeps `borderTop` hairline divider when interactive. |
| `apps/noodlecup-mobile/src/theme.css` | Change `.nc-view-in` animation fill mode from `both` to `backwards`. Replace `.nc-notes-grid` multi-column layout with 2-column CSS Grid (`repeat(2, minmax(0, 1fr))`, `gap: 10px`, `align-items: start`, `1fr` below `360px`). |
| `apps/noodlecup-mobile/src/App.tsx` | Make `PairScreen` container scrollable (`height: "100dvh"`, `overflowY: "auto"`, `overflowX: "hidden"`, `overscrollBehavior: "contain"`, `WebkitOverflowScrolling: "touch"`). |
| `apps/noodlecup-mobile/src/modules/OverviewView.tsx` | Root container `overflowX: "hidden"` → `overflowX: "clip"`. |
| `apps/noodlecup-mobile/src/modules/ThreadsView.tsx` | Root container `overflowX: "hidden"` → `overflowX: "clip"`; add `minWidth: 0` on the model metadata flex row if missing. |
| `apps/noodlecup-mobile/src/modules/NotesView.tsx` | Root container `overflowX: "hidden"` → `overflowX: "clip"`; verify the auto-save editor `BottomSheet` stays cleanly laid out once portaled (`flex: 1` inner body, no horizontal overflow). |
| `apps/noodlecup-mobile/src/modules/SettingsView.tsx` | Root container `overflowX: "hidden"` → `overflowX: "clip"`. |

## 3. Non-Goals & Guardrails

- Zero changes outside `apps/noodlecup-mobile/` (except this blueprint).
- Zero hardcoded hex/rgb/hsl colors, zero native `<select>`, zero `window.confirm` / `window.alert`.
- Keep all React hooks strictly above early returns.
- Do not touch `transport/`, `android/`, `packages/`, `apps/server/`, `apps/console/`, or `apps/relay/`.
- Do not commit, push, or install onto the phone — leave edits cleanly in the working tree for orchestrator verification.

## 4. Verification Plan

1. Static audits on `apps/noodlecup-mobile/src` and `index.html`:
   - Zero hex colors (`#[0-9a-fA-F]{3,8}\b`)
   - Zero `<select`
   - Zero `window.(confirm|alert)`
   - Confirm no remaining `overflowX: "hidden"` on the 4 view root wrappers
2. Typecheck & build:
   - `pnpm --filter @noodlecup/noodlecup-mobile typecheck`
   - `pnpm --filter @noodlecup/noodlecup-mobile build`
3. Tests:
   - `pnpm exec vitest run apps/noodlecup-mobile`
4. Android debug APK build:
   - `pnpm --filter @noodlecup/noodlecup-mobile run build:android`
5. Report exact command outputs, `git status -sb`, and `git diff --stat`.
