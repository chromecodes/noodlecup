import { describe, it, expect } from "vitest";
import type { ProfileRecord } from "@noodlecup/domain";
import {
  countProfilesByStatus,
  discoveryCatalogRows,
  envVarOptionsForHarness,
  filterProfiles,
  groupProfilesByHarness,
  quotaChip,
  relativeUpdatedLabel,
  statusBadgeMeta,
  type ProviderHarnessMeta,
} from "./providerGroups.js";

let nextId = 0;
function profile(overrides: Partial<ProfileRecord> = {}): ProfileRecord {
  nextId += 1;
  return {
    id: `p${nextId}`,
    actorId: "local",
    harnessId: "pi",
    name: `Profile ${nextId}`,
    authMethod: "oauth_cli",
    credentialDir: `/tmp/${nextId}`,
    status: "ready",
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

const HARNESS: ProviderHarnessMeta[] = [
  { harnessId: "pi", displayName: "Pi", authMethods: [{ label: "API Key (env)", envVarOptions: ["ANTHROPIC_API_KEY"] }] },
  { harnessId: "antigravity", displayName: "Antigravity", authMethods: [{ label: "OAuth Sign-in (Google)" }] },
  { harnessId: "opencode", displayName: "OpenCode", authMethods: [{ label: "OAuth / Provider Login" }] },
];

describe("groupProfilesByHarness", () => {
  it("groups in harnesses order and skips empty harnesses", () => {
    const pi = profile({ harnessId: "pi", name: "work-pi" });
    const agy = profile({ harnessId: "antigravity", name: "agy" });
    const groups = groupProfilesByHarness([agy, pi], HARNESS);
    expect(groups.map((g) => g.harnessId)).toEqual(["pi", "antigravity"]);
    expect(groups[0]!.profiles).toEqual([pi]);
    expect(groups[0]!.displayName).toBe("Pi");
    expect(groups[0]!.authMethodLabels).toEqual(["API Key (env)"]);
    expect(groups[0]!.unknown).toBe(false);
  });

  it("appends unknown/legacy harnessIds last in first-seen order", () => {
    const legacy = profile({ harnessId: "legacy-x" as ProfileRecord["harnessId"], name: "old" });
    const other = profile({ harnessId: "legacy-y" as ProfileRecord["harnessId"], name: "old2" });
    const pi = profile({ harnessId: "pi" });
    const groups = groupProfilesByHarness([legacy, pi, other], HARNESS);
    expect(groups.map((g) => g.harnessId)).toEqual(["pi", "legacy-x", "legacy-y"]);
    expect(groups[1]!.unknown).toBe(true);
    expect(groups[1]!.displayName).toBe("legacy-x");
    expect(groups[1]!.authMethodLabels).toEqual([]);
  });

  it("keeps multiple profiles of one harness in one group", () => {
    const a = profile({ harnessId: "antigravity" });
    const b = profile({ harnessId: "antigravity" });
    const groups = groupProfilesByHarness([a, b], HARNESS);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.profiles).toEqual([a, b]);
  });

  it("returns no groups for no profiles", () => {
    expect(groupProfilesByHarness([], HARNESS)).toEqual([]);
  });
});

describe("filterProfiles", () => {
  const work = profile({ name: "work-pi", accountLabel: "me@work.com", planLabel: "Pro", defaultModel: "gpt-5", envVarName: "OPENAI_API_KEY" });
  const home = profile({ name: "home-agy", accountLabel: null });

  it("returns everything for an empty query or null harness filter", () => {
    expect(filterProfiles([work, home], {})).toHaveLength(2);
    expect(filterProfiles([work, home], { query: "  ", harnessId: null })).toHaveLength(2);
    expect(filterProfiles([work, home], { query: "", harnessId: "all" })).toHaveLength(2);
  });

  it("matches name / account / plan / model / env var case-insensitively", () => {
    expect(filterProfiles([work, home], { query: "WORK" }).map((p) => p.id)).toEqual([work.id]);
    expect(filterProfiles([work, home], { query: "me@work" }).map((p) => p.id)).toEqual([work.id]);
    expect(filterProfiles([work, home], { query: "pro" }).map((p) => p.id)).toEqual([work.id]);
    expect(filterProfiles([work, home], { query: "gpt" }).map((p) => p.id)).toEqual([work.id]);
    expect(filterProfiles([work, home], { query: "openai" }).map((p) => p.id)).toEqual([work.id]);
  });

  it("filters by harness and combines with the query", () => {
    const agy = profile({ harnessId: "antigravity", name: "agy-one" });
    expect(filterProfiles([work, agy], { harnessId: "antigravity" }).map((p) => p.id)).toEqual([agy.id]);
    expect(filterProfiles([work, agy], { harnessId: "pi", query: "nomatch" })).toEqual([]);
  });
});

describe("statusBadgeMeta", () => {
  it("maps every known status honestly", () => {
    expect(statusBadgeMeta("ready")).toEqual({ variant: "success", label: "Ready" });
    expect(statusBadgeMeta("needs_auth")).toEqual({ variant: "warning", label: "Needs sign-in" });
    expect(statusBadgeMeta("rate_limited")).toEqual({ variant: "warning", label: "Rate limited" });
    expect(statusBadgeMeta("error")).toEqual({ variant: "destructive", label: "Error" });
  });

  it("falls back to muted Unknown for unrecognized statuses", () => {
    expect(statusBadgeMeta("something_else")).toEqual({ variant: "muted", label: "Unknown" });
    expect(statusBadgeMeta("")).toEqual({ variant: "muted", label: "Unknown" });
  });
});

describe("quotaChip", () => {
  it("renders a chip only for a finite usedPct", () => {
    expect(quotaChip(profile({ quotaSnapshotJson: JSON.stringify({ usedPct: 42, summary: "58 left" }) }))).toBe("quota 42% used");
    expect(quotaChip(profile({ quotaSnapshotJson: JSON.stringify({ usedPct: 0 }) }))).toBe("quota 0% used");
  });

  it("omits the chip for null, malformed, and non-finite snapshots", () => {
    expect(quotaChip(profile({ quotaSnapshotJson: null }))).toBeNull();
    expect(quotaChip(profile({ quotaSnapshotJson: "not json" }))).toBeNull();
    expect(quotaChip(profile({ quotaSnapshotJson: JSON.stringify({ usedPct: "42" }) }))).toBeNull();
    expect(quotaChip(profile({ quotaSnapshotJson: JSON.stringify({ usedPct: Number.NaN }) }))).toBeNull();
    // Raw `1e999` parses to Infinity — the finite check must catch it.
    expect(quotaChip(profile({ quotaSnapshotJson: '{"usedPct":1e999}' }))).toBeNull();
  });
});

describe("relativeUpdatedLabel", () => {
  const now = 1_700_000_000_000;
  it("reads sub-minute deltas as just now (including clock skew)", () => {
    expect(relativeUpdatedLabel(now, now)).toBe("just now");
    expect(relativeUpdatedLabel(now - 5_000, now)).toBe("just now");
    expect(relativeUpdatedLabel(now + 60_000, now)).toBe("just now");
  });

  it("switches at the minute / hour / day boundaries", () => {
    expect(relativeUpdatedLabel(now - 60_000, now)).toBe("1m ago");
    expect(relativeUpdatedLabel(now - 59 * 60_000, now)).toBe("59m ago");
    expect(relativeUpdatedLabel(now - 60 * 60_000, now)).toBe("1h ago");
    expect(relativeUpdatedLabel(now - 23 * 3_600_000, now)).toBe("23h ago");
    expect(relativeUpdatedLabel(now - 24 * 3_600_000, now)).toBe("1d ago");
    expect(relativeUpdatedLabel(now - 5 * 86_400_000, now)).toBe("5d ago");
  });

  it("returns an empty label for non-finite timestamps", () => {
    expect(relativeUpdatedLabel(Number.NaN, now)).toBe("");
  });
});

describe("discoveryCatalogRows", () => {
  it("trims, drops empty ids, dedupes, and falls back to the id as label", () => {
    const rows = discoveryCatalogRows({
      authenticated: true,
      models: [
        { id: " gpt-5 ", label: " GPT-5 " },
        { id: "gpt-5", label: "dup" },
        { id: "no-label", label: "  " },
        { id: "  ", label: "dropped" },
      ],
      quota: null,
    });
    expect(rows).toEqual([
      { id: "gpt-5", label: "GPT-5" },
      { id: "no-label", label: "no-label" },
    ]);
  });

  it("returns an empty list for a missing discovery", () => {
    expect(discoveryCatalogRows(undefined)).toEqual([]);
    expect(discoveryCatalogRows(null)).toEqual([]);
  });
});

describe("countProfilesByStatus", () => {
  it("counts each status honestly", () => {
    const counts = countProfilesByStatus([
      profile({ status: "ready" }),
      profile({ status: "ready" }),
      profile({ status: "needs_auth" }),
      profile({ status: "rate_limited" }),
      profile({ status: "error" }),
    ]);
    expect(counts).toEqual({ ready: 2, needsAuth: 1, rateLimited: 1, error: 1 });
    expect(countProfilesByStatus([])).toEqual({ ready: 0, needsAuth: 0, rateLimited: 0, error: 0 });
  });
});

describe("envVarOptionsForHarness", () => {
  it("unions env-var options across auth methods, deduped in order", () => {
    const harness: ProviderHarnessMeta = {
      harnessId: "pi",
      displayName: "Pi",
      authMethods: [
        { label: "API Key (env)", envVarOptions: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"] },
        { label: "Provider Sign-in", envVarOptions: ["OPENAI_API_KEY", "GEMINI_API_KEY"] },
      ],
    };
    expect(envVarOptionsForHarness(harness)).toEqual(["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"]);
  });

  it("returns an empty list for missing harnesses or methods without options", () => {
    expect(envVarOptionsForHarness(undefined)).toEqual([]);
    expect(envVarOptionsForHarness({ harnessId: "x", displayName: "X", authMethods: [{ label: "L" }] })).toEqual([]);
  });
});