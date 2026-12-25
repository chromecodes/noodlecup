/**
 * Per-module 4-column shell layout persistence (pure, zero React).
 *
 * Canonical columns (see `components/shell/FourColumnShell.tsx`):
 * 1. Module Column (`module-column`, fixed 48px, always visible)
 * 2. Module Nav Column (`module-nav`, Ctrl/Cmd+B, drag-resizable 180–420px)
 * 3. Module Workspace Column (`module-workspace`, flexible main area)
 * 4. Module Sub Actions Column (`module-sub-actions`, Ctrl/Cmd+J, drag-resizable 280–760px)
 *
 * Nav/Sub Actions **open state** and **width locks** (`navLocked` /
 * `subActionsLocked`) are persisted **per module** under the versioned key
 * `noodlecup:shell-layout`. Unlocked modules inherit and update the shared
 * widths (`sharedNavWidth` / `sharedSubActionsWidth`) when switching; locking a
 * column on a module captures that module's current effective width and
 * freezes resizing on that module independently while other unlocked modules
 * keep sharing widths without overwriting the locked module. Locked width
 * updates are ignored unless the caller explicitly passes `force`. Chat's
 * per-thread Sub Actions *tab* memory stays in `rightPanelPrefs.ts` — this
 * module only owns the widths/open defaults that the shell syncs with it.
 *
 * Backwards compatible: stored `version: 1` JSON without the shared-width /
 * lock fields (and commit `099d13a` blobs with top-level lock fields) falls
 * back cleanly to the defaults.
 */

export const SHELL_LAYOUT_STORAGE_KEY = "noodlecup:shell-layout";
export const SHELL_LAYOUT_VERSION = 1 as const;

export const NAV_MIN_WIDTH = 180;
export const NAV_MAX_WIDTH = 420;
export const NAV_DEFAULT_WIDTH = 260;

export const SUB_ACTIONS_MIN_WIDTH = 280;
export const SUB_ACTIONS_MAX_WIDTH = 760;
export const SUB_ACTIONS_DEFAULT_WIDTH = 440;

/** Fixed width of the Module Column (`module-column`). */
export const MODULE_COLUMN_WIDTH = 48;

export interface ModuleShellLayout {
  navOpen: boolean;
  navWidth: number;
  /** When true, this module's Nav Column keeps its own saved `navWidth` instead of inheriting `sharedNavWidth`. */
  navLocked: boolean;
  subActionsOpen: boolean;
  subActionsWidth: number;
  /** When true, this module's Sub Actions Column keeps its own saved `subActionsWidth` instead of inheriting `sharedSubActionsWidth`. */
  subActionsLocked: boolean;
}

export interface ShellLayoutPrefs {
  version: 1;
  /** Shared Nav width carried across unlocked modules when switching. */
  sharedNavWidth: number;
  /** Shared Sub Actions width carried across unlocked modules when switching. */
  sharedSubActionsWidth: number;
  /** Per-module open/closed state, individual width locks, and locked widths. */
  modules: Record<string, ModuleShellLayout>;
}

/** Optional knobs for `updateModuleShellLayout`. */
export interface UpdateShellLayoutOptions {
  /** Apply width updates even while the matching border is locked. */
  force?: boolean;
}

/** Storage seam mirroring the `localStorage` API (injected in tests). */
export interface ShellLayoutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Per-module sensible defaults: Nav open where a nav exists; Sub Actions open only for inspector-led modules. */
const DEFAULTS_BY_MODULE: Record<string, Partial<ModuleShellLayout>> = {
  home: { navOpen: true, subActionsOpen: false },
  chat: { navOpen: true, subActionsOpen: false },
  settings: { navOpen: true, subActionsOpen: false },
  notes: { navOpen: true, subActionsOpen: false },
  vault: { navOpen: true, subActionsOpen: true },
  "ui-guide": { navOpen: true, subActionsOpen: true },
  // The full-screen About workspace shows all four columns out of the box.
  about: { navOpen: true, subActionsOpen: true },
};

export function clampNavWidth(width: number): number {
  if (!Number.isFinite(width)) return NAV_DEFAULT_WIDTH;
  return Math.min(NAV_MAX_WIDTH, Math.max(NAV_MIN_WIDTH, Math.round(width)));
}

export function clampSubActionsWidth(width: number): number {
  if (!Number.isFinite(width)) return SUB_ACTIONS_DEFAULT_WIDTH;
  return Math.min(SUB_ACTIONS_MAX_WIDTH, Math.max(SUB_ACTIONS_MIN_WIDTH, Math.round(width)));
}

