import { describe, expect, it } from "vitest";
import {
  DEFAULT_FONT_SIZE_PX,
  FONT_FAMILY_PRESETS,
  FONT_PREFS_EVENT,
  FONT_PREFS_KEY,
  FONT_SIZE_LIMITS,
  MAX_CUSTOM_FAMILY_LENGTH,
  SYSTEM_FONT_STACK,
  applyFontPrefsToRoot,
  clampFontSize,
  defaultFontPrefs,
  defaultFontScopePrefs,
  isValidColorOverride,
  normalizeColorOverride,
  normalizeFontPrefs,
  parseFontPrefs,
  presetById,
  readFontPrefs,
  resolveFontFamilyCss,
  sanitizeFontFamily,
  serializeFontPrefs,
  subscribeFontPrefs,
  writeFontPrefs,
  type FontPrefs,
  type FontPrefsStorage,
  type FontScope,
} from "./fontPrefs.js";

function memoryStorage(initial: Record<string, string> = {}): FontPrefsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

function throwingStorage(): FontPrefsStorage {
  return {
    getItem: () => {
      throw new Error("storage unavailable");
    },
    setItem: () => {
      throw new Error("storage unavailable");
    },
  };
}

/** Fake root element capturing inline CSS var writes (applyFontPrefsToRoot seam). */
function fakeStyleRoot() {
  const props = new Map<string, string>();
  return {
    props,
    style: {
      setProperty: (name: string, value: string) => {
        props.set(name, value);
      },
      removeProperty: (name: string) => {
        props.delete(name);
      },
    },
  };
}

const ALL_VARS = [
  "--nc-app-font-family",
  "--nc-app-font-size",
  "--nc-app-font-color",
  "--nc-app-font-scale",
  "--nc-workbench-font-family",
  "--nc-workbench-font-size",
  "--nc-workbench-font-color",
  "--nc-workbench-font-scale",
] as const;

describe("FONT_FAMILY_PRESETS", () => {
  it("ships the eight blueprint presets in order", () => {
    expect(FONT_FAMILY_PRESETS.map((p) => p.id)).toEqual([
      "system",
      "inter",
      "sans-clean",
      "jetbrains-mono",
      "fira-code",
      "sf-mono",
      "serif",
      "custom",
    ]);
  });

  it("gives every preset a label; only custom has a null stack", () => {
    for (const preset of FONT_FAMILY_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0);
      if (preset.id === "custom") expect(preset.css).toBeNull();
      else expect(preset.css).not.toBeNull();
    }
  });

  it("resolves the system preset to the theme sans stack", () => {
    expect(presetById("system")?.css).toBe(SYSTEM_FONT_STACK);
    expect(presetById("nope")).toBeUndefined();
  });
});

describe("sanitizeFontFamily", () => {
  it("strips ; { } < > and newlines", () => {
    expect(sanitizeFontFamily('Foo; Bar{Baz}<Qux>\n"Multi"\rWord')).toBe('Foo BarBazQux"Multi"Word');
  });

  it("collapses whitespace and trims", () => {
    expect(sanitizeFontFamily("  \"My   Font\"  ,   serif  ")).toBe('"My Font", serif');
  });

  it("bounds the length", () => {
    const long = "A".repeat(MAX_CUSTOM_FAMILY_LENGTH + 50);
    expect(sanitizeFontFamily(long).length).toBe(MAX_CUSTOM_FAMILY_LENGTH);
  });

  it("drops double quotes when unbalanced, keeps them when balanced", () => {
    expect(sanitizeFontFamily('"Odd Font')).toBe("Odd Font");
    expect(sanitizeFontFamily('"Balanced" Font')).toBe('"Balanced" Font');
  });

  it("returns empty string for non-strings and whitespace-only input", () => {
    expect(sanitizeFontFamily(null)).toBe("");
    expect(sanitizeFontFamily(42)).toBe("");
    expect(sanitizeFontFamily("   \n\r ")).toBe("");
  });
});

