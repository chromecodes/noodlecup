/**
 * Docked right panel persistence + pure state helpers (blueprint §3).
 * Zero React, zero DOM beyond the injected storage seam — every transition is
 * a pure function so the tab bar, resize handle, and localStorage layer stay
 * trivially testable.
 */

export type RightPanelTabKind =
  | "info"
  | "diff"
  | "terminal"
  | "browser"
  | "chat"
  | "module"
  /** Recursive subagent tree of the active thread + in-panel subagent viewing. */
  | "subagents"
  /** Dual-surface Brainstorm companion (quick sketch beside live chat). */
  | "brainstorm"
  /** Phase T9 D2 developer tabs (Quick Code Viewer, Logs, API, DB, Tests). */
  | "files"
  | "logs"
  | "api"
  | "db"
  | "tests";

export interface RightPanelTab {
  id: string;
  kind: RightPanelTabKind;
  title: string;
  /** `kind: "module"` — the rail module id rendered via the registry. */
  moduleId?: string;
  /** `kind: "chat"` — the thread shown side-by-side; `kind: "subagents"` — the focused subagent thread. */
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
/** Per-thread tab layouts: `{ [threadId]: ThreadPanelState }` (bugfix: threads
 * used to share one panel, so switching threads leaked the previous setup). */
export const RIGHT_PANEL_THREADS_STORAGE_KEY = "noodlecup:right-panel:threads";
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
  "subagents",
  "brainstorm",
  "files",
  "logs",
  "api",
  "db",
  "tests",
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

// ---------------------------------------------------------------------------
// Per-thread right-panel layouts
// ---------------------------------------------------------------------------
//
// The GLOBAL record (`noodlecup:right-panel`) keeps the layout defaults every
// thread shares: panel `open` + `width`. Each THREAD gets its own preserved
// tab setup (`tabs` + `activeTabId`) under `noodlecup:right-panel:threads`, so
// switching threads immediately swaps the panel contents and returning to an
// earlier thread restores exactly that thread's layout. A thread opened for
// the first time gets a sensible default layout (Info + Browser).

/** Per-thread preserved panel state: tabs + which one is active. */
export interface ThreadPanelState {
  tabs: RightPanelTab[];
  activeTabId: string | null;
}

/**
 * Per-thread map: `{ [threadId]: { tabs, activeTabId } }`. Garbage entries
 * degrade to nothing (the thread simply gets the default layout).
 */
export type PerThreadRightPanelStates = Record<string, ThreadPanelState>;

/** Sensible first-open layout: a fresh Info tab and a Browser tab. */
export function defaultThreadPanelTabs(): RightPanelTab[] {
  return [
    { id: newTabId(), kind: "info", title: "Info" },
    { id: newTabId(), kind: "browser", title: "Browser" },
  ];
}

/** Pick the active tab id: the remembered one when valid, else the last tab. */
export function resolveActiveTabId(tabs: readonly RightPanelTab[], activeTabId: string | null): string | null {
  if (activeTabId !== null && tabs.some((t) => t.id === activeTabId)) return activeTabId;
  return tabs.length > 0 ? (tabs[tabs.length - 1]?.id ?? null) : null;
}

function isThreadPanelState(value: unknown): value is ThreadPanelState {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.tabs)) return false;
  const seen = new Set<string>();
  for (const entry of record.tabs) {
    if (!isTab(entry) || seen.has(entry.id)) return false;
    seen.add(entry.id);
  }
  if (record.activeTabId !== null && typeof record.activeTabId !== "string") return false;
  return true;
}

