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

/** Effort keys that can be encoded into a model row (`Default`/null cannot). */
export type EffortKey = Exclude<EffortValue, null>;

/** Canonical effort order used for variant ordering and representative fallback. */
const EFFORT_KEYS: readonly EffortKey[] = ["low", "medium", "high", "xhigh", "max"];

/** Trailing effort suffix on a wire model ID, e.g. `gemini-helium-high` -> `high`. */
const EFFORT_ID_SUFFIX = /-(minimal|none|low|medium|high|xhigh|max)$/i;
/** Trailing effort qualifier on a display label, e.g. `Gemini Helium (High)` -> `High`. */
const EFFORT_LABEL_SUFFIX = /\s*\((Minimal|None|Low|Medium|High|XHigh|Max)\)\s*$/i;

/**
 * Parse an effort key from a wire model ID suffix. Returns null when the ID
 * carries no recognized effort suffix, or when the suffix names a level this
 * UI cannot offer (e.g. `minimal`/`none` are not effort pills).
 */
function effortFromModelId(modelId: string): EffortKey | null {
  const match = EFFORT_ID_SUFFIX.exec(modelId);
  if (!match) return null;
  const key = match[1]!.toLowerCase();
  return (EFFORT_KEYS as readonly string[]).includes(key) ? (key as EffortKey) : null;
}

/** Parse an effort key from a display label suffix (`Gemini Helium (High)` -> `high`). */
function effortFromLabel(label: string): EffortKey | null {
  const match = EFFORT_LABEL_SUFFIX.exec(label);
  if (!match) return null;
  const key = match[1]!.toLowerCase();
  return (EFFORT_KEYS as readonly string[]).includes(key) ? (key as EffortKey) : null;
}

/** Strip a trailing effort suffix from a wire model ID (`gemini-helium-high` -> `gemini-helium`). */
function stripEffortFromModelId(modelId: string): string {
  return modelId.replace(EFFORT_ID_SUFFIX, "");
}

/** Strip a trailing effort qualifier from a display label (`Gemini Helium (High)` -> `Gemini Helium`). */
function stripEffortFromLabel(label: string): string {
  return label.replace(EFFORT_LABEL_SUFFIX, "").trim();
}

/** One selectable model row, flattened across every configured profile. */
export interface ModelEntry {
  /** Stable `${profileId}:${baseModelId}` key — base models may repeat across profiles. */
  key: string;
  profileId: string;
  /** The custom name the user gave the profile when adding it. */
  profileName: string;
  harnessId: string;
  /**
   * Default representative wire ID. For grouped rows this is the preferred
   * variant (medium -> high -> low -> first available); for plain rows it is
   * the model's own ID.
   */
  modelId: string;
  /** Clean base model ID with any effort suffix removed (e.g. `gemini-helium`). */
  baseModelId: string;
  /** Clean base label without effort qualifiers (e.g. `Gemini Helium`). */
  label: string;
  /**
   * Effort key -> exact wire model ID. Non-empty only when the provider
   * encodes efforts in model IDs (e.g. agy's `gemini-helium-low/medium/high/xhigh`).
   */
  variants: Partial<Record<EffortKey, string>>;
}

/**
 * Flatten (profile × discovered models) into selectable rows, one canonical
 * row per base model per profile. Effort-variant rows (`gemini-helium-low`,
 * label `Gemini Helium (Low)`, …) collapse into a single grouped row keyed by
 * `${profileId}:${baseModelId}`; the same base model on different profiles
 * stays a separate row so account ownership remains explicit. Profiles without
 * a discovery contribute nothing.
 */
