import type { HarnessVersionInfo } from "../api.js";

/**
 * Pure summary helpers for the unified Settings → Updates view.
 * React-free, DOM-free, fetch-free — colocated `updates.test.ts` covers
 * honest counts, notification detection, and batch status labels.
 */

export interface OverallUpdatesSummary {
  installedCount: number;
  updatableCount: number;
  updatesAvailableCount: number;
  notifiedHarnesses: HarnessVersionInfo[];
  updatableHarnesses: HarnessVersionInfo[];
  statusLabel: string;
}

export function summarizeUpdates(harnesses: readonly HarnessVersionInfo[] | null): OverallUpdatesSummary {
  if (!harnesses) {
    return {
      installedCount: 0,
      updatableCount: 0,
      updatesAvailableCount: 0,
      notifiedHarnesses: [],
      updatableHarnesses: [],
      statusLabel: "Update check unavailable on this server",
    };
  }
  const installed = harnesses.filter((h) => h.installed);
  const updatableHarnesses = installed.filter((h) => h.canUpdate);
  const notifiedHarnesses = installed.filter((h) => h.updateAvailable === true || Boolean(h.updateNotice));
  const updatesAvailableCount = notifiedHarnesses.length;

  const statusLabel =
    updatesAvailableCount > 0
      ? `${updatesAvailableCount} update ${updatesAvailableCount === 1 ? "notification" : "notifications"} detected`
      : installed.length === 0
        ? "No harness CLIs detected"
        : "No update notifications reported";

  return {
    installedCount: installed.length,
    updatableCount: updatableHarnesses.length,
    updatesAvailableCount,
    notifiedHarnesses,
    updatableHarnesses,
    statusLabel,
  };
}