/** Default layout for a module (known modules get tailored open defaults). */
export function defaultModuleShellLayout(moduleId?: string): ModuleShellLayout {
  const known = moduleId ? DEFAULTS_BY_MODULE[moduleId] : undefined;
  return {
    navOpen: known?.navOpen ?? true,
    navWidth: NAV_DEFAULT_WIDTH,
    navLocked: false,
    subActionsOpen: known?.subActionsOpen ?? false,
    subActionsWidth: SUB_ACTIONS_DEFAULT_WIDTH,
    subActionsLocked: false,
  };
}

export function defaultShellLayoutPrefs(): ShellLayoutPrefs {
  return {
    version: SHELL_LAYOUT_VERSION,
    sharedNavWidth: NAV_DEFAULT_WIDTH,
    sharedSubActionsWidth: SUB_ACTIONS_DEFAULT_WIDTH,
    modules: {},
  };
}

function sanitizeModuleLayout(value: unknown, moduleId: string): ModuleShellLayout {
  const fallback = defaultModuleShellLayout(moduleId);
  if (typeof value !== "object" || value === null) return fallback;
  const record = value as Record<string, unknown>;
  return {
    navOpen: typeof record.navOpen === "boolean" ? record.navOpen : fallback.navOpen,
    navWidth: clampNavWidth(typeof record.navWidth === "number" ? record.navWidth : fallback.navWidth),
    navLocked: record.navLocked === true,
    subActionsOpen:
      typeof record.subActionsOpen === "boolean" ? record.subActionsOpen : fallback.subActionsOpen,
    subActionsWidth: clampSubActionsWidth(
      typeof record.subActionsWidth === "number" ? record.subActionsWidth : fallback.subActionsWidth,
    ),
    subActionsLocked: record.subActionsLocked === true,
  };
}

/** Parse persisted prefs defensively; garbage degrades to defaults. */
export function parseShellLayoutPrefs(raw: string | null): ShellLayoutPrefs {
  if (raw === null) return defaultShellLayoutPrefs();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaultShellLayoutPrefs();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return defaultShellLayoutPrefs();
  const record = parsed as Record<string, unknown>;
  const modulesRaw = record.modules;
  const modules: Record<string, ModuleShellLayout> = {};
  if (typeof modulesRaw === "object" && modulesRaw !== null && !Array.isArray(modulesRaw)) {
    for (const [moduleId, value] of Object.entries(modulesRaw as Record<string, unknown>)) {
      if (moduleId.length === 0) continue;
      modules[moduleId] = sanitizeModuleLayout(value, moduleId);
    }
  }
  // Legacy `version: 1` blobs without shared-width fields (and commit `099d13a`
  // blobs that held top-level global lock flags) degrade cleanly: shared widths
  // clamp or default and per-module locks start unlocked unless set per module.
  return {
    version: SHELL_LAYOUT_VERSION,
    sharedNavWidth:
      typeof record.sharedNavWidth === "number" ? clampNavWidth(record.sharedNavWidth) : NAV_DEFAULT_WIDTH,
    sharedSubActionsWidth:
      typeof record.sharedSubActionsWidth === "number"
        ? clampSubActionsWidth(record.sharedSubActionsWidth)
        : SUB_ACTIONS_DEFAULT_WIDTH,
    modules,
  };
}

/**
 * Effective layout for a module: stored per-module open/closed state and lock
 * flags paired with either that module's saved locked width (when locked) or
 * the shared width (when unlocked).
 */
export function getModuleShellLayout(prefs: ShellLayoutPrefs, moduleId: string): ModuleShellLayout {
  const stored = prefs.modules[moduleId];
  const base = stored ? sanitizeModuleLayout(stored, moduleId) : defaultModuleShellLayout(moduleId);
  return {
    navOpen: base.navOpen,
    navWidth: base.navLocked ? clampNavWidth(base.navWidth) : clampNavWidth(prefs.sharedNavWidth),
    navLocked: base.navLocked,
    subActionsOpen: base.subActionsOpen,
    subActionsWidth: base.subActionsLocked
      ? clampSubActionsWidth(base.subActionsWidth)
      : clampSubActionsWidth(prefs.sharedSubActionsWidth),
    subActionsLocked: base.subActionsLocked,
  };
}

