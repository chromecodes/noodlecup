# Shell Settings Position & Per-Module Width Lock Blueprint

**Scope:** Strictly `apps/console/src/**` (zero edits to `packages/**`, `apps/server/**`, `apps/desktop/**`, `apps/web/**`, or `apps/extension/**`).

---

## 1. Problems Diagnosed

### 1.1 Width Locking Is Global Instead of Per-Module (`shellLayoutPrefs.ts` + `App.tsx`)
1. `ShellLayoutPrefs` currently stores `navLocked` and `subActionsLocked` as top-level booleans instead of per-module state on `ModuleShellLayout`, and `getModuleShellLayout(prefs, moduleId)` always returns `prefs.sharedNavWidth` / `prefs.sharedSubActionsWidth`.
2. Locking a column on module A freezes every module globally and never preserves module A's own locked width independently from unlocked modules or other locked modules.
3. In `App.tsx`, `activeLayout` for `"chat"` currently overwrites `storedLayout.subActionsWidth` with `rightPanel.width` (`noodlecup:right-panel`), and a `useEffect` force-writes `rightPanel.width` back into `shellPrefs` (`{ force: true }`). Because `RightPanel` is rendered `embedded` inside `FourColumnShell` (which owns width and resize), stale `rightPanel.width` would clobber both inherited `sharedSubActionsWidth` updates and a locked `"chat"` Sub Actions width.

### 1.2 Settings Position in the Module Column (`ActivityRail.tsx` + `FourColumnShell.tsx`)
In `docs/archive/shell-layout-and-landing-fixes-blueprint.md` (§1.3 & §2.3), the Module Column layout is:
- `h-10` `ColumnHeader`: `PanelLeft` Nav toggle
- Body (`ActivityRail`): scrollable module icons at top/middle; lower utility group (`Customize` above `Settings` gear) pushed down with `mt-auto` above a `border-t` hairline divider right above the footer
- `h-11` `ColumnFooter`: Noodlecup logo only (`ModuleColumnLogoButton`)

In live code, `FourColumnShell` wraps `{moduleColumn}` in `<div className="flex min-h-0 flex-1 flex-col">`, while `ActivityRail`'s root `<nav>` has `className="flex w-12 shrink-0 flex-col bg-[var(--sidebar)]"` — missing `flex-1 min-h-0` and carrying `shrink-0`. Inside a vertical `flex-col` container, `<nav>` collapses to its intrinsic content height instead of stretching to fill the space between `ColumnHeader` and `ColumnFooter`. Consequently, `mt-auto` on the lower utility group has zero slack, leaving `Customize` and `Settings` floating high up immediately beneath the module icons instead of anchored at the bottom above the `h-11` footer (and preventing `overflow-y-auto` shrinking when crowded). In addition, `w-12` (48px) slightly overflows the 47px inner box of `section[data-slot="module-column"]` (`w-12` + `border-r`), and `px-1.5` / `px-2` slightly shifts icons off the horizontal center axis.

---

## 2. Design & Changes

