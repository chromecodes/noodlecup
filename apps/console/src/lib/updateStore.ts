import type { AppUpdateStatus, HarnessVersionInfo } from "../api.js";
import { readAutoUpdateCheckPref, writeAutoUpdateCheckPref } from "./prefs.js";
import { summarizeUpdates, type OverallUpdatesSummary } from "./updates.js";

/**
 * Pure, React-free shared update store so ActivityRail, SettingsNavList, and
 * UpdatesSection stay synchronized with a single cooldown-guarded fetch.
 */

export const UPDATE_CHECK_COOLDOWN_MS = 10 * 60_000;

export interface UpdateStoreSnapshot {
  autoCheck: boolean;
  harnesses: HarnessVersionInfo[] | null;
  summary: OverallUpdatesSummary;
  checking: boolean;
  lastCheckedAt: number | null;
  loadError: string | null;
  appUpdate: AppUpdateStatus | null;
  appChecking: boolean;
  appError: string | null;
}

export interface UpdateStoreFetchers {
  fetchHarnesses: () => Promise<{ ok: boolean; data: HarnessVersionInfo[] | null }>;
  fetchAppUpdate: (refresh: boolean) => Promise<{ ok: boolean; data: AppUpdateStatus | null }>;
  now?: () => number;
  readAutoCheck?: () => boolean;
  writeAutoCheck?: (enabled: boolean) => void;
  cooldownMs?: number;
}

export interface UpdateStore {
  getSnapshot(): UpdateStoreSnapshot;
  subscribe(listener: () => void): () => void;
  checkHarnesses(opts?: { force?: boolean }): Promise<void>;
  checkAppUpdate(opts?: { force?: boolean }): Promise<void>;
  setAutoCheck(next: boolean): void;
  setHarnesses(next: HarnessVersionInfo[] | null, checkedAt?: number): void;
}

export function createUpdateStore(deps: UpdateStoreFetchers): UpdateStore {
  const now = deps.now ?? Date.now;
  const readAuto = deps.readAutoCheck ?? readAutoUpdateCheckPref;
  const writeAuto = deps.writeAutoCheck ?? writeAutoUpdateCheckPref;
  const cooldownMs = deps.cooldownMs ?? UPDATE_CHECK_COOLDOWN_MS;

  let snapshot: UpdateStoreSnapshot = {
    autoCheck: readAuto(),
    harnesses: null,
    summary: summarizeUpdates(null),
    checking: false,
    lastCheckedAt: null,
    loadError: null,
    appUpdate: null,
    appChecking: false,
    appError: null,
  };

  let inFlightHarnesses: Promise<void> | null = null;
  let inFlightApp: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const emit = (patch: Partial<UpdateStoreSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const l of listeners) {
      try { l(); } catch { /* listener isolation */ }
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setHarnesses(next, checkedAt = now()) {
      emit({
        harnesses: next,
        summary: summarizeUpdates(next),
        lastCheckedAt: checkedAt,
        loadError: null,
      });
    },
    setAutoCheck(next) {
      writeAuto(next);
      emit({ autoCheck: next });
    },
    checkHarnesses(opts = {}) {
      const force = opts.force === true;
      if (inFlightHarnesses) return inFlightHarnesses;
      if (!force && !snapshot.autoCheck) return Promise.resolve();
      if (!force && snapshot.lastCheckedAt !== null && now() - snapshot.lastCheckedAt < cooldownMs) {
        return Promise.resolve();
      }
      emit({ checking: true, loadError: null });
      inFlightHarnesses = (async () => {
        try {
          const res = await deps.fetchHarnesses();
          const data = res.ok && Array.isArray(res.data) ? res.data : null;
          emit({
            harnesses: data,
            summary: summarizeUpdates(data),
            lastCheckedAt: now(),
            checking: false,
            loadError: null,
          });
        } catch (e) {
          emit({
            harnesses: null,
            summary: summarizeUpdates(null),
            checking: false,
            loadError: e instanceof Error ? e.message : String(e),
          });
        } finally {
          inFlightHarnesses = null;
        }
      })();
      return inFlightHarnesses;
    },
    checkAppUpdate(opts = {}) {
      const force = opts.force === true;
      if (inFlightApp) return inFlightApp;
      if (!force && !snapshot.autoCheck) return Promise.resolve();
      if (!force && snapshot.appUpdate && now() - snapshot.appUpdate.checkedAt < cooldownMs) {
        return Promise.resolve();
      }
      emit({ appChecking: true, appError: null });
      inFlightApp = (async () => {
        try {
          const res = await deps.fetchAppUpdate(force);
          emit({
            appUpdate: res.ok && res.data ? res.data : null,
            appChecking: false,
            appError: res.ok ? null : "App update check endpoint unavailable on this server.",
          });
        } catch (e) {
          emit({
            appChecking: false,
            appError: e instanceof Error ? e.message : String(e),
          });
        } finally {
          inFlightApp = null;
        }
      })();
      return inFlightApp;
    },
  };
}
