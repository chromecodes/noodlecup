# Noodlecup Global UI, Keyboard-First Frameless Shell, Landing Page & Notes UX Blueprint

**Status:** Approved & ready for execution (zero overlap split: `opencode/muse` + `pi/qwen`)
**Targets:** Arch/Omarchy tiling WMs (keyboard-first, frameless drag top bar), universal 4-column uniformity, self-hosted + Vercel-ready product landing page (`apps/web/`), frictionless Google-Keep-simple Notes UX.

---

## 1. Locked-In Decisions (2026-12-23)

1. **Landing page lives in this monorepo at `apps/web/`** (Vercel Root Directory: `apps/web`, static output `apps/web/dist/`).
2. **Clicking the bottom-left Noodlecup logo opens the landing page hosted inside the app** (works offline inside Electron & web app via `/welcome` or a built-in module/route; also deploys identically to Vercel!).
3. **Frameless Electron window keyboard shortcuts** (chosen to avoid Arch/Hyprland/Omarchy `Super+Q` / `Super+F` / `Alt+F4` conflicts):
   - **`Ctrl+Shift+M`** — Minimize window
   - **`F11`** — Toggle maximize / fullscreen
   - **`Ctrl+Shift+Q`** — Close window
   - Existing: `Ctrl/Cmd+B` (Module Nav Column), `Ctrl/Cmd+J` (Module Sub Actions Column), `Ctrl/Cmd+1..9` (modules), `Ctrl+Shift+R` (dev reload), `Ctrl+Shift+I` (DevTools).
4. **Universal vs. Notes-only header/footer rules:**
   - **Title in Module Workspace Column header = UNIVERSAL** (removed from Module Nav Column header across modules; in Chat, thread name sits on the left of Module Workspace header).
   - **Search in Module Nav Column footer = NOTES ONLY** (test there first before rolling out elsewhere).
5. **Notes new-note UX:** zero Save button, zero Close button (auto-save silently), non-selectable chrome, zero borders & zero focus overlays, title sits above note body, remove bordered `<Textarea>` and fill the entire writing space; **hide checklist UI for now** (leave DB column intact for later).

---

## 2. Dispatch A — `opencode/muse` (Global UI Shell + Frameless Electron + `apps/web/` Landing Page)

### Scope (Allowed files)
- `apps/desktop/src/main.ts`, `apps/desktop/src/preload.ts`, `apps/desktop/src/desktop-types.ts`
- `apps/console/src/components/shell/{FourColumnShell,ColumnHeader,ColumnFooter,ColumnResizeHandle}.tsx`
- `apps/console/src/components/ActivityRail.tsx`
- `apps/console/src/components/RightPanel.tsx` (universal Sub Actions host + open any module!)
- `apps/console/src/components/WorkspaceTopBar.tsx` (align height/drag cleanly)
- `apps/console/src/App.tsx` (wire corner toggles, shortcuts, universal Sub Actions fallback, `/welcome` or internal landing view)
- `apps/console/src/index.css` (utility `.nc-drag-region` / `.nc-no-drag` CSS rules)
- `apps/console/src/components/settings/KeyboardSection.tsx` (document new `Ctrl+Shift+M`, `F11`, `Ctrl+Shift+Q` shortcuts!)
- `apps/web/**` (brand-new clean static landing page workspace `@noodlecup/web`, Vite + Tailwind v4 / 3-tone zinc tokens + Noodlecup logo, `vercel.json`, `README.md`)
- `apps/server/src/app.ts` (optional: mount `apps/web/dist/` at `/site` or `/welcome` when present, zero change to existing routes/tests!)
- `pnpm-lock.yaml` (only if workspace linking requires it)

### Forbidden files (owned by `pi/qwen`!)
- `apps/console/src/components/modules/NotesView.tsx`
- `apps/console/src/components/modules/VaultView.tsx`
- `apps/console/src/components/modules/ui-guide/**`
- `apps/console/src/components/modules/SettingsModule.tsx`
- `apps/console/src/components/settings/SettingsView.tsx`
- `apps/console/src/lib/notes.ts` (+ test)

### Exact deliverables
1. **Frameless draggable Electron window + keyboard controls:**
   - `apps/desktop/src/main.ts`: `frame: false` (keep `Menu.setApplicationMenu(null)`, `autoHideMenuBar: true`, `setMenuBarVisibility(false)`), IPC handlers `window:minimize`, `window:toggle-maximize`, `window:close`, `window:is-maximized`, and keyboard handling in `before-input-event` for **`Ctrl+Shift+M`**, **`F11`**, **`Ctrl+Shift+Q`** (also works when focused inside a native `WebContentsView`!).
   - Double-click on `.nc-drag-region` toggles maximize in Electron.
   - All buttons, inputs, links, tabs, resize handles inside Top Bars get `.nc-no-drag` (`-webkit-app-region: no-drag`).
   - Clickable min/max/close buttons intentionally deferred (keyboard-only for now per user spec).
2. **Uniform fixed-height Top Bar (`h-10` / `40px`):**
   - `ColumnHeader.tsx` uses a single shared fixed height (`h-10 shrink-0`) across **all 4 columns** so even though each column owns an independent header, the horizontal seam aligns pixel-for-pixel across the entire window!
   - Draggable (`nc-drag-region`) when running inside Electron; clickable children `nc-no-drag`.
