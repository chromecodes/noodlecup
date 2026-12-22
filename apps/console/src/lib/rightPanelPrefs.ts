/**
 * Docked right panel persistence + pure state helpers (blueprint §3).
 * Zero React, zero DOM beyond the injected storage seam — every transition is
 * a pure function so the tab bar, resize handle, and localStorage layer stay
 * trivially testable.
 */

export type RightPanelTabKind = "info" | "diff" | "terminal" | "browser" | "chat" | "module";

export interface RightPanelTab {
  id: string;
  kind: RightPanelTabKind;
  title: string;
  /** `kind: "module"` — the rail module id rendered via the registry. */
  moduleId?: string;
  /** `kind: "chat"` — the thread shown side-by-side. */
  threadId?: string;
  /** `kind: "browser"` — last normalized URL. */
  url?: string;
}

export interface RightPanelState {
  open: boolean;
  /** Clamped to RIGHT_PANEL_MIN_WIDTH..RIGHT_PANEL_MAX_WIDTH. */
  width: number;
  activeTabId: string | null;
  tabs: RightPanelTab[];
}

/** Storage seam mirroring the `localStorage` API (injected in tests). */
export interface RightPanelStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const RIGHT_PANEL_STORAGE_KEY = "noodlecup:right-panel";
export const RIGHT_PANEL_MIN_WIDTH = 320;
export const RIGHT_PANEL_MAX_WIDTH = 760;
export const RIGHT_PANEL_DEFAULT_WIDTH = 440;

const TAB_KINDS: ReadonlySet<string> = new Set<RightPanelTabKind>([
  "info",
  "diff",
  "terminal",
  "browser",
  "chat",
  "module",
]);

/** Clamp any width (including NaN/Infinity) into the 320..760 resize range. */
export function clampPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return RIGHT_PANEL_DEFAULT_WIDTH;
  return Math.min(RIGHT_PANEL_MAX_WIDTH, Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(width)));
}

export function defaultRightPanelState(): RightPanelState {
  return { open: false, width: RIGHT_PANEL_DEFAULT_WIDTH, activeTabId: null, tabs: [] };
}

/** Unique tab id: crypto.randomUUID when available, else a time+noise fallback. */
export function newTabId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Append a tab (or re-activate an existing one by id) and make it the active
 * tab. Opening the panel is implied: a tab you just added is a tab you want
 * to see.
 */
export function addPanelTab(state: RightPanelState, tab: RightPanelTab): RightPanelState {
  const existing = state.tabs.some((t) => t.id === tab.id);
  const tabs = existing ? state.tabs : [...state.tabs, tab];
  return { ...state, open: true, tabs, activeTabId: tab.id };
}

/**
 * Close a tab and pick its neighbor as the replacement active tab (last tab,
 * else the previous one, else null when nothing remains). Unknown ids are a
 * no-op returning the same state.
 */
export function closePanelTab(state: RightPanelState, tabId: string): RightPanelState {
  const index = state.tabs.findIndex((t) => t.id === tabId);
  if (index < 0) return state;
  const tabs = state.tabs.filter((t) => t.id !== tabId);
  let activeTabId = state.activeTabId;
  if (state.activeTabId === tabId) {
    activeTabId = tabs.length > 0 ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null) : null;
  }
  return { ...state, tabs, activeTabId };
}

/** Patch one tab's fields (e.g. a browser tab's remembered URL). */
export function updatePanelTab(
  state: RightPanelState,
  tabId: string,
  patch: Partial<Omit<RightPanelTab, "id">>,
): RightPanelState {
  if (!state.tabs.some((t) => t.id === tabId)) return state;
  return { ...state, tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, ...patch, id: t.id } : t)) };
}

function isTab(value: unknown): value is RightPanelTab {
  if (typeof value !== "object" || value === null) return false;
  const tab = value as Record<string, unknown>;
  return (
    typeof tab.id === "string" &&
    tab.id.length > 0 &&
    typeof tab.kind === "string" &&
    TAB_KINDS.has(tab.kind) &&
    typeof tab.title === "string"
  );
}

/**
 * Parse persisted panel state defensively: garbage JSON, wrong shapes, unknown
 * tab kinds, and dangling active ids all degrade to a sane default instead of
 * crashing the shell at boot.
 */
export function parseRightPanelState(raw: string | null): RightPanelState {
  if (raw === null) return defaultRightPanelState();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaultRightPanelState();
  }
  if (typeof parsed !== "object" || parsed === null) return defaultRightPanelState();
  const record = parsed as Record<string, unknown>;

  const open = typeof record.open === "boolean" ? record.open : false;
  const width = clampPanelWidth(typeof record.width === "number" ? record.width : RIGHT_PANEL_DEFAULT_WIDTH);

  const tabs: RightPanelTab[] = [];
  const seen = new Set<string>();
  if (Array.isArray(record.tabs)) {
    for (const entry of record.tabs) {
      if (!isTab(entry) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const tab: RightPanelTab = { id: entry.id, kind: entry.kind, title: entry.title };
      if (typeof entry.moduleId === "string") tab.moduleId = entry.moduleId;
      if (typeof entry.threadId === "string") tab.threadId = entry.threadId;
      if (typeof entry.url === "string") tab.url = entry.url;
      tabs.push(tab);
    }
  }

  const activeTabId =
    typeof record.activeTabId === "string" && tabs.some((t) => t.id === record.activeTabId)
      ? record.activeTabId
      : tabs[tabs.length - 1]?.id ?? null;

  return { open, width, activeTabId, tabs };
}

/** Read + validate persisted state; storage errors degrade to the default. */
export function readRightPanelState(storage?: RightPanelStorage): RightPanelState {
  try {
    const store = storage ?? globalThis.localStorage;
    return parseRightPanelState(store.getItem(RIGHT_PANEL_STORAGE_KEY));
  } catch {
    return defaultRightPanelState();
  }
}

/** Persist state; storage errors are ignored (prefs are best-effort). */
export function writeRightPanelState(state: RightPanelState, storage?: RightPanelStorage): void {
  try {
    const store = storage ?? globalThis.localStorage;
    store.setItem(RIGHT_PANEL_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore storage errors */
  }
}
