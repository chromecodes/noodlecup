import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";

/** Effort pill values offered by the model selector. `Default` clears the override (null). */
export const EFFORT_LEVELS = [
  { label: "Default", value: null },
  { label: "Low", value: "low" },
  { label: "Medium", value: "medium" },
  { label: "High", value: "high" },
  { label: "XHigh", value: "xhigh" },
  { label: "Max", value: "max" },
] as const;

export type EffortValue = (typeof EFFORT_LEVELS)[number]["value"];

/** One selectable model row, flattened across every configured profile. */
export interface ModelEntry {
  /** Stable `${profileId}:${modelId}` key — model IDs may repeat across profiles. */
  key: string;
  profileId: string;
  /** The custom name the user gave the profile when adding it. */
  profileName: string;
  harnessId: string;
  modelId: string;
  label: string;
}

/** Flatten (profile × discovered models) into selectable rows. Profiles without a discovery contribute nothing. */
export function flattenModels(
  profiles: readonly ProfileRecord[],
  discoveries: Record<string, ProfileDiscovery>,
): ModelEntry[] {
  const entries: ModelEntry[] = [];
  for (const profile of profiles) {
    const models = discoveries[profile.id]?.models ?? [];
    for (const model of models) {
      entries.push({
        key: `${profile.id}:${model.id}`,
        profileId: profile.id,
        profileName: profile.name,
        harnessId: profile.harnessId,
        modelId: model.id,
        label: model.label || model.id,
      });
    }
  }
  return entries;
}

export interface ModelFilter {
  query: string;
  profileId?: string | null;
}

/**
 * Filter flattened model rows. A non-empty query searches across ALL
 * profiles/providers (the active tab filter is intentionally ignored) and
 * matches modelId, label, profileName, or harnessId case-insensitively.
 * An empty query scopes to `profileId` (or returns everything for "all").
 */
export function filterModels(entries: readonly ModelEntry[], { query, profileId }: ModelFilter): ModelEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle.length > 0) {
    return entries.filter(
      (entry) =>
        entry.modelId.toLowerCase().includes(needle) ||
        entry.label.toLowerCase().includes(needle) ||
        entry.profileName.toLowerCase().includes(needle) ||
        entry.harnessId.toLowerCase().includes(needle),
    );
  }
  if (!profileId || profileId === "all") return [...entries];
  return entries.filter((entry) => entry.profileId === profileId);
}
