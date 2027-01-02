import { DEFAULT_THEME_MODE, TTS_ENGINES, TTS_SPEEDS, type ThemeMode, type TtsEngine, type TtsSpeed } from "@noodlecup/mobile-core";

/** User-selectable quota refresh timeframes (hours). `null` = follow real live window data. */
export const QUOTA_REFRESH_HOURS = [24, 48, 72, 168] as const;
export type QuotaRefreshHours = (typeof QUOTA_REFRESH_HOURS)[number];

/** Honest label for the refresh timeframe — never implies a provider-guaranteed window. */
export function quotaRefreshLabel(hours: QuotaRefreshHours | null): string {
  if (hours === null) return "Auto (live data)";
  if (hours === 168) return "7 days";
  return `${hours}h`;
}

/** Shared option list for the quota-refresh timeframe pickers (Overview tile + Settings). */
export function quotaRefreshOptions(): Array<{ value: string; label: string }> {
  return [
    { value: "", label: quotaRefreshLabel(null) },
    ...QUOTA_REFRESH_HOURS.map((h) => ({ value: String(h), label: quotaRefreshLabel(h) })),
  ];
}

/** Parse a picker value ("" → null = Auto) into a validated timeframe. */
export function parseQuotaRefreshHours(value: string): QuotaRefreshHours | null {
  if (value === "") return null;
  const n = Number(value);
  return QUOTA_REFRESH_HOURS.includes(n as QuotaRefreshHours) ? (n as QuotaRefreshHours) : null;
}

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
  /** Display/reminder timeframe for quota refresh estimates; `null` = real reset timestamps only. */
  quotaRefreshHours: QuotaRefreshHours | null;
  /** Last profile used to start a chat — draft chats default to it (null = first available). */
  lastProfileId: string | null;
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
  quotaRefreshHours: null,
  lastProfileId: null,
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
      quotaRefreshHours: QUOTA_REFRESH_HOURS.includes(v.quotaRefreshHours as QuotaRefreshHours)
        ? (v.quotaRefreshHours as QuotaRefreshHours)
        : null,
      lastProfileId: typeof v.lastProfileId === "string" && v.lastProfileId.length > 0 ? v.lastProfileId : null,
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
