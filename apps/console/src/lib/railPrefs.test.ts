import { afterEach, describe, expect, it } from "vitest";
import {
  RAIL_CONFIG_KEY,
  RAIL_PREFS_CHANGED_EVENT,
  defaultRailPrefs,
  hideModule,
  moveModule,
  normalizeRailPrefs,
  parseRailPrefs,
  readRailPrefs,
  recordActiveModule,
  reorderModule,
  resetRailPrefs,
  resolveStartupModule,
  serializeRailPrefs,
  setModuleHidden,
  showModule,
  subscribeRailPrefs,
  toggleModuleVisibility,
  visibleModuleIds,
  writeRailPrefs,
  type RailPrefs,
  type RailPrefsStorage,
} from "./railPrefs.js";

function memoryStorage(initial: Record<string, string> = {}): RailPrefsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe("rail prefs change events (live sync)", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  function stubWindow() {
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const dispatched: Event[] = [];
    const fakeWindow = {
      dispatchEvent: (ev: Event) => {
        dispatched.push(ev);
        // Real windows also invoke registered listeners for the event type.
        for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      },
      addEventListener: (name: string, fn: (ev: Event) => void) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name)!.add(fn);
      },
      removeEventListener: (name: string, fn: (ev: Event) => void) => {
        listeners.get(name)?.delete(fn);
      },
      emit: (name: string, ev: Event) => {
        for (const fn of [...(listeners.get(name) ?? [])]) fn(ev);
      },
    };
    (globalThis as { window?: unknown }).window = fakeWindow;
    return { dispatched, fakeWindow };
  }

  afterEach(() => {
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  it("writeRailPrefs fires noodlecup:rail-prefs-changed with the new prefs", () => {
    const { dispatched } = stubWindow();
    const storage = memoryStorage();
    const prefs: RailPrefs = { ...defaultRailPrefs(), showBadges: false };
    expect(writeRailPrefs(prefs, storage)).toBe(true);
    expect(dispatched).toHaveLength(1);
    const ev = dispatched[0] as CustomEvent<RailPrefs>;
    expect(ev.type).toBe(RAIL_PREFS_CHANGED_EVENT);
    expect(ev.detail.showBadges).toBe(false);
  });

  it("subscribeRailPrefs receives writes and unsubscribes cleanly", () => {
    const { fakeWindow } = stubWindow();
    const storage = memoryStorage();
    const seen: RailPrefs[] = [];
    const unsub = subscribeRailPrefs((p) => seen.push(p));
    writeRailPrefs({ ...defaultRailPrefs(), showBadges: false }, storage);
    // Another writer (a settings section) fires the event through the window.
    fakeWindow.emit(
      RAIL_PREFS_CHANGED_EVENT,
      new CustomEvent(RAIL_PREFS_CHANGED_EVENT, { detail: { ...defaultRailPrefs(), startupModule: "git" } }),
    );
    expect(seen).toHaveLength(2);
    expect(seen[1]!.startupModule).toBe("git");
    unsub();
    writeRailPrefs(defaultRailPrefs(), storage);
    expect(seen).toHaveLength(2); // no events after unsubscribe
  });

  it("degrades gracefully without a window (node tests)", () => {
    (globalThis as { window?: unknown }).window = undefined;
    const storage = memoryStorage();
    expect(writeRailPrefs(defaultRailPrefs(), storage)).toBe(true);
    const unsub = subscribeRailPrefs(() => {
      throw new Error("should never fire");
    });
    expect(() => unsub()).not.toThrow();
  });
});

describe("defaultRailPrefs", () => {
  it("uses the locked order, version 1, startup=last, badges on", () => {
    const prefs = defaultRailPrefs();
    expect(prefs).toEqual({
      version: 1,
      order: ["home", "chat", "dashboard", "usage", "git"],
      hidden: [],
      startupModule: "last",
      lastActiveModule: "home",
      showBadges: true,
    });
  });

  it("hides modules whose defaultPinned is false", () => {
    const prefs = defaultRailPrefs([
      { id: "chat", defaultOrder: 1, defaultPinned: true },
      { id: "plugin-x", defaultOrder: 2, defaultPinned: false },
    ]);
    expect(prefs.order).toEqual(["chat", "plugin-x"]);
    expect(prefs.hidden).toEqual(["plugin-x"]);
  });
});