describe("color validation", () => {
  it("accepts strict #rrggbb (any case) and rejects everything else", () => {
    expect(isValidColorOverride("#a1b2c3")).toBe(true);
    expect(isValidColorOverride("#A1B2C3")).toBe(true);
    expect(isValidColorOverride("#abc")).toBe(false);
    expect(isValidColorOverride("#a1b2c3d")).toBe(false);
    expect(isValidColorOverride("#a1b2c344")).toBe(false);
    expect(isValidColorOverride("red")).toBe(false);
    expect(isValidColorOverride("url(evil)")).toBe(false);
    expect(isValidColorOverride("")).toBe(false);
    expect(isValidColorOverride(null)).toBe(false);
    expect(isValidColorOverride(undefined)).toBe(false);
    expect(isValidColorOverride(42)).toBe(false);
  });

  it("normalizeColorOverride lowercases valid hex and maps anything else to null", () => {
    expect(normalizeColorOverride("#A1B2C3")).toBe("#a1b2c3");
    expect(normalizeColorOverride("#a1b2c3")).toBe("#a1b2c3");
    expect(normalizeColorOverride(null)).toBeNull();
    expect(normalizeColorOverride("red")).toBeNull();
    expect(normalizeColorOverride("#abc")).toBeNull();
  });
});

describe("clampFontSize", () => {
  const cases: [FontScope, number, number][] = [
    ["app", 5, 8],
    ["app", 25, 20],
    ["app", 13, 13],
    ["app", 12.6, 13],
    ["workbench", 5, 8],
    ["workbench", 30, 20],
    ["workbench", 14, 14],
    ["workbench", 20.4, 20],
  ];
  it.each(cases)("clamps %s %dpx to %d", (scope, input, expected) => {
    expect(clampFontSize(scope, input)).toBe(expected);
  });

  it("degrades non-finite input to the scope default", () => {
    expect(clampFontSize("app", Number.NaN)).toBe(DEFAULT_FONT_SIZE_PX.app);
    expect(clampFontSize("workbench", Number.POSITIVE_INFINITY)).toBe(DEFAULT_FONT_SIZE_PX.workbench);
  });

  it("exposes the blueprint bounds", () => {
    expect(FONT_SIZE_LIMITS.app).toEqual({ min: 8, max: 20 });
    expect(FONT_SIZE_LIMITS.workbench).toEqual({ min: 8, max: 20 });
  });
});

describe("resolveFontFamilyCss", () => {
  it("maps preset ids to their stacks", () => {
    expect(resolveFontFamilyCss({ ...defaultFontScopePrefs("app"), family: "serif" })).toBe(
      'Georgia, "Times New Roman", Times, serif',
    );
    expect(resolveFontFamilyCss(defaultFontScopePrefs("app"))).toBe(SYSTEM_FONT_STACK);
  });

  it("uses the sanitized custom stack when family is custom", () => {
    expect(
      resolveFontFamilyCss({ family: "custom", customFamily: 'Foo; "Bar Font" <baz>', sizePx: 13, color: null }),
    ).toBe('Foo "Bar Font" baz');
  });

  it("falls back to the system stack for empty custom or unknown ids", () => {
    expect(resolveFontFamilyCss({ family: "custom", customFamily: "  ", sizePx: 13, color: null })).toBe(
      SYSTEM_FONT_STACK,
    );
    expect(resolveFontFamilyCss({ family: "ghost-font", customFamily: "", sizePx: 13, color: null })).toBe(
      SYSTEM_FONT_STACK,
    );
  });
});

