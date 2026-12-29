import { afterEach, describe, expect, it } from "vitest";
import {
  applyThemeToElement,
  isLightThemeMode,
  parseThemeMode,
  readThemePref,
  themeRootClasses,
  writeThemePref,
} from "./prefs.js";
import {
  THEME_DEFINITIONS,
  THEME_MODES,
  THEME_ROOT_CLASSES,
  getThemeDefinition,
  type ThemeMode,
} from "./themeRegistry.js";

const THEME_KEY = "noodlecup:theme";

/** Minimal `Storage` shim — the suite runs in the plain node environment. */
function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: () => null,
    removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { data.set(key, value); },
  };
}

function setStoredTheme(value: string | null): void {
  if (value === null) globalThis.localStorage.removeItem(THEME_KEY);
  else globalThis.localStorage.setItem(THEME_KEY, value);
}

/** Install a fresh storage shim for each test and restore afterwards. */
const originalStorage = globalThis.localStorage;
afterEach(() => {
  globalThis.localStorage = originalStorage;
});

describe("theme prefs", () => {
  it("accepts every registered ThemeMode value in readThemePref", () => {
    globalThis.localStorage = memoryStorage();
    for (const mode of THEME_MODES) {
      writeThemePref(mode);
      expect(readThemePref()).toBe(mode);
    }
  });

  it("falls back safely to dark on corrupt, unknown, or missing localStorage values", () => {
    globalThis.localStorage = memoryStorage();
    setStoredTheme("sepia");
    expect(readThemePref()).toBe("dark");
    setStoredTheme('{"evil":true}');
    expect(readThemePref()).toBe("dark");
    setStoredTheme("mono-LIGHT");
    expect(readThemePref()).toBe("dark");
    setStoredTheme("VSCode-Dark");
    expect(readThemePref()).toBe("dark");
    setStoredTheme(null);
    expect(readThemePref()).toBe("dark");
  });

  it("readThemePref survives a throwing (unavailable) storage", () => {
    globalThis.localStorage = {
      ...memoryStorage(),
      getItem: () => {
        throw new Error("unavailable");
      },
    } as Storage;
    expect(readThemePref()).toBe("dark");
  });

  it("parseThemeMode narrows untrusted values", () => {
    expect(parseThemeMode("mono-dark")).toBe("mono-dark");
    expect(parseThemeMode(undefined)).toBe("dark");
    expect(parseThemeMode(42)).toBe("dark");
  });

  it("parseThemeMode accepts every registry id and rejects near-misses", () => {
    for (const mode of THEME_MODES) {
      expect(parseThemeMode(mode)).toBe(mode);
    }
    expect(parseThemeMode("dark ")).toBe("dark");
    expect(parseThemeMode("theme-vscode")).toBe("dark");
  });

  it("themeRootClasses returns the exact class lists for the four core modes", () => {
    expect(themeRootClasses("dark")).toEqual(["dark"]);
    expect(themeRootClasses("light")).toEqual(["light"]);
    expect(themeRootClasses("mono-dark")).toEqual(["dark", "theme-mono"]);
    expect(themeRootClasses("mono-light")).toEqual(["light", "theme-mono"]);
  });

  it("themeRootClasses derives polarity + themeClass for every registered mode", () => {
    for (const mode of THEME_MODES) {
      const def = getThemeDefinition(mode);
      expect(themeRootClasses(mode)).toEqual(
        def.themeClass ? [def.polarity, def.themeClass] : [def.polarity],
      );
    }
  });

  it("applyThemeToElement switches across every theme leaving zero stale theme-* classes", () => {
    const classes = new Set<string>();
    const el = {
      classList: {
        toggle: (name: string, force: boolean) => {
          if (force) classes.add(name);
          else classes.delete(name);
        },
      },
    } as unknown as Element;

    // Pre-seed every class any theme can use, then visit all modes.
    for (const cls of THEME_ROOT_CLASSES) classes.add(cls);

    for (const mode of THEME_MODES) {
      applyThemeToElement(el, mode);
      expect([...classes].sort()).toEqual([...themeRootClasses(mode)].sort());
      // Zero stale palette classes: anything still present must belong to THIS mode.
      for (const cls of classes) {
        expect(themeRootClasses(mode), `${mode} left stale class ${cls}`).toContain(cls);
      }
    }

    // End-to-end spot checks across family boundaries.
    applyThemeToElement(el, "dracula");
    expect([...classes].sort()).toEqual(["dark", "theme-dracula"]);
    applyThemeToElement(el, "catppuccin-latte");
    expect([...classes].sort()).toEqual(["light", "theme-catppuccin"]);
    applyThemeToElement(el, "mono-dark");
    expect([...classes].sort()).toEqual(["dark", "theme-mono"]);
    applyThemeToElement(el, "dark");
    expect([...classes]).toEqual(["dark"]);
  });

  it("applyThemeToElement applies and clears theme classes", () => {
    const classes = new Set<string>();
    const el = {
      classList: {
        toggle: (name: string, force: boolean) => {
          if (force) classes.add(name);
          else classes.delete(name);
        },
      },
    } as unknown as Element;

    applyThemeToElement(el, "mono-light");
    expect([...classes]).toEqual(["light", "theme-mono"]);
    applyThemeToElement(el, "dark");
    expect([...classes]).toEqual(["dark"]);
    applyThemeToElement(el, "light");
    expect([...classes]).toEqual(["light"]);
    applyThemeToElement(el, "mono-dark");
    expect([...classes]).toEqual(["dark", "theme-mono"]);
  });
});

describe("isLightThemeMode", () => {
  it("treats light and mono-light as light surfaces, the rest as dark", () => {
    expect(isLightThemeMode("light")).toBe(true);
    expect(isLightThemeMode("mono-light")).toBe(true);
    expect(isLightThemeMode("dark")).toBe(false);
    expect(isLightThemeMode("mono-dark")).toBe(false);
  });

  it("matches the registry polarity for every theme (drives light/dark file icons)", () => {
    for (const def of THEME_DEFINITIONS) {
      expect(isLightThemeMode(def.id as ThemeMode)).toBe(def.polarity === "light");
    }
  });
});
