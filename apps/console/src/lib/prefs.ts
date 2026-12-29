import {
  DEFAULT_THEME_MODE,
  THEME_MODES,
  THEME_ROOT_CLASSES,
  getThemeDefinition,
} from "./themeRegistry.js";
import type { ThemeMode } from "./themeRegistry.js";

/** Every valid theme id — derived from the single registry (`themeRegistry.ts`). */
export type { ThemeMode };

const THEME_KEY = "noodlecup:theme";
const THOUGHTS_KEY = "noodlecup:expand-thoughts";

/** Narrow an untrusted stored value to a valid {@link ThemeMode} (defaults to `"dark"`). */
export function parseThemeMode(value: unknown): ThemeMode {
  return THEME_MODES.find((mode) => mode === value) ?? DEFAULT_THEME_MODE;
}

export function readThemePref(): ThemeMode {
  try {
    return parseThemeMode(localStorage.getItem(THEME_KEY));
  } catch { /* ignore storage errors */ }
  return "dark";
}

/** True when `mode` renders light surfaces — every registry light-polarity theme. */
export function isLightThemeMode(mode: ThemeMode): boolean {
  return getThemeDefinition(mode).polarity === "light";
}

/**
 * Classes applied to the theme root element (`<html>`) for each mode, derived
 * from the registry: the polarity class plus the theme's extra palette class
 * when it has one (e.g. monochromatic modes keep the base dark/light surface
 * hierarchy and add the zero-chroma `.theme-mono` palette from `theme.css`).
 */
export function themeRootClasses(mode: ThemeMode): string[] {
  const theme = getThemeDefinition(mode);
  return theme.themeClass ? [theme.polarity, theme.themeClass] : [theme.polarity];
}

/**
 * Apply (or clear) the theme classes for `mode` on an element. Toggles every
 * class any registered theme can use (`THEME_ROOT_CLASSES`), so switching from
 * any theme to any other theme leaves zero stale `theme-*` classes behind.
 */
export function applyThemeToElement(el: Element, mode: ThemeMode): void {
  const wanted = new Set(themeRootClasses(mode));
  for (const cls of THEME_ROOT_CLASSES) {
    el.classList.toggle(cls, wanted.has(cls));
  }
}

export function writeThemePref(mode: ThemeMode): void {
  try { localStorage.setItem(THEME_KEY, mode); } catch { /* ignore */ }
}

export function readExpandThoughtsPref(): boolean {
  try { return localStorage.getItem(THOUGHTS_KEY) === "1"; } catch { return false; }
}

export function writeExpandThoughtsPref(expanded: boolean): void {
  try { localStorage.setItem(THOUGHTS_KEY, expanded ? "1" : "0"); } catch { /* ignore */ }
}

const COLLAPSED_PROJECTS_KEY = "noodlecup:collapsed-projects";

/** Ids of sidebar project sections the user collapsed; empty list when unset. */
export function readCollapsedProjectsPref(): string[] {
  try {
    const raw = localStorage.getItem(COLLAPSED_PROJECTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

export function writeCollapsedProjectsPref(ids: string[]): void {
  try { localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify(ids)); } catch { /* ignore */ }
}

const FILES_WORD_WRAP_KEY = "noodlecup:files-word-wrap";

export function readFilesWordWrapPref(): boolean {
  try { return localStorage.getItem(FILES_WORD_WRAP_KEY) === "1"; } catch { return false; }
}

export function writeFilesWordWrapPref(wrapped: boolean): void {
  try { localStorage.setItem(FILES_WORD_WRAP_KEY, wrapped ? "1" : "0"); } catch { /* ignore */ }
}

const AUTO_UPDATE_CHECK_KEY = "noodlecup:auto-update-check";

/** Defaults to `true`: check harness update notifications automatically. */
export function readAutoUpdateCheckPref(): boolean {
  try {
    const saved = localStorage.getItem(AUTO_UPDATE_CHECK_KEY);
    if (saved === "0") return false;
    return true;
  } catch { return true; }
}

export function writeAutoUpdateCheckPref(enabled: boolean): void {
  try { localStorage.setItem(AUTO_UPDATE_CHECK_KEY, enabled ? "1" : "0"); } catch { /* ignore */ }
}

const LIMITS_HIDE_SENSITIVE_KEY = "noodlecup:limits-hide-sensitive";

/** Defaults to `true`: mask emails and sensitive account details in Limits view. */
export function readLimitsPrivacyPref(): boolean {
  try {
    const saved = localStorage.getItem(LIMITS_HIDE_SENSITIVE_KEY);
    if (saved === "0") return false;
    return true;
  } catch { return true; }
}

export function writeLimitsPrivacyPref(hidden: boolean): void {
  try { localStorage.setItem(LIMITS_HIDE_SENSITIVE_KEY, hidden ? "1" : "0"); } catch { /* ignore */ }
}
