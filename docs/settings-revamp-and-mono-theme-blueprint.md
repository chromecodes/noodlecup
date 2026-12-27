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

## Addendum — high-contrast switch tokens + theme-isolated chart palette

Follow-up on `a6f4534`: two mono-theme regressions to fix without touching UI chrome.

### A1. Shared `<Switch />` primitive (`components/ui/switch.tsx`)

One accessible pill switch (`role="switch"`, `aria-checked`, `onCheckedChange`, optional
`ariaLabel`/`title`/`disabled`, `size: "sm" | "md"`) replacing every duplicated inline
`role="switch"` implementation. It consumes **dedicated switch tokens** (never `--primary`
/ `--surface-recessed` / `--popover`, which collapse to near-identical lightness under
`.theme-mono`):

| Token | `:root`/`.light` | `.dark` | `.light.theme-mono` | `.dark.theme-mono` |
|---|---|---|---|---|
| `--switch-track-off` | `oklch(0.87 0.004 286.3)` | `oklch(0.32 0.006 286)` | `oklch(0.88 0 0)` | `oklch(0.30 0 0)` |
| `--switch-border-off` | `oklch(0.70 0.005 286.1)` | `oklch(0.44 0.007 286)` | `oklch(0.70 0 0)` | `oklch(0.46 0 0)` |
| `--switch-track-on` | `oklch(0.40 0.19 262.9)` | `oklch(0.701 0.139 262.1)` (≈ #6e9df5) | `oklch(0.17 0 0)` | `oklch(0.93 0 0)` |
| `--switch-thumb-off` | `oklch(0.30 0.006 285.9)` | `oklch(0.93 0.003 286)` | `oklch(0.20 0 0)` | `oklch(0.92 0 0)` |
| `--switch-thumb-on` | `oklch(0.985 0.001 286)` | `oklch(0.07 0.01 262)` | `oklch(0.98 0 0)` | `oklch(0.12 0 0)` |

Required `|L_thumb − L_track| ≥ 0.55` in **every** state × theme:
light ON `0.585` / OFF `0.570`; dark ON `0.631` / OFF `0.610`; mono-light ON `0.810` /
OFF `0.680`; mono-dark ON `0.810` / OFF `0.620`.

Consumers: `SettingsSwitchRow`, `AutomationsSection`, `MeshCard` (×3), `PluginsSection`,
`ServicesSection`, `ToolsSection`, `ConnectionsSection`, `AppearanceSection`/`UpdatesSection`
(if switch markup exists), plus non-settings pill toggles `CustomizeRailDialog`,
`TtsSettingsSection`, `panel/LogsTab`. `Sidebar` `FilterToggle` keeps its checkbox-styled
affordance (not a pill switch, no duplication).

### A2. Theme-isolated chart palette (`--chart-*`)

`.theme-mono` must keep UI chrome graphite while **every graph keeps its exact original
vibrant colors**. Chart colors therefore never reference `--primary`/`--warning`/
`--success`/`--destructive` (mono-overridden); they get dedicated tokens defined as
concrete OKLCH literals (round-trip verified against the original hexes) and are
**explicitly re-declared identical** inside both `.theme-mono` blocks:

| Token | light (and `.light.theme-mono`) | dark (and `.dark.theme-mono`) |
|---|---|---|
| `--chart-primary` | `oklch(0.546 0.215 262.9)` (= #2563eb) | `oklch(0.701 0.139 262.1)` (= #6e9df5) |
| `--chart-warning` | `oklch(0.6658 0.1574 58.32)` (= #d97706) | `oklch(0.7686 0.1647 70.08)` (= #f59e0b) |
| `--chart-success` | `oklch(0.627 0.170 149.2)` (= #16a34a) | `oklch(0.723 0.192 149.6)` (= #22c55e) |
| `--chart-destructive` | `oklch(0.577 0.215 27.3)` (= #dc2626) | `oklch(0.637 0.208 25.3)` (= #ef4444) |
| `--chart-file-accent` | `oklch(0.546 0.215 262.9)` (= #2563eb) | `oklch(0.729 0.127 261.4)` (= #7aa7f7) |
| `--chart-muted` | `oklch(0.436 0.0045 286)` (= light muted-fg) | `oklch(0.72 0.004 286)` |
| `--chart-{primary,success,warning}-dim` | `color-mix(in oklch, var(--chart-*) 45%, var(--chart-muted))` (pinned inputs — mono cannot alter them) | same |

Consumers (series colors only; grid/axis/tooltip chrome stays on theme tokens):
`lib/usageAnalytics.ts` (`TOKEN_MIX_SEGMENT_COLORS`, `COST_MIX_PALETTE`),
`UsageTrendChart.tsx` (strokes, gradient stops, dots), `UsageHeatmap.tsx` (tier
color-mixes), `UsageHeroCard.tsx` (provider share bars), `QuotaBar` via
`quotaToneBarClass` in `lib/quotaSummary.ts` (bar fill only; text/badge tones stay
chrome), `LoopAnalysisDialog.tsx` (step/token-composition `Bar` series),
`markdown/ChartBlock.tsx` (Recharts series palette). Status dots/badges/text outside
graphs deliberately stay on `--status` tokens (mono keeps them restrained).

### Verification (addendum)

1. `pnpm -r build`, `pnpm -r typecheck`, `pnpm vitest run apps/console`
   (update `quotaSummary.test.ts` bar-class expectations to `--chart-*`).
2. Grep audits: zero hex/rgb/hsl in touched `.ts`/`.tsx` and new `theme.css` lines;
   `role="switch"` under `components/settings/` only via `SettingsSwitchRow`/`<Switch />`;
   usage charts reference `--chart-*`, never mono-overridden status tokens; zero native
   `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`.
3. Commit on the worktree branch only; no push, no merge, held branches untouched.

## Verification

1. `pnpm -r build`, `pnpm -r typecheck`, `pnpm vitest run apps/console`
2. New tests: `lib/prefs.test.ts` (4 modes, corrupt-storage fallback, exact class lists), `lib/settingsGroups.test.ts` + `components/settings/sections.test.ts` (every section in exactly one valid group, no orphans/duplicates).
3. Grep audit on touched files: no hex/rgb/hsl styling, no native `<select>`, no `window.confirm`, no SQL.
4. `git status -s` empty after commit; no push, no merge, held branches untouched.
