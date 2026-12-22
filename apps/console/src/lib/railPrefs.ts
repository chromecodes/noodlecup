/**
 * Pure persistence + ordering logic for the mini activity rail.
 *
 * Zero React/DOM coupling except the safe `localStorage` wrapper at the
 * bottom: every function takes plain data (and an optional injected storage
 * for tests) and returns new values without mutating its inputs.
 *
 * Stored under `noodlecup:rail-config` as versioned JSON. Malformed or
 * throwing storage always falls back to the defaults — the app must never
 * fail to boot because of a bad preference blob. Unknown (future plugin)
 * module ids in `order`/`hidden` are preserved verbatim so a temporarily
 * disabled plugin never loses its custom arrangement.
 */

export const RAIL_CONFIG_KEY = "noodlecup:rail-config";
export const RAIL_PREFS_VERSION = 1 as const;

/** Locked-in default rail order: Home → Chat → Dashboard → Usage → Git. */
export const DEFAULT_MODULE_ORDER = ["home", "chat", "dashboard", "usage", "git"] as const;

/** Core modules that guarantee the user can never lock themselves out. */
export const CORE_MODULE_IDS = ["home", "chat"] as const;

/** Fallback core module restored when every core module would be hidden. */
export const FALLBACK_CORE_MODULE_ID = "chat";

export interface RailPrefs {
  version: 1;
  /** Ordered module ids (visible first-class order; hidden ids keep their slot). */
  order: string[];
  /** Module ids moved off the rail into the `⋯` overflow menu. */
  hidden: string[];
  /** Module id opened on fresh load, or `"last"` for the last-active rules. */
  startupModule: string;
  /** Last module the user explicitly activated. */
  lastActiveModule: string;
  /** Globally show/hide module badges on the rail. */
  showBadges: boolean;
}

/** Minimal module shape the prefs logic needs — satisfied by `NoodlecupModule`. */
export interface RailModuleMeta {
  id: string;
  category?: string;
  defaultOrder?: number;
  defaultPinned?: boolean;
  removable?: boolean;
}

export type KnownRailModules = readonly (string | RailModuleMeta)[];

/** Structural storage seam so tests can inject an in-memory fake. */
export interface RailPrefsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

interface KnownMeta {
  idsInDefaultOrder: string[];
  metaById: ReadonlyMap<string, RailModuleMeta>;
}

function isStorageLike(value: unknown): value is RailPrefsStorage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { getItem?: unknown }).getItem === "function" &&
    typeof (value as { setItem?: unknown }).setItem === "function"
  );
}

function knownMeta(known?: KnownRailModules): KnownMeta {
  const metaById = new Map<string, RailModuleMeta>();
  if (!known || known.length === 0) {
    DEFAULT_MODULE_ORDER.forEach((id, index) => {
      metaById.set(id, {
        id,
        category: "core",
        defaultOrder: index + 1,
        defaultPinned: true,
        removable: id !== FALLBACK_CORE_MODULE_ID,
      });
    });
    return { idsInDefaultOrder: [...DEFAULT_MODULE_ORDER], metaById };
  }
  const entries: { meta: RailModuleMeta; index: number }[] = known.map((entry, index) => {
    const meta: RailModuleMeta = typeof entry === "string" ? { id: entry } : entry;
    return { meta, index };
  });
  entries.sort((a, b) => (a.meta.defaultOrder ?? a.index + 1) - (b.meta.defaultOrder ?? b.index + 1) || a.index - b.index);
  for (const { meta } of entries) {
    if (meta.id && !metaById.has(meta.id)) metaById.set(meta.id, meta);
  }
  return { idsInDefaultOrder: [...metaById.keys()], metaById };
}

function dedupeStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

/** First visible module in an already-normalized prefs object. */
function firstVisibleId(prefs: RailPrefs): string {
  const hidden = new Set(prefs.hidden);
  return prefs.order.find((id) => !hidden.has(id)) ?? prefs.order[0] ?? "home";
}

/** Fresh defaults: locked order, everything pinned, startup = `last`. */
export function defaultRailPrefs(known?: KnownRailModules): RailPrefs {
  const { idsInDefaultOrder, metaById } = knownMeta(known);
  const hidden = idsInDefaultOrder.filter((id) => metaById.get(id)?.defaultPinned === false);
  return {
    version: RAIL_PREFS_VERSION,
    order: [...idsInDefaultOrder],
    hidden,
    startupModule: "last",
    lastActiveModule: idsInDefaultOrder[0] ?? "home",
    showBadges: true,
  };
}

