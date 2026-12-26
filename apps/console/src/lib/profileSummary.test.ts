import { describe, it, expect } from "vitest";
import type { ProfileRecord } from "@noodlecup/domain";
import { profileSummaryText, readyProfiles, summaryStripText } from "./profileSummary.js";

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

describe("profileSummary", () => {
  it("reports an honest empty state", () => {
    expect(profileSummaryText([])).toBe("No provider accounts yet — add one to get started.");
    expect(readyProfiles([])).toEqual([]);
  });

  it("counts signed-in providers and names the first account label", () => {
    const profiles = [
      profile({ status: "ready", accountLabel: "work@example.com" }),
      profile({ status: "ready", accountLabel: "home@example.com" }),
      profile({ status: "needs_auth" }),
    ];
    expect(readyProfiles(profiles)).toHaveLength(2);
    expect(profileSummaryText(profiles)).toBe("2 of 3 providers signed in (work@example.com).");
  });

  it("handles singular wording and missing labels", () => {
    expect(profileSummaryText([profile({ accountLabel: null })])).toBe("1 of 1 provider signed in.");
    expect(profileSummaryText([profile({ status: "error" })])).toBe("1 provider needs sign-in.");
  });
});

describe("summaryStripText", () => {
  it("is empty for no profiles (the empty state owns that case)", () => {
    expect(summaryStripText([])).toBe("");
  });

  it("reports honest per-status counts with pluralization", () => {
    const profiles = [
      profile({ status: "ready" }),
      profile({ status: "ready" }),
      profile({ status: "ready" }),
      profile({ status: "needs_auth" }),
    ];
    expect(summaryStripText(profiles)).toBe("3 of 4 ready · 1 needs sign-in");
    expect(summaryStripText([profile({ status: "error" }), profile({ status: "error" })])).toBe("0 of 2 ready · 2 errors");
    expect(summaryStripText([profile({ status: "rate_limited" })])).toBe("0 of 1 ready · 1 rate limited");
    expect(summaryStripText([profile({ status: "ready" })])).toBe("1 of 1 ready");
  });
});
