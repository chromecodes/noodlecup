import { describe, expect, it } from "vitest";
import type { ProfileDiscovery, ProfileRecord } from "@noodlecup/domain";
import { EFFORT_LEVELS, filterModels, flattenModels } from "./models.js";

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
});
