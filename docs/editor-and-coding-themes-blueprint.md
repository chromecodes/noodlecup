# Blueprint: Editor & Coding Themes (`Settings → Appearance`)

> Status: **Implemented**
> Scope: `apps/console/**` + this blueprint only (zero backend/DB/desktop/web changes).

## 1. Goal

Extend the console theme system beyond the four core modes (Dark / Light / Mono Dark /
Mono Light) with **VS Code**, **Cursor**, **Codex**, **Claude Code** and classic coding
palettes (**Dracula, Nord, Tokyo Night, Catppuccin, Gruvbox, One Dark, Solarized**) —
22 themes in total — built on the existing pure-OKLCH token architecture, a single
data-driven registry, live previews, and mathematical contrast verification.

## 2. Design

### 2.1 Single data-driven registry — `apps/console/src/lib/themeRegistry.ts` (new, pure, React-free)

- `ThemeDefinition`: `{ id, label, description, category, polarity, themeClass, family }`
  - `id: ThemeMode` — **the type is *derived* from the literal data list** (`as const satisfies`),
    so the union can never drift from the registry.
  - `category: "core" | "ide" | "coding"`; `polarity: "dark" | "light"`.
  - `themeClass: string | null` — `null` for plain `dark`/`light`, otherwise the extra root
    class (`theme-mono`, `theme-vscode`, `theme-cursor`, `theme-codex`, `theme-claude`,
    `theme-dracula`, `theme-nord`, `theme-tokyo-night`, `theme-catppuccin`, `theme-gruvbox`,
    `theme-one-dark`, `theme-solarized`).
  - `family` groups dark/light pairs (`default`, `mono`, `vscode`, `cursor`, `codex`,
    `claude`, `catppuccin`, `gruvbox`, `solarized`, …).
- Exports: `THEME_DEFINITIONS` (22), `THEME_MODES` (ids in catalog order, `"dark"` first),
  `DEFAULT_THEME_MODE`, `getThemeDefinition`, `THEME_ROOT_CLASSES` (every polarity class +
  every non-null `themeClass` — the *only* class list `applyThemeToElement` needs),
  `THEME_CATEGORIES` (ordered `core` / `ide` / `coding` + labels).
- `ThemeMode` is re-exported by `prefs.ts` (`export type { ThemeMode }`) so every existing
  `import type { ThemeMode } from "../lib/prefs.js"` keeps working with zero call-site churn.

### 2.2 `prefs.ts` derives everything from the registry (zero duplicated lists)

- `THEME_MODES`, `parseThemeMode` (unknown → `"dark"`), `themeRootClasses(mode)` =
  `[polarity, themeClass?]` (exact same output as before for the 4 core modes),
  `applyThemeToElement(el, mode)` toggles **every** class in `THEME_ROOT_CLASSES` —
  switching from any theme to any other theme leaves **zero stale `theme-*` classes**.
- `isLightThemeMode(mode)` = `getThemeDefinition(mode).polarity === "light"` — this
  automatically drives `FileIconThemeProvider`'s light/dark vscode-icons variant set for
  every light-polarity theme (incl. `vscode-light`, `catppuccin-latte`, …).
- Backwards compatibility preserved byte-for-byte: `"dark" | "light" | "mono-dark" |
  "mono-light"` ids, parse fallback, `themeRootClasses` output shape, localStorage key
  `noodlecup:theme`.

### 2.3 CSS — `apps/console/src/theme.css`

- The existing 4 blocks (`:root,.light`, `.dark`, `.light.theme-mono`, `.dark.theme-mono`)
  are preserved **verbatim**; 18 new blocks are appended after `.dark.theme-mono`:
  `.dark.theme-vscode`, `.light.theme-vscode`, `.dark.theme-cursor`, `.light.theme-cursor`,
  `.dark.theme-codex`, `.light.theme-codex`, `.dark.theme-claude`, `.light.theme-claude`,
  `.dark.theme-dracula`, `.dark.theme-nord`, `.dark.theme-tokyo-night`,
  `.dark.theme-catppuccin`, `.light.theme-catppuccin`, `.dark.theme-gruvbox`,
  `.light.theme-gruvbox`, `.dark.theme-one-dark`, `.dark.theme-solarized`,
  `.light.theme-solarized`.
- CSS cascade = inheritance for free: the root element carries e.g. `dark theme-dracula`;
  the theme block (specificity 0,2,0) overrides surfaces/borders/inks/statuses/switches,
  while every token it does **not** declare — crucially `--chart-*`, `--chart-branch-1..12`,
  `--scm-graph-*`, `--chart-*-dim`, `--radius`, font stacks — keeps the vibrant values from
  `.dark` / `:root,.light`. No new chart/graph overrides ⇒ graphs stay vibrant everywhere.
- Derived tokens that are `color-mix()` formulas over `var(--ink)`/`var(--primary)`/
  `var(--destructive)`/`var(--warning)` (`--state-hover`, `--state-active`, `--tree-guide`,
  `--surface-selected*`, `--surface-destructive*`, `--surface-warning*`, `--ring`,
  `--surface-scrim`, text tiers) re-resolve automatically; theme blocks additionally set
  the text tiers, `--surface-selected*`, `--surface-scrim` and `--state-*` explicitly for
  per-theme control.
