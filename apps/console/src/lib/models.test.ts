import { describe, expect, it } from "vitest";
import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import {
  EFFORT_LEVELS,
  availableEffortsForEntry,
  detectModelEffort,
  filterModels,
  flattenModels,
  mergeModelsForDisplay,
  resolveModelForEffort,
  uniqueHarnesses,
} from "./models.js";

function makeProfile(overrides: Partial<ProfileRecord> & Pick<ProfileRecord, "id" | "name" | "harnessId">): ProfileRecord {
  return {
    actorId: "actor-1",
    authMethod: "api_key",
    credentialDir: "/tmp/creds",
    status: "ready",
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function discovery(models: Array<{ id: string; label: string }>): ProfileDiscovery {
  return { authenticated: true, models, quota: null };
}

const PROFILES = [
  makeProfile({ id: "p-uae", name: "GravityUae", harnessId: "antigravity" }),
  makeProfile({ id: "p-782", name: "Gravity782", harnessId: "antigravity" }),
  makeProfile({ id: "p-work", name: "pi-work", harnessId: "pi" }),
];

const DISCOVERIES: Record<string, ProfileDiscovery> = {
  "p-uae": discovery([
    { id: "claude-sonnet", label: "Claude Sonnet" },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
  ]),
  "p-782": discovery([{ id: "claude-sonnet", label: "Claude Sonnet" }]),
  "p-work": discovery([{ id: "gpt-5", label: "" }]),
};

/** agy returns 4 effort-variant rows per model — the dedup fixture. */
const AGY_MODELS = [
  { id: "gemini-helium-low", label: "Gemini Helium (Low)" },
  { id: "gemini-helium-medium", label: "Gemini Helium (Medium)" },
  { id: "gemini-helium-high", label: "Gemini Helium (High)" },
  { id: "gemini-helium-xhigh", label: "Gemini Helium (XHigh)" },
  { id: "gemini-4-hydrogen-low", label: "Gemini Hydrogen (Low)" },
  { id: "gemini-4-hydrogen-medium", label: "Gemini Hydrogen (Medium)" },
  { id: "gemini-4-hydrogen-high", label: "Gemini Hydrogen (High)" },
  { id: "gemini-4-hydrogen-xhigh", label: "Gemini Hydrogen (XHigh)" },
];

const AGY_PROFILE = makeProfile({ id: "p-agy", name: "agy-main", harnessId: "antigravity" });
const AGY_PROFILE_2 = makeProfile({ id: "p-agy-2", name: "agy-alt", harnessId: "antigravity" });
const AGY_DISCOVERIES: Record<string, ProfileDiscovery> = { "p-agy": discovery(AGY_MODELS) };

describe("EFFORT_LEVELS", () => {
  it("maps every pill label to its wire value, with Default clearing effort", () => {
    expect(EFFORT_LEVELS.map((level) => [level.label, level.value])).toEqual([
      ["Default", null],
      ["Low", "low"],
      ["Medium", "medium"],
      ["High", "high"],
      ["XHigh", "xhigh"],
      ["Max", "max"],
    ]);
  });
});

describe("flattenModels", () => {
  it("keeps distinct profile names when the same model ID appears under multiple profiles", () => {
    const entries = flattenModels(PROFILES, DISCOVERIES);
    const sonnets = entries.filter((entry) => entry.modelId === "claude-sonnet");
    expect(sonnets).toHaveLength(2);
    expect(sonnets.map((entry) => entry.key)).toEqual(["p-uae:claude-sonnet", "p-782:claude-sonnet"]);
    expect(sonnets.map((entry) => entry.profileName)).toEqual(["GravityUae", "Gravity782"]);
  });

  it("carries profile.name, harnessId, and falls back to the model ID for empty labels", () => {
    const entries = flattenModels(PROFILES, DISCOVERIES);
    expect(entries).toHaveLength(4);
    const work = entries.find((entry) => entry.key === "p-work:gpt-5");
    expect(work).toMatchObject({ profileName: "pi-work", harnessId: "pi", modelId: "gpt-5", label: "gpt-5" });
  });

  it("skips profiles that have no discovery yet", () => {
    const entries = flattenModels(PROFILES, { "p-uae": DISCOVERIES["p-uae"]! });
    expect(entries.map((entry) => entry.profileId)).toEqual(["p-uae", "p-uae"]);
  });

  it("collapses 8 agy effort-variant rows into 2 canonical rows with 4 variants each", () => {
    const entries = flattenModels([AGY_PROFILE], AGY_DISCOVERIES);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.label)).toEqual(["Gemini Helium", "Gemini Hydrogen"]);
    expect(entries.map((entry) => entry.baseModelId)).toEqual(["gemini-helium", "gemini-4-hydrogen"]);
    expect(entries.map((entry) => entry.key)).toEqual(["p-agy:gemini-helium", "p-agy:gemini-4-hydrogen"]);

    const helium = entries[0]!;
    expect(helium.variants).toEqual({
      low: "gemini-helium-low",
      medium: "gemini-helium-medium",
      high: "gemini-helium-high",
      xhigh: "gemini-helium-xhigh",
    });
    // Representative wire ID prefers medium.
    expect(helium.modelId).toBe("gemini-helium-medium");
    expect(availableEffortsForEntry(helium)).toEqual(["low", "medium", "high", "xhigh"]);

    const hydrogen = entries[1]!;
    expect(Object.keys(hydrogen.variants)).toHaveLength(4);
    expect(hydrogen.variants.high).toBe("gemini-4-hydrogen-high");
    expect(hydrogen.modelId).toBe("gemini-4-hydrogen-medium");
  });

  it("keeps the same base model on two profiles as two separate rows", () => {
    const entries = flattenModels(
      [AGY_PROFILE, AGY_PROFILE_2],
      { "p-agy": discovery(AGY_MODELS), "p-agy-2": discovery(AGY_MODELS) },
    );
    expect(entries).toHaveLength(4);
    expect(entries.map((entry) => entry.key)).toEqual([
      "p-agy:gemini-helium",
      "p-agy:gemini-4-hydrogen",
      "p-agy-2:gemini-helium",
      "p-agy-2:gemini-4-hydrogen",
    ]);
    expect(entries.map((entry) => entry.profileName)).toEqual(["agy-main", "agy-main", "agy-alt", "agy-alt"]);
  });

  it("leaves non-grouped pi/opencode models untouched", () => {
    const entries = flattenModels(PROFILES, DISCOVERIES);
    for (const entry of entries) {
      expect(entry.variants).toEqual({});
      expect(availableEffortsForEntry(entry)).toBeNull();
      expect(entry.baseModelId).toBe(entry.modelId);
      expect(detectModelEffort(entry, entry.modelId)).toBeNull();
    }
    const gpt5 = entries.find((entry) => entry.key === "p-work:gpt-5")!;
    expect(resolveModelForEffort(gpt5, "high")).toEqual({ model: "gpt-5", effort: "high" });
    expect(resolveModelForEffort(gpt5, null)).toEqual({ model: "gpt-5", effort: null });
    expect(resolveModelForEffort(gpt5, undefined)).toEqual({ model: "gpt-5", effort: null });
  });

  it("ignores effort-looking suffixes that are not offered effort pills", () => {
    const entries = flattenModels(
      [AGY_PROFILE],
      { "p-agy": discovery([{ id: "model-minimal", label: "Model (Minimal)" }, { id: "plain", label: "Plain" }]) },
    );
    expect(entries.map((entry) => entry.modelId)).toEqual(["model-minimal", "plain"]);
    expect(entries.every((entry) => Object.keys(entry.variants).length === 0)).toBe(true);
  });
});

