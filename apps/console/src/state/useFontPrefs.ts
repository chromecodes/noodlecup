import { useCallback, useEffect, useState } from "react";
import {
  applyFontPrefsToRoot,
  defaultFontPrefs,
  normalizeFontPrefs,
  readFontPrefs,
  subscribeFontPrefs,
  writeFontPrefs,
  type FontPrefs,
  type FontScope,
  type FontScopePrefs,
} from "../lib/fontPrefs.js";

/**
 * React hook wrapping the pure fontPrefs seam (blueprint §2/§3): reads the
 * persisted prefs once, applies them to `<html>` live on every change,
 * persists each update, and stays in sync with `noodlecup:font-prefs-changed`
 * events fired by other components.
 *
 * Every mutation goes through `normalizeFontPrefs` + `writeFontPrefs`, so
 * nothing unvalidated ever reaches storage or the root's inline CSS vars.
 */
export function useFontPrefs(): {
  prefs: FontPrefs;
  updateScope: (scope: FontScope, patch: Partial<FontScopePrefs>) => void;
  resetScope: (scope: FontScope) => void;
  resetAll: () => void;
} {
  const [prefs, setPrefs] = useState<FontPrefs>(() => readFontPrefs());

  // Sync with writes from anywhere else (a second settings panel, future UI).
  useEffect(() => subscribeFontPrefs(setPrefs), []);

  // Live apply: every state change lands on the root's inline CSS vars
  // (removed again when a scope returns to its theme defaults).
  useEffect(() => {
    applyFontPrefsToRoot(prefs);
  }, [prefs]);

  const updateScope = useCallback(
    (scope: FontScope, patch: Partial<FontScopePrefs>) => {
      const next = normalizeFontPrefs({ ...prefs, [scope]: { ...prefs[scope], ...patch } });
      writeFontPrefs(next);
      setPrefs(next);
    },
    [prefs],
  );

  const resetScope = useCallback(
    (scope: FontScope) => {
      updateScope(scope, defaultFontPrefs()[scope]);
    },
    [updateScope],
  );

  const resetAll = useCallback(() => {
    const next = defaultFontPrefs();
    writeFontPrefs(next);
    setPrefs(next);
  }, []);

  return { prefs, updateScope, resetScope, resetAll };
}