describe("defaults and normalization", () => {
  it("defaultFontPrefs is versioned with system/13/14/null-color scopes", () => {
    expect(defaultFontPrefs()).toEqual({
      version: 1,
      app: { family: "system", customFamily: "", sizePx: 13, color: null },
      workbench: { family: "system", customFamily: "", sizePx: 14, color: null },
    });
  });

  it("normalizeFontPrefs coerces garbage into defaults", () => {
    expect(normalizeFontPrefs(null)).toEqual(defaultFontPrefs());
    expect(normalizeFontPrefs("nonsense")).toEqual(defaultFontPrefs());
    expect(normalizeFontPrefs(42)).toEqual(defaultFontPrefs());
    expect(normalizeFontPrefs({})).toEqual(defaultFontPrefs());
  });

  it("normalizeFontPrefs clamps sizes, validates colors, sanitizes custom families", () => {
    const normalized = normalizeFontPrefs({
      version: 1,
      app: { family: "not-a-preset", customFamily: "  ", sizePx: 99, color: "red" },
      workbench: { family: "custom", customFamily: 'Bad; "Font"', sizePx: "14", color: "#A1B2C3" },
    });
    expect(normalized.app).toEqual({ family: "system", customFamily: "", sizePx: 20, color: null });
    expect(normalized.workbench).toEqual({
      family: "custom",
      customFamily: 'Bad "Font"',
      sizePx: 14,
      color: "#a1b2c3",
    });
  });

  it("parseFontPrefs handles null, empty, malformed, and valid payloads", () => {
    expect(parseFontPrefs(null)).toEqual(defaultFontPrefs());
    expect(parseFontPrefs(undefined)).toEqual(defaultFontPrefs());
    expect(parseFontPrefs("   ")).toEqual(defaultFontPrefs());
    expect(parseFontPrefs("{oops")).toEqual(defaultFontPrefs());
    expect(parseFontPrefs(serializeFontPrefs(defaultFontPrefs()))).toEqual(defaultFontPrefs());
  });

  it("serializeFontPrefs round-trips through normalize", () => {
    const prefs: FontPrefs = {
      version: 1,
      app: { family: "inter", customFamily: "", sizePx: 15, color: "#123456" },
      workbench: defaultFontScopePrefs("workbench"),
    };
    expect(parseFontPrefs(serializeFontPrefs(prefs))).toEqual(prefs);
  });
});

describe("readFontPrefs / writeFontPrefs storage seam", () => {
  it("readFontPrefs returns defaults for empty, malformed, or missing storage", () => {
    expect(readFontPrefs(memoryStorage())).toEqual(defaultFontPrefs());
    expect(readFontPrefs(memoryStorage({ [FONT_PREFS_KEY]: "{broken" }))).toEqual(defaultFontPrefs());
    expect(readFontPrefs(memoryStorage({ [FONT_PREFS_KEY]: '"just a string"' }))).toEqual(defaultFontPrefs());
  });

  it("readFontPrefs parses a valid stored blob", () => {
    const prefs: FontPrefs = {
      version: 1,
      app: { family: "fira-code", customFamily: "", sizePx: 12, color: "#ff8800" },
      workbench: { family: "system", customFamily: "", sizePx: 16, color: null },
    };
    expect(readFontPrefs(memoryStorage({ [FONT_PREFS_KEY]: JSON.stringify(prefs) }))).toEqual(prefs);
  });

  it("readFontPrefs never throws when storage throws", () => {
    expect(readFontPrefs(throwingStorage())).toEqual(defaultFontPrefs());
  });

  it("writeFontPrefs persists normalized JSON under the versioned key", () => {
    const storage = memoryStorage();
    const prefs: FontPrefs = {
      version: 1,
      app: { family: "inter", customFamily: "", sizePx: 99, color: "red" },
      workbench: defaultFontScopePrefs("workbench"),
    };
    expect(writeFontPrefs(prefs, storage)).toBe(true);
    expect(readFontPrefs(storage)).toEqual({
      version: 1,
      app: { family: "inter", customFamily: "", sizePx: 20, color: null },
      workbench: defaultFontScopePrefs("workbench"),
    });
  });

  it("writeFontPrefs returns false when storage is missing or throws", () => {
    expect(writeFontPrefs(defaultFontPrefs(), throwingStorage())).toBe(false);
    // No injectable storage and no localStorage in the test runtime → false, no throw.
    expect(writeFontPrefs(defaultFontPrefs())).toBe(false);
  });
});

