/**
 * Single source of truth for every console theme (color mode).
 *
 * Pure, React-free data + tiny derivations (extracted verbatim from
 * `apps/console/src/lib/themeRegistry.ts`; console re-export shim lands
 * post-merge). `prefs.ts` derives its mode list,
 * parsing, root classes and light/dark polarity directly from this registry,
 * and `theme.css` declares one `.dark.theme-*` / `.light.theme-*` token block
 * per registered `themeClass` — both directions are cross-audited by
 * `themeRegistry.test.ts`.
 */

export type ThemePolarity = "dark" | "light";
export type ThemeCategory = "core" | "ide" | "coding";

/** Shape of one registry entry (id is narrowed to the literal union below). */
interface ThemeDefinitionSpec {
  /** Stable id persisted in `localStorage["noodlecup:theme"]`. */
  readonly id: string;
  /** User-facing name in Settings → Appearance. */
  readonly label: string;
  /** Concise one-line hint shown under each preview card. */
  readonly description: string;
  /** Selector group the theme appears under in Settings. */
  readonly category: ThemeCategory;
  /** Surface polarity — drives `isLightThemeMode` (file icon variants, …). */
  readonly polarity: ThemePolarity;
  /** Extra root class from `theme.css`; `null` for the plain dark/light themes. */
  readonly themeClass: string | null;
  /** Short group id pairing dark/light variants of one palette. */
  readonly family: string;
}

const THEME_DEFINITION_SPECS = [
  // ---- Core (the original four; ids & behavior preserved verbatim) ----
  {
    id: "dark",
    label: "Core Dark",
    description: "Zinc 950 workspace, zinc 900 surfaces, soft white ink.",
    category: "core",
    polarity: "dark",
    themeClass: null,
    family: "default",
  },
  {
    id: "light",
    label: "Core Light",
    description: "The same three-tone hierarchy mirrored in zinc 100 / zinc 50.",
    category: "core",
    polarity: "light",
    themeClass: null,
    family: "default",
  },
  {
    id: "mono-dark",
    label: "Mono Dark",
    description: "Zero-chroma graphite on deep charcoal — pure ink & paper.",
    category: "core",
    polarity: "dark",
    themeClass: "theme-mono",
    family: "mono",
  },
  {
    id: "mono-light",
    label: "Mono Light",
    description: "Pure neutral paper with crisp graphite ink and edges.",
    category: "core",
    polarity: "light",
    themeClass: "theme-mono",
    family: "mono",
  },
  // ---- IDE & AI styles ----
  {
    id: "vscode-dark",
    label: "VS Code Dark",
    description: "Dark Modern charcoal with the classic IDE blue accent.",
    category: "ide",
    polarity: "dark",
    themeClass: "theme-vscode",
    family: "vscode",
  },
  {
    id: "vscode-light",
    label: "VS Code Light",
    description: "Light Modern paper with crisp IDE blue accents.",
    category: "ide",
    polarity: "light",
    themeClass: "theme-vscode",
    family: "vscode",
  },
  {
    id: "cursor-dark",
    label: "Cursor Dark",
    description: "Deep blue-graphite obsidian with a cool slate-indigo accent.",
    category: "ide",
    polarity: "dark",
    themeClass: "theme-cursor",
    family: "cursor",
  },
  {
    id: "cursor-light",
    label: "Cursor Light",
    description: "Crisp cool off-white with a refined slate-blue accent.",
    category: "ide",
    polarity: "light",
    themeClass: "theme-cursor",
    family: "cursor",
  },
  {
    id: "codex-dark",
    label: "Codex Dark",
    description: "Ink-black obsidian with a crisp teal-emerald accent.",
    category: "ide",
    polarity: "dark",
    themeClass: "theme-codex",
    family: "codex",
  },
  {
    id: "codex-light",
    label: "Codex Light",
    description: "Clean paper, dark ink, and a subtle emerald accent.",
    category: "ide",
    polarity: "light",
    themeClass: "theme-codex",
    family: "codex",
  },
  {
    id: "claude-dark",
    label: "Claude Dark",
    description: "Warm charcoal-umber with the signature terracotta accent.",
    category: "ide",
    polarity: "dark",
    themeClass: "theme-claude",
    family: "claude",
  },
  {
    id: "claude-light",
    label: "Claude Light",
    description: "Warm parchment, espresso ink, terracotta accents.",
    category: "ide",
    polarity: "light",
    themeClass: "theme-claude",
    family: "claude",
  },
  // ---- Classic coding palettes ----
  {
    id: "dracula",
    label: "Dracula",
    description: "Slate-violet surfaces, lavender primary, pink & cyan accents.",
    category: "coding",
    polarity: "dark",
    themeClass: "theme-dracula",
    family: "dracula",
  },
  {
    id: "nord",
    label: "Nord",
    description: "Arctic polar-night blues with a frost-cyan primary.",
    category: "coding",
    polarity: "dark",
    themeClass: "theme-nord",
    family: "nord",
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    description: "Deep midnight indigo with an electric blue primary.",
    category: "coding",
    polarity: "dark",
    themeClass: "theme-tokyo-night",
    family: "tokyo-night",
  },
  {
    id: "catppuccin-mocha",
    label: "Catppuccin Mocha",
    description: "Warm cozy mocha base with a pastel mauve primary.",
    category: "coding",
    polarity: "dark",
    themeClass: "theme-catppuccin",
    family: "catppuccin",
  },
  {
    id: "catppuccin-latte",
    label: "Catppuccin Latte",
    description: "Soft latte paper with a rich mauve primary.",
    category: "coding",
    polarity: "light",
    themeClass: "theme-catppuccin",
    family: "catppuccin",
  },
  {
    id: "gruvbox-dark",
    label: "Gruvbox Dark",
    description: "Retro warm grays with an amber-ochre primary.",
    category: "coding",
    polarity: "dark",
    themeClass: "theme-gruvbox",
    family: "gruvbox",
  },
  {
    id: "gruvbox-light",
    label: "Gruvbox Light",
    description: "Warm cream parchment with a rust-ochre primary.",
    category: "coding",
    polarity: "light",
    themeClass: "theme-gruvbox",
    family: "gruvbox",
  },
  {
    id: "one-dark",
    label: "One Dark",
    description: "Atom's slate surfaces with a crisp sky-blue primary.",
    category: "coding",
    polarity: "dark",
    themeClass: "theme-one-dark",
    family: "one-dark",
  },
  {
    id: "solarized-dark",
    label: "Solarized Dark",
    description: "Classic teal-navy bases with precision-tuned hues.",
    category: "coding",
    polarity: "dark",
    themeClass: "theme-solarized",
    family: "solarized",
  },
  {
    id: "solarized-light",
    label: "Solarized Light",
    description: "Warm cream base with the classic solarized hues.",
    category: "coding",
    polarity: "light",
    themeClass: "theme-solarized",
    family: "solarized",
  },
] as const satisfies readonly ThemeDefinitionSpec[];

