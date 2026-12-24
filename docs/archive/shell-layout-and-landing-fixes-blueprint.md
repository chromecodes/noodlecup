# Noodlecup Shell Layout, Logo Workspace, Seamless Bars & Width Lock Blueprint

**Status:** Approved for execution (`acp-opencode / nvidia/qwen/qwen4-35b-a3b`, `--reasoning-level thinking`)
**Scope:** Strictly `apps/console/src/**` (ZERO edits to `packages/**`, `apps/server/**`, `apps/desktop/**`, `apps/web/**`, `apps/extension/**`, or `docs/**`).

---

## 1. Exact Problems to Fix (User Report 2026-12-24)

1. **Logo opens a popup modal instead of a full-screen 4-column workspace module.**
2. **Some top bars disappear when a slot returns `null` (`navHeader` / `subActionsHeader`), breaking the single continuous top bar across all columns.**
3. **Module Icon Column (`ActivityRail`) layout does not match the shell:** footer must be seamless across columns holding **only the Noodlecup logo**; **Settings** and **Customize toolbar** icons sit in a separate `div` above the footer with space between them and the main module icons; **Profile** and **Theme** move inside **Settings**.
4. **Opening the Nav Column on Dashboard, Git, and Usage** should show the **Thread view** nav so the 4-column layout always stays intact (even when empty).
5. **Nav & Sub Actions widths do not carry across modules, and there is no width lock icon on the resize borders.**

---

## 2. Exact Design & Deliverables

### 2.1 Full-Screen `about` (Landing) Module — Remove Popup Modal
- Add `apps/console/src/components/modules/AboutView.tsx` (follows the exact `NotesView`/`VaultView`/`UiGuideView` slot pattern: `AboutModuleProvider`, `AboutNavSlot`, `AboutWorkspaceHeaderSlot`, `AboutWorkspaceSlot`, `AboutSubActionsHeaderSlot`, `AboutSubActionsSlot`).
  - **Module Nav Column:** data-driven topics array; for now **only one item: `Intro`** (selected by default).
  - **Module Workspace Column:** `h-10` header shows **`Noodlecup` · `Intro`**; full-bleed calm workspace body presents the Noodlecup concept/ARPG intro (matching the calm 3-tone zinc OKLCH palette, zero hex, zero external requests — clean summary of ARPG/Freeloader agent workspace, multi-harness/multi-subscription, native browser/PTY/Notes/Vault, local-first philosophy).
  - **Module Sub Actions Column:** real sub-module column slot with contextual info (version, local-first status, keyboard shortcut summary) plus quick module/topic metadata so the universal Sub Actions column works cleanly.
- Register `id: "about"` in `apps/console/src/modules/registry.tsx` (`defaultPinned: false`, `removable: true`, `hasThreadSidebar: false`, wired with all 4-column slots).
- In `apps/console/src/App.tsx`:
  - Remove the `landingOpen` popup dialog overlay and its `Escape` listener completely.
  - Clicking the bottom-left Noodlecup logo switches `activeModuleId` to `"about"` (full 4-column shell — NOT a modal!).

### 2.2 Seamless Always-Present Top Bars & Aligned Footer Bar
- **`apps/console/src/components/shell/ColumnHeader.tsx`:** keep fixed `h-10 shrink-0 border-b border-[var(--border-hairline)]` across every column.
- **`apps/console/src/components/shell/ColumnFooter.tsx`:**
  - Add consistent bottom bar height (`h-11 shrink-0 border-t border-[var(--border-hairline)]`) when rendered, matching `moduleColumnFooter` so bottom borders line up horizontally across adjacent columns whenever a footer is present.
  - When `alwaysShow` prop is true (used on the Module Column footer bar), render the `h-11` bar even for icon-only content.
- **`apps/console/src/components/shell/FourColumnShell.tsx`:**
  - Put `border-r border-[var(--sidebar-border)]` on the **Module Column `<section>` itself** (so its header, body, and footer share one crisp vertical seam with adjacent columns — remove duplicate `border-r` from `<nav>` inside `ActivityRail`).
  - **ALWAYS render `<ColumnHeader>`** on every visible column:
    - Module Column (always)
    - Module Nav Column (always when `showNav` — **remove** `{navHeader ? ... : null}`)
    - Module Workspace Column (always)
    - Module Sub Actions Column (always when `showSubActions` — **remove** `{subActionsHeader ? ... : null}`)
  - Every top bar now has an unbroken `border-b border-[var(--border-hairline)]` forming a single uniform header strip across the entire window.

### 2.3 Module Icon Column (`ActivityRail.tsx`) Layout + Move Profile & Theme to Settings
- **Header slot (`moduleColumnHeader`):** holds **only one icon** (`PanelLeft` Nav toggle) — keep exact existing behavior.
- **Body (`ActivityRail`):**
  - Top/middle scrollable `div`: pinned module icons (unchanged order/badges/active indicator).
  - Lower utility `div` separated with `mt-auto` space + subtle divider (`border-t border-[var(--border-hairline)]` or clean spacing): holds **ONLY** two icons (plus overflow if there are hidden modules, cleanly grouped inside Customize):
    1. **Customize toolbar** (`SlidersHorizontal` — opens `CustomizeRailDialog` / overflow popover showing any hidden modules + Customize action)
    2. **Settings** (`Settings` gear icon — opens `settings` module)
  - **REMOVE** the standalone `Profile` (`User`) popover and **REMOVE** the `Theme` (`Sun`/`Moon`) toggle button from `ActivityRail`!