### 2.1 Per-Module Width Locking (`apps/console/src/lib/shellLayoutPrefs.ts` + tests)
- Extend `ModuleShellLayout` with `navLocked: boolean` and `subActionsLocked: boolean` (default `false`).
- Remove top-level `navLocked` / `subActionsLocked` from `ShellLayoutPrefs` while keeping `sharedNavWidth` and `sharedSubActionsWidth` for unlocked modules.
- **`getModuleShellLayout(prefs, moduleId)`:**
  - If `navLocked` is `true` for `moduleId`, return `clampNavWidth(base.navWidth)` (that module's saved locked width).
  - If `navLocked` is `false`, return `clampNavWidth(prefs.sharedNavWidth)` (inherited shared width).
  - Apply the identical independent rule for `subActionsLocked` / `subActionsWidth`.
- **`setNavLocked(prefs, moduleId, locked)` & `setSubActionsLocked(prefs, moduleId, locked)`:**
  - Shared internal helper capturing the module's current effective width when `locked === true` and persisting it on `prefs.modules[moduleId]`.
  - When `locked === false`, clears that module's lock flag so subsequent `getModuleShellLayout(prefs, moduleId)` reads return `sharedNavWidth` / `sharedSubActionsWidth`.
- **`updateModuleShellLayout(prefs, moduleId, patch, options?)`:**
  - Ignores `navWidth` / `subActionsWidth` patches when the target module's matching border is locked unless `options.force === true`.
  - When unlocked, updates `sharedNavWidth` / `sharedSubActionsWidth` for all unlocked modules without overwriting any locked module's saved width.
  - When `options.force === true` on a locked module, updates that module's saved width without mutating `sharedNavWidth` / `sharedSubActionsWidth` for unlocked modules.
  - `navOpen` / `subActionsOpen` continue applying independently per module even when locked.
- **`parseShellLayoutPrefs(raw)` backwards compatibility:**
  - Legacy `version: 1` blobs (no shared widths, no locks) degrade cleanly: defaults for `sharedNavWidth`/`sharedSubActionsWidth` and `navLocked: false`/`subActionsLocked: false`.
  - Commit `099d13a` `version: 1` blobs (with top-level `navLocked`/`subActionsLocked` and no per-module lock flags) preserve `sharedNavWidth`, `sharedSubActionsWidth`, and `modules` open/width state cleanly with per-module locks defaulting to `false`.

### 2.2 Shell & Chat Wiring (`ColumnResizeHandle.tsx`, `FourColumnShell.tsx`, `App.tsx`, UI Guide / Settings copy)
- **`ColumnResizeHandle.tsx`:** Update button tooltip and `aria-label` to state clearly that locking applies per module (`"Lock width for this module"` / `"Unlock width for this module"`).
- **`FourColumnShell.tsx`:** Read `navLocked` / `subActionsLocked` props with fallback to `layout.navLocked` / `layout.subActionsLocked`.
- **`App.tsx`:**
  - Pass `activeLayout.navLocked` / `activeLayout.subActionsLocked` to `FourColumnShell`.
  - Update `toggleNavLock` / `toggleSubActionsLock` to toggle the lock for `activeModuleId` via `setNavLocked(cur, activeModuleId, ...)` / `setSubActionsLocked(cur, activeModuleId, ...)`.
  - Use `storedLayout.subActionsWidth` for `"chat"` (only `subActionsOpen` syncs with `rightPanel.open`, never overwriting `shellPrefs` width from stale `rightPanel.width`).
- **`ui-guide/catalog.ts`, `ui-guide/UiGuideView.tsx`, `SettingsModule.tsx`:** Keep visible documentation text consistent with per-module width locks + shared unlocked widths.

### 2.3 Settings Position in `ActivityRail.tsx` & `FourColumnShell.tsx`
- **`ActivityRail.tsx`:**
  - Change root `<nav>` class from `flex w-12 shrink-0 flex-col bg-[var(--sidebar)]` to `flex min-h-0 w-full flex-1 flex-col bg-[var(--sidebar)]` so `<nav>` fills the full height between `ColumnHeader` and `ColumnFooter`, allowing `mt-auto` to anchor the `Customize` + `Settings` utility group cleanly right above the `h-11` logo footer and letting the module list scroll properly when constrained.
  - Add `shrink-0` on the lower utility `div` so `Customize` and `Settings` never collapse during overflow, and use `px-1` for clean horizontal centering inside the 47px inner box.
- **`FourColumnShell.tsx`:**
  - Center `moduleColumnHeader` (`px-1.5 justify-center`) and `moduleColumnFooter` (`px-1.5 justify-center`) along the same vertical center axis as `ActivityRail`.

---

## 3. Verification Plan
1. `pnpm --filter @noodlecup/console typecheck`
2. `pnpm --filter @noodlecup/console build`
3. `pnpm vitest run apps/console` (with expanded `shellLayoutPrefs.test.ts` covering all 6 scenarios + backwards compatibility + Sub Actions symmetry)
4. Hardcoded hex diff check (`git diff -- 'apps/console/src/*' | grep -nE '^\+.*#[0-9a-fA-F]{3,8}\b'` → 0 matches)
5. Native `<select>` check (`grep -rn '<select\b' apps/console/src/` → 0 matches)
