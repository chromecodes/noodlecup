import { DEFAULT_THEME_MODE, TTS_ENGINES, TTS_SPEEDS, type ThemeMode, type TtsEngine, type TtsSpeed } from "@noodlecup/mobile-core";

export interface MobilePrefs {
  theme: ThemeMode;
  fontScale: "standard" | "large";
  density: "comfortable" | "compact";
  ttsEngine: TtsEngine;
  ttsVoice: string | null;
  ttsSpeed: TtsSpeed;
  blockTtsOnCellular: boolean;
  foregroundSounds: boolean;
  foregroundHaptics: boolean;
  approvalBannerPersist: boolean;
}

export const DEFAULT_PREFS: MobilePrefs = {
  theme: DEFAULT_THEME_MODE,
  fontScale: "standard",
  density: "comfortable",
  ttsEngine: "auto",
  ttsVoice: null,
  ttsSpeed: 1,
  blockTtsOnCellular: true,
  foregroundSounds: true,
  foregroundHaptics: true,
  approvalBannerPersist: true,
};

export const PREFS_KEY = "noodlecup-mobile:prefs";
export { TTS_ENGINES, TTS_SPEEDS };

export function parsePrefs(raw: string | null): MobilePrefs {
  if (!raw) return { ...DEFAULT_PREFS };
  try {
    const v = JSON.parse(raw) as Partial<MobilePrefs>;
    return {
      ...DEFAULT_PREFS, ...v,
      ttsEngine: TTS_ENGINES.includes(v.ttsEngine as TtsEngine) ? (v.ttsEngine as TtsEngine) : "auto",
      ttsSpeed: TTS_SPEEDS.includes(v.ttsSpeed as TtsSpeed) ? (v.ttsSpeed as TtsSpeed) : 1,
    };
  } catch { return { ...DEFAULT_PREFS }; }
}

export function loadPrefs(): MobilePrefs {
  try { return parsePrefs(localStorage.getItem(PREFS_KEY)); } catch { return { ...DEFAULT_PREFS }; }
}

export function savePrefs(p: MobilePrefs): void {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* storage unavailable */ }
}

/** True when the link looks metered/slow enough to guard TTS synthesis. */
export function isSlowOrMeteredConnection(): boolean {
  const c = (navigator as Navigator & { connection?: { effectiveType?: string; saveData?: boolean } }).connection;
  if (!c) return false;
  if (c.saveData) return true;
  return c.effectiveType === "slow-2g" || c.effectiveType === "2g" || c.effectiveType === "3g";
}
