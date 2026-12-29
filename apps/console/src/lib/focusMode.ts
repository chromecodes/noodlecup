/**
 * Pure, React-free Focus Mode preferences and layout projection helpers
 * (docs/focus-mode-blueprint.md).
 *
 * Non-destructive: Focus Mode never mutates saved `shellPrefs` or
 * `rightPanelPrefs`, so turning it off restores every column verbatim.
 */

import type { ModuleShellLayout } from "./shellLayoutPrefs.js";

export type FocusContentWidth = "normal" | "reading" | "wide";

export interface FocusModePrefs {
  enabled: boolean;
  hideRail: boolean;
  hideNav: boolean;
  hideSubActions: boolean;
  dimChrome: boolean;
  maxContentWidth: FocusContentWidth;
}

const FOCUS_MODE_KEY = "noodlecup:focus-mode";
const FOCUS_WIDTHS: readonly FocusContentWidth[] = ["normal", "reading", "wide"];

export const DEFAULT_FOCUS_MODE_PREFS: Readonly<FocusModePrefs> = Object.freeze({
  enabled: false,
  hideRail: true,
  hideNav: true,
  hideSubActions: true,
  dimChrome: true,
  maxContentWidth: "reading",
});

/** Narrow an untrusted stored object into validated {@link FocusModePrefs}. */
export function parseFocusModePref(raw: unknown): FocusModePrefs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_FOCUS_MODE_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  const width = FOCUS_WIDTHS.find((w) => w === obj.maxContentWidth) ?? DEFAULT_FOCUS_MODE_PREFS.maxContentWidth;
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_FOCUS_MODE_PREFS.enabled,
    hideRail: typeof obj.hideRail === "boolean" ? obj.hideRail : DEFAULT_FOCUS_MODE_PREFS.hideRail,
    hideNav: typeof obj.hideNav === "boolean" ? obj.hideNav : DEFAULT_FOCUS_MODE_PREFS.hideNav,
    hideSubActions:
      typeof obj.hideSubActions === "boolean" ? obj.hideSubActions : DEFAULT_FOCUS_MODE_PREFS.hideSubActions,
    dimChrome: typeof obj.dimChrome === "boolean" ? obj.dimChrome : DEFAULT_FOCUS_MODE_PREFS.dimChrome,
    maxContentWidth: width,
  };
}

export function readFocusModePref(): FocusModePrefs {
  try {
    const raw = localStorage.getItem(FOCUS_MODE_KEY);
    if (!raw) return { ...DEFAULT_FOCUS_MODE_PREFS };
    return parseFocusModePref(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_FOCUS_MODE_PREFS };
  }
}

export function writeFocusModePref(prefs: FocusModePrefs): void {
  try {
    localStorage.setItem(FOCUS_MODE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore storage errors */
  }
}

/**
 * Derive the effective shell layout while Focus Mode is active without
 * overwriting the user's persisted pane open/closed state.
 */
export function effectiveFocusLayout(
  layout: ModuleShellLayout,
  focus: FocusModePrefs,
): ModuleShellLayout {
  if (!focus.enabled) return layout;
  return {
    ...layout,
    navOpen: focus.hideNav ? false : layout.navOpen,
    subActionsOpen: focus.hideSubActions ? false : layout.subActionsOpen,
  };
}

/** Minimal DOM subset for unit testing without jsdom. */
export interface FocusAttrTarget {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Sync Focus Mode CSS hook attributes onto the root element (`<html>`). */
export function applyFocusModeToElement(el: FocusAttrTarget, focus: FocusModePrefs): void {
  if (!focus.enabled) {
    el.removeAttribute("data-focus-mode");
    el.removeAttribute("data-focus-dim");
    el.removeAttribute("data-focus-width");
    return;
  }
  el.setAttribute("data-focus-mode", "on");
  if (focus.dimChrome) el.setAttribute("data-focus-dim", "on");
  else el.removeAttribute("data-focus-dim");
  el.setAttribute("data-focus-width", focus.maxContentWidth);
}

/** Label map for the Appearance reading-width selector. */
export const FOCUS_WIDTH_OPTIONS: ReadonlyArray<{
  id: FocusContentWidth;
  label: string;
  hint: string;
}> = [
  { id: "normal", label: "Normal", hint: "Balanced column" },
  { id: "reading", label: "Reading", hint: "Centered 760px" },
  { id: "wide", label: "Wide", hint: "Full width" },
];
