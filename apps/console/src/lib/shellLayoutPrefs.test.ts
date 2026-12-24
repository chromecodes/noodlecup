import { describe, it, expect } from "vitest";
import {
  NAV_DEFAULT_WIDTH,
  NAV_MAX_WIDTH,
  NAV_MIN_WIDTH,
  SUB_ACTIONS_DEFAULT_WIDTH,
  SUB_ACTIONS_MAX_WIDTH,
  SUB_ACTIONS_MIN_WIDTH,
  clampNavWidth,
  clampSubActionsWidth,
  defaultModuleShellLayout,
  defaultShellLayoutPrefs,
  getModuleShellLayout,
  parseShellLayoutPrefs,
  readShellLayoutPrefs,
  setNavLocked,
  setSubActionsLocked,
  updateModuleShellLayout,
  writeShellLayoutPrefs,
  type ShellLayoutStorage,
} from "./shellLayoutPrefs.js";

function memoryStorage(initial: Record<string, string> = {}): ShellLayoutStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
  };
}

describe("shellLayoutPrefs", () => {
  it("clamps nav width to 180-420 and sub actions width to 280-760", () => {
    expect(clampNavWidth(10)).toBe(NAV_MIN_WIDTH);
    expect(clampNavWidth(9999)).toBe(NAV_MAX_WIDTH);
    expect(clampNavWidth(300.4)).toBe(300);
    expect(clampNavWidth(Number.NaN)).toBe(NAV_DEFAULT_WIDTH);
    expect(clampSubActionsWidth(10)).toBe(SUB_ACTIONS_MIN_WIDTH);
    expect(clampSubActionsWidth(9999)).toBe(SUB_ACTIONS_MAX_WIDTH);
    expect(clampSubActionsWidth(Number.POSITIVE_INFINITY)).toBe(SUB_ACTIONS_DEFAULT_WIDTH);
  });

  it("defaults per module: settings/notes sub actions collapsed, vault/ui-guide/about open", () => {
    expect(defaultModuleShellLayout("settings").subActionsOpen).toBe(false);
    expect(defaultModuleShellLayout("notes").subActionsOpen).toBe(false);
    expect(defaultModuleShellLayout("vault").subActionsOpen).toBe(true);
    expect(defaultModuleShellLayout("ui-guide").subActionsOpen).toBe(true);
    expect(defaultModuleShellLayout("about").navOpen).toBe(true);
    expect(defaultModuleShellLayout("about").subActionsOpen).toBe(true);
    expect(defaultModuleShellLayout("chat").navOpen).toBe(true);
    expect(defaultModuleShellLayout("unknown-plugin").navWidth).toBe(NAV_DEFAULT_WIDTH);
  });

  it("shares nav & sub actions widths across modules when switching", () => {
    let prefs = parseShellLayoutPrefs(null);
    prefs = updateModuleShellLayout(prefs, "notes", { navWidth: 300, navOpen: false });
    prefs = updateModuleShellLayout(prefs, "vault", { subActionsWidth: 520 });
    // Every module inherits the exact same shared widths…
    expect(getModuleShellLayout(prefs, "notes")).toMatchObject({
      navWidth: 300,
      navOpen: false,
      subActionsWidth: 520,
    });
    expect(getModuleShellLayout(prefs, "vault")).toMatchObject({ navWidth: 300, subActionsWidth: 520 });
    expect(getModuleShellLayout(prefs, "chat").navWidth).toBe(300);
    expect(getModuleShellLayout(prefs, "dashboard").subActionsWidth).toBe(520);
    expect(getModuleShellLayout(prefs, "about").navWidth).toBe(300);
    // …while open/closed state stays per module.
    expect(getModuleShellLayout(prefs, "vault").navOpen).toBe(true);
    expect(getModuleShellLayout(prefs, "notes").subActionsOpen).toBe(false);
    // Updates are clamped and immutable.
    const clamped = updateModuleShellLayout(prefs, "notes", { navWidth: 5000 });
    expect(getModuleShellLayout(clamped, "notes").navWidth).toBe(NAV_MAX_WIDTH);
    expect(getModuleShellLayout(prefs, "notes").navWidth).toBe(300);
  });

  it("ignores width updates while a border is locked, unless forced", () => {
    let prefs = updateModuleShellLayout(parseShellLayoutPrefs(null), "chat", { navWidth: 300 });
    prefs = setNavLocked(prefs, true);
    expect(prefs.navLocked).toBe(true);
    // Locked: width patches are ignored…
    const ignored = updateModuleShellLayout(prefs, "chat", { navWidth: 400 });
    expect(getModuleShellLayout(ignored, "chat").navWidth).toBe(300);
    expect(ignored.sharedNavWidth).toBe(300);
    // …open/closed patches still apply…
    const toggled = updateModuleShellLayout(prefs, "chat", { navOpen: false });
    expect(getModuleShellLayout(toggled, "chat").navOpen).toBe(false);
    // …unless the caller explicitly forces.
    const forced = updateModuleShellLayout(prefs, "chat", { navWidth: 400 }, { force: true });
    expect(getModuleShellLayout(forced, "chat").navWidth).toBe(400);
    expect(forced.sharedNavWidth).toBe(400);
    // Sub Actions lock behaves the same.
    let sub = updateModuleShellLayout(parseShellLayoutPrefs(null), "vault", { subActionsWidth: 500 });
    sub = setSubActionsLocked(sub, true);
    const subIgnored = updateModuleShellLayout(sub, "vault", { subActionsWidth: 640 });
    expect(getModuleShellLayout(subIgnored, "vault").subActionsWidth).toBe(500);
    const subForced = updateModuleShellLayout(sub, "vault", { subActionsWidth: 640 }, { force: true });
    expect(getModuleShellLayout(subForced, "vault").subActionsWidth).toBe(640);
    // Lock helpers are pure and round-trip.
    expect(setNavLocked(prefs, false).navLocked).toBe(false);
    expect(setSubActionsLocked(prefs, false).subActionsLocked).toBe(false);
  });

  it("parses defensively and round-trips through storage", () => {
    expect(parseShellLayoutPrefs("not json").modules).toEqual({});
    expect(parseShellLayoutPrefs("[1,2]").modules).toEqual({});
    // Legacy version-1 blobs without the shared-width/lock fields fall back to defaults.
    const legacy = parseShellLayoutPrefs('{"version":1,"modules":{"notes":{"navOpen":false,"navWidth":333}}}');
    expect(legacy.sharedNavWidth).toBe(NAV_DEFAULT_WIDTH);
    expect(legacy.sharedSubActionsWidth).toBe(SUB_ACTIONS_DEFAULT_WIDTH);
    expect(legacy.navLocked).toBe(false);
    expect(legacy.subActionsLocked).toBe(false);
    expect(getModuleShellLayout(legacy, "notes")).toMatchObject({ navOpen: false, navWidth: NAV_DEFAULT_WIDTH });
    // Garbage per-module fields still sanitize; shared fields clamp.
    expect(parseShellLayoutPrefs('{"modules":{"notes":{"navOpen":"yes","navWidth":99999}}}').modules.notes).toMatchObject({
      navOpen: true,
      navWidth: NAV_MAX_WIDTH,
    });
    expect(parseShellLayoutPrefs('{"sharedNavWidth":99999,"sharedSubActionsWidth":-5,"navLocked":"yes"}')).toMatchObject({
      sharedNavWidth: NAV_MAX_WIDTH,
      sharedSubActionsWidth: SUB_ACTIONS_MIN_WIDTH,
      navLocked: false,
    });
    const store = memoryStorage();
    let prefs = parseShellLayoutPrefs(null);
    prefs = updateModuleShellLayout(prefs, "notes", { navWidth: 333 });
    prefs = setNavLocked(prefs, true);
    writeShellLayoutPrefs(prefs, store);
    expect(store.data.has("noodlecup:shell-layout")).toBe(true);
    const restored = readShellLayoutPrefs(store);
    expect(getModuleShellLayout(restored, "notes").navWidth).toBe(333);
    expect(restored.navLocked).toBe(true);
    expect(defaultShellLayoutPrefs().sharedNavWidth).toBe(NAV_DEFAULT_WIDTH);
  });

  it("storage failures degrade to defaults", () => {
    const throwing: ShellLayoutStorage = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
    };
    expect(readShellLayoutPrefs(throwing).modules).toEqual({});
    expect(() => writeShellLayoutPrefs(parseShellLayoutPrefs(null), throwing)).not.toThrow();
  });
});
