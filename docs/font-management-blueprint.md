# Noodlecup Font Management Blueprint (App vs. Workbench)

**Status:** Plan ready for execution (dispatched to `acp-opencode` / `nvidia/qwen/qwen4-35b-a3b`)
**Goal:** Add **separate font management** inside **Settings → General** for:
1. **App Components** — sidebar, activity rail, top bar, buttons, dialogs, menus, settings chrome.
2. **Workbench Components** — chat timeline, markdown prose, process loops, code/diff/terminal readback surfaces.

Each scope independently configures **font family**, **font size**, and **font color**, persists across reloads, applies live with zero reload, and preserves Noodlecup's strict 3-tone zinc dark/light defaults whenever left on "Theme default".

---

## 1. Architecture & CSS Tokens

Add optional override CSS custom properties (applied to `document.documentElement.style` only when customized, removed when reset to default so `.dark`/`.light` switching always works naturally):

| Token | Scope | Default (when unset) |
|---|---|---|
| `--nc-app-font-family` | App chrome | `var(--font-sans)` |
| `--nc-app-font-size` | App chrome | `13px` |
| `--nc-app-font-color` | App chrome | `var(--foreground)` |
| `--nc-workbench-font-family` | Chat / markdown / workbench | `var(--font-sans)` |
| `--nc-workbench-font-size` | Chat / markdown / workbench | `14px` |
| `--nc-workbench-font-color` | Chat / markdown / workbench | `var(--foreground)` |

Hook utility classes / base rules in `apps/console/src/index.css` (or `theme.css`) cleanly:
- `body` / `.nc-app-font` uses `var(--nc-app-font-family, var(--font-sans))` and `var(--nc-app-font-color, var(--foreground))` (with size applied cleanly via `--nc-app-font-size` without breaking Tailwind spacing).
- `.md-body` and `.nc-workbench-font` (used on chat timeline/workbench surfaces) read `var(--nc-workbench-font-family, var(--font-sans))`, `var(--nc-workbench-font-size, 14px)`, and `var(--nc-workbench-font-color, var(--foreground))`.
- Zero hardcoded hex defaults added to `theme.css` — theme-default ink stays pure OKLCH.

---

## 2. Pure Logic & Persistence (`apps/console/src/lib/fontPrefs.ts` + tests)

- Versioned `localStorage` key: `noodlecup:font-prefs` (`version: 1`).
- Schema:
  ```ts
  export interface FontScopePrefs {
    /** Font stack id from FONT_FAMILY_PRESETS, or "custom" with customFamily set. */
    family: string;
    /** Optional sanitized custom CSS font-family string when family === "custom". */
    customFamily: string;
    /** Pixel size (App: 11–18, Workbench: 11–22). */
    sizePx: number;
    /** Optional validated CSS color override (#rrggbb or null for theme default). */
    color: string | null;
  }
  export interface FontPrefs {
    version: 1;
    app: FontScopePrefs;
    workbench: FontScopePrefs;
  }
  ```
- Pure helpers (injectable storage for tests, never throws without DOM):
  - `sanitizeFontFamily(raw)` — strips `; { } < > \n \r` and quotes safely, bounded length.
  - `isValidColorOverride(raw)` — validates `#rrggbb` strictly (`null` allowed for theme default).
  - `clampFontSize(scope, px)` — App `[11, 18]`, Workbench `[11, 22]`.
  - `resolveFontFamilyCss(scopePrefs)` — returns safe CSS `font-family` stack.
  - `readFontPrefs(storage?)`, `writeFontPrefs(prefs, storage?)` (dispatches `CustomEvent("noodlecup:font-prefs-changed")`), `subscribeFontPrefs(cb)`.
  - `applyFontPrefsToRoot(prefs, rootEl?)` — sets/removes `--nc-app-*` and `--nc-workbench-*` inline CSS vars cleanly.
- Preset font families (`FONT_FAMILY_PRESETS`): `system`, `inter`, `sans-clean`, `jetbrains-mono`, `fira-code`, `sf-mono`, `serif`, `custom`.

---

## 3. UI Component (`apps/console/src/components/settings/FontSettingsSection.tsx`)

Self-contained card component using existing `Card`, `Button`, `Input`, and `@base-ui/react/select` directly (do **NOT** import the legacy native `<Select>` from `ui/input.js`!):
- **Two clear side-by-side (or stacked on narrow screens) scope panels:**
  - **App Components** (sidebar, top bar, menus, controls)
  - **Workbench Components** (chat prose, markdown, loops, diffs)
- Each panel contains:
  - Font family selector (Base UI dropdown) + conditional custom font-family `<Input>` when `"custom"` is selected.
  - Font size slider (`range`) + numeric `px` readout + step `−`/`+` buttons.
  - Font color control: **"Theme default"** button + subtle zinc/ink preset swatches + native `<input type="color">` picker + Reset color button.
  - Per-scope **Live preview** snippet.
  - Per-scope **Reset** button.
- Global **Reset all fonts** button in header.
- **Zero hardcoded hex colors in UI styles** (CSS vars only; hex values appear only as dynamic user-chosen color input values).

---

## 4. Scope & Parallel Safety

To minimize merge friction with `thr_ir396xxq79` (`acp-grok`, migrating `Select` inside `GeneralSection.tsx`) and `thr_m6pnsquc6b` (`pi`, editing `App.tsx`, `BrowserTab.tsx`, `UsageView.tsx`):
- **Allowed files:**
  - `apps/console/src/lib/fontPrefs.ts` (new)
  - `apps/console/src/lib/fontPrefs.test.ts` (new)
  - `apps/console/src/state/useFontPrefs.ts` (new)
  - `apps/console/src/components/settings/FontSettingsSection.tsx` (new)
  - `apps/console/src/components/settings/GeneralSection.tsx` (add **only** import + `<FontSettingsSection />` mount — do NOT touch the existing `Select` lines!)
  - `apps/console/src/theme.css` (additive `--nc-app-*` / `--nc-workbench-*` defaults only)
  - `apps/console/src/index.css` (wire `--nc-app-*` / `--nc-workbench-*` onto `body`, `.md-body`, `.nc-workbench-font`)
  - `apps/console/src/main.tsx` (call `applyFontPrefsToRoot(readFontPrefs())` before render)
  - `apps/console/src/components/Timeline.tsx` (add `nc-workbench-font` class on message container — 1-line edit)
- **Forbidden files:** `ui/select.tsx`, `ui/input.tsx`, `App.tsx`, `BrowserTab.tsx`, `RightPanel.tsx`, `UsageView.tsx`, `packages/**`, `apps/server/**`, `apps/extension/**`, `pnpm-lock.yaml`, `mobile` / `e4d1c47`.

---

## 5. Verification Required
1. `pnpm vitest run apps/console/src/lib/fontPrefs.test.ts`
2. `pnpm --filter @noodlecup/console typecheck && pnpm --filter @noodlecup/console build`
3. Confirm zero native `<select>` introduced (`grep -rn "<select" apps/console/src/components/settings/FontSettingsSection.tsx` empty).
4. `git status --short` clean; commit on worktree branch (do NOT push, do NOT merge into `main`).