/**
 * Coerce arbitrary input (parsed JSON, partial objects, garbage) into a
 * valid `RailPrefs`:
 * - unknown future-plugin ids keep their slots in `order`/`hidden`;
 * - known modules missing from `order` append in `defaultOrder`;
 * - non-removable modules (the `chat` fallback) are never hidden;
 * - at least one core module (`home`/`chat`) always stays visible.
 * Never mutates the input.
 */
export function normalizeRailPrefs(input: unknown, known?: KnownRailModules): RailPrefs {
  const { idsInDefaultOrder, metaById } = knownMeta(known);
  const record: Record<string, unknown> =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};

  const order = dedupeStrings(record.order);
  for (const id of idsInDefaultOrder) {
    if (!order.includes(id)) order.push(id);
  }
  if (order.length === 0) order.push(...idsInDefaultOrder);

  let hidden = dedupeStrings(record.hidden).filter(
    (id) => metaById.get(id)?.removable !== false,
  );
  // Guardrail: never hide every core module — restore the chat fallback.
  const hiddenSet = new Set(hidden);
  const anyCoreVisible = CORE_MODULE_IDS.some((id) => order.includes(id) && !hiddenSet.has(id));
  if (!anyCoreVisible && order.includes(FALLBACK_CORE_MODULE_ID)) {
    hidden = hidden.filter((id) => id !== FALLBACK_CORE_MODULE_ID);
  }
  // Absolute last resort: an empty visible list gets its first module back.
  if (order.length > 0 && order.every((id) => new Set(hidden).has(id))) {
    hidden = hidden.filter((id) => id !== order[0]);
  }

  const startupModule =
    typeof record.startupModule === "string" && record.startupModule.length > 0
      ? record.startupModule
      : "last";
  const lastActiveModule =
    typeof record.lastActiveModule === "string" && record.lastActiveModule.length > 0
      ? record.lastActiveModule
      : (order[0] ?? "home");

  return {
    version: RAIL_PREFS_VERSION,
    order,
    hidden,
    startupModule,
    lastActiveModule,
    showBadges: typeof record.showBadges === "boolean" ? record.showBadges : true,
  };
}

/** Parse a stored JSON string (or already-parsed value); defaults on any failure. */
export function parseRailPrefs(raw: unknown, known?: KnownRailModules): RailPrefs {
  if (typeof raw === "string") {
    if (raw.trim().length === 0) return defaultRailPrefs(known);
    try {
      return normalizeRailPrefs(JSON.parse(raw) as unknown, known);
    } catch {
      return defaultRailPrefs(known);
    }
  }
  if (raw === null || raw === undefined) return defaultRailPrefs(known);
  return normalizeRailPrefs(raw, known);
}

export function serializeRailPrefs(prefs: RailPrefs, known?: KnownRailModules): string {
  return JSON.stringify(normalizeRailPrefs(prefs, known));
}

/** Ordered ids that are pinned on the rail (order minus hidden). */
export function visibleModuleIds(prefs: RailPrefs, known?: KnownRailModules): string[] {
  const normalized = normalizeRailPrefs(prefs, known);
  const hidden = new Set(normalized.hidden);
  return normalized.order.filter((id) => !hidden.has(id));
}

export const getVisibleModuleIds = visibleModuleIds;

/** Ids currently in the overflow, in rail order. */
export function hiddenModuleIds(prefs: RailPrefs, known?: KnownRailModules): string[] {
  const normalized = normalizeRailPrefs(prefs, known);
  const hidden = new Set(normalized.hidden);
  return normalized.order.filter((id) => hidden.has(id));
}

/**
 * Sort module objects by the prefs order. Modules missing from `order`
 * append in their `defaultOrder` (then input order); ids in `order` with
 * no matching module (future plugins) are simply skipped here.
 */
export function orderModules<T extends RailModuleMeta>(prefs: RailPrefs, modules: readonly T[]): T[] {
  const normalized = normalizeRailPrefs(prefs, modules as KnownRailModules);
  const rank = new Map(normalized.order.map((id, index) => [id, index] as const));
  return [...modules].sort((a, b) => {
    const ra = rank.get(a.id);
    const rb = rank.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return (a.defaultOrder ?? 0) - (b.defaultOrder ?? 0);
  });
}

export const sortModulesByPrefs = orderModules;

export interface StartupResolutionOptions {
  /** A thread is currently selected. */
  hasActiveThread?: boolean;
  /** Any thread exists at all (alias accepted). */
  hasThread?: boolean;
  /** Selected thread id (alias accepted). */
  activeThreadId?: string | null;
}

