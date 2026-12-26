import type { ProfileRecord } from "@noodlecup/domain";
import { countProfilesByStatus } from "./providerGroups.js";

/**
 * Honest provider-account summary shared by every surface that shows the
 * Profile status (Settings → Profile section). Pure: zero React/DOM/API —
 * any view can render the exact same sentence without duplicating logic.
 */
export function readyProfiles(profiles: readonly ProfileRecord[]): ProfileRecord[] {
  return profiles.filter((p) => p.status === "ready");
}

/**
 * One-line summary of provider sign-in status: how many accounts are signed
 * in, the first signed-in account label when present, and an honest
 * "need sign-in" note when none are ready yet.
 */
export function profileSummaryText(profiles: readonly ProfileRecord[]): string {
  if (profiles.length === 0) return "No provider accounts yet — add one to get started.";
  const ready = readyProfiles(profiles);
  if (ready.length === 0) {
    return `${profiles.length} provider${profiles.length === 1 ? "" : "s"} need${profiles.length === 1 ? "s" : ""} sign-in.`;
  }
  const label = ready.find((p) => p.accountLabel)?.accountLabel;
  return `${ready.length} of ${profiles.length} provider${profiles.length === 1 ? "" : "s"} signed in${label ? ` (${label})` : ""}.`;
}

/**
 * Compact status-count strip for the Providers toolbar (blueprint §2.1):
 * "3 of 4 ready · 1 needs sign-in". Renders for an `aria-live="polite"`
 * region. Empty string when there are no profiles — the empty state owns
 * that case, so the strip never claims a fabricated count.
 */
export function summaryStripText(profiles: readonly ProfileRecord[]): string {
  if (profiles.length === 0) return "";
  const counts = countProfilesByStatus(profiles);
  const parts = [`${counts.ready} of ${profiles.length} ready`];
  if (counts.needsAuth > 0) parts.push(`${counts.needsAuth} needs sign-in`);
  if (counts.rateLimited > 0) parts.push(`${counts.rateLimited} rate limited`);
  if (counts.error > 0) parts.push(`${counts.error} ${counts.error === 1 ? "error" : "errors"}`);
  return parts.join(" · ");
}