describe("resolveModelForEffort", () => {
  const helium = flattenModels([AGY_PROFILE], AGY_DISCOVERIES)[0]!;

  it("resolves exact wire IDs for Low/High/XHigh", () => {
    expect(resolveModelForEffort(helium, "low")).toEqual({ model: "gemini-helium-low", effort: "low" });
    expect(resolveModelForEffort(helium, "high")).toEqual({ model: "gemini-helium-high", effort: "high" });
    expect(resolveModelForEffort(helium, "xhigh")).toEqual({ model: "gemini-helium-xhigh", effort: "xhigh" });
  });

  it("falls back medium -> high -> low -> first available for missing or unoffered efforts", () => {
    // Default (null) and an unoffered level (max) both land on the medium variant.
    expect(resolveModelForEffort(helium, null)).toEqual({ model: "gemini-helium-medium", effort: "medium" });
    expect(resolveModelForEffort(helium, "max")).toEqual({ model: "gemini-helium-medium", effort: "medium" });

    // A group offering only high+xhigh falls back to high, not medium.
    const highOnly = flattenModels(
      [AGY_PROFILE],
      {
        "p-agy": discovery([
          { id: "gemini-x-high", label: "Gemini X (High)" },
          { id: "gemini-x-xhigh", label: "Gemini X (XHigh)" },
        ]),
      },
    )[0]!;
    expect(resolveModelForEffort(highOnly, null)).toEqual({ model: "gemini-x-high", effort: "high" });
    expect(resolveModelForEffort(highOnly, "low")).toEqual({ model: "gemini-x-high", effort: "high" });
    expect(highOnly.modelId).toBe("gemini-x-high");
  });
});