- Every new block uses **pure `oklch()` literals / `var()` / `color-mix(in oklch, …)`** —
  zero `#hex`, `rgb()`, `hsl()` (grep-audited by tests; the 4 pre-existing blocks keep
  their historical literals untouched).
- Token names in new blocks are the exact base-block names (typos are a test failure:
  every declared var in a new block must exist in a base block).

### 2.4 Contrast invariants (mathematically verified in `themeRegistry.test.ts`)

For every registered theme, parsed from `theme.css` with `var()`/`color-mix()` resolution
against its polarity's base block (OKLCH lightness is linear under `color-mix`, so
`L(mix(A p%, B)) = p·L(A) + (1−p)·L(B)`):

- `|L(--foreground) − L(--background)| ≥ 0.55`, same vs `--canvas` and `--surface-raised`.
- `|L(--switch-thumb-on) − L(--switch-track-on)| ≥ 0.45` and same for the OFF pair.
- Palettes were authored to these bounds (a few authentic values — e.g. One Dark's
  `#abb2bf`-grade ink, Solarized's base0 ink, Catppuccin Latte's text — are nudged slightly
  darker/brighter to clear the bars; noted here for honesty).

### 2.5 Settings → Appearance UI — `AppearanceSection.tsx`

- `THEME_CHOICES` removed; rendering is data-driven from `THEME_DEFINITIONS`, grouped by
  `THEME_CATEGORIES` (`Core`, `IDE & AI Styles`, `Coding Themes`).
- Polarity segmented filter **All / Dark / Light** (button group, zero native `<select>`).
- `SurfacePreview` upgraded: canvas + raised card + selection hint
  (`--surface-selected` / `--surface-selected-border`) + Primary/Secondary pills + four
  live accent dots (`--primary`, `--success`, `--warning`, `--destructive`) — scoped with
  `themeRootClasses(mode).join(" ")` so previews render the real tokens.
- Clicking a card applies + persists instantly (`noodlecup:theme`), updates
  `FileIconThemeProvider` variants automatically via `isLightThemeMode`.
- Icons are a small category/polarity → lucide mapping in the component (UI concern);
  the registry stays pure data.

### 2.6 Checked, no changes needed

- `App.tsx` — `applyThemeToElement(document.documentElement, theme)` already re-applies on
  every theme change; with the new toggle-set it clears stale classes automatically.
- `VaultClusterGraph.tsx` — already redraws on `html` class `MutationObserver`.
- `index.html` — static `class="dark"` is only the pre-paint default; App re-applies the
  persisted theme on mount. No inline theme script exists to extend.
- `FileIconThemeProvider.tsx` — already derives light/dark icon variants from
  `isLightThemeMode`.

## 3. Theme catalog (22)

| id | category | polarity | themeClass | family |
|---|---|---|---|---|
| `dark` | core | dark | `null` | `default` |
| `light` | core | light | `null` | `default` |
| `mono-dark` | core | dark | `theme-mono` | `mono` |
| `mono-light` | core | light | `theme-mono` | `mono` |
| `vscode-dark` / `vscode-light` | ide | dark/light | `theme-vscode` | `vscode` |
| `cursor-dark` / `cursor-light` | ide | dark/light | `theme-cursor` | `cursor` |
| `codex-dark` / `codex-light` | ide | dark/light | `theme-codex` | `codex` |
| `claude-dark` / `claude-light` | ide | dark/light | `theme-claude` | `claude` |
| `dracula` | coding | dark | `theme-dracula` | `dracula` |
| `nord` | coding | dark | `theme-nord` | `nord` |
| `tokyo-night` | coding | dark | `theme-tokyo-night` | `tokyo-night` |
| `catppuccin-mocha` / `catppuccin-latte` | coding | dark/light | `theme-catppuccin` | `catppuccin` |
| `gruvbox-dark` / `gruvbox-light` | coding | dark/light | `theme-gruvbox` | `gruvbox` |
| `one-dark` | coding | dark | `theme-one-dark` | `one-dark` |
| `solarized-dark` / `solarized-light` | coding | dark/light | `theme-solarized` | `solarized` |

## 4. Tests & verification

- `themeRegistry.test.ts` (new): id uniqueness; well-formed `themeClass`; every category +
  polarity populated; registry↔CSS cross-audit (selector existence per polarity, zero
  hex/rgb/hsl in new blocks, no orphan/typo var names); the §2.4 contrast math.
- `prefs.test.ts` (updated): every registered mode round-trips `readThemePref`;
  `parseThemeMode` compat + fallbacks; `themeRootClasses` exact outputs + registry
  consistency; `applyThemeToElement` switches across **all 22** themes with **zero stale
  `theme-*` classes**; `isLightThemeMode` matches polarity for every theme.
- Gates: `pnpm -r build`, `pnpm -r typecheck`, `pnpm vitest run apps/console`, static grep
  audit (hex/rgb/hsl, native `<select>`, `window.confirm`, SQL, secrets).
