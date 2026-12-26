import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import { parseQuota } from "../api.js";

/**
 * Pure provider-grouping helpers for the Providers settings section
 * (blueprint `t3-provider-settings-ui-blueprint.md` §4.1). React-free,
 * DOM-free, fetch-free — colocated `providerGroups.test.ts` covers grouping
 * order, filtering, status mapping, quota honesty, and relative labels.
 */

/** Minimal harness metadata needed for grouping (structural — `HarnessInfo` satisfies it). */
export interface ProviderHarnessMeta {
  harnessId: string;
  displayName: string;
  authMethods: ReadonlyArray<{ label: string; envVarOptions?: string[] }>;
}

/** One provider group: harness metadata plus the profiles belonging to it. */
export interface ProviderHarnessGroup {
  harnessId: string;
  displayName: string;
  /** Auth-method labels for the group header (empty for unknown/legacy harnesses). */
  authMethodLabels: string[];
  /** True when the harnessId is not in the known harness list (legacy/custom). */
  unknown: boolean;
  profiles: ProfileRecord[];
}

/**
 * Group profiles by `harnessId` in `harnesses` array order; unknown/legacy
 * harnessIds append last in first-seen order (blueprint §2.1). Groups with
 * zero profiles are omitted — the caller synthesizes an empty group only
 * when the harness filter explicitly selects it.
 */
export function groupProfilesByHarness(
  profiles: readonly ProfileRecord[],
  harnesses: readonly ProviderHarnessMeta[],
): ProviderHarnessGroup[] {
  const byHarness = new Map<string, ProfileRecord[]>();
  for (const profile of profiles) {
    const list = byHarness.get(profile.harnessId);
    if (list) list.push(profile);
    else byHarness.set(profile.harnessId, [profile]);
  }
  const groups: ProviderHarnessGroup[] = [];
  for (const harness of harnesses) {
    const groupProfiles = byHarness.get(harness.harnessId);
    if (!groupProfiles || groupProfiles.length === 0) continue;
    byHarness.delete(harness.harnessId);
    groups.push({
      harnessId: harness.harnessId,
      displayName: harness.displayName,
      authMethodLabels: harness.authMethods.map((m) => m.label),
      unknown: false,
      profiles: groupProfiles,
    });
  }
  // Unknown/legacy harnessIds append last (Map iteration = insertion order).
  for (const [harnessId, groupProfiles] of byHarness) {
    groups.push({
      harnessId,
      displayName: harnessId,
      authMethodLabels: [],
      unknown: true,
      profiles: groupProfiles,
    });
  }
  return groups;
}

export interface ProfileFilter {
  query?: string;
  /** `"all"`, `""`, `null`, or undefined = every harness. */
  harnessId?: string | null;
}

/**
 * Case-insensitive profile filter matching name / accountLabel / planLabel /
 * defaultModel / envVarName (blueprint §2.1). Empty query = all profiles.
 */
export function filterProfiles(
  profiles: readonly ProfileRecord[],
  { query, harnessId }: ProfileFilter,
): ProfileRecord[] {
  const needle = (query ?? "").trim().toLowerCase();
  return profiles.filter((p) => {
    if (harnessId && harnessId !== "all" && p.harnessId !== harnessId) return false;
    if (!needle) return true;
    return [p.name, p.accountLabel, p.planLabel, p.defaultModel, p.envVarName].some(
      (field) => typeof field === "string" && field.toLowerCase().includes(needle),
    );
  });
}

export interface StatusBadgeMeta {
  variant: "success" | "warning" | "destructive" | "muted";
  label: string;
}

/** Textual status vocabulary for the row/detail Badges (blueprint §2.2, G10). */
export function statusBadgeMeta(status: string): StatusBadgeMeta {
  switch (status) {
    case "ready":
      return { variant: "success", label: "Ready" };
    case "needs_auth":
      return { variant: "warning", label: "Needs sign-in" };
    case "rate_limited":
      return { variant: "warning", label: "Rate limited" };
    case "error":
      return { variant: "destructive", label: "Error" };
    default:
      return { variant: "muted", label: "Unknown" };
  }
}

/**
 * Honest quota chip for a collapsed row (blueprint §2.2): only a finite
 * `usedPct` produces a chip — `null`/NaN/Infinity omit it entirely (never
 * `0%`, never a fabricated bar). `null` stays hidden.
 */
export function quotaChip(p: ProfileRecord): string | null {
  const q = parseQuota(p);
  if (!q || !Number.isFinite(q.usedPct)) return null;
  return `quota ${q.usedPct}% used`;
}

/**
 * Honest client-computed relative label from the server's real `updatedAt`
 * timestamp (blueprint §2.3, G9 — no fabricated probe times). Injectable
 * `now` keeps this pure and testable. Clock skew (future timestamps) reads
 * as "just now" rather than a negative duration.
 */
export function relativeUpdatedLabel(updatedAt: number, now: number): string {
  if (!Number.isFinite(updatedAt)) return "";
  const diffMs = now - updatedAt;
  if (diffMs < 60_000) return "just now";
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export interface CatalogRow {
  id: string;
  label: string;
}

/**
 * Trimmed, deduped (by id) catalog rows from the latest discovery — the
 * detail inspector's browsable model list (blueprint §2.3 block 5, G7).
 * Empty ids drop; a missing label falls back to the id.
 */
export function discoveryCatalogRows(discovery: ProfileDiscovery | null | undefined): CatalogRow[] {
  const models = discovery?.models ?? [];
  const seen = new Set<string>();
  const rows: CatalogRow[] = [];
  for (const model of models) {
    const id = model.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, label: model.label.trim() || id });
  }
  return rows;
}

export interface ProfileStatusCounts {
  ready: number;
  needsAuth: number;
  rateLimited: number;
  error: number;
}

/** Counts per status for the summary strip (blueprint §2.1). */
export function countProfilesByStatus(profiles: readonly ProfileRecord[]): ProfileStatusCounts {
  const counts: ProfileStatusCounts = { ready: 0, needsAuth: 0, rateLimited: 0, error: 0 };
  for (const p of profiles) {
    if (p.status === "ready") counts.ready += 1;
    else if (p.status === "needs_auth") counts.needsAuth += 1;
    else if (p.status === "rate_limited") counts.rateLimited += 1;
    else if (p.status === "error") counts.error += 1;
  }
  return counts;
}

/**
 * Union of env-var options across a harness's auth methods (deduped, in
 * order). The detail's env-var Select reads real harness data instead of a
 * hardcoded list — unknown harnesses simply offer no options (the current
 * value is still preserved by the caller).
 */
export function envVarOptionsForHarness(harness: ProviderHarnessMeta | null | undefined): string[] {
  const options: string[] = [];
  const seen = new Set<string>();
  for (const method of harness?.authMethods ?? []) {
    for (const value of method.envVarOptions ?? []) {
      if (!seen.has(value)) {
        seen.add(value);
        options.push(value);
      }
    }
  }
  return options;
}