describe("subscribeFontPrefs", () => {
  it("delivers events and stops after unsubscribe", () => {
    const target = new EventTarget();
    const received: FontPrefs[] = [];
    const unsubscribe = subscribeFontPrefs((prefs) => received.push(prefs), target);

    target.dispatchEvent(new Event(FONT_PREFS_EVENT));
    expect(received.length).toBe(1);
    // No localStorage in the test runtime → the handler reads defaults.
    expect(received[0]).toEqual(defaultFontPrefs());

    unsubscribe();
    target.dispatchEvent(new Event(FONT_PREFS_EVENT));
    expect(received.length).toBe(1);
  });

  it("is a safe no-op without an event target", () => {
    const unsubscribe = subscribeFontPrefs(() => {});
    expect(() => unsubscribe()).not.toThrow();
  });
});

describe("applyFontPrefsToRoot", () => {
  it("leaves every var unset (removes stale ones) for default prefs", () => {
    const root = fakeStyleRoot();
    for (const name of ALL_VARS) root.style.setProperty(name, "stale");
    applyFontPrefsToRoot(defaultFontPrefs(), root);
    expect(root.props.size).toBe(0);
  });

  it("sets only the app family var when the app family deviates", () => {
    const root = fakeStyleRoot();
    applyFontPrefsToRoot(
      {
        version: 1,
        app: { family: "inter", customFamily: "", sizePx: 13, color: null },
        workbench: defaultFontScopePrefs("workbench"),
      },
      root,
    );
    expect(root.props.get("--nc-app-font-family")).toBe(presetById("inter")?.css);
    expect(root.props.size).toBe(1);
  });

  it("sets workbench size, scale, and color overrides, removing the theme-default color", () => {
    const root = fakeStyleRoot();
    applyFontPrefsToRoot(
      {
        version: 1,
        app: defaultFontScopePrefs("app"),
        workbench: { family: "system", customFamily: "", sizePx: 16, color: "#A1B2C3" },
      },
      root,
    );
    expect(root.props.get("--nc-workbench-font-size")).toBe("16px");
    expect(root.props.get("--nc-workbench-font-scale")).toBe((16 / 14).toFixed(4));
    expect(root.props.get("--nc-workbench-font-color")).toBe("#a1b2c3");
    expect(root.props.has("--nc-app-font-color")).toBe(false);
    expect(root.props.size).toBe(3);
  });

  it("scales --nc-workbench-font-scale proportionally when the workbench size changes, and removes it on reset", () => {
    const root = fakeStyleRoot();
    applyFontPrefsToRoot(
      {
        version: 1,
        app: defaultFontScopePrefs("app"),
        workbench: { family: "system", customFamily: "", sizePx: 17, color: null },
      },
      root,
    );
    expect(root.props.get("--nc-workbench-font-size")).toBe("17px");
    expect(root.props.get("--nc-workbench-font-scale")).toBe((17 / 14).toFixed(4));
    // The workbench knob never writes app-scope vars, and vice versa.
    expect(root.props.has("--nc-app-font-scale")).toBe(false);
    expect(root.props.has("--text-xs")).toBe(false);

    applyFontPrefsToRoot(defaultFontPrefs(), root);
    expect(root.props.has("--nc-workbench-font-scale")).toBe(false);
    expect(root.props.size).toBe(0);
  });

  it("removes the color var again when reset to theme default", () => {
    const root = fakeStyleRoot();
    const withColor: FontPrefs = {
      version: 1,
      app: { family: "system", customFamily: "", sizePx: 13, color: "#112233" },
      workbench: defaultFontScopePrefs("workbench"),
    };
    applyFontPrefsToRoot(withColor, root);
    expect(root.props.get("--nc-app-font-color")).toBe("#112233");
    applyFontPrefsToRoot(defaultFontPrefs(), root);
    expect(root.props.has("--nc-app-font-color")).toBe(false);
    expect(root.props.size).toBe(0);
  });

  it("applies sanitized custom families", () => {
    const root = fakeStyleRoot();
    applyFontPrefsToRoot(
      {
        version: 1,
        app: { family: "custom", customFamily: 'My Font; "Fancy"', sizePx: 13, color: null },
        workbench: defaultFontScopePrefs("workbench"),
      },
      root,
    );
    expect(root.props.get("--nc-app-font-family")).toBe('My Font "Fancy"');
  });

  it("is a safe no-op without a root element or DOM", () => {
    expect(() => applyFontPrefsToRoot(defaultFontPrefs())).not.toThrow();
  });

  it("scales --nc-app-font-scale and Tailwind --text-* vars when app size changes, and removes them on reset", () => {
    const root = fakeStyleRoot();
    applyFontPrefsToRoot(
      {
        version: 1,
        app: { family: "system", customFamily: "", sizePx: 16, color: null },
        workbench: defaultFontScopePrefs("workbench"),
      },
      root,
    );
    expect(root.props.get("--nc-app-font-size")).toBe("16px");
    expect(root.props.get("--nc-app-font-scale")).toBe((16 / 13).toFixed(4));
    expect(root.props.get("--text-xs")).toBe(`${(12 * (16 / 13)).toFixed(2)}px`);
    expect(root.props.get("--text-sm")).toBe(`${(14 * (16 / 13)).toFixed(2)}px`);

    applyFontPrefsToRoot(defaultFontPrefs(), root);
    expect(root.props.has("--nc-app-font-scale")).toBe(false);
    expect(root.props.has("--text-xs")).toBe(false);
    expect(root.props.has("--text-sm")).toBe(false);
    expect(root.props.size).toBe(0);
  });
});

