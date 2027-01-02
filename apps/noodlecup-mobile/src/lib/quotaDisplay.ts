import type { QuotaAccountEntry, QuotaTone } from "@noodlecup/mobile-core";
import { quotaRemainingTone } from "@noodlecup/mobile-core";

/** Tone → CSS custom property for bar/ring fills (strict OKLCH chart tokens). */
export const QUOTA_TONE_VAR: Record<QuotaTone, string> = {
  blue: "var(--chart-primary)",
  yellow: "var(--chart-warning)",
  red: "var(--chart-destructive)",
  muted: "var(--chart-muted)",
};

/** CSS variable for a remaining-percentage tone; `null` stays honestly muted. */
export function quotaToneVar(leftPct: number | null | undefined): string {
  return QUOTA_TONE_VAR[quotaRemainingTone(leftPct)];
}

export interface WeeklyRemainingSegment { label: string; leftPct: number | null; toneVar: string }

/**
 * Map the weekly window's reporting account entries to stacked-bar segments
 * showing REMAINING % (`leftPct` — never "used"). Unreported accounts are not
 * fabricated; accounts that do not report a weekly window simply don't appear.
 */
export function weeklyRemainingSegments(entries: readonly QuotaAccountEntry[]): WeeklyRemainingSegment[] {
  return entries.map((a) => ({
    label: `${a.profileName} · ${a.windowLabel ?? a.windowId}`,
    leftPct: a.leftPct,
    toneVar: quotaToneVar(a.leftPct),
  }));
}