/**
 * Resolve which module opens on fresh load.
 *
 * - An explicit `startupModule` (not `"last"`) wins when it is in `order`.
 * - `"last"` follows the recorded module, except the home/chat pair follows
 *   thread presence: with an active thread it lands on `chat`, with no
 *   thread at all it lands on `home` (locked-in default). Other recorded
 *   modules (dashboard/usage/git/plugins) are honored either way.
 */
export function resolveStartupModule(
  prefs: RailPrefs,
  options?: StartupResolutionOptions,
  known?: KnownRailModules,
): string {
  const normalized = normalizeRailPrefs(prefs, known);
  const inOrder = (id: string) => normalized.order.includes(id);
  const fallback = firstVisibleId(normalized);

  if (normalized.startupModule !== "last") {
    return inOrder(normalized.startupModule) ? normalized.startupModule : fallback;
  }

  const hasThread =
    options?.hasActiveThread ?? options?.hasThread ?? (options?.activeThreadId ? true : undefined);
  const last = normalized.lastActiveModule;

  if (hasThread === true) {
    if (inOrder(last) && last !== "home") return last;
    if (inOrder("chat")) return "chat";
    return inOrder(last) ? last : fallback;
  }
  if (hasThread === false) {
    if (inOrder(last) && last !== "chat") return last;
    if (inOrder("home")) return "home";
    return inOrder(last) ? last : fallback;
  }
  return inOrder(last) ? last : fallback;
}

export const resolveInitialModule = resolveStartupModule;

/** Hide one module (no-op for non-removable modules or the last visible core). */
export function hideModule(prefs: RailPrefs, id: string, known?: KnownRailModules): RailPrefs {
  const normalized = normalizeRailPrefs(prefs, known);
  const { metaById } = knownMeta(known ?? (normalized.order as string[]));
  if (metaById.get(id)?.removable === false) return normalized;
  if (normalized.hidden.includes(id)) return normalized;
  return normalizeRailPrefs({ ...normalized, hidden: [...normalized.hidden, id] }, known);
}

/** Bring one module back onto the rail (its order slot is preserved). */
export function showModule(prefs: RailPrefs, id: string, known?: KnownRailModules): RailPrefs {
  const normalized = normalizeRailPrefs(prefs, known);
  if (!normalized.hidden.includes(id)) return normalized;
  return normalizeRailPrefs(
    { ...normalized, hidden: normalized.hidden.filter((h) => h !== id) },
    known,
  );
}

export function setModuleHidden(
  prefs: RailPrefs,
  id: string,
  hidden: boolean,
  known?: KnownRailModules,
): RailPrefs {
  return hidden ? hideModule(prefs, id, known) : showModule(prefs, id, known);
}

/** Flip visibility; respects the non-removable + core guardrails via `hideModule`. */
export function toggleModuleVisibility(
  prefs: RailPrefs,
  id: string,
  known?: KnownRailModules,
): RailPrefs {
  const normalized = normalizeRailPrefs(prefs, known);
  return normalized.hidden.includes(id)
    ? showModule(normalized, id, known)
    : hideModule(normalized, id, known);
}

/** Move a module one slot toward the front (`"up"`) or back (`"down"`) in `order`. */
export function moveModule(
  prefs: RailPrefs,
  id: string,
  direction: "up" | "down",
  known?: KnownRailModules,
): RailPrefs {
  const normalized = normalizeRailPrefs(prefs, known);
  const index = normalized.order.indexOf(id);
  const swap = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || swap < 0 || swap >= normalized.order.length) return normalized;
  const order = [...normalized.order];
  const a = order[index] as string;
  const b = order[swap] as string;
  order[index] = b;
  order[swap] = a;
  return normalizeRailPrefs({ ...normalized, order }, known);
}

/** Move a module to an absolute index in `order` (clamped to bounds). */
export function reorderModule(
  prefs: RailPrefs,
  id: string,
  toIndex: number,
  known?: KnownRailModules,
): RailPrefs {
  const normalized = normalizeRailPrefs(prefs, known);
  const from = normalized.order.indexOf(id);
  if (from < 0) return normalized;
  const order = [...normalized.order];
  const [moved] = order.splice(from, 1);
  const target = Math.min(Math.max(0, Math.trunc(toIndex)), order.length);
  order.splice(target, 0, moved as string);
  return normalizeRailPrefs({ ...normalized, order }, known);
}

