import type { ProfileRecord } from "@noodlecup/domain";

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
