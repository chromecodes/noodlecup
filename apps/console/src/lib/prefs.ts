export type ThemeMode = "dark" | "light";

const THEME_KEY = "noodlecup:theme";
const THOUGHTS_KEY = "noodlecup:expand-thoughts";

export function readThemePref(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch { /* ignore storage errors */ }
  return "dark";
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