3. **Exact corner toggle placement:**
   - **Top-left corner (Module Column Top Bar):** Hide/Show **Module Nav Column** (`PanelLeft`, `Ctrl/Cmd+B`).
   - **Top-right corner:** Hide/Show **Module Sub Actions Column** (`PanelRight`, `Ctrl/Cmd+J`) — sits on the right end of **Module Sub Actions Column Top Bar** when visible, and automatically moves onto the **right end of Module Workspace Column Top Bar** when Sub Actions is collapsed/hidden!
   - **Left of Module Workspace Column Top Bar:** in Chat, displays the active thread name clearly (matching the universal rule).
4. **Universal Module Sub Actions Column:**
   - Usable in **every** module (not just Chat!).
   - Default/inherited tab displays the active module's own Sub Actions / contextual info (e.g., module description, active item info, slot metadata).
   - `+` / switcher menu lets the user open **any registered module** inside the Sub Actions column side-by-side (reusing `ModuleTab` / module registry, keeping `RightPanel` for Chat's rich tabs!).
5. **Module Column Footer exact bottom-up order:**
   - Bottom-most: **Noodlecup Logo** (`icon128.png` / crisp N mark) — clicking opens the **product landing page hosted inside the app** (modal/overlay or embedded `/site` route, Escape closes back cleanly!).
   - Above logo: **Gear icon** (`Settings`) — opens Settings module.
   - Above gear: **Profile icon** (`User`) — opens User profile / Settings → Providers (or compact profile popover with quick links to Providers & Settings).
   - Move `theme` toggle cleanly into Settings → Appearance or the overflow menu (or above Profile icon if space stays calm — keep bottom 3 strictly **Profile → Gear → Logo**!).
6. **Clean Product Landing Page (`apps/web/`):**
   - Minimal, calm, high-taste 3-tone zinc (`950/900/850` + soft white) static site using the **exact Noodlecup logo** and real capabilities (multi-harness switching, native `WebContentsView` + viewports, real `xterm.js` PTY, 4-column keyboard-first shell, Notes, Vault, UI Guide, optional MV3 extension).
   - Builds cleanly to `apps/web/dist/` (`vite build`), includes `vercel.json` for 1-click Vercel deploy (`Root Directory: apps/web`).
   - Hosted inside the app (served at `/site` or bundled/opened cleanly inside the app when clicking the bottom-left Noodlecup logo — zero broken external links!).

---

## 3. Dispatch B — `pi/qwen` (Module UI Changes: Universal Title Rule + Frictionless Notes UX)

### Scope (Allowed files — ZERO overlap with `opencode/muse`!)
- `apps/console/src/components/modules/NotesView.tsx`
- `apps/console/src/components/modules/VaultView.tsx`
- `apps/console/src/components/modules/ui-guide/UiGuideView.tsx`
- `apps/console/src/components/modules/SettingsModule.tsx`
- `apps/console/src/components/settings/SettingsView.tsx`
- `apps/console/src/lib/notes.ts` (+ `notes.test.ts` if helper added)

### Forbidden files (owned by `opencode/muse`!)
- `apps/desktop/**`, `apps/web/**`, `apps/server/**`, `apps/console/src/components/shell/**`, `apps/console/src/components/ActivityRail.tsx`, `apps/console/src/components/RightPanel.tsx`, `apps/console/src/components/WorkspaceTopBar.tsx`, `apps/console/src/App.tsx`, `apps/console/src/index.css`, `packages/**`.

### Exact deliverables
1. **Universal rule — Remove title from Module Nav Column header, move to Module Workspace Column header:**
   - Apply cleanly in **Notes**, **Vault**, **UI Guide**, and **Settings** (keep Nav section clean & calm — no redundant title sitting in the Nav header!).
   - Keep `h-10` / uniform header alignment intact.
2. **Notes-only rule — Search moved to Module Nav Column Footer Bar:**
   - Move the Notes search input out of the Workspace area into the **Module Nav Column Footer Bar**. (Do **NOT** move Vault or UI Guide search — user wants to test this pattern in Notes first!)
3. **Notes new-note UX — completely frictionless (Google Keep / plain paper):**
   - **No Save button, no Close button:** auto-saves silently via debounced save on change + flush on blur / switching notes / unmount (pure helper in `lib/notes.ts` with tests if helpful).
   - **No selectable chrome / no card borders / no focus rings or overlays** on the new/active note canvas.
   - **Title sits directly on top above the note body** (borderless, outline-none, clean larger typography).
   - **Remove the bordered `<Textarea>` box** — use a borderless, auto-expanding / full-height plain writing surface (`outline-none border-0 bg-transparent ring-0 focus:ring-0 focus-visible:ring-0 shadow-none`) making use of the entire available workspace area!
   - **Hide checklist UI for now** (remove/hide the checklist toggle & button; keep DB column & domain types untouched so adding checklists back later needs zero migration!).
4. **Keep existing hygiene:** zero hardcoded hex colors, zero native `<select>`, keep all `vitest` tests green!

---

## 4. Verification Required (Both Agents)
- `opencode/muse`: `pnpm -r build && pnpm -r typecheck && pnpm test`, hex grep zero, native `<select>` grep zero, verify `apps/web/dist/index.html` builds cleanly, clean commit on worktree branch.
- `pi/qwen`: `pnpm --filter @noodlecup/console typecheck && pnpm --filter @noodlecup/console build && pnpm vitest run apps/console/src/lib/notes.test.ts`, hex grep zero, native `<select>` grep zero, clean commit on worktree branch.