describe("normalizeRailPrefs", () => {
  it("falls back to defaults for garbage input", () => {
    expect(normalizeRailPrefs(null)).toEqual(defaultRailPrefs());
    expect(normalizeRailPrefs("nope")).toEqual(defaultRailPrefs());
    expect(normalizeRailPrefs(42)).toEqual(defaultRailPrefs());
    expect(normalizeRailPrefs({ order: "home" })).toEqual(defaultRailPrefs());
  });

  it("dedupes order/hidden and ignores non-string entries", () => {
    const prefs = normalizeRailPrefs({
      order: ["git", "home", "git", 7, null, ""],
      hidden: ["usage", "usage", false],
    });
    expect(prefs.order[0]).toBe("git");
    expect(prefs.order).toEqual(["git", "home", "chat", "dashboard", "usage"]);
    expect(prefs.hidden).toEqual(["usage"]);
  });

  it("appends missing known modules in default order", () => {
    const prefs = normalizeRailPrefs({ order: ["usage"] });
    expect(prefs.order).toEqual(["usage", "home", "chat", "dashboard", "git"]);
  });

  it("preserves unknown future plugin ids in order and hidden", () => {
    const prefs = normalizeRailPrefs({
      order: ["future-plugin", "home", "chat"],
      hidden: ["future-plugin"],
    });
    expect(prefs.order).toContain("future-plugin");
    expect(prefs.hidden).toContain("future-plugin");
    expect(visibleModuleIds(prefs)).not.toContain("future-plugin");
  });

  it("never hides the non-removable chat fallback", () => {
    const prefs = normalizeRailPrefs({
      order: ["home", "chat"],
      hidden: ["chat"],
    });
    expect(prefs.hidden).not.toContain("chat");
  });

  it("restores a core module when every core module would be hidden", () => {
    const prefs = normalizeRailPrefs(
      { order: ["home", "chat", "dashboard"], hidden: ["home", "chat"] },
      [
        { id: "home", defaultOrder: 1, removable: true },
        { id: "chat", defaultOrder: 2, removable: true },
        { id: "dashboard", defaultOrder: 3, removable: true },
      ],
    );
    expect(prefs.hidden).not.toContain("chat");
    expect(prefs.hidden).toContain("home");
  });

  it("never leaves the visible list empty", () => {
    const prefs = normalizeRailPrefs(
      { order: ["a", "b"], hidden: ["a", "b"] },
      [
        { id: "a", defaultOrder: 1, removable: true },
        { id: "b", defaultOrder: 2, removable: true },
      ],
    );
    expect(visibleModuleIds(prefs, ["a", "b"]).length).toBeGreaterThan(0);
  });

  it("defaults showBadges to true unless explicitly boolean", () => {
    expect(normalizeRailPrefs({ showBadges: false }).showBadges).toBe(false);
    expect(normalizeRailPrefs({ showBadges: "yes" }).showBadges).toBe(true);
    expect(normalizeRailPrefs({}).showBadges).toBe(true);
  });

  it("does not mutate its input", () => {
    const input = { order: ["git"], hidden: ["usage"] };
    const snapshot = JSON.parse(JSON.stringify(input)) as unknown;
    normalizeRailPrefs(input);
    expect(input).toEqual(snapshot);
  });
});

describe("parse/serialize round-trip", () => {
  it("round-trips through JSON", () => {
    const prefs = hideModule(defaultRailPrefs(), "git");
    expect(parseRailPrefs(serializeRailPrefs(prefs))).toEqual(normalizeRailPrefs(prefs));
  });

  it("returns defaults for malformed JSON", () => {
    expect(parseRailPrefs("{not json")).toEqual(defaultRailPrefs());
    expect(parseRailPrefs("")).toEqual(defaultRailPrefs());
    expect(parseRailPrefs(null)).toEqual(defaultRailPrefs());
  });
});

describe("storage wrapper", () => {
  it("reads defaults when the key is absent", () => {
    expect(readRailPrefs(undefined, memoryStorage())).toEqual(defaultRailPrefs());
  });

  it("writes under noodlecup:rail-config and reads them back", () => {
    const storage = memoryStorage();
    const prefs = hideModule(defaultRailPrefs(), "usage");
    expect(writeRailPrefs(prefs, storage)).toBe(true);
    expect(storage.data.has(RAIL_CONFIG_KEY)).toBe(true);
    expect(readRailPrefs(undefined, storage)).toEqual(normalizeRailPrefs(prefs));
  });

  it("falls back to defaults when storage throws on read", () => {
    const storage: RailPrefsStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => undefined,
    };
    expect(readRailPrefs(undefined, storage)).toEqual(defaultRailPrefs());
  });

  it("reports failure (without throwing) when storage throws on write", () => {
    const storage: RailPrefsStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(writeRailPrefs(defaultRailPrefs(), storage)).toBe(false);
  });
});