export function flattenModels(
  profiles: readonly ProfileRecord[],
  discoveries: Record<string, ProfileDiscovery>,
): ModelEntry[] {
  const entries: ModelEntry[] = [];
  const byKey = new Map<string, ModelEntry>();
  for (const profile of profiles) {
    const models = discoveries[profile.id]?.models ?? [];
    for (const model of models) {
      const effortFromId = effortFromModelId(model.id);
      const effort = effortFromId ?? effortFromLabel(model.label);
      if (!effort) {
        const key = `${profile.id}:${model.id}`;
        if (byKey.has(key)) continue;
        const entry: ModelEntry = {
          key,
          profileId: profile.id,
          profileName: profile.name,
          harnessId: profile.harnessId,
          modelId: model.id,
          baseModelId: model.id,
          label: model.label || model.id,
          variants: {},
        };
        byKey.set(key, entry);
        entries.push(entry);
        continue;
      }
      const baseModelId = effortFromId ? stripEffortFromModelId(model.id) : model.id;
      const key = `${profile.id}:${baseModelId}`;
      let group = byKey.get(key);
      if (!group) {
        const cleanedLabel = stripEffortFromLabel(model.label);
        group = {
          key,
          profileId: profile.id,
          profileName: profile.name,
          harnessId: profile.harnessId,
          modelId: model.id,
          baseModelId,
          label: cleanedLabel || baseModelId,
          variants: {},
        };
        byKey.set(key, group);
        entries.push(group);
      }
      if (group.variants[effort] === undefined) group.variants[effort] = model.id;
      // Prefer a human label over the raw base ID when a later row carries one.
      const cleanedLabel = stripEffortFromLabel(model.label);
      if (cleanedLabel && group.label === group.baseModelId) group.label = cleanedLabel;
    }
  }
  // Canonicalize variant order and pick the representative wire ID.
  for (const entry of entries) {
    if (Object.keys(entry.variants).length === 0) continue;
    const ordered: Partial<Record<EffortKey, string>> = {};
    for (const key of EFFORT_KEYS) {
      const wireId = entry.variants[key];
      if (wireId !== undefined) ordered[key] = wireId;
    }
    entry.variants = ordered;
    const representative =
      ordered.medium ?? ordered.high ?? ordered.low ?? EFFORT_KEYS.map((k) => ordered[k]).find((id) => id !== undefined);
    if (representative !== undefined) entry.modelId = representative;
  }
  return entries;
}

/**
 * Resolve the exact wire model + effort for a selection.
 * - Grouped entry (has `variants`): returns the variant for `effort` when
 *   offered, otherwise the preferred fallback (medium -> high -> low -> first
 *   available). Effort-less callers still get a concrete wire ID + effort.
 * - Non-grouped entry (e.g. `pi`, `opencode`): the model ID is effort-agnostic
 *   and passes through unchanged with the requested effort.
 */
export function resolveModelForEffort(
  entry: ModelEntry,
  effort?: string | null,
): { model: string; effort: EffortValue | null } {
  const variantKeys = Object.keys(entry.variants) as EffortKey[];
  if (variantKeys.length === 0) {
    return { model: entry.modelId, effort: (effort ?? null) as EffortValue };
  }
  if (effort && variantKeys.includes(effort as EffortKey)) {
    const wireId = entry.variants[effort as EffortKey];
    if (wireId !== undefined) return { model: wireId, effort: effort as EffortKey };
  }
  const fallback =
    (["medium", "high", "low"] as const).find((key) => entry.variants[key] !== undefined) ?? variantKeys[0]!;
  return { model: entry.variants[fallback]!, effort: fallback };
}

/** Infer the effort key a wire model ID encodes inside `entry.variants`, or null. */
export function detectModelEffort(entry: ModelEntry, wireModelId: string): EffortValue | null {
  for (const [key, wireId] of Object.entries(entry.variants)) {
    if (wireId !== undefined && wireId === wireModelId) return key as EffortValue;
  }
  return null;
}

/**
 * Effort keys this grouped entry actually offers, or null when the model is
 * not effort-grouped (meaning every standard effort pill stays enabled).
 */
export function availableEffortsForEntry(entry: ModelEntry): EffortKey[] | null {
  const keys = Object.keys(entry.variants) as EffortKey[];
  return keys.length > 0 ? keys : null;
}