describe("detectModelEffort", () => {
  const helium = flattenModels([AGY_PROFILE], AGY_DISCOVERIES)[0]!;
  const gpt5 = flattenModels(PROFILES, DISCOVERIES).find((entry) => entry.key === "p-work:gpt-5")!;

  it("infers the effort a wire model ID encodes, or null", () => {
    expect(detectModelEffort(helium, "gemini-helium-high")).toBe("high");
    expect(detectModelEffort(helium, "gemini-helium-xhigh")).toBe("xhigh");
    expect(detectModelEffort(helium, "gemini-helium")).toBeNull();
    expect(detectModelEffort(helium, "gemini-4-hydrogen-high")).toBeNull(); // different group
    expect(detectModelEffort(gpt5, "gpt-5")).toBeNull();
  });
});

describe("availableEffortsForEntry", () => {
  it("returns variant keys for grouped models and null for non-grouped ones", () => {
    const helium = flattenModels([AGY_PROFILE], AGY_DISCOVERIES)[0]!;
    expect(availableEffortsForEntry(helium)).toEqual(["low", "medium", "high", "xhigh"]);
    const gpt5 = flattenModels(PROFILES, DISCOVERIES).find((entry) => entry.key === "p-work:gpt-5")!;
    expect(availableEffortsForEntry(gpt5)).toBeNull();
  });
});

describe("filterModels", () => {
  const entries = flattenModels(PROFILES, DISCOVERIES);

  it("scopes to the selected profile tab when the query is empty", () => {
    expect(filterModels(entries, { query: "", profileId: "all" })).toHaveLength(4);
    expect(filterModels(entries, { query: "", profileId: "p-782" }).map((entry) => entry.profileId)).toEqual(["p-782"]);
    expect(filterModels(entries, { query: "   ", profileId: null })).toHaveLength(4);
  });

  it("searches across ALL providers and ignores the active tab when the query is non-empty", () => {
    // Tab is pinned to p-work, but "gravity" must still match both antigravity profiles.
    const crossTab = filterModels(entries, { query: "gravity", profileId: "p-work" });
    expect(crossTab.map((entry) => entry.profileId)).toEqual(["p-uae", "p-uae", "p-782"]);
    expect(crossTab.map((entry) => entry.profileName)).toEqual(["GravityUae", "GravityUae", "Gravity782"]);
  });

  it("matches modelId, label, profileName, and harnessId case-insensitively", () => {
    expect(filterModels(entries, { query: "CLAUDE-SONNET", profileId: "all" }).map((entry) => entry.key)).toEqual([
      "p-uae:claude-sonnet",
      "p-782:claude-sonnet",
    ]);
    expect(filterModels(entries, { query: "gemini", profileId: "p-782" }).map((entry) => entry.key)).toEqual([
      "p-uae:gemini-2.5-pro",
    ]);
    expect(filterModels(entries, { query: "Pi-Work", profileId: "all" }).map((entry) => entry.key)).toEqual(["p-work:gpt-5"]);
    expect(filterModels(entries, { query: "ANTIGRAVITY", profileId: "all" })).toHaveLength(3);
  });

  it("returns nothing when no row matches", () => {
    expect(filterModels(entries, { query: "nonexistent-model", profileId: "all" })).toEqual([]);
  });

  it("matches variant wire IDs, base model IDs, and clean labels across providers", () => {
    const agyEntries = flattenModels([AGY_PROFILE], AGY_DISCOVERIES);
    // Exact variant wire ID resolves to its single grouped row (not 4 duplicate rows).
    expect(filterModels(agyEntries, { query: "gemini-helium-xhigh", profileId: "all" }).map((entry) => entry.key)).toEqual([
      "p-agy:gemini-helium",
    ]);
    // Base ID / clean label match one row per base model.
    expect(filterModels(agyEntries, { query: "helium", profileId: "all" }).map((entry) => entry.key)).toEqual([
      "p-agy:gemini-helium",
    ]);
    expect(filterModels(agyEntries, { query: "Gemini Hydrogen", profileId: "all" }).map((entry) => entry.key)).toEqual([
      "p-agy:gemini-4-hydrogen",
    ]);
    // "xhigh" exists as a variant on both grouped rows.
    expect(filterModels(agyEntries, { query: "xhigh", profileId: "all" })).toHaveLength(2);
  });

  it("scopes to harnessId when profileId is all/unset and the query is empty", () => {
    expect(filterModels(entries, { query: "", profileId: "all", harnessId: "antigravity" }).map((entry) => entry.profileId)).toEqual([
      "p-uae",
      "p-uae",
      "p-782",
    ]);
    expect(filterModels(entries, { query: "", harnessId: "pi" }).map((entry) => entry.key)).toEqual(["p-work:gpt-5"]);
    // profileId wins over harnessId when both are specific.
    expect(filterModels(entries, { query: "", profileId: "p-782", harnessId: "pi" }).map((entry) => entry.key)).toEqual([
      "p-782:claude-sonnet",
    ]);
    // "all" harnessId falls through to everything.
    expect(filterModels(entries, { query: "", profileId: "all", harnessId: "all" })).toHaveLength(4);
  });

  it("still searches globally when the query is non-empty, ignoring harnessId scope", () => {
    const crossScope = filterModels(entries, { query: "gpt", profileId: "all", harnessId: "antigravity" });
    expect(crossScope.map((entry) => entry.key)).toEqual(["p-work:gpt-5"]);
  });
});

