# Blueprint: Focus Mode UI (`Settings → Appearance`)

> Status: **Implemented**
> Base commit: `cbc8a34` (`main`)
> Scope: `apps/console/src/**` only (zero backend/DB changes).

## 1. Goal
Add a calm, distraction-free **Focus Mode** configurable inside **Settings → Appearance**, letting users hide chrome columns (activity rail, sidebar nav, right panel), optionally dim the workspace header until hovered, and pick a comfortable centered reading width — **without** losing their saved `shellPrefs` or `rightPanelPrefs` when exiting.

## 2. Design
1. **Pure helper + tests (`apps/console/src/lib/focusMode.ts` + `focusMode.test.ts`):**
   - `FocusModePrefs`: `{ enabled, hideRail, hideNav, hideSubActions, dimChrome, maxContentWidth: "normal" | "reading" | "wide" }`.
   - Defaults: `{ enabled: false, hideRail: true, hideNav: true, hideSubActions: true, dimChrome: true, maxContentWidth: "reading" }`.
   - Storage: `localStorage["noodlecup:focus-mode"]` with strict parsing & corrupt-storage recovery.
   - `effectiveFocusLayout(layout, focus)`: non-destructively masks `navOpen`/`subActionsOpen` only while `focus.enabled === true`.
   - `applyFocusModeToElement(el, focus)`: sets/removes `data-focus-mode`, `data-focus-dim`, `data-focus-width` attributes on `<html>`.
2. **Shell hook (`apps/console/src/components/shell/FourColumnShell.tsx`):**
   - Add optional `hideModuleColumn?: boolean` (defaults to `false`). When `true`, hides the 48px Module Column while keeping header/workspace/footer alignment intact.
3. **CSS hooks (`apps/console/src/index.css`):**
   - Only active when `html[data-focus-mode="on"]`:
     - `data-focus-dim="on"` dims the workspace top bar gently (`opacity: 0.25`) and restores `opacity: 1` on hover/focus-within.
     - `data-focus-width="reading" | "normal"` centers workspace content comfortably (`max-w` via CSS vars / tokens, zero layout distortion in `"wide"`).
4. **App wiring (`apps/console/src/App.tsx`, `modules/types.ts`, `SettingsModule.tsx`, `SettingsView.tsx`):**
   - Persist `focusMode` state in `App.tsx`, sync DOM attributes via `useEffect`.
   - Pass `effectiveFocusLayout(activeLayout, focusMode)` and `hideModuleColumn={focusMode.enabled && focusMode.hideRail}` to `FourColumnShell`.
   - Keyboard shortcut **`Ctrl/Cmd + Shift + Z`** toggles Focus Mode (ignored inside inputs/textareas/selects).
   - Floating subtle **Exit focus** button (top-right, low-opacity until hover/focus) rendered **only** when `focusMode.enabled === true` so users can never get trapped when all side columns are hidden.
   - Note: `Settings` keeps the **Exit focus** button accessible so turning Focus Mode on while previewing in Appearance never traps the user.
5. **Appearance UI (`apps/console/src/components/settings/AppearanceSection.tsx`):**
   - New `SettingsGroup` **"Focus mode"** featuring:
     - **Live mini-shell preview** rendered strictly from the 3-tone OKLCH zinc tokens showing which columns remain visible (`Rail` / `Nav` / `Workspace` / `Panel`), header dimming, and reading width live as toggles change.
     - Master **Focus mode** `SettingsSwitchRow` with `Ctrl+Shift+Z` shortcut badge.
     - Switches for `Hide activity rail`, `Hide sidebar nav`, `Hide right panel`, `Dim header until hover`.
     - Segmented **Reading width** selector (`Normal` / `Reading` / `Wide`) — zero native `<select>`, zero hardcoded hex colors.
