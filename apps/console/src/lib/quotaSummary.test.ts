import { describe, expect, it } from "vitest";
import type { ProfileRecord } from "@noodlecup/domain";
import { parseQuota } from "../api.js";
import {
  classifyQuotaWindow,
  computeAccumulatedLimits,
  formatRemainingPct,
  formatResetCountdown,
  maskAccountLabel,
  maskSensitiveText,
  quotaRemainingTone,
  quotaToneBarClass,
  quotaToneTextClass,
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
  it("classifies strict 5h session and weekly without falsely matching 'day' or 'daily'", () => {
    expect(classifyQuotaWindow({ id: "session_5h" })).toBe("session");
    expect(classifyQuotaWindow({ id: "5h" })).toBe("session");
    expect(classifyQuotaWindow({ summary: "You have used some of your 5-hour limit" })).toBe("session");
    expect(classifyQuotaWindow({ summary: "Five-hour rolling window" })).toBe("session");
    expect(classifyQuotaWindow({ label: "Short-term session" })).toBe("session");

    // Critical regression: weekly summaries containing "1 day, 18 hours" MUST stay weekly.
    expect(
      classifyQuotaWindow({
        summary: "You have used some of your weekly limit, it will fully refresh in 1 day, 18 hours.",
      }),
    ).toBe("weekly");
    expect(classifyQuotaWindow({ id: "quota-weekly-1" })).toBe("weekly");
    expect(classifyQuotaWindow({ id: "weekly_7d" })).toBe("weekly");

    // Broad tokens like "daily"/"day" must NOT falsely become "session".
    expect(classifyQuotaWindow({ id: "daily_cap", summary: "Daily request quota" })).toBe("other");
    expect(classifyQuotaWindow({ id: "default", summary: "Resets in 1 day" })).toBe("other");
    expect(classifyQuotaWindow({ id: "default", summary: "Quota remaining" })).toBe("other");
  });

  it("uses explicit provider window field first with zero reliance on summary text", () => {
    expect(
      classifyQuotaWindow({
        window: "weekly",
        id: "arbitrary-a",
        summary: "Contradictory 5-hour session text",
      }),
    ).toBe("weekly");
    expect(
      classifyQuotaWindow({
        window: "5h",
        id: "arbitrary-b",
        summary: "Contradictory weekly text",
      }),
    ).toBe("session");
    expect(
      classifyQuotaWindow({
        window: "monthly",
        id: "arbitrary-c",
        summary: "Resets weekly or 5h",
      }),
    ).toBe("other");
  });
});

describe("parseQuota", () => {
  it("preserves window, group, label, resetsAt, and summary verbatim", () => {
    const parsed = parseQuota(
      profile({
        quotaSnapshotJson: JSON.stringify({
          usedPct: 54.1,
          resetsAt: "2026-12-29T11:04:17Z",
          summary: "Weekly summary",
          windows: [
            {
              id: "gemini-5h",
              label: "Five Hour Limit Remaining",
              window: "5h",
              group: "Gemini Models",
              usedPct: 21.7,
              resetsAt: "2026-12-27T20:47:23Z",
              summary: "5h summary",
            },
          ],
        }),
      }),
    );
    expect(parsed?.windows).toEqual([
      {
        id: "gemini-5h",
        label: "Five Hour Limit Remaining",
        window: "5h",
        group: "Gemini Models",
        usedPct: 21.7,
        resetsAt: "2026-12-27T20:47:23Z",
        summary: "5h summary",
      },
    ]);
  });
});

describe("quotaRemainingTone", () => {
  it("maps 100–40 to blue, <40 to yellow, <=10 to red, and invalid to muted", () => {
    expect(quotaRemainingTone(100)).toBe("blue");
    expect(quotaRemainingTone(47.7)).toBe("blue");
    expect(quotaRemainingTone(40)).toBe("blue");

    expect(quotaRemainingTone(39.9)).toBe("yellow");
    expect(quotaRemainingTone(24)).toBe("yellow");
    expect(quotaRemainingTone(10.1)).toBe("yellow");

    expect(quotaRemainingTone(10)).toBe("red");
    expect(quotaRemainingTone(0.2)).toBe("red");
    expect(quotaRemainingTone(0)).toBe("red");

    expect(quotaRemainingTone(null)).toBe("muted");
    expect(quotaRemainingTone(undefined)).toBe("muted");
    expect(quotaRemainingTone(Number.NaN)).toBe("muted");
  });

  it("maps tones to strict CSS token classes only", () => {
    expect(quotaToneBarClass("blue")).toBe("bg-[var(--chart-primary)]");
    expect(quotaToneBarClass("yellow")).toBe("bg-[var(--chart-warning)]");
    expect(quotaToneBarClass("red")).toBe("bg-[var(--chart-destructive)]");
    expect(quotaToneTextClass("blue")).toBe("text-[var(--primary)]");
    expect(quotaToneTextClass("yellow")).toBe("text-[var(--warning-text)]");
    expect(quotaToneTextClass("red")).toBe("text-[var(--destructive-text)]");
  });
});