- **Footer slot (`moduleColumnFooter`, rendered inside `FourColumnShell`'s `ColumnFooter`):**
  - Holds **ONLY the Noodlecup logo** (`icon128.png`, centered inside the `h-11` footer bar, active highlight when `activeModuleId === "about"`). Clicking opens the full-screen `about` workspace module.
- **Move Profile & Theme inside Settings:**
  - **Theme** already lives in `Settings → Appearance` (`AppearanceSection.tsx`) — keep it cleanly there (no duplication!).
  - **Profile** moves inside **Settings**: add a `"profile"` section (or prominent Profile card at the top of `Settings → General` + `settings/sections.ts` entry) displaying the exact honest provider-account summary (`readyProfiles.length` of `profiles.length` signed in, first signed-in `accountLabel`, and a clean button jumping straight to `Providers`). Keep `SettingsView.tsx` / `SettingsModule.tsx` prop types compatible and check all callers!

### 2.4 Dashboard, Git & Usage Nav Column → Reroute to Thread View
- In `apps/console/src/modules/registry.tsx`: set `hasThreadSidebar: true` for **`dashboard`**, **`usage`**, and **`git`**.
- In `apps/console/src/App.tsx`: verify that whenever `activeModule.hasThreadSidebar` is true (and it has no custom `renderNav`), `FourColumnShell` receives the exact **Thread Sidebar** (`<Sidebar ... />`) as `nav` (even when the thread list is empty — layout stays intact!).
- Clicking the top-left `PanelLeft` toggle (or `Ctrl/Cmd+B`) on Dashboard, Git, or Usage opens/closes the Thread Nav column smoothly without breaking the 4-column seam.

### 2.5 Inherited Nav & Sub Actions Widths Across Modules + Border Lock Icons
- **`apps/console/src/lib/shellLayoutPrefs.ts` (+ update `shellLayoutPrefs.test.ts`):**
  - Extend `ShellLayoutPrefs` (backwards-compatible with existing `version: 1` JSON!):
    ```ts
    export interface ShellLayoutPrefs {
      version: 1;
      /** Shared inherited widths carried across modules when switching. */
      sharedNavWidth: number;
      sharedSubActionsWidth: number;
      navLocked: boolean;
      subActionsLocked: boolean;
      /** Per-module open/closed state (widths inherit from sharedNavWidth/sharedSubActionsWidth). */
      modules: Record<string, ModuleShellLayout>;
    }
    ```
  - `getModuleShellLayout(prefs, moduleId)` returns the module's `navOpen` / `subActionsOpen`, paired with **`prefs.sharedNavWidth`** and **`prefs.sharedSubActionsWidth`** (clamped to min/max bounds). That guarantees moving from `chat` → `notes` → `vault` → `dashboard` → `about` **always inherits** the exact same Nav and Sub Actions widths!
  - `updateModuleShellLayout(prefs, moduleId, patch)` updates `sharedNavWidth` / `sharedSubActionsWidth` globally whenever resized (ignored when locked unless explicitly passed `force`), while still keeping `navOpen` / `subActionsOpen` per module.
  - Add pure helpers `setNavLocked(prefs, locked)` and `setSubActionsLocked(prefs, locked)`.
  - Defensive parsing: existing stored JSON without `sharedNavWidth`/`navLocked` falls back cleanly to defaults (`NAV_DEFAULT_WIDTH`, `SUB_ACTIONS_DEFAULT_WIDTH`, `false`, `false`).
- **`apps/console/src/components/shell/ColumnResizeHandle.tsx`:**
  - Accept optional `locked?: boolean` and `onToggleLock?: () => void`.
  - When `locked === true`: disable pointer drag and arrow-key resize (show `cursor-default` instead of `cursor-col-resize`).
  - Render a small, crisp, accessible **`Lock` / `Unlock` icon button** (`nc-no-drag`) mounted cleanly along the border edge (centered or near top/bottom below the header seam, `h-5 w-5 rounded-full border border-[var(--border-hairline)] bg-[var(--sidebar)]`, subtle on idle / visible on hover-focus / **always subtly visible when locked** with active foreground tint!).
- Wire `navLocked`, `subActionsLocked`, `onToggleNavLock`, and `onToggleSubActionsLock` through `FourColumnShell.tsx` and `App.tsx`.

---

## 3. Verification Criteria

1. `pnpm --filter @noodlecup/console typecheck` → exits 0
2. `pnpm --filter @noodlecup/console build` → exits 0 (only pre-existing chunk-size warning)
3. `pnpm vitest run apps/console` → ALL tests green (including updated `shellLayoutPrefs.test.ts` testing inheritance + lock behavior!)
4. Hardcoded hex grep over all changed/new files → **zero matches**
5. Native `<select` grep over `apps/console/src/` → **zero matches**
6. Clean commit on worktree branch (`git status --short` empty, do NOT push or merge into `main`).