describe("uniqueHarnesses", () => {
  it("merges profiles sharing a harnessId into one group, preserving first-seen order", () => {
    const groups = uniqueHarnesses(PROFILES);
    expect(groups.map((group) => group.harnessId)).toEqual(["antigravity", "pi"]);
    expect(groups[0]!.profiles.map((profile) => profile.id)).toEqual(["p-uae", "p-782"]);
    expect(groups[1]!.profiles.map((profile) => profile.id)).toEqual(["p-work"]);
  });

  it("keeps profiles with no discovery visible in their harness group", () => {
    // p-782 has a discovery here; simulate a zero-model profile instead.
    const lonely = makeProfile({ id: "p-empty", name: "EmptyOne", harnessId: "mock" });
    const groups = uniqueHarnesses([lonely]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ harnessId: "mock" });
    expect(groups[0]!.profiles.map((profile) => profile.id)).toEqual(["p-empty"]);
  });

  it("returns an empty list for no profiles", () => {
    expect(uniqueHarnesses([])).toEqual([]);
  });
});

describe("mergeModelsForDisplay", () => {
  const agyEntries = flattenModels(
    [AGY_PROFILE, AGY_PROFILE_2],
    { "p-agy": discovery(AGY_MODELS), "p-agy-2": discovery(AGY_MODELS) },
  );

  it("merges duplicate gemini-helium across two antigravity profiles into one row", () => {
    const merged = mergeModelsForDisplay(agyEntries);
    expect(merged).toHaveLength(2);
    expect(merged.map((row) => row.key)).toEqual([
      "antigravity:gemini-helium",
      "antigravity:gemini-4-hydrogen",
    ]);
    const helium = merged[0]!;
    expect(helium.label).toBe("Gemini Helium");
    expect(helium.configs).toHaveLength(2);
    expect(helium.configs.map((entry) => entry.key)).toEqual(["p-agy:gemini-helium", "p-agy-2:gemini-helium"]);
    // Without a preference the first-seen entry is primary.
    expect(helium.primary.key).toBe("p-agy:gemini-helium");
  });

  it("prefers preferredProfileId as primary when present", () => {
    const merged = mergeModelsForDisplay(agyEntries, "p-agy-2");
    expect(merged[0]!.primary.key).toBe("p-agy-2:gemini-helium");
    expect(merged[0]!.primary.profileName).toBe("agy-alt");
    expect(merged[0]!.configs).toHaveLength(2);
    // Unknown preference falls back to first-seen.
    expect(mergeModelsForDisplay(agyEntries, "nope")[0]!.primary.key).toBe("p-agy:gemini-helium");
  });

  it("yields single-config rows when filtered to one profile", () => {
    const scoped = filterModels(agyEntries, { query: "", profileId: "p-agy-2" });
    const merged = mergeModelsForDisplay(scoped, "p-agy-2");
    expect(merged).toHaveLength(2);
    for (const row of merged) {
      expect(row.configs).toHaveLength(1);
      expect(row.primary.key).toBe(row.configs[0]!.key);
      expect(row.primary.profileName).toBe("agy-alt");
    }
  });

  it("returns an empty list for no entries", () => {
    expect(mergeModelsForDisplay([])).toEqual([]);
  });
});
