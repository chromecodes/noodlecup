import { describe, it, expect } from "vitest";
import type { ProfileRecord } from "@noodlecup/domain";
import { profileSummaryText, readyProfiles } from "./profileSummary.js";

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
