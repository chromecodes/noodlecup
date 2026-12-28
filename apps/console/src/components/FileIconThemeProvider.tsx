import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BUILTIN_ICON_THEMES,
  DEFAULT_FILE_ICON_THEME_ID,
  normalizeIconThemeId,
  readFileIconThemePref,
  VSCODE_ICON_THEME_STUB,
  mergePluginIconThemes,
  writeFileIconThemePref,
  type ActiveIconTheme,
  type FileIconThemeManifest,
  type IconBodyLookup,
} from "../lib/fileIconThemes.js";
import { isLightThemeMode, readThemePref, type ThemeMode } from "../lib/prefs.js";
import { loadVscodeIconData, type VscodeIconData } from "../lib/vscodeIconData.js";

/**
 * App-root context for the file icon theme registry. Holds the selected theme
 * id (persisted via `readFileIconThemePref`), the merged theme list (builtins
 * + any validated plugin contributions), and the lazily loaded offline
 * vscode-icons bodies — so switching the theme in Settings → Appearance
 * updates every file pill and the File Manager tree live, without a reload.
 */
export interface FileIconThemeContextValue {
  /** Registered themes (builtin first, plugin themes merged after). */
  readonly themes: readonly FileIconThemeManifest[];
  /** Active theme id (normalized; unknown ids fall back to `"vscode"`). */
  readonly themeId: string;
  /** Select + persist a theme id (no-op in fixed preview scopes). */
  readonly setThemeId: (themeId: string) => void;
  /** Offline vscode-icons bodies; `null` until the lazy chunk loads. */
  readonly bodies: IconBodyLookup | null;
}

const FileIconThemeContext = createContext<FileIconThemeContextValue | null>(null);

const NO_PLUGIN_THEMES: readonly unknown[] = [];

function themeIds(themes: readonly FileIconThemeManifest[]): ReadonlySet<string> {
  return new Set(themes.map((theme) => theme.id));
}

/**
 * Wrap once at the app root. Optional props:
 * - `pluginIconThemes` — raw plugin contributions merged into the registry
 *   (validated + deduped; builtin ids are never overridable).
 * - `themeId` — fixed theme id for preview scopes (Settings preview strips):
 *   renders the given theme without touching persisted prefs; reuses the
 *   parent provider's theme list and icon data when nested.
 * - `themeMode` — the app color mode (`prefs.ts`); selects the light vs dark
 *   vscode-icons variant set so icons match the surrounding surfaces live.
 */
export function FileIconThemeProvider({
  children,
  pluginIconThemes,
  themeId: fixedThemeId,
  themeMode,
}: {
  children: ReactNode;
  /** Raw plugin-contributed icon themes (validated on merge). */
  pluginIconThemes?: readonly unknown[];
  /** Fixed theme id for preview scopes (no persistence). */
  themeId?: string;
  /** App color mode; picks light/dark vscode-icons variants. Defaults to the stored pref. */
  themeMode?: ThemeMode;
}) {
  const parent = useContext(FileIconThemeContext);
  const [themeIdState, setThemeIdState] = useState<string>(() => readFileIconThemePref());
  const [iconData, setIconData] = useState<VscodeIconData | null>(null);

  // Theme-aware icon variants: light surfaces prefer the `file_type_light_*`
  // pack icons, dark surfaces the non-light ones (only where both exist).
  const preferLightVariants = isLightThemeMode(themeMode ?? readThemePref());

  // Lazy-load the offline vscode-icons mapping + bodies exactly once per app;
  // nested preview scopes inherit the parent's loaded data.
  useEffect(() => {
    if (parent) return;
    let alive = true;
    void loadVscodeIconData()
      .then((data) => {
        if (alive) setIconData(data);
      })
      .catch((error: unknown) => {
        // Never silent: the registry degrades to the lucide fallback, but a
        // broken lazy chunk or interop change must be visible in the console.
        console.warn("[file-icons] vscode icon data failed to load; using lucide fallback", error);
      });
    return () => { alive = false; };
  }, [parent]);

  // Registered themes: builtins (with the full vscode manifest once the lazy
  // chunk lands) + validated, deduped plugin contributions.
  const themes = useMemo(() => {
    const vscodeManifest = iconData
      ? (preferLightVariants ? iconData.manifestLight : iconData.manifest)
      : null;
    const baseThemes = vscodeManifest
      ? BUILTIN_ICON_THEMES.map((theme) =>
          theme.id === DEFAULT_FILE_ICON_THEME_ID ? vscodeManifest : theme,
        )
      : [...BUILTIN_ICON_THEMES];
    return mergePluginIconThemes(baseThemes, pluginIconThemes ?? NO_PLUGIN_THEMES);
  }, [iconData, pluginIconThemes, preferLightVariants]);

  const value = useMemo<FileIconThemeContextValue>(() => {
    if (parent) {
      if (fixedThemeId === undefined) return parent;
      return {
        themes: parent.themes,
        themeId: normalizeIconThemeId(fixedThemeId, themeIds(parent.themes)),
        setThemeId: () => { /* preview scopes never persist */ },
        bodies: parent.bodies,
      };
    }
    return {
      themes,
      themeId: normalizeIconThemeId(fixedThemeId ?? themeIdState, themeIds(themes)),
      setThemeId: (next: string) => {
        setThemeIdState((current) => {
          const normalized = normalizeIconThemeId(next, themeIds(themes));
          if (normalized !== current) writeFileIconThemePref(normalized);
          return normalized;
        });
      },
      bodies: iconData?.bodies ?? null,
    };
  }, [parent, fixedThemeId, themes, iconData, themeIdState]);

  return <FileIconThemeContext.Provider value={value}>{children}</FileIconThemeContext.Provider>;
}

/** Registry context; falls back to builtin defaults when used outside a provider. */
export function useFileIconTheme(): FileIconThemeContextValue {
  const value = useContext(FileIconThemeContext);
  if (value) return value;
  return {
    themes: BUILTIN_ICON_THEMES,
    themeId: DEFAULT_FILE_ICON_THEME_ID,
    setThemeId: () => { /* no provider */ },
    bodies: null,
  };
}

/** The active theme manifest + bundled body lookup for rendering. */
export function useActiveIconTheme(): ActiveIconTheme {
  const { themes, themeId, bodies } = useFileIconTheme();
  const manifest = themes.find((theme) => theme.id === themeId) ?? VSCODE_ICON_THEME_STUB;
  return { manifest, bodies };
}