/** Parse the persisted per-thread map defensively; garbage → empty map. */
export function parsePerThreadRightPanelStates(raw: string | null): PerThreadRightPanelStates {
  if (raw === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const out: PerThreadRightPanelStates = {};
  for (const [threadId, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (threadId.length === 0 || !isThreadPanelState(value)) continue;
    out[threadId] = { tabs: value.tabs, activeTabId: value.activeTabId };
  }
  return out;
}

/** Read + validate the per-thread map; storage errors degrade to empty. */
export function readPerThreadRightPanelStates(storage?: RightPanelStorage): PerThreadRightPanelStates {
  try {
    const store = storage ?? globalThis.localStorage;
    return parsePerThreadRightPanelStates(store.getItem(RIGHT_PANEL_THREADS_STORAGE_KEY));
  } catch {
    return {};
  }
}

/** Persist one thread's panel state (merges into the stored map). */
export function writePerThreadRightPanelState(
  threadId: string,
  state: ThreadPanelState,
  storage?: RightPanelStorage,
): void {
  if (threadId.length === 0) return;
  try {
    const store = storage ?? globalThis.localStorage;
    const map = parsePerThreadRightPanelStates(store.getItem(RIGHT_PANEL_THREADS_STORAGE_KEY));
    map[threadId] = { tabs: state.tabs, activeTabId: state.activeTabId };
    store.setItem(RIGHT_PANEL_THREADS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage errors */
  }
}

/** Drop one thread's preserved layout (thread deletion). */
export function deletePerThreadRightPanelState(threadId: string, storage?: RightPanelStorage): void {
  try {
    const store = storage ?? globalThis.localStorage;
    const map = parsePerThreadRightPanelStates(store.getItem(RIGHT_PANEL_THREADS_STORAGE_KEY));
    if (!(threadId in map)) return;
    delete map[threadId];
    store.setItem(RIGHT_PANEL_THREADS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage errors */
  }
}

/**
 * Resolve the panel state to render for `threadId`:
 * - `null` (no active thread) → the global layout as-is.
 * - a thread → global `open`/`width` plus that thread's preserved tabs (or
 *   the sensible default layout on first open). Dangling active ids fall back
 *   to the last tab.
 */
export function resolveThreadPanelState(
  threadId: string | null,
  globalState: RightPanelState,
  perThread: PerThreadRightPanelStates,
): RightPanelState {
  if (threadId === null) return globalState;
  const preserved = perThread[threadId];
  const tabs = preserved ? preserved.tabs : defaultThreadPanelTabs();
  return {
    open: globalState.open,
    width: globalState.width,
    tabs,
    activeTabId: resolveActiveTabId(tabs, preserved ? preserved.activeTabId : null),
  };
}

// ---------------------------------------------------------------------------
// Grouped Right Panel `+` Add-Tab Picker Catalog
// ---------------------------------------------------------------------------

export type RightPanelTabGroupId = "workspace" | "dev_preview" | "tools_knowledge";

export interface RightPanelTabOption {
  kind: RightPanelTabKind;
  label: string;
  description: string;
  /** Present when `kind === "module"`. */
  moduleId?: string;
}

export interface RightPanelTabGroup {
  id: RightPanelTabGroupId;
  label: string;
  options: RightPanelTabOption[];
}

/**
 * Canonical grouped catalog for built-in right-panel tabs. Dynamic module
 * entries are appended into `Tools & Knowledge` by the caller so the picker
 * stays data-driven without hardcoding registered modules here.
 */
export const RIGHT_PANEL_TAB_GROUPS: ReadonlyArray<RightPanelTabGroup> = [
  {
    id: "workspace",
    label: "Workspace",
    options: [
      { kind: "info", label: "Info", description: "Thread metadata, model & context" },
      { kind: "chat", label: "Parallel Chat", description: "Run another thread side-by-side" },
      { kind: "subagents", label: "Subagents", description: "Inspect spawned subagent trees" },
      { kind: "brainstorm", label: "Brainstorm", description: "Sketch UI or flows beside chat" },
    ],
  },
  {
    id: "dev_preview",
    label: "Dev & Preview",
    options: [
      { kind: "browser", label: "Browser", description: "Live preview & CDP agent view" },
      { kind: "diff", label: "Git Diff", description: "Review uncommitted changes" },
      { kind: "terminal", label: "Terminal", description: "Integrated shell in worktree" },
      { kind: "files", label: "Files", description: "Browse & inspect project files" },
      { kind: "logs", label: "Logs", description: "Stream runtime & server logs" },
      { kind: "tests", label: "Tests", description: "Run & inspect test suites" },
    ],
  },
  {
    id: "tools_knowledge",
    label: "Tools & Knowledge",
    options: [
      { kind: "api", label: "API", description: "Send HTTP requests & inspect JSON" },
      { kind: "db", label: "DB", description: "Browse local SQLite tables" },
    ],
  },
];

/**
 * Build grouped picker options combining built-in groups with dynamically
 * registered rail modules, then filter by case-insensitive substring match
 * across label, description, and group label. Empty groups are omitted.
 */
export function filterRightPanelTabOptions(
  query: string,
  moduleOptions: ReadonlyArray<Pick<RightPanelTabOption, "moduleId" | "label" | "description">> = [],
): RightPanelTabGroup[] {
  const needle = query.trim().toLowerCase();
  const baseGroups: RightPanelTabGroup[] = RIGHT_PANEL_TAB_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    options:
      group.id === "tools_knowledge" && moduleOptions.length > 0
        ? [
            ...group.options,
            ...moduleOptions.map((mod) => ({
              kind: "module" as const,
              label: mod.label,
              description: mod.description,
              ...(mod.moduleId !== undefined ? { moduleId: mod.moduleId } : {}),
            })),
          ]
        : [...group.options],
  }));

  if (!needle) return baseGroups;

  return baseGroups
    .map((group) => {
      const groupMatches = group.label.toLowerCase().includes(needle);
      const options = groupMatches
        ? group.options
        : group.options.filter(
            (opt) =>
              opt.label.toLowerCase().includes(needle) ||
              opt.description.toLowerCase().includes(needle),
          );
      return { ...group, options };
    })
    .filter((group) => group.options.length > 0);
}