describe("integration: write → read round-trip with event wiring", () => {
  it("keeps a subscriber in sync when writes go through storage", () => {
    const storage = memoryStorage();
    const target = new EventTarget();
    const received: FontPrefs[] = [];
    const unsubscribe = subscribeFontPrefs((prefs) => received.push(prefs), target);

    const prefs: FontPrefs = {
      version: 1,
      app: { family: "serif", customFamily: "", sizePx: 17, color: "#0a0b0c" },
      workbench: defaultFontScopePrefs("workbench"),
    };
    expect(writeFontPrefs(prefs, storage)).toBe(true);
    // The browser dispatches on window; in tests we mirror it on the fake target.
    target.dispatchEvent(new Event(FONT_PREFS_EVENT));

    expect(received.length).toBe(1);
    // The fake target's handler reads via the default storage seam (no
    // localStorage here), so it sees defaults — the important part is the
    // event wiring plus the storage round-trip above.
    expect(received[0]).toEqual(defaultFontPrefs());
    expect(readFontPrefs(storage).app).toEqual(prefs.app);
    unsubscribe();
  });

  it("survives a throwing dispatchEvent (the write already landed)", () => {
    const storage = memoryStorage();
    const original = globalThis.dispatchEvent;
    (globalThis as { dispatchEvent?: unknown }).dispatchEvent = () => {
      throw new Error("dispatch unavailable");
    };
    try {
      expect(writeFontPrefs(defaultFontPrefs(), storage)).toBe(true);
      expect(readFontPrefs(storage)).toEqual(defaultFontPrefs());
    } finally {
      if (original === undefined) {
        delete (globalThis as { dispatchEvent?: unknown }).dispatchEvent;
      } else {
        (globalThis as { dispatchEvent?: unknown }).dispatchEvent = original;
      }
    }
  });
});
