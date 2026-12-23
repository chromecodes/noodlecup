/**
 * Per-module 4-column shell layout persistence (pure, zero React).
 *
 * Canonical columns (see `components/shell/FourColumnShell.tsx`):
 * 1. Module Column (`module-column`, fixed 48px, always visible)
 * 2. Module Nav Column (`module-nav`, Ctrl/Cmd+B, drag-resizable 180–420px)
 * 3. Module Workspace Column (`module-workspace`, flexible main area)
 * 4. Module Sub Actions Column (`module-sub-actions`, Ctrl/Cmd+J, drag-resizable 280–760px)
 *
 * Nav/Sub Actions open state and widths are persisted **per module** under
 * the versioned key `noodlecup:shell-layout`. Chat's per-thread Sub Actions
 * *tab* memory stays in `rightPanelPrefs.ts` — this module only owns the
 * per-module width/open defaults that the shell syncs with it for Chat.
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
  subActionsOpen: boolean;
  subActionsWidth: number;
}

export interface ShellLayoutPrefs {
  version: 1;
  modules: Record<string, ModuleShellLayout>;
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
    subActionsOpen: known?.subActionsOpen ?? false,
    subActionsWidth: SUB_ACTIONS_DEFAULT_WIDTH,
  };
}

export function defaultShellLayoutPrefs(): ShellLayoutPrefs {
  return { version: SHELL_LAYOUT_VERSION, modules: {} };
}

function sanitizeModuleLayout(value: unknown, moduleId: string): ModuleShellLayout {
  const fallback = defaultModuleShellLayout(moduleId);
  if (typeof value !== "object" || value === null) return fallback;
  const record = value as Record<string, unknown>;
  return {
    navOpen: typeof record.navOpen === "boolean" ? record.navOpen : fallback.navOpen,
    navWidth: clampNavWidth(typeof record.navWidth === "number" ? record.navWidth : fallback.navWidth),
    subActionsOpen:
      typeof record.subActionsOpen === "boolean" ? record.subActionsOpen : fallback.subActionsOpen,
    subActionsWidth: clampSubActionsWidth(
      typeof record.subActionsWidth === "number" ? record.subActionsWidth : fallback.subActionsWidth,
    ),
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
  return { version: SHELL_LAYOUT_VERSION, modules };
}

/** Effective layout for a module: stored entry (sanitized) or the module default. */
export function getModuleShellLayout(prefs: ShellLayoutPrefs, moduleId: string): ModuleShellLayout {
  const stored = prefs.modules[moduleId];
  return stored ? sanitizeModuleLayout(stored, moduleId) : defaultModuleShellLayout(moduleId);
}

/** Return new prefs with one module's layout patched (widths clamped, input untouched). */
export function updateModuleShellLayout(
  prefs: ShellLayoutPrefs,
  moduleId: string,
  patch: Partial<ModuleShellLayout>,
): ShellLayoutPrefs {
  const current = getModuleShellLayout(prefs, moduleId);
  const next: ModuleShellLayout = {
    navOpen: typeof patch.navOpen === "boolean" ? patch.navOpen : current.navOpen,
    navWidth: patch.navWidth !== undefined ? clampNavWidth(patch.navWidth) : current.navWidth,
    subActionsOpen:
      typeof patch.subActionsOpen === "boolean" ? patch.subActionsOpen : current.subActionsOpen,
    subActionsWidth:
      patch.subActionsWidth !== undefined ? clampSubActionsWidth(patch.subActionsWidth) : current.subActionsWidth,
  };
  return { version: SHELL_LAYOUT_VERSION, modules: { ...prefs.modules, [moduleId]: next } };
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
