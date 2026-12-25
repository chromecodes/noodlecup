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

  it("locks width individually per module while unlocked modules share widths", () => {
    // 1. Resize module A ("chat") and lock it: captures A's current width and freezes it.
    let prefs = updateModuleShellLayout(parseShellLayoutPrefs(null), "chat", { navWidth: 300 });
    prefs = setNavLocked(prefs, "chat", true);
    expect(getModuleShellLayout(prefs, "chat")).toMatchObject({ navWidth: 300, navLocked: true });

    // Locked resize on A is ignored…
    const ignored = updateModuleShellLayout(prefs, "chat", { navWidth: 400 });
    expect(getModuleShellLayout(ignored, "chat").navWidth).toBe(300);
    expect(ignored.sharedNavWidth).toBe(300);

    // …open/closed patches on A still apply…
    const toggled = updateModuleShellLayout(prefs, "chat", { navOpen: false });
    expect(getModuleShellLayout(toggled, "chat")).toMatchObject({ navOpen: false, navWidth: 300, navLocked: true });

    // …and explicit force updates A without changing sharedNavWidth for unlocked modules.
    const forced = updateModuleShellLayout(prefs, "chat", { navWidth: 400 }, { force: true });
    expect(getModuleShellLayout(forced, "chat")).toMatchObject({ navWidth: 400, navLocked: true });
    expect(forced.sharedNavWidth).toBe(300);

    // 2. Switching to module B ("notes") shows B unlocked, still inheriting shared width.
    expect(getModuleShellLayout(prefs, "notes")).toMatchObject({ navWidth: 300, navLocked: false });

    // 3. Resizing B updates shared width for B (and other unlocked module C), while A keeps its own locked width.
    prefs = updateModuleShellLayout(prefs, "notes", { navWidth: 360 });
    expect(prefs.sharedNavWidth).toBe(360);
    expect(getModuleShellLayout(prefs, "notes")).toMatchObject({ navWidth: 360, navLocked: false });
    expect(getModuleShellLayout(prefs, "vault")).toMatchObject({ navWidth: 360, navLocked: false });
    expect(getModuleShellLayout(prefs, "chat")).toMatchObject({ navWidth: 300, navLocked: true });

    // 4. Locking B at its new width saves B independently from A; resizing C updates shared width only for unlocked modules.
    prefs = setNavLocked(prefs, "notes", true);
    expect(getModuleShellLayout(prefs, "notes")).toMatchObject({ navWidth: 360, navLocked: true });
    prefs = updateModuleShellLayout(prefs, "vault", { navWidth: 220 });
    expect(getModuleShellLayout(prefs, "vault")).toMatchObject({ navWidth: 220, navLocked: false });
    expect(getModuleShellLayout(prefs, "dashboard")).toMatchObject({ navWidth: 220, navLocked: false });
    expect(getModuleShellLayout(prefs, "chat")).toMatchObject({ navWidth: 300, navLocked: true });
    expect(getModuleShellLayout(prefs, "notes")).toMatchObject({ navWidth: 360, navLocked: true });

    // 5. Unlocking A returns A to inheriting the shared width, while B stays locked at 360.
    prefs = setNavLocked(prefs, "chat", false);
    expect(getModuleShellLayout(prefs, "chat")).toMatchObject({ navWidth: 220, navLocked: false });
    expect(getModuleShellLayout(prefs, "notes")).toMatchObject({ navWidth: 360, navLocked: true });
  });

  it("locks Sub Actions width independently per module and independently from Nav lock", () => {
    let prefs = updateModuleShellLayout(parseShellLayoutPrefs(null), "vault", {
      navWidth: 310,
      subActionsWidth: 500,
    });
    prefs = setSubActionsLocked(prefs, "vault", true);
    expect(getModuleShellLayout(prefs, "vault")).toMatchObject({
      navWidth: 310,
      navLocked: false,
      subActionsWidth: 500,
      subActionsLocked: true,
    });

    // Locked Sub Actions ignores ordinary resize, allows force.
    const subIgnored = updateModuleShellLayout(prefs, "vault", { subActionsWidth: 640 });
    expect(getModuleShellLayout(subIgnored, "vault").subActionsWidth).toBe(500);
    const subForced = updateModuleShellLayout(prefs, "vault", { subActionsWidth: 640 }, { force: true });
    expect(getModuleShellLayout(subForced, "vault").subActionsWidth).toBe(640);
    expect(subForced.sharedSubActionsWidth).toBe(500);

    // Resizing unlocked "chat" updates shared Sub Actions width without touching locked "vault".
    prefs = updateModuleShellLayout(prefs, "chat", { subActionsWidth: 620 });
    expect(getModuleShellLayout(prefs, "chat")).toMatchObject({ subActionsWidth: 620, subActionsLocked: false });
    expect(getModuleShellLayout(prefs, "about")).toMatchObject({ subActionsWidth: 620, subActionsLocked: false });
    expect(getModuleShellLayout(prefs, "vault")).toMatchObject({ subActionsWidth: 500, subActionsLocked: true });

    // Unlocking "vault" Sub Actions returns it to shared 620.
    prefs = setSubActionsLocked(prefs, "vault", false);
    expect(getModuleShellLayout(prefs, "vault")).toMatchObject({ subActionsWidth: 620, subActionsLocked: false });
  });

  it("parses defensively, upgrades legacy & 099d13a JSON, and round-trips per-module locks through storage", () => {
    expect(parseShellLayoutPrefs("not json").modules).toEqual({});
    expect(parseShellLayoutPrefs("[1,2]").modules).toEqual({});

    // Pre-099d13a legacy version-1 blobs without shared-width/lock fields fall back to defaults.
    const legacy = parseShellLayoutPrefs('{"version":1,"modules":{"notes":{"navOpen":false,"navWidth":333}}}');
    expect(legacy.sharedNavWidth).toBe(NAV_DEFAULT_WIDTH);
    expect(legacy.sharedSubActionsWidth).toBe(SUB_ACTIONS_DEFAULT_WIDTH);
    expect(getModuleShellLayout(legacy, "notes")).toMatchObject({
      navOpen: false,
      navWidth: NAV_DEFAULT_WIDTH,
      navLocked: false,
      subActionsLocked: false,
    });

    // Commit 099d13a blobs with top-level global navLocked/subActionsLocked parse cleanly with per-module locks unlocked.
    const v099 = parseShellLayoutPrefs(
      '{"version":1,"sharedNavWidth":333,"sharedSubActionsWidth":520,"navLocked":true,"subActionsLocked":true,"modules":{"notes":{"navOpen":false,"navWidth":333,"subActionsOpen":true,"subActionsWidth":520}}}',
    );
    expect(v099.sharedNavWidth).toBe(333);
    expect(v099.sharedSubActionsWidth).toBe(520);
    expect(getModuleShellLayout(v099, "notes")).toMatchObject({
      navOpen: false,
      navWidth: 333,
      navLocked: false,
      subActionsOpen: true,
      subActionsWidth: 520,
      subActionsLocked: false,
    });

    // Garbage per-module fields still sanitize; shared fields clamp.
    expect(
      parseShellLayoutPrefs('{"modules":{"notes":{"navOpen":"yes","navWidth":99999,"navLocked":"yes"}}}')
        .modules.notes,
    ).toMatchObject({
      navOpen: true,
      navWidth: NAV_MAX_WIDTH,
      navLocked: false,
      subActionsLocked: false,
    });
    expect(parseShellLayoutPrefs('{"sharedNavWidth":99999,"sharedSubActionsWidth":-5}')).toMatchObject({
      sharedNavWidth: NAV_MAX_WIDTH,
      sharedSubActionsWidth: SUB_ACTIONS_MIN_WIDTH,
    });

    // Round-trip: two locked modules with independent widths + a distinct shared width.
    const store = memoryStorage();
    let prefs = parseShellLayoutPrefs(null);
    prefs = updateModuleShellLayout(prefs, "notes", { navWidth: 333 });
    prefs = setNavLocked(prefs, "notes", true);
    prefs = updateModuleShellLayout(prefs, "chat", { navWidth: 240, subActionsWidth: 580 });
    prefs = setSubActionsLocked(prefs, "chat", true);
    prefs = updateModuleShellLayout(prefs, "vault", { navWidth: 290, subActionsWidth: 460 });
    writeShellLayoutPrefs(prefs, store);
    expect(store.data.has("noodlecup:shell-layout")).toBe(true);

    const restored = readShellLayoutPrefs(store);
    expect(getModuleShellLayout(restored, "notes")).toMatchObject({
      navWidth: 333,
      navLocked: true,
      subActionsWidth: 460,
      subActionsLocked: false,
    });
    expect(getModuleShellLayout(restored, "chat")).toMatchObject({
      navWidth: 290,
      navLocked: false,
      subActionsWidth: 580,
      subActionsLocked: true,
    });
    expect(getModuleShellLayout(restored, "vault")).toMatchObject({
      navWidth: 290,
      navLocked: false,
      subActionsWidth: 460,
      subActionsLocked: false,
    });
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
