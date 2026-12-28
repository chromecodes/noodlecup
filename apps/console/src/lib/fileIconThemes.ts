/**
 * File & folder icon theme registry (pure, React-free).
 *
 * One shared registry resolves icons for inline file links, the File Manager
 * tree, and the Settings → Appearance selector. Themes follow the standard
 * VS Code icon-theme schema (`fileNames` / `fileExtensions` / `folderNames` /
 * `folderNamesExpanded` lookup maps pointing at `iconDefinitions`, with
 * `file` / `folder` / `folderExpanded` defaults) so plugin-contributed themes
 * drop in without adaptation.
 *
 * Built-in themes:
 * - `vscode` (default) — full-color VS Code-style SVG icons. Its manifest maps
 *   are built at runtime from the MIT `vscode-icons-js` mapping (see
 *   `vscodeIconData.ts`) inside a lazy chunk; the static stub below keeps the
 *   registry usable (with a graceful lucide fallback) until that chunk loads.
 * - `monochrome` — the original crisp lucide line icons, pairing with Mono
 *   Dark / Mono Light. Its renderer delegates to `classifyFileIcon`.
 */

import { IconThemeContributionSchema, isSafeIconSource } from "@noodlecup/plugin-sdk";

/** One entry of a theme's `iconDefinitions`: a safe SVG source string. */
export interface FileIconDefinition {
  /** Inline SVG data URI, or `bundle:<collection>:<icon>` into a bundled pack. */
  readonly source: string;
}

/**
 * Icon theme manifest. `renderer` selects how resolved definition ids become
 * pixels: `"svg"` looks the id up in `iconDefinitions`; `"lucide"` delegates to
 * the shared `classifyFileIcon` monochrome mapping (the lookup maps stay empty).
 */
export interface FileIconThemeManifest {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly source: "builtin" | "plugin";
  readonly renderer: "lucide" | "svg";
  /** Default file icon definition id (VS Code `file`). */
  readonly file: string;
  /** Default collapsed folder icon definition id (VS Code `folder`). */
  readonly folder: string;
  /** Default expanded folder icon definition id (VS Code `folderExpanded`). */
  readonly folderExpanded?: string;
  /** Exact file basename → definition id (e.g. `package.json`). */
  readonly fileNames?: Readonly<Record<string, string>>;
  /** File extension (longest dot-suffix wins) → definition id. */
  readonly fileExtensions?: Readonly<Record<string, string>>;
  /** Folder basename → definition id (collapsed state). */
  readonly folderNames?: Readonly<Record<string, string>>;
  /** Folder basename → definition id (expanded state; falls back to `folderNames`). */
  readonly folderNamesExpanded?: Readonly<Record<string, string>>;
  /** Definition id → safe SVG source. */
  readonly iconDefinitions?: Readonly<Record<string, FileIconDefinition>>;
}

export const DEFAULT_FILE_ICON_THEME_ID = "vscode";
export const FILE_ICON_THEME_PREF_KEY = "noodlecup:file-icon-theme";
export const MONOCHROME_FILE_ICON_THEME_ID = "monochrome";

/** `monochrome` — original lucide line icons (renderer handles classification). */
export const MONOCHROME_ICON_THEME: FileIconThemeManifest = {
  id: MONOCHROME_FILE_ICON_THEME_ID,
  label: "Minimal Monochrome",
  description: "Crisp lucide line icons that pair with Mono Dark / Mono Light.",
  source: "builtin",
  renderer: "lucide",
  file: "file",
  folder: "folder",
  folderExpanded: "folder-open",
};

/**
 * Static `vscode` stub: valid manifest with defaults only, used until the lazy
 * icon-data chunk swaps in the full mapping (components render the lucide
 * fallback in the meantime).
 */
export const VSCODE_ICON_THEME_STUB: FileIconThemeManifest = {
  id: DEFAULT_FILE_ICON_THEME_ID,
  label: "VS Code Icons",
  description: "Full-color VS Code-style file & folder icons (offline vscode-icons).",
  source: "builtin",
  renderer: "svg",
  file: "file",
  folder: "folder",
  folderExpanded: "folder-open",
};

/** Built-in registry order (selector order): VS Code style first (default). */
export const BUILTIN_ICON_THEMES: readonly FileIconThemeManifest[] = [
  VSCODE_ICON_THEME_STUB,
  MONOCHROME_ICON_THEME,
];