describe("visible/hidden + move/reorder", () => {
  it("visibleModuleIds excludes hidden ids, preserving order", () => {
    const prefs = normalizeRailPrefs({ order: ["home", "chat", "git"], hidden: ["chat"] });
    // chat is the non-removable fallback, so only non-core ids can hide:
    expect(visibleModuleIds(prefs)).toEqual(["home", "chat", "git", "dashboard", "usage"]);
    const prefs2 = hideModule(defaultRailPrefs(), "git");
    expect(visibleModuleIds(prefs2)).toEqual(["home", "chat", "dashboard", "usage"]);
  });

  it("moveModule swaps neighbors and clamps at the ends", () => {
    const prefs = defaultRailPrefs();
    expect(moveModule(prefs, "dashboard", "up").order).toEqual(["home", "dashboard", "chat", "usage", "git"]);
    expect(moveModule(prefs, "dashboard", "down").order).toEqual(["home", "chat", "usage", "dashboard", "git"]);
    expect(moveModule(prefs, "home", "up").order).toEqual(prefs.order);
    expect(moveModule(prefs, "git", "down").order).toEqual(prefs.order);
    expect(moveModule(prefs, "missing", "up").order).toEqual(prefs.order);
  });

  it("reorderModule moves to an absolute index, clamped", () => {
    const prefs = defaultRailPrefs();
    expect(reorderModule(prefs, "git", 0).order).toEqual(["git", "home", "chat", "dashboard", "usage"]);
    expect(reorderModule(prefs, "home", 99).order).toEqual(["chat", "dashboard", "usage", "git", "home"]);
  });

  it("hide/show/toggle respect the guardrails", () => {
    const prefs = defaultRailPrefs();
    expect(hideModule(prefs, "chat")).toEqual(normalizeRailPrefs(prefs)); // non-removable
    const hidden = toggleModuleVisibility(prefs, "git");
    expect(hidden.hidden).toContain("git");
    expect(toggleModuleVisibility(hidden, "git").hidden).not.toContain("git");
    expect(setModuleHidden(prefs, "usage", true).hidden).toContain("usage");
    expect(showModule(hidden, "git").hidden).not.toContain("git");
  });

  it("recordActiveModule updates lastActiveModule only", () => {
    const next = recordActiveModule(defaultRailPrefs(), "usage");
    expect(next.lastActiveModule).toBe("usage");
    expect(next.startupModule).toBe("last");
  });

  it("resetRailPrefs returns the defaults", () => {
    const dirty = hideModule(defaultRailPrefs(), "git");
    expect(resetRailPrefs()).toEqual(defaultRailPrefs());
    expect(dirty.hidden).toContain("git");
  });
});

describe("resolveStartupModule", () => {
  const base = defaultRailPrefs();

  it("honors an explicit startup module", () => {
    const prefs: RailPrefs = { ...base, startupModule: "dashboard" };
    expect(resolveStartupModule(prefs)).toBe("dashboard");
    expect(resolveStartupModule(prefs, { hasActiveThread: true })).toBe("dashboard");
    expect(resolveStartupModule(prefs, { hasActiveThread: false })).toBe("dashboard");
  });

  it("falls back when the explicit startup module is unknown", () => {
    const prefs: RailPrefs = { ...base, startupModule: "nope" };
    expect(resolveStartupModule(prefs)).toBe("home");
  });

  it("`last` with an active thread lands on chat from the fresh default", () => {
    expect(resolveStartupModule(base, { hasActiveThread: true })).toBe("chat");
  });

  it("`last` with no thread lands on home from the fresh default", () => {
    expect(resolveStartupModule(base, { hasActiveThread: false })).toBe("home");
    expect(resolveStartupModule(base, { activeThreadId: null })).toBe("home");
  });

  it("`last` honors a recorded non-home/chat module either way", () => {
    const prefs = recordActiveModule(base, "usage");
    expect(resolveStartupModule(prefs, { hasActiveThread: true })).toBe("usage");
    expect(resolveStartupModule(prefs, { hasActiveThread: false })).toBe("usage");
  });

  it("`last` without thread info follows the recorded module", () => {
    const prefs = recordActiveModule(base, "git");
    expect(resolveStartupModule(prefs)).toBe("git");
  });
});
