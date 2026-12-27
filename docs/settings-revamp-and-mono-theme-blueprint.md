# Blueprint: Settings UI Revamp + Monochromatic Theme (`mono-dark` / `mono-light`)

Branch: `t3/complete-settings-ui-revamp` · Base: `728c307` · Console only, zero SQL, zero DB migrations.

## Goals

1. **Monochromatic theme** — two new zero-chroma OKLCH themes selectable in Settings → Appearance, persisted via the existing `noodlecup:theme` localStorage key, applied as a `theme-mono` class on `<html>` alongside `dark` / `light`.
2. **Settings UI revamp** — shared layout primitives, grouped data-driven navigation, and a calmer, flatter, more legible presentation of all 15 sections with **zero feature loss**.

## Part 1 — Theme system

### Tokens & prefs (`apps/console/src/lib/prefs.ts`)

- `ThemeMode = "dark" | "light" | "mono-dark" | "mono-light"`.
- `readThemePref()` accepts all four values; unknown/corrupt storage falls back to `"dark"` (backwards compatible — old keys keep working).
- New pure helper `themeRootClasses(mode): string[]`:
  - `dark` → `["dark"]`, `light` → `["light"]`
  - `mono-dark` → `["dark", "theme-mono"]`, `mono-light` → `["light", "theme-mono"]`
- `App.tsx` applies the classes via the helper (one minimal effect change) and exposes `onSetTheme(mode)` on `ModuleContext` next to the existing `onToggleTheme` (Sidebar toggle button untouched).

### `.theme-mono` palettes (`apps/console/src/theme.css`) — pure OKLCH, zero chroma

| Token group | `.light.theme-mono` | `.dark.theme-mono` |
|---|---|---|
| canvas / background | `oklch(0.97 0 0)` | `oklch(0.125 0 0)` |
| raised card | `oklch(1 0 0)` | `oklch(0.175 0 0)` |
| recessed | `oklch(0.945 0 0)` | `oklch(0.145 0 0)` |
| border / hairline / input | `0.80 / 0.86 / 0.76` | `0.36 / 0.29 / 0.38` |
| primary / primary-fg / ring / file-accent | `0.14 / 0.98 / 0.28 / 0.22` | `0.93 / 0.11 / 0.78 / 0.88` |
| selection | primary 8% mix, selected-border `0.62` | primary 11% mix, selected-border `0.48` |
| status | neutral-tinted destructive / warning / success, restrained chroma, legible on canvas | same approach for dark |

Also: a new `--border-strong` token on all four theme variants (crisper edges for `Button` secondary/outline and `Input`), modest dark-theme border lift, `Button` secondary/outline get visible borders + hover border emphasis, `Card` uses `--border`, `Input` keeps a crisp border + `focus-visible` ring on all themes.

### Appearance section

4-card selector grid (Dark / Light / Mono Dark / Mono Light); each `SurfacePreview` renders a real mini primary button, secondary button, raised card and border **inside the target theme classes** so previews are accurate. Rail-badges preference moves into a `SettingsGroup` / `SettingsRow`.

## Part 2 — Settings revamp

### New shared primitives (`components/settings/SettingsPrimitives.tsx`)

- `SettingsGroup` — uppercase micro title + optional description + rounded bordered container with `divide-y` rows.
- `SettingsRow` — spacious `px-4 py-3.5 gap-4` row: title / description / meta left, actions right; wraps on narrow widths.
- `SettingsField` — vertical label / hint / control layout.
- `SettingsEmptyState` — dashed calm empty state with icon, title, description, optional CTA.
- `SettingsToolbar` — consistent search / filter / primary-action bar for list-heavy sections.
- `SettingsPageHeader` — title, one-line description, hairline separator.
- `SettingsSwitchRow` refactored to wrap `SettingsRow` (zero duplication).

Pure group helpers live in `lib/settingsGroups.ts` with colocated tests.

### Grouped navigation (data-driven, Rule #8)

`sections.ts` gains `group: "workspace" | "agents" | "system" | "preferences"` per section plus a `SETTINGS_GROUPS` registry:

- **Workspace** — General, Profile, Threads, Memory
- **Agents & Tools** — Providers, Tools, Plugins, Secrets
- **Infrastructure** — Connections, Databases & Services, Automations
- **Preferences** — Appearance, Keyboard, Updates, Help & Community

`SettingsNavList` renders uppercase group headings from the registry (no if/switch chains), a quick-filter search input, and a crisp active state (`--surface-selected` + `--surface-selected-border`).

### Section revamp

- Focused form pages (`max-w-3xl`): General, Profile, Appearance, Keyboard, Updates, Help, FontSettings, Threads.
- List/management pages: Providers (full-width master-detail kept), Tools (+ McpExposeCard, McpOauthClientsCard), Plugins, Secrets, Connections (+ MeshCard), Services (+ ProcessesCard), Automations, Memory (`max-w-4xl`).
- Every section: nested bordered boxes flattened into `SettingsGroup` + `SettingsRow` dividers, primary actions `variant="default"`, secondary actions visibly bordered, hints concise (`text-xs` / `text-[11px]`), uniform `space-y-6`.

**Known justified exception:** `FontSettingsSection.tsx` keeps its functional canvas color-resolution sentinel (`rgb(254, 253, 252)` used to detect rejected CSS colors) — it is a detection mechanism, not a styled UI color.

## Excluded files (parallel agent owns them)

`lib/fileLinks*`, `lib/fileIcons`, `FileReferenceLink`, `markdown/MarkdownRenderer`, `panel/FilesTab`, `Timeline`, `index.css`, `apps/server/src/runtime/open-in-app*`. `App.tsx` touched only for theme class application + `onSetTheme` wiring.

## Verification

1. `pnpm -r build`, `pnpm -r typecheck`, `pnpm vitest run apps/console`
2. New tests: `lib/prefs.test.ts` (4 modes, corrupt-storage fallback, exact class lists), `lib/settingsGroups.test.ts` + `components/settings/sections.test.ts` (every section in exactly one valid group, no orphans/duplicates).
3. Grep audit on touched files: no hex/rgb/hsl styling, no native `<select>`, no `window.confirm`, no SQL.
4. `git status -s` empty after commit; no push, no merge, held branches untouched.
