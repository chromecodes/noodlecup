export type ThemeMode = "dark" | "light" | "mono-dark" | "mono-light";

const THEME_KEY = "noodlecup:theme";
const THOUGHTS_KEY = "noodlecup:expand-thoughts";

const THEME_MODES: readonly ThemeMode[] = ["dark", "light", "mono-dark", "mono-light"];

/** Narrow an untrusted stored value to a valid {@link ThemeMode} (defaults to `"dark"`). */
export function parseThemeMode(value: unknown): ThemeMode {
  return THEME_MODES.find((mode) => mode === value) ?? "dark";
}

export function readThemePref(): ThemeMode {
  try {
    return parseThemeMode(localStorage.getItem(THEME_KEY));
  } catch { /* ignore storage errors */ }
  return "dark";
}

/** True when `mode` renders light surfaces (`light` / `mono-light`). */
export function isLightThemeMode(mode: ThemeMode): boolean {
  return mode === "light" || mode === "mono-light";
}

/**
 * Classes applied to the theme root element (`<html>`) for each mode.
 * Monochromatic modes keep the base dark/light surface hierarchy and add the
 * zero-chroma `.theme-mono` palette from `theme.css`.
 */
export function themeRootClasses(mode: ThemeMode): string[] {
  switch (mode) {
    case "light":
      return ["light"];
    case "mono-dark":
      return ["dark", "theme-mono"];
    case "mono-light":
      return ["light", "theme-mono"];
    case "dark":
    default:
      return ["dark"];
  }
}

/** Apply (or clear) the theme classes for `mode` on an element. */
export function applyThemeToElement(el: Element, mode: ThemeMode): void {
  const wanted = new Set(themeRootClasses(mode));
  for (const cls of ["dark", "light", "theme-mono"]) {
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
