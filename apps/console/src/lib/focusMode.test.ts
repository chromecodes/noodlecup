import { describe, expect, it } from "vitest";
import {
  DEFAULT_FOCUS_MODE_PREFS,
  applyFocusModeToElement,
  effectiveFocusLayout,
  parseFocusModePref,
  type FocusAttrTarget,
} from "./focusMode.js";
import type { ModuleShellLayout } from "./shellLayoutPrefs.js";

function fakeTarget(): FocusAttrTarget & { attrs: Map<string, string> } {
  const attrs = new Map<string, string>();
  return {
    attrs,
    setAttribute: (k, v) => { attrs.set(k, v); },
    removeAttribute: (k) => { attrs.delete(k); },
  };
}

const SAMPLE_LAYOUT: ModuleShellLayout = {
  navOpen: true,
  subActionsOpen: true,
  navWidth: 260,
  subActionsWidth: 420,
  navLocked: false,
  subActionsLocked: false,
};

describe("focusMode helpers", () => {
  it("recovers safely from corrupt or partial stored payloads", () => {
    expect(parseFocusModePref(null)).toEqual(DEFAULT_FOCUS_MODE_PREFS);
    expect(parseFocusModePref("bad")).toEqual(DEFAULT_FOCUS_MODE_PREFS);
    expect(parseFocusModePref([])).toEqual(DEFAULT_FOCUS_MODE_PREFS);
    expect(
      parseFocusModePref({ enabled: true, hideRail: false, maxContentWidth: "huge" }),
    ).toEqual({
      ...DEFAULT_FOCUS_MODE_PREFS,
      enabled: true,
      hideRail: false,
      maxContentWidth: "reading",
    });
  });

  it("masks nav and subActions only when Focus Mode is enabled (non-destructive)", () => {
    const off = { ...DEFAULT_FOCUS_MODE_PREFS, enabled: false };
    expect(effectiveFocusLayout(SAMPLE_LAYOUT, off)).toEqual(SAMPLE_LAYOUT);

    const hideBoth = { ...DEFAULT_FOCUS_MODE_PREFS, enabled: true, hideNav: true, hideSubActions: true };
    expect(effectiveFocusLayout(SAMPLE_LAYOUT, hideBoth)).toEqual({
      ...SAMPLE_LAYOUT,
      navOpen: false,
      subActionsOpen: false,
    });

    const keepNav = { ...DEFAULT_FOCUS_MODE_PREFS, enabled: true, hideNav: false, hideSubActions: true };
    expect(effectiveFocusLayout(SAMPLE_LAYOUT, keepNav)).toEqual({
      ...SAMPLE_LAYOUT,
      navOpen: true,
      subActionsOpen: false,
    });
    // Original layout object is never mutated.
    expect(SAMPLE_LAYOUT.navOpen).toBe(true);
    expect(SAMPLE_LAYOUT.subActionsOpen).toBe(true);
  });

  it("syncs and clears root DOM attributes cleanly", () => {
    const el = fakeTarget();
    applyFocusModeToElement(el, {
      ...DEFAULT_FOCUS_MODE_PREFS,
      enabled: true,
      dimChrome: true,
      maxContentWidth: "normal",
    });
    expect(el.attrs.get("data-focus-mode")).toBe("on");
    expect(el.attrs.get("data-focus-dim")).toBe("on");
    expect(el.attrs.get("data-focus-width")).toBe("normal");

    applyFocusModeToElement(el, {
      ...DEFAULT_FOCUS_MODE_PREFS,
      enabled: true,
      dimChrome: false,
      maxContentWidth: "wide",
    });
    expect(el.attrs.has("data-focus-dim")).toBe(false);
    expect(el.attrs.get("data-focus-width")).toBe("wide");

    applyFocusModeToElement(el, { ...DEFAULT_FOCUS_MODE_PREFS, enabled: false });
    expect(el.attrs.size).toBe(0);
  });
});