export interface ModelFilter {
  query: string;
  profileId?: string | null;
  /** Provider scope; only consulted when `query` is empty and `profileId` is "all"/unset. */
  harnessId?: string | null;
}

/**
 * Filter flattened model rows. A non-empty query searches across ALL
 * profiles/providers (the active tab filter is intentionally ignored) and
 * matches baseModelId, label, modelId, any variant wire ID, profileName, or
 * harnessId case-insensitively. An empty query scopes to `profileId` first,
 * then to `harnessId` (or returns everything when both are "all"/unset).
 */
export function filterModels(entries: readonly ModelEntry[], { query, profileId, harnessId }: ModelFilter): ModelEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle.length > 0) {
    return entries.filter((entry) => {
      const wireIds = [entry.modelId, entry.baseModelId, ...Object.values(entry.variants)];
      return (
        wireIds.some((wireId) => wireId.toLowerCase().includes(needle)) ||
        entry.label.toLowerCase().includes(needle) ||
        entry.profileName.toLowerCase().includes(needle) ||
        entry.harnessId.toLowerCase().includes(needle)
      );
    });
  }
  if (profileId && profileId !== "all") {
    return entries.filter((entry) => entry.profileId === profileId);
  }
  if (harnessId && harnessId !== "all") {
    return entries.filter((entry) => entry.harnessId === harnessId);
  }
  return [...entries];
}

/** One provider group: a unique harnessId plus every profile owning it. */
export interface HarnessGroup {
  harnessId: string;
  profiles: ProfileRecord[];
}

/**
 * Group profiles by `harnessId`, preserving first-seen order, so two
 * `antigravity` profiles collapse into ONE provider entry for the icon tier.
 * Profiles without discoveries still appear — their icon is never hidden.
 */
export function uniqueHarnesses(profiles: readonly ProfileRecord[]): HarnessGroup[] {
  const order: string[] = [];
  const byHarness = new Map<string, ProfileRecord[]>();
  for (const profile of profiles) {
    const list = byHarness.get(profile.harnessId);
    if (list) {
      list.push(profile);
    } else {
      byHarness.set(profile.harnessId, [profile]);
      order.push(profile.harnessId);
    }
  }
  return order.map((harnessId) => ({ harnessId, profiles: byHarness.get(harnessId)! }));
}

/** One display row: identical `${harnessId}:${baseModelId}` merged across configs. */
export interface MergedModelEntry {
  /** Stable `${harnessId}:${baseModelId}` key. */
  key: string;
  harnessId: string;
  baseModelId: string;
  label: string;
  /** Chosen representative — prefers `preferredProfileId`, else the first entry. */
  primary: ModelEntry;
  /** All underlying per-profile entries owning this model. */
  configs: ModelEntry[];
}

/**
 * Collapse duplicate `${harnessId}:${baseModelId}` rows across multiple
 * profiles of the same provider into ONE display row, so e.g. `Gemini Helium`
 * on Gravity782 + GravityUae renders once while viewing `All` configs.
 * `primary` prefers the entry whose `profileId` matches `preferredProfileId`;
 * when filtered to a single profile, `configs` naturally has length 1.
 */
export function mergeModelsForDisplay(
  entries: readonly ModelEntry[],
  preferredProfileId?: string | null,
): MergedModelEntry[] {
  const order: string[] = [];
  const byKey = new Map<string, ModelEntry[]>();
  for (const entry of entries) {
    const key = `${entry.harnessId}:${entry.baseModelId}`;
    const list = byKey.get(key);
    if (list) {
      list.push(entry);
    } else {
      byKey.set(key, [entry]);
      order.push(key);
    }
  }
  return order.map((key) => {
    const configs = byKey.get(key)!;
    const preferred = preferredProfileId
      ? configs.find((entry) => entry.profileId === preferredProfileId)
      : undefined;
    const primary = preferred ?? configs[0]!;
    return {
      key,
      harnessId: primary.harnessId,
      baseModelId: primary.baseModelId,
      label: primary.label,
      primary,
      configs,
    };
  });
}