export function setStartupModule(
  prefs: RailPrefs,
  startupModule: string,
  known?: KnownRailModules,
): RailPrefs {
  return normalizeRailPrefs(
    { ...normalizeRailPrefs(prefs, known), startupModule: startupModule || "last" },
    known,
  );
}

export function setShowBadges(
  prefs: RailPrefs,
  showBadges: boolean,
  known?: KnownRailModules,
): RailPrefs {
  return normalizeRailPrefs({ ...normalizeRailPrefs(prefs, known), showBadges }, known);
}

/** Record the module the user just activated (drives the `"last"` startup rule). */
export function recordActiveModule(
  prefs: RailPrefs,
  id: string,
  known?: KnownRailModules,
): RailPrefs {
  return normalizeRailPrefs({ ...normalizeRailPrefs(prefs, known), lastActiveModule: id }, known);
}

export function resetRailPrefs(known?: KnownRailModules): RailPrefs {
  return defaultRailPrefs(known);
}

// ---- Safe storage wrapper (the only impure seam) ----

function defaultStorage(): RailPrefsStorage | undefined {
  try {
    const storage = (globalThis as { localStorage?: RailPrefsStorage }).localStorage;
    return storage && typeof storage.getItem === "function" ? storage : undefined;
  } catch {
    return undefined;
  }
}

function resolveReadArgs(
  args: readonly unknown[],
): { known?: KnownRailModules; storage?: RailPrefsStorage } {
  let known: KnownRailModules | undefined;
  let storage: RailPrefsStorage | undefined;
  for (const arg of args) {
    if (arg === undefined || arg === null) continue;
    if (isStorageLike(arg)) storage = arg;
    else if (Array.isArray(arg)) known = arg as KnownRailModules;
  }
  return { known, storage };
}

/**
 * Read prefs from storage. Accepts `(knownModules?, storage?)` or a lone
 * storage object. Any failure (missing/throwing/malformed) → defaults.
 */
export function readRailPrefs(
  knownOrStorage?: KnownRailModules | RailPrefsStorage,
  storage?: RailPrefsStorage,
): RailPrefs {
  const resolved = resolveReadArgs([knownOrStorage, storage]);
  const store = resolved.storage ?? defaultStorage();
  if (!store) return defaultRailPrefs(resolved.known);
  try {
    return parseRailPrefs(store.getItem(RAIL_CONFIG_KEY), resolved.known);
  } catch {
    return defaultRailPrefs(resolved.known);
  }
}

export const loadRailPrefs = readRailPrefs;

/**
 * CustomEvent fired on `window` whenever rail prefs are successfully
 * persisted, so the shell (App.tsx) can apply `showBadges` / `startupModule`
 * changes immediately — no reload required.
 */
export const RAIL_PREFS_CHANGED_EVENT = "noodlecup:rail-prefs-changed";

function dispatchRailPrefsChanged(prefs: RailPrefs): void {
  try {
    if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
    window.dispatchEvent(new CustomEvent<RailPrefs>(RAIL_PREFS_CHANGED_EVENT, { detail: prefs }));
  } catch {
    /* non-browser or restricted environment: persistence still succeeded */
  }
}

/**
 * Subscribe to live rail-prefs changes (fired by `writeRailPrefs`). Returns
 * an unsubscribe function. No-ops (returns a noop unsubscribe) outside a
 * browser environment.
 */
export function subscribeRailPrefs(callback: (prefs: RailPrefs) => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (detail !== null && typeof detail === "object") callback(detail as RailPrefs);
  };
  window.addEventListener(RAIL_PREFS_CHANGED_EVENT, handler);
  return () => {
    try {
      window.removeEventListener(RAIL_PREFS_CHANGED_EVENT, handler);
    } catch {
      /* already gone */
    }
  };
}

/**
 * Persist prefs (normalized first). Silently no-ops when storage is
 * unavailable/throwing; resolves `true` when the write landed. A successful
 * write also fires `noodlecup:rail-prefs-changed` for live shell sync.
 */
export function writeRailPrefs(prefs: RailPrefs, storage?: RailPrefsStorage): boolean {
  const store = storage ?? defaultStorage();
  if (!store) return false;
  try {
    store.setItem(RAIL_CONFIG_KEY, serializeRailPrefs(prefs));
    dispatchRailPrefsChanged(prefs);
    return true;
  } catch {
    return false;
  }
}

export const saveRailPrefs = writeRailPrefs;
export const persistRailPrefs = writeRailPrefs;