/** Resolve a definition id from `iconDefinitions`; `undefined` = use fallback. */
function lookupDefinition(
  map: Readonly<Record<string, string>> | undefined,
  key: string,
): string | undefined {
  if (!map) return undefined;
  const value = map[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Extract the lowercase basename of a path (POSIX or Windows separators). */
function basenameOf(path: string): string {
  return (path.split(/[\\/]/).pop() ?? "").toLowerCase();
}

/**
 * Normalize lookup-map keys to lowercase: file/folder name matching is
 * case-insensitive (the real vscode-icons map mixes case, e.g. `Dockerfile`,
 * `BUILD.bazel`).
 */
function lowercaseMapKeys(map: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(map)) out[key.toLowerCase()] = value;
  return out;
}

/**
 * Resolve a file's icon definition id: exact basename in `fileNames` →
 * longest dot-suffix in `fileExtensions` (handles `d.ts`, `js.map`) → default.
 * Lookups are case-insensitive (map keys are lowercased at registration).
 */
export function resolveFileIconDef(theme: FileIconThemeManifest, path: string): string {
  const base = basenameOf(path);
  if (base) {
    const byName = lookupDefinition(theme.fileNames, base);
    if (byName) return byName;
    // Walk dot positions left→right so the longest suffix wins (`app.d.ts`).
    let dot = base.indexOf(".");
    while (dot !== -1) {
      const suffix = base.slice(dot + 1);
      const byExt = suffix ? lookupDefinition(theme.fileExtensions, suffix) : undefined;
      if (byExt) return byExt;
      dot = base.indexOf(".", dot + 1);
    }
  }
  return theme.file;
}

/**
 * Resolve a folder's icon definition id: `folderNamesExpanded` when expanded
 * (falling back to `folderNames`), then `folderNames` when collapsed, then the
 * expanded/collapsed default. Case-insensitive.
 */
export function resolveFolderIconDef(
  theme: FileIconThemeManifest,
  name: string,
  expanded: boolean,
): string {
  const key = name.toLowerCase();
  if (expanded) {
    const byExpanded = lookupDefinition(theme.folderNamesExpanded, key);
    if (byExpanded) return byExpanded;
    const byName = lookupDefinition(theme.folderNames, key);
    if (byName) return byName;
  } else {
    const byName = lookupDefinition(theme.folderNames, key);
    if (byName) return byName;
  }
  if (expanded) return theme.folderExpanded ?? theme.folder;
  return theme.folder;
}

/** A resolved, render-ready icon: either a data URI or an inline SVG body. */
export type ResolvedThemeIcon =
  | { kind: "uri"; uri: string }
  | { kind: "body"; body: string; width: number; height: number };

/** Bundled icon-body lookup: iconify icon name → body + intrinsic size. */
export type IconBodyLookup = ReadonlyMap<
  string,
  { readonly body: string; readonly width: number; readonly height: number }
>;

/**
 * Resolve a definition id to render-ready pixels against the active theme:
 * data URIs pass through the safety guard; `bundle:` refs look up the loaded
 * offline pack. `undefined` means "not (yet) available" — callers render their
 * fallback icon.
 */
export function resolveIconSource(
  theme: FileIconThemeManifest,
  defId: string,
  bodies?: IconBodyLookup | null,
): ResolvedThemeIcon | undefined {
  const source = theme.iconDefinitions?.[defId]?.source;
  if (!source || !isSafeIconSource(source)) return undefined;
  if (source.startsWith("data:")) return { kind: "uri", uri: source };
  if (source.startsWith("bundle:")) {
    const rest = source.slice("bundle:".length);
    const name = rest.slice(rest.indexOf(":") + 1);
    const entry = bodies?.get(name);
    if (!entry) return undefined;
    return { kind: "body", body: entry.body, width: entry.width, height: entry.height };
  }
  return undefined;
}

/** A resolved theme for rendering: manifest + bundled body lookup. */
export interface ActiveIconTheme {
  readonly manifest: FileIconThemeManifest;
  readonly bodies: IconBodyLookup | null;
}

/**
 * Narrow an untrusted stored value to a registered theme id. Unknown, corrupt,
 * or uninstalled-plugin ids fall back to `"vscode"` so files always render.
 */
export function normalizeIconThemeId(
  raw: unknown,
  availableIds: ReadonlySet<string>,
): string {
  if (typeof raw === "string" && raw.length > 0 && availableIds.has(raw)) return raw;
  return DEFAULT_FILE_ICON_THEME_ID;
}

/** Read the persisted icon theme id (defaults to `"vscode"`). */
export function readFileIconThemePref(): string {
  try {
    const raw = localStorage.getItem(FILE_ICON_THEME_PREF_KEY);
    return raw ?? DEFAULT_FILE_ICON_THEME_ID;
  } catch { /* ignore storage errors */ }
  return DEFAULT_FILE_ICON_THEME_ID;
}

/** Persist the icon theme id. */
export function writeFileIconThemePref(themeId: string): void {
  try { localStorage.setItem(FILE_ICON_THEME_PREF_KEY, themeId); } catch { /* ignore */ }
}

/**
 * Validate one raw plugin contribution into a manifest. Returns `null` for
 * invalid input (bad schema, unsafe icon sources, …) instead of throwing —
 * one broken plugin must never break the registry.
 */
export function parseIconThemeContribution(raw: unknown): FileIconThemeManifest | null {
  const parsed = IconThemeContributionSchema.safeParse(raw);
  if (!parsed.success) return null;
  const data = parsed.data;
  return {
    id: data.id,
    label: data.label,
    ...(data.description ? { description: data.description } : {}),
    source: data.source,
    renderer: "svg",
    file: data.file,
    folder: data.folder,
    ...(data.folderExpanded ? { folderExpanded: data.folderExpanded } : {}),
    ...(data.fileNames ? { fileNames: lowercaseMapKeys(data.fileNames) } : {}),
    ...(data.fileExtensions ? { fileExtensions: data.fileExtensions } : {}),
    ...(data.folderNames ? { folderNames: lowercaseMapKeys(data.folderNames) } : {}),
    ...(data.folderNamesExpanded ? { folderNamesExpanded: lowercaseMapKeys(data.folderNamesExpanded) } : {}),
    ...(data.iconDefinitions ? { iconDefinitions: data.iconDefinitions } : {}),
  };
}

/**
 * Dynamic extension-loading hook: merge validated plugin-contributed icon
 * themes into the registry. Invalid contributions and duplicate ids (builtin
 * ids are never overridable) are skipped, so plugin registration is idempotent
 * and safe-by-default.
 */
export function mergePluginIconThemes(
  builtins: readonly FileIconThemeManifest[],
  rawContributions: readonly unknown[],
): FileIconThemeManifest[] {
  const merged = [...builtins];
  const builtinIds = new Set(builtins.map((theme) => theme.id));
  const seen = new Set<string>();
  for (const raw of rawContributions) {
    const theme = parseIconThemeContribution(raw);
    if (!theme) continue;
    if (builtinIds.has(theme.id) || seen.has(theme.id)) continue;
    seen.add(theme.id);
    merged.push(theme);
  }
  return merged;
}

// ---- vscode (vscode-icons) manifest built from the package's real mapping ----

/** Raw generated maps from the MIT `vscode-icons-js` package (lazy chunk). */
export interface VscodeIconMapsInput {
  /** Exact basename → icon file (e.g. `package.json` → `_npm.json` style ids). */
  readonly fileNames: Readonly<Record<string, string>>;
  /** Extension or two-level suffix → icon file. */
  readonly fileExtensions: Readonly<Record<string, string>>;
  /** Folder basename (collapsed) → icon file. */
  readonly folderNames: Readonly<Record<string, string>>;
  /** Folder basename (expanded) → icon file (only where the pack has one). */
  readonly folderNamesOpened: Readonly<Record<string, string>>;
  readonly defaults: {
    readonly file: string;
    readonly folder: string;
    readonly folderOpened: string;
  };
}

/** Map a `vscode-icons` icon file (`folder_type_src.svg`) to a bundle ref. */
export function vscodeIconFileToBundleSource(iconFile: string): string {
  return `bundle:vscode-icons:${iconFile.replace(/\.svg$/, "").replace(/_/g, "-")}`;
}

/**
 * vscode-icons names light-background variants by inserting `light_` after
 * the `file_type_` / `folder_type_` marker (`file_type_js.svg` ↔
 * `file_type_light_js.svg`).
 */
const TYPE_STEM_RE = /^(file|folder)_type_(.+)$/;

/**
 * Pick the theme-variant icon file for `iconFile`: vscode-icons ships
 * `file_type_<name>.svg` (tuned for dark backgrounds) plus, for many icons,
 * `file_type_light_<name>.svg` (tuned for light backgrounds). The swap only
 * happens when the other variant's body actually exists in the bundled pack,
 * so unknown icons always keep their original definition.
 */
export function pickVariantIconFile(
  iconFile: string,
  bodies: IconBodyLookup | null | undefined,
  preferLightVariants: boolean,
): string {
  if (!bodies || bodies.size === 0) return iconFile;
  const stem = iconFile.replace(/\.svg$/, "");
  const match = TYPE_STEM_RE.exec(stem);
  if (!match || !match[1] || !match[2]) return iconFile;
  const kind = match[1];
  const rest = match[2];
  const isLight = rest.startsWith("light_");
  let otherStem: string | null = null;
  if (preferLightVariants && !isLight) {
    otherStem = `${kind}_type_light_${rest}`;
  } else if (!preferLightVariants && isLight) {
    const base = rest.slice("light_".length);
    otherStem = base ? `${kind}_type_${base}` : null;
  }
  if (!otherStem) return iconFile;
  return bodies.has(otherStem.replace(/_/g, "-")) ? `${otherStem}.svg` : iconFile;
}

function stripSvgSuffix(iconFile: string): string {
  return iconFile.replace(/\.svg$/, "");
}

function remapIconFiles(
  map: Readonly<Record<string, string>>,
  definitions: Record<string, FileIconDefinition>,
  bodies: IconBodyLookup | null | undefined,
  preferLightVariants: boolean,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, rawIconFile] of Object.entries(map)) {
    const iconFile = pickVariantIconFile(rawIconFile, bodies, preferLightVariants);
    const id = stripSvgSuffix(iconFile);
    definitions[id] ??= { source: vscodeIconFileToBundleSource(iconFile) };
    out[key] = id;
  }
  return out;
}

