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
