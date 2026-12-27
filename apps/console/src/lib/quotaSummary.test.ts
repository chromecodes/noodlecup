import { describe, expect, it } from "vitest";
import type { ProfileRecord } from "@noodlecup/domain";
import {
  classifyQuotaWindow,
  computeAccumulatedLimits,
  formatResetCountdown,
  maskAccountLabel,
  maskSensitiveText,
} from "./quotaSummary.js";

function profile(overrides: Partial<ProfileRecord> = {}): ProfileRecord {
  return {
    id: "p1",
    actorId: "local",
    harnessId: "antigravity",
    name: "Account 1",
    authMethod: "oauth_cli",
    credentialDir: "/tmp/p1",
    status: "ready",
    createdAt: 0,
    updatedAt: 0,
    accountLabel: "user@example.com",
    planLabel: null,
    quotaSnapshotJson: null,
    ...overrides,
  };
}

describe("classifyQuotaWindow", () => {
  it("classifies session and weekly honestly without guessing ambiguous entries", () => {
    expect(classifyQuotaWindow({ id: "session_5h" })).toBe("session");
    expect(classifyQuotaWindow({ summary: "You have used some of your 5-hour limit" })).toBe("session");
    expect(classifyQuotaWindow({ summary: "You have used some of your weekly limit" })).toBe("weekly");
    expect(classifyQuotaWindow({ id: "quota-weekly-1" })).toBe("weekly");
    expect(classifyQuotaWindow({ id: "weekly_7d" })).toBe("weekly");
    expect(classifyQuotaWindow({ id: "default", summary: "Quota remaining" })).toBe("other");
  });
});

describe("formatResetCountdown", () => {
  const now = Date.parse("2026-12-27T10:00:00Z");

  it("formats hours/minutes and days/hours cleanly", () => {
    expect(formatResetCountdown("2026-12-27T14:27:00Z", now)).toBe("4h 27m");
    expect(formatResetCountdown("2026-12-29T03:00:00Z", now)).toBe("1d 17h");
    expect(formatResetCountdown("2026-12-27T10:15:00Z", now)).toBe("15m");
    expect(formatResetCountdown("2026-12-27T10:00:30Z", now)).toBe("<1m");
    expect(formatResetCountdown("2026-12-27T09:00:00Z", now)).toBe("now");
    expect(formatResetCountdown("invalid", now)).toBeNull();
    expect(formatResetCountdown(null, now)).toBeNull();
  });
});

describe("computeAccumulatedLimits", () => {
  const now = Date.parse("2026-12-27T10:00:00Z");

  it("computes real weekly pool remaining and soonest refresh gain honestly", () => {
    const res = computeAccumulatedLimits(
      [
        profile({
          id: "a",
          name: "GravityA",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 31.7,
            resetsAt: "2026-12-29T11:04:17Z",
            summary: "You have used some of your weekly limit.",
          }),
        }),
        profile({
          id: "b",
          name: "GravityB",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 18.3,
            resetsAt: "2026-12-27T14:27:00Z",
            summary: "You have used some of your weekly limit.",
          }),
        }),
      ],
      now,
    );
    expect(res.reportingProfileCount).toBe(2);
    // Session was never reported by either account — stays null (never fabricated).
    expect(res.session.leftPct).toBeNull();
    expect(res.session.refreshLine).toBeNull();
    // Weekly: mean remaining = ((100 - 31.7) + (100 - 18.3)) / 2 = 75% left.
    expect(res.weekly.reportingCount).toBe(2);
    expect(res.weekly.leftPct).toBe(75);
    expect(res.weekly.usedPct).toBe(25);
    // Soonest reset is account B (18.3% used) in 4h 27m -> pool gains 18.3 / 2 = +9%.
    expect(res.weekly.refreshPct).toBe(9);
    expect(res.weekly.resetCountdown).toBe("4h 27m");
    expect(res.weekly.refreshLine).toBe("↻ +9% in 4h 27m");
  });

  it("supports multi-window snapshots with both session and weekly buckets", () => {
    const res = computeAccumulatedLimits(
      [
        profile({
          id: "m",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 49,
            resetsAt: "2026-12-27T14:27:00Z",
            windows: [
              { id: "session", usedPct: 9, resetsAt: "2026-12-27T14:27:00Z", summary: "Session limit" },
              { id: "weekly", usedPct: 49, resetsAt: "2026-12-30T10:00:00Z", summary: "Weekly limit" },
            ],
          }),
        }),
      ],
      now,
    );
    expect(res.session.leftPct).toBe(91);
    expect(res.session.refreshLine).toBe("↻ +9% in 4h 27m");
    expect(res.weekly.leftPct).toBe(51);
    expect(res.weekly.refreshLine).toBe("↻ +49% in 3d");
  });

  it("returns empty/null summaries when no profile has valid quota data", () => {
    const res = computeAccumulatedLimits([profile({ quotaSnapshotJson: null })], now);
    expect(res.reportingProfileCount).toBe(0);
    expect(res.accounts).toEqual([]);
    expect(res.session.leftPct).toBeNull();
    expect(res.weekly.leftPct).toBeNull();
  });
});

describe("privacy masking", () => {
  it("masks emails in arbitrary text and account labels when hidden", () => {
    expect(maskSensitiveText("Signed in as alice.smith@gmail.com (pro)", true)).toBe(
      "Signed in as a•••@•••.com (pro)",
    );
    expect(maskSensitiveText("Signed in as alice.smith@gmail.com", false)).toBe(
      "Signed in as alice.smith@gmail.com",
    );
    expect(maskAccountLabel("alice.smith@gmail.com", true)).toBe("a•••@•••.com");
    expect(maskAccountLabel("workspace-acct-782", true)).toBe("Hidden account");
    expect(maskAccountLabel("alice.smith@gmail.com", false)).toBe("alice.smith@gmail.com");
  });
});
