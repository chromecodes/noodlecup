import type { ThreadRecord } from "@noodlecup/domain";

/** Minimal storage seam so helpers remain unit-testable without a DOM. */
export interface WorkspaceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const ACTIVE_THREAD_STORAGE_KEY = "noodlecup:active-thread-id";

function defaultStorage(): WorkspaceStorage | null {
  try {
    const s = (globalThis as { localStorage?: WorkspaceStorage }).localStorage;
    return s ?? null;
  } catch {
    return null;
  }
}

/** Read the last active thread ID from storage; missing/corrupt → `null`. */
export function readLastActiveThreadId(storage?: WorkspaceStorage | null): string | null {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return null;
  try {
    const raw = store.getItem(ACTIVE_THREAD_STORAGE_KEY);
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/** Persist (or clear) the last active thread ID; storage failures are swallowed. */
export function writeLastActiveThreadId(
  threadId: string | null,
  storage?: WorkspaceStorage | null,
): void {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return;
  try {
    if (threadId && threadId.trim().length > 0) {
      store.setItem(ACTIVE_THREAD_STORAGE_KEY, threadId.trim());
    } else {
      store.removeItem(ACTIVE_THREAD_STORAGE_KEY);
    }
  } catch {
    /* storage unavailable (private mode / quota) */
  }
}

/**
 * Reconcile a restored thread ID against live threads: keep it when it still
 * exists, otherwise fall back to the first live thread (or `null` when empty).
 */
export function resolveRestoredThreadId(
  candidateId: string | null,
  threads: readonly Pick<ThreadRecord, "id">[],
): string | null {
  if (candidateId && threads.some((t) => t.id === candidateId)) return candidateId;
  return threads[0]?.id ?? null;
}

// ---------------------------------------------------------------------------
// Tool profile preferences (0.1 integration wiring — Settings → Tools card)
// ---------------------------------------------------------------------------

export const TOOL_PROFILE_STORAGE_KEY = "noodlecup:tool-profile";

export interface ToolProfilePrefs {
  /** Active profile id (`minimal` / `frontend` / `backend_infra` / `full`). */
  profileId: string;
  /** Force-include / force-exclude tool names (exclude always wins). */
  include: string[];
  exclude: string[];
}

/** Read the persisted tool-profile prefs; missing/corrupt → honest defaults. */
export function readToolProfilePrefs(storage?: WorkspaceStorage | null): ToolProfilePrefs {
  const store = storage === undefined ? defaultStorage() : storage;
  const defaults: ToolProfilePrefs = { profileId: "full", include: [], exclude: [] };
  if (!store) return defaults;
  try {
    const raw = store.getItem(TOOL_PROFILE_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<ToolProfilePrefs>;
    return {
      profileId: typeof parsed.profileId === "string" && parsed.profileId.trim() ? parsed.profileId : defaults.profileId,
      include: Array.isArray(parsed.include) ? parsed.include.filter((n): n is string => typeof n === "string") : [],
      exclude: Array.isArray(parsed.exclude) ? parsed.exclude.filter((n): n is string => typeof n === "string") : [],
    };
  } catch {
    return defaults;
  }
}

/** Persist tool-profile prefs; storage failures are swallowed (best-effort). */
export function writeToolProfilePrefs(prefs: ToolProfilePrefs, storage?: WorkspaceStorage | null): void {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return;
  try {
    store.setItem(TOOL_PROFILE_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* storage unavailable (private mode / quota) */
  }
}
