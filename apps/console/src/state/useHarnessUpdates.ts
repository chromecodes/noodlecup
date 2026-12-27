import { useCallback, useEffect, useSyncExternalStore } from "react";
import { api } from "../api.js";
import { createUpdateStore, type UpdateStoreSnapshot } from "../lib/updateStore.js";

const sharedUpdateStore = createUpdateStore({
  fetchHarnesses: () => api.harnessVersions(),
  fetchAppUpdate: (refresh) => api.appUpdateCheck(refresh),
});

let listenersMounted = 0;
let cleanupGlobal: (() => void) | null = null;

function ensureGlobalWatchers(): () => void {
  listenersMounted += 1;
  if (!cleanupGlobal && typeof window !== "undefined") {
    const onFocus = () => {
      void sharedUpdateStore.checkHarnesses();
      void sharedUpdateStore.checkAppUpdate();
    };
    const interval = window.setInterval(() => {
      void sharedUpdateStore.checkHarnesses();
      void sharedUpdateStore.checkAppUpdate();
    }, 10 * 60_000);
    window.addEventListener("focus", onFocus);
    cleanupGlobal = () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(interval);
    };
    // Kick off a single passive cooldown-guarded check when the shell boots.
    void sharedUpdateStore.checkHarnesses();
    void sharedUpdateStore.checkAppUpdate();
  }
  return () => {
    listenersMounted -= 1;
    if (listenersMounted === 0 && cleanupGlobal) {
      cleanupGlobal();
      cleanupGlobal = null;
    }
  };
}

export interface UseHarnessUpdatesResult extends UpdateStoreSnapshot {
  refreshHarnesses: (force?: boolean) => Promise<void>;
  refreshAppUpdate: (force?: boolean) => Promise<void>;
  toggleAutoCheck: () => void;
  totalAvailableUpdates: number;
}

/**
 * Shared subscription hook backed by the single cooldown-guarded update store.
 * Keeps ActivityRail, SettingsNavList, and UpdatesSection aligned with zero prop drilling.
 */
export function useHarnessUpdates(opts: { watchGlobal?: boolean } = {}): UseHarnessUpdatesResult {
  const snapshot = useSyncExternalStore(
    sharedUpdateStore.subscribe,
    sharedUpdateStore.getSnapshot,
    sharedUpdateStore.getSnapshot,
  );

  useEffect(() => {
    if (opts.watchGlobal === false) return;
    return ensureGlobalWatchers();
  }, [opts.watchGlobal]);

  const refreshHarnesses = useCallback((force = true) => sharedUpdateStore.checkHarnesses({ force }), []);
  const refreshAppUpdate = useCallback((force = true) => sharedUpdateStore.checkAppUpdate({ force }), []);
  const toggleAutoCheck = useCallback(() => {
    const next = !sharedUpdateStore.getSnapshot().autoCheck;
    sharedUpdateStore.setAutoCheck(next);
    if (next) {
      void sharedUpdateStore.checkHarnesses({ force: false });
      void sharedUpdateStore.checkAppUpdate({ force: false });
    }
  }, []);

  const appHasUpdate = snapshot.appUpdate?.status === "update_available" ? 1 : 0;
  return {
    ...snapshot,
    refreshHarnesses,
    refreshAppUpdate,
    toggleAutoCheck,
    totalAvailableUpdates: snapshot.summary.updatesAvailableCount + appHasUpdate,
  };
}