/**
 * Return new prefs with one module's layout patched (widths clamped, input
 * untouched). For unlocked borders, width patches update `sharedNavWidth` /
 * `sharedSubActionsWidth` so every unlocked module inherits them without
 * overwriting locked modules. When the target module's matching border is
 * locked, width updates are ignored unless `options.force` is passed (which
 * updates that module's saved width without mutating shared widths).
 * `navOpen` / `subActionsOpen` always stay per module.
 */
export function updateModuleShellLayout(
  prefs: ShellLayoutPrefs,
  moduleId: string,
  patch: Partial<ModuleShellLayout>,
  options?: UpdateShellLayoutOptions,
): ShellLayoutPrefs {
  const current = getModuleShellLayout(prefs, moduleId);
  const force = options?.force === true;
  const nextNavLocked = typeof patch.navLocked === "boolean" ? patch.navLocked : current.navLocked;
  const nextSubActionsLocked =
    typeof patch.subActionsLocked === "boolean" ? patch.subActionsLocked : current.subActionsLocked;

  const allowNavResize = patch.navWidth !== undefined && (force || !current.navLocked);
  const allowSubActionsResize = patch.subActionsWidth !== undefined && (force || !current.subActionsLocked);

  const nextNavWidth = allowNavResize
    ? clampNavWidth(patch.navWidth!)
    : nextNavLocked
      ? current.navWidth
      : clampNavWidth(prefs.sharedNavWidth);
  const nextSubActionsWidth = allowSubActionsResize
    ? clampSubActionsWidth(patch.subActionsWidth!)
    : nextSubActionsLocked
      ? current.subActionsWidth
      : clampSubActionsWidth(prefs.sharedSubActionsWidth);

  const next: ModuleShellLayout = {
    navOpen: typeof patch.navOpen === "boolean" ? patch.navOpen : current.navOpen,
    navWidth: nextNavWidth,
    navLocked: nextNavLocked,
    subActionsOpen:
      typeof patch.subActionsOpen === "boolean" ? patch.subActionsOpen : current.subActionsOpen,
    subActionsWidth: nextSubActionsWidth,
    subActionsLocked: nextSubActionsLocked,
  };

  const shareNavWidth = allowNavResize && !nextNavLocked;
  const shareSubActionsWidth = allowSubActionsResize && !nextSubActionsLocked;
  return {
    version: SHELL_LAYOUT_VERSION,
    sharedNavWidth: shareNavWidth ? next.navWidth : prefs.sharedNavWidth,
    sharedSubActionsWidth: shareSubActionsWidth ? next.subActionsWidth : prefs.sharedSubActionsWidth,
    modules: { ...prefs.modules, [moduleId]: next },
  };
}

function setColumnLocked(
  prefs: ShellLayoutPrefs,
  moduleId: string,
  column: "nav" | "subActions",
  locked: boolean,
): ShellLayoutPrefs {
  const current = getModuleShellLayout(prefs, moduleId);
  const next: ModuleShellLayout =
    column === "nav"
      ? {
          ...current,
          navLocked: locked,
          navWidth: locked ? current.navWidth : clampNavWidth(prefs.sharedNavWidth),
        }
      : {
          ...current,
          subActionsLocked: locked,
          subActionsWidth: locked ? current.subActionsWidth : clampSubActionsWidth(prefs.sharedSubActionsWidth),
        };
  return {
    ...prefs,
    modules: { ...prefs.modules, [moduleId]: next },
  };
}

/** Lock (or unlock) the Module Nav Column resize border for `moduleId`, capturing its current width on lock. */
export function setNavLocked(prefs: ShellLayoutPrefs, moduleId: string, locked: boolean): ShellLayoutPrefs {
  return setColumnLocked(prefs, moduleId, "nav", locked);
}

/** Lock (or unlock) the Module Sub Actions Column resize border for `moduleId`, capturing its current width on lock. */
export function setSubActionsLocked(prefs: ShellLayoutPrefs, moduleId: string, locked: boolean): ShellLayoutPrefs {
  return setColumnLocked(prefs, moduleId, "subActions", locked);
}

export function readShellLayoutPrefs(storage?: ShellLayoutStorage): ShellLayoutPrefs {
  try {
    const store = storage ?? globalThis.localStorage;
    return parseShellLayoutPrefs(store.getItem(SHELL_LAYOUT_STORAGE_KEY));
  } catch {
    return defaultShellLayoutPrefs();
  }
}

export function writeShellLayoutPrefs(prefs: ShellLayoutPrefs, storage?: ShellLayoutStorage): void {
  try {
    const store = storage ?? globalThis.localStorage;
    store.setItem(SHELL_LAYOUT_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore storage errors */
  }
}