describe("formatRemainingPct", () => {
  it("formats integers cleanly and preserves one decimal when fractional", () => {
    expect(formatRemainingPct(100)).toBe("100%");
    expect(formatRemainingPct(47.7)).toBe("47.7%");
    expect(formatRemainingPct(0.2)).toBe("0.2%");
    expect(formatRemainingPct(24.0)).toBe("24%");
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
  const now = Date.parse("2026-12-27T16:28:49Z");

  it("accumulates both real weekly accounts accurately without misclassifying '1 day' as session", () => {
    const res = computeAccumulatedLimits(
      [
        profile({
          id: "g1",
          name: "Gravity782",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 52.3,
            resetsAt: "2026-12-29T11:04:17Z",
            summary: "You have used some of your weekly limit, it will fully refresh in 1 day, 18 hours.",
          }),
        }),
        profile({
          id: "g2",
          name: "GravityUae",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 99.8,
            resetsAt: "2026-12-27T20:12:49Z",
            summary: "You have used some of your weekly limit, it will fully refresh in 3 hours, 44 minutes.",
          }),
        }),
      ],
      now,
    );
    expect(res.reportingProfileCount).toBe(2);
    // Session (5h) was never reported by either account — stays null.
    expect(res.session.reportingCount).toBe(0);
    expect(res.session.leftPct).toBeNull();
    expect(res.session.entries).toEqual([]);
    // Both accounts belong in weekly: (47.7 + 0.2) / 2 = 23.95 -> 24% left, 47.9 / 200 total.
    expect(res.weekly.reportingCount).toBe(2);
    expect(res.weekly.leftPct).toBe(24);
    expect(res.weekly.usedPct).toBe(76);
    expect(res.weekly.sumLeftPct).toBe(47.9);
    expect(res.weekly.capacityPct).toBe(200);
    // Soonest reset is GravityUae (99.8% used) in 3h 44m -> pool gains 99.8 / 2 = +50%.
    expect(res.weekly.refreshPct).toBe(50);
    expect(res.weekly.resetCountdown).toBe("3h 44m");
    expect(res.weekly.refreshLine).toBe("↻ +50% in 3h 44m");
    // Entries sorted by soonest reset first (GravityUae before Gravity782).
    expect(res.weekly.entries.map((e) => e.profileId)).toEqual(["g2", "g1"]);
  });

  it("reports expired resets honestly instead of hiding stale status", () => {
    const res = computeAccumulatedLimits(
      [
        profile({
          id: "exp",
          name: "ExpiredAcct",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 80,
            resetsAt: "2026-12-27T12:00:00Z",
            summary: "You have used some of your weekly limit.",
          }),
        }),
      ],
      now,
    );
    expect(res.weekly.leftPct).toBe(20);
    expect(res.weekly.hasExpiredReset).toBe(true);
    expect(res.weekly.refreshLine).toBe("Reset passed — refresh discovery");
    expect(res.weekly.entries[0]?.resetPassed).toBe(true);
  });

  it("supports multi-window snapshots and deduplicates repeated window ids", () => {
    const res = computeAccumulatedLimits(
      [
        profile({
          id: "m",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 49,
            resetsAt: "2026-12-27T20:55:49Z",
            windows: [
              { id: "session", usedPct: 9, resetsAt: "2026-12-27T20:55:49Z", summary: "5h session limit" },
              { id: "session", usedPct: 9, resetsAt: "2026-12-27T20:55:49Z", summary: "5h session limit" },
              { id: "weekly", usedPct: 49, resetsAt: "2026-12-30T16:28:49Z", summary: "Weekly limit" },
              { id: "bonus", usedPct: 10, summary: "Bonus quota" },
            ],
          }),
        }),
      ],
      now,
    );
    expect(res.session.reportingCount).toBe(1);
    expect(res.session.leftPct).toBe(91);
    expect(res.session.refreshLine).toBe("↻ +9% in 4h 27m");
    expect(res.weekly.reportingCount).toBe(1);
    expect(res.weekly.leftPct).toBe(51);
    expect(res.weekly.refreshLine).toBe("↻ +49% in 3d");
    expect(res.otherEntries).toHaveLength(1);
    expect(res.otherEntries[0]?.windowId).toBe("bonus");
  });

  it("groups live Gravity782 (weekly + 5h) and GravityUae (weekly) accurately via provider window fields", () => {
    const liveNow = Date.parse("2026-12-27T17:08:00Z");
    const res = computeAccumulatedLimits(
      [
        profile({
          id: "g1",
          name: "Gravity782",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 54.1,
            resetsAt: "2026-12-29T11:04:17Z",
            summary: "Weekly summary",
            windows: [
              {
                id: "gemini-weekly",
                label: "Weekly Limit Remaining",
                window: "weekly",
                group: "Gemini Models",
                usedPct: 54.1,
                resetsAt: "2026-12-29T11:04:17Z",
                summary: "Weekly limit",
              },
              {
                id: "gemini-5h",
                label: "Five Hour Limit Remaining",
                window: "5h",
                group: "Gemini Models",
                usedPct: 21.7,
                resetsAt: "2026-12-27T20:47:23Z",
                summary: "5-hour limit",
              },
            ],
          }),
        }),
        profile({
          id: "g2",
          name: "GravityUae",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 99.8,
            resetsAt: "2026-12-27T20:12:49Z",
            summary: "Weekly summary",
            windows: [
              {
                id: "gemini-weekly",
                label: "Weekly Limit Remaining",
                window: "weekly",
                group: "Gemini Models",
                usedPct: 99.8,
                resetsAt: "2026-12-27T20:12:49Z",
                summary: "Weekly limit",
              },
            ],
          }),
        }),
      ],
      liveNow,
    );

    // Weekly: Gravity782 45.9% left (blue) + GravityUae 0.2% left (red) -> 23% left (yellow)
    expect(res.weekly.reportingCount).toBe(2);
    expect(res.weekly.leftPct).toBe(23);
    expect(quotaRemainingTone(res.weekly.leftPct)).toBe("yellow");
    expect(res.weekly.sumLeftPct).toBe(46.1);
    expect(res.weekly.capacityPct).toBe(200);
    expect(res.weekly.refreshLine).toBe("↻ +50% in 3h 4m");
    expect(res.weekly.entries.map((e) => [e.profileName, e.leftPct, quotaRemainingTone(e.leftPct), e.window, e.group])).toEqual([
      ["GravityUae", 0.2, "red", "weekly", "Gemini Models"],
      ["Gravity782", 45.9, "blue", "weekly", "Gemini Models"],
    ]);

    // 5h Session: Gravity782 78.3% left -> 78% left (blue), +22% in 3h 39m
    expect(res.session.reportingCount).toBe(1);
    expect(res.session.leftPct).toBe(78);
    expect(quotaRemainingTone(res.session.leftPct)).toBe("blue");
    expect(res.session.refreshLine).toBe("↻ +22% in 3h 39m");
    expect(res.session.entries[0]?.window).toBe("5h");
    expect(res.session.entries[0]?.group).toBe("Gemini Models");
  });

  it("renders arbitrary unknown provider window strings as their own dropdown group", () => {
    const res = computeAccumulatedLimits(
      [
        profile({
          id: "m1",
          name: "CustomAcct",
          quotaSnapshotJson: JSON.stringify({
            usedPct: 35,
            windows: [
              {
                id: "cap-monthly",
                label: "Monthly Cap",
                window: "monthly",
                group: "Pro Models",
                usedPct: 35,
                resetsAt: "2026-12-30T16:28:49Z",
              },
            ],
          }),
        }),
      ],
      now,
    );
    expect(res.weekly.reportingCount).toBe(0);
    expect(res.session.reportingCount).toBe(0);
    expect(res.otherEntries).toEqual([]);
    expect(res.otherWindows).toHaveLength(1);
    expect(res.otherWindows[0]?.windowKey).toBe("monthly");
    expect(res.otherWindows[0]?.title).toBe("Monthly Cap");
    expect(res.otherWindows[0]?.leftPct).toBe(65);
    expect(res.windows.map((w) => w.windowKey)).toEqual(["weekly", "5h", "monthly"]);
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
