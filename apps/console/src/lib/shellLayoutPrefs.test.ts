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
  getModuleShellLayout,
  parseShellLayoutPrefs,
  readShellLayoutPrefs,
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

  it("defaults per module: settings/notes sub actions collapsed, vault/ui-guide open", () => {
    expect(defaultModuleShellLayout("settings").subActionsOpen).toBe(false);
    expect(defaultModuleShellLayout("notes").subActionsOpen).toBe(false);
    expect(defaultModuleShellLayout("vault").subActionsOpen).toBe(true);
    expect(defaultModuleShellLayout("ui-guide").subActionsOpen).toBe(true);
    expect(defaultModuleShellLayout("chat").navOpen).toBe(true);
    expect(defaultModuleShellLayout("unknown-plugin").navWidth).toBe(NAV_DEFAULT_WIDTH);
  });

  it("persists independently per module", () => {
    let prefs = parseShellLayoutPrefs(null);
    prefs = updateModuleShellLayout(prefs, "notes", { navWidth: 300, navOpen: false });
    prefs = updateModuleShellLayout(prefs, "vault", { subActionsWidth: 520, navWidth: 200 });
    expect(getModuleShellLayout(prefs, "notes")).toMatchObject({ navWidth: 300, navOpen: false, subActionsWidth: SUB_ACTIONS_DEFAULT_WIDTH });
    expect(getModuleShellLayout(prefs, "vault")).toMatchObject({ subActionsWidth: 520, navWidth: 200 });
    // Untouched modules keep defaults.
    expect(getModuleShellLayout(prefs, "chat").navWidth).toBe(NAV_DEFAULT_WIDTH);
    // Updates are clamped and immutable.
    const clamped = updateModuleShellLayout(prefs, "notes", { navWidth: 5000 });
    expect(getModuleShellLayout(clamped, "notes").navWidth).toBe(NAV_MAX_WIDTH);
    expect(getModuleShellLayout(prefs, "notes").navWidth).toBe(300);
  });

  it("parses defensively and round-trips through storage", () => {
    expect(parseShellLayoutPrefs("not json").modules).toEqual({});
    expect(parseShellLayoutPrefs("[1,2]").modules).toEqual({});
    expect(parseShellLayoutPrefs('{"modules":{"notes":{"navOpen":"yes","navWidth":99999}}}').modules.notes).toMatchObject({
      navOpen: true,
      navWidth: NAV_MAX_WIDTH,
    });
    const store = memoryStorage();
    let prefs = parseShellLayoutPrefs(null);
    prefs = updateModuleShellLayout(prefs, "notes", { navWidth: 333 });
    writeShellLayoutPrefs(prefs, store);
    expect(store.data.has("noodlecup:shell-layout")).toBe(true);
    expect(getModuleShellLayout(readShellLayoutPrefs(store), "notes").navWidth).toBe(333);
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