/** Every valid theme id, derived from the registry — the union can never drift. */
export type ThemeMode = (typeof THEME_DEFINITION_SPECS)[number]["id"];

/** Public registry entry. */
export interface ThemeDefinition extends ThemeDefinitionSpec {
  readonly id: ThemeMode;
}

/** All themes, in catalog order (Core → IDE & AI → Coding). */
export const THEME_DEFINITIONS: readonly ThemeDefinition[] = THEME_DEFINITION_SPECS;

/** All valid mode ids, in catalog order. */
export const THEME_MODES: readonly ThemeMode[] = THEME_DEFINITIONS.map((theme) => theme.id);

/** Fallback mode for corrupt/missing prefs. */
export const DEFAULT_THEME_MODE: ThemeMode = "dark";

/** Ordered selector groups for Settings → Appearance. */
export const THEME_CATEGORIES: ReadonlyArray<{ id: ThemeCategory; label: string }> = [
  { id: "core", label: "Core" },
  { id: "ide", label: "IDE & AI Styles" },
  { id: "coding", label: "Coding Themes" },
];

/**
 * Every class `applyThemeToElement` must manage: both polarity classes plus
 * each non-null `themeClass`. Toggling exactly this set guarantees switching
 * between any two themes leaves zero stale `theme-*` classes behind.
 */
export const THEME_ROOT_CLASSES: readonly string[] = [
  ...new Set(
    THEME_DEFINITIONS.flatMap((theme) =>
      theme.themeClass ? [theme.polarity, theme.themeClass] : [theme.polarity],
    ),
  ),
];

/** Registry entry for `mode`; unknown ids fall back to the default theme. */
export function getThemeDefinition(mode: ThemeMode): ThemeDefinition {
  const found = THEME_DEFINITIONS.find((theme) => theme.id === mode);
  if (found) return found;
  const fallback = THEME_DEFINITIONS.find((theme) => theme.id === DEFAULT_THEME_MODE);
  if (fallback) return fallback;
  throw new Error("theme registry is missing the default theme");
}