/** Options controlling variant selection when building the vscode manifest. */
export interface VscodeManifestBuildOptions {
  /** Bundled body lookup used to verify a swapped variant icon exists. */
  readonly bodies?: IconBodyLookup | null;
  /** Prefer `file_type_light_*` icons (light color themes) when available. */
  readonly preferLightVariants?: boolean;
}

/**
 * Build the full `vscode` theme manifest from the package's real mapping —
 * zero hardcoded extension switches: every lookup map and definition is
 * derived from `vscode-icons-js`'s generated data. When `options.bodies` is
 * given, theme-aware light/dark variants are selected per
 * `preferLightVariants` (only where the other variant's body exists).
 */
export function buildVscodeIconThemeManifest(
  input: VscodeIconMapsInput,
  options: VscodeManifestBuildOptions = {},
): FileIconThemeManifest {
  const bodies = options.bodies ?? null;
  const preferLightVariants = options.preferLightVariants ?? false;
  const iconDefinitions: Record<string, FileIconDefinition> = {};
  const defaults = {
    file: stripSvgSuffix(pickVariantIconFile(input.defaults.file, bodies, preferLightVariants)),
    folder: stripSvgSuffix(pickVariantIconFile(input.defaults.folder, bodies, preferLightVariants)),
    folderOpened: stripSvgSuffix(pickVariantIconFile(input.defaults.folderOpened, bodies, preferLightVariants)),
  };
  for (const id of [defaults.file, defaults.folder, defaults.folderOpened]) {
    iconDefinitions[id] ??= {
      source: vscodeIconFileToBundleSource(`${id}.svg`),
    };
  }
  const fileNames = remapIconFiles(lowercaseMapKeys(input.fileNames), iconDefinitions, bodies, preferLightVariants);
  const fileExtensions = remapIconFiles(lowercaseMapKeys(input.fileExtensions), iconDefinitions, bodies, preferLightVariants);
  const folderNames = remapIconFiles(lowercaseMapKeys(input.folderNames), iconDefinitions, bodies, preferLightVariants);
  const folderNamesExpanded = remapIconFiles(lowercaseMapKeys(input.folderNamesOpened), iconDefinitions, bodies, preferLightVariants);
  return {
    id: DEFAULT_FILE_ICON_THEME_ID,
    label: VSCODE_ICON_THEME_STUB.label,
    description: VSCODE_ICON_THEME_STUB.description,
    source: "builtin",
    renderer: "svg",
    file: defaults.file,
    folder: defaults.folder,
    folderExpanded: defaults.folderOpened,
    fileNames,
    fileExtensions,
    folderNames,
    folderNamesExpanded,
    iconDefinitions,
  };
}
