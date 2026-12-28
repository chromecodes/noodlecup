import { afterEach, describe, expect, it } from "vitest";
import {
  applyThemeToElement,
  isLightThemeMode,
  parseThemeMode,
  readThemePref,
  themeRootClasses,
  writeThemePref,
  type ThemeMode,
} from "./prefs.js";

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
  it("accepts all four ThemeMode values in readThemePref", () => {
    globalThis.localStorage = memoryStorage();
    const modes: ThemeMode[] = ["dark", "light", "mono-dark", "mono-light"];
    for (const mode of modes) {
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

  it("themeRootClasses returns the exact class lists per mode", () => {
    expect(themeRootClasses("dark")).toEqual(["dark"]);
    expect(themeRootClasses("light")).toEqual(["light"]);
    expect(themeRootClasses("mono-dark")).toEqual(["dark", "theme-mono"]);
    expect(themeRootClasses("mono-light")).toEqual(["light", "theme-mono"]);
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
});
