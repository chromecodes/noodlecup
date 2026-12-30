import { describe, expect, it } from "vitest";
import type { ProfileRecord } from "@noodlecup/domain";
import { DAY_MS } from "./calendar.js";
import {
  DEFAULT_CALENDAR_QUOTA_FILTERS,
  WEEK_MS,
  buildCalendarQuotaItems,
  calendarQuotaItemTitle,
  calendarQuotaWindowKey,
  extractQuotaFilterOptions,
  filterCalendarQuotaItems,
  hasActiveQuotaFilters,
  quotaItemsForDateKey,
  quotaItemsInDateRange,
} from "./calendarQuota.js";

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

const TZ = "UTC";
const RESET_MS = Date.parse("2025-01-08T00:00:00.000Z");
const RESET_KEY = "2025-01-08";

/** Weekly window at 51% used (49% left → blue tone). */
const weeklySnapshot = JSON.stringify({
  usedPct: 51,
  windows: [
    {
      id: "weekly",
      window: "weekly",
      usedPct: 51,
      resetsAt: "2025-01-08T00:00:00.000Z",
      label: "Weekly",
      summary: "Weekly limit refreshes soon",
    },
  ],
});

/** Provider-named monthly window at 95% used (5% left → red tone). */
const monthlySnapshot = JSON.stringify({
  usedPct: 20,
  windows: [{ id: "monthly", window: "monthly", usedPct: 95, resetsAt: "2025-02-01T00:00:00.000Z" }],
});

/** 5h session window (50% left → blue tone). */
const sessionSnapshot = JSON.stringify({
  usedPct: 30,
  windows: [{ id: "session_5h", window: "5h", usedPct: 50, resetsAt: "2025-01-02T18:30:00.000Z" }],
});

/** Weekly window without any reset timestamp — must never fabricate one. */
const weeklyNoResetSnapshot = JSON.stringify({
  usedPct: 80,
  windows: [{ id: "weekly", window: "weekly", usedPct: 80 }],
});

function weeklyProfiles(): ProfileRecord[] {
  return [profile({ id: "p1", harnessId: "antigravity", name: "Account 1", quotaSnapshotJson: weeklySnapshot })];
}

describe("buildCalendarQuotaItems", () => {
  it("derives the 7-day weekly range from a real resetsAt and labels it", () => {
    const items = buildCalendarQuotaItems(weeklyProfiles(), TZ, Date.parse("2025-01-05T00:00:00.000Z"));
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item.windowEndMs).toBe(RESET_MS);
    expect(item.windowStartMs).toBe(RESET_MS - WEEK_MS);
    expect(WEEK_MS).toBe(7 * DAY_MS);
    expect(item.resetDateKey).toBe(RESET_KEY);
    expect(item.rangeLabel).toBeTruthy();
    expect(item.rangeLabel).toContain("–");
    expect(item.rangeLabel).toContain("1");
    expect(item.rangeLabel).toContain("8");
    expect(item.tone).toBe("blue");
    expect(item.entry.leftPct).toBe(49);
  });

  it("never fabricates a window range when resetsAt is missing", () => {
    const items = buildCalendarQuotaItems(
      [profile({ id: "p1", quotaSnapshotJson: weeklyNoResetSnapshot })],
      TZ,
      Date.parse("2025-01-05T00:00:00.000Z"),
    );
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item.entry.windowKind).toBe("weekly");
    expect(item.entry.resetsAt).toBeNull();
    expect(item.windowStartMs).toBeNull();
    expect(item.windowEndMs).toBeNull();
    expect(item.resetDateKey).toBeNull();
    expect(item.rangeLabel).toBeNull();
  });

  it("only derives ranges for weekly windows, not sessions or other kinds", () => {
    const items = buildCalendarQuotaItems(
      [profile({ id: "p1", quotaSnapshotJson: sessionSnapshot })],
      TZ,
      Date.parse("2025-01-01T00:00:00.000Z"),
    );
    expect(items).toHaveLength(1);
    expect(items[0]!.entry.windowKind).toBe("session");
    expect(items[0]!.windowStartMs).toBeNull();
    expect(items[0]!.windowEndMs).not.toBeNull();
    expect(items[0]!.resetDateKey).toBe("2025-01-02");
    expect(items[0]!.rangeLabel).toBeNull();
  });

  it("handles zero profiles, missing snapshots, and malformed JSON honestly", () => {
    expect(buildCalendarQuotaItems([], TZ)).toEqual([]);
    expect(buildCalendarQuotaItems([profile({ quotaSnapshotJson: null })], TZ)).toEqual([]);
    expect(buildCalendarQuotaItems([profile({ quotaSnapshotJson: "{not json" })], TZ)).toEqual([]);
  });

  it("builds stable composite ids", () => {
    const items = buildCalendarQuotaItems(weeklyProfiles(), TZ);
    expect(items[0]!.id).toBe(`p1:weekly::2025-01-08T00:00:00.000Z`);
  });
});

describe("calendarQuotaWindowKey", () => {
  it("normalizes provider window fields with weekly/5h canonicalization", () => {
    const items = buildCalendarQuotaItems(weeklyProfiles(), TZ);
    expect(calendarQuotaWindowKey(items[0]!.entry)).toBe("weekly");
  });
});

describe("extractQuotaFilterOptions", () => {
  it("derives providers, accounts, and windows from live data only", () => {
    const profiles = [
      profile({ id: "p1", harnessId: "antigravity", name: "Account 1", quotaSnapshotJson: weeklySnapshot }),
      profile({ id: "p2", harnessId: "pi", name: "Zeta Account", quotaSnapshotJson: monthlySnapshot }),
      profile({ id: "p3", harnessId: "antigravity", name: "Second Account", quotaSnapshotJson: null }),
    ];
    const items = buildCalendarQuotaItems(profiles, TZ);
    const options = extractQuotaFilterOptions(items, profiles);

    expect(options.providers.map((p) => p.value)).toEqual(["antigravity", "pi"]);
    expect(options.accounts.map((a) => a.value)).toEqual(["p1", "p3", "p2"]);
    expect(options.accounts[0]!.label).toContain("user@example.com");
    expect(options.accounts[0]!.harnessId).toBe("antigravity");

    const windowValues = options.windows.map((w) => w.value);
    expect(windowValues).toContain("weekly");
    expect(windowValues).toContain("monthly");
    expect(windowValues[0]).toBe("weekly");
    const monthly = options.windows.find((w) => w.value === "monthly")!;
    expect(monthly.label.toLowerCase()).toContain("month");
  });

  it("offers no windows when nothing reports quota", () => {
    const profiles = [profile({ quotaSnapshotJson: null })];
    const options = extractQuotaFilterOptions(buildCalendarQuotaItems(profiles, TZ), profiles);
    expect(options.windows).toEqual([]);
    expect(options.providers.map((p) => p.value)).toEqual(["antigravity"]);
  });
});

describe("filterCalendarQuotaItems", () => {
  const profiles = [
    profile({ id: "p1", harnessId: "antigravity", name: "Account 1", quotaSnapshotJson: weeklySnapshot }),
    profile({ id: "p2", harnessId: "pi", name: "Account 2", quotaSnapshotJson: monthlySnapshot }),
    profile({ id: "p3", harnessId: "pi", name: "Account 3", quotaSnapshotJson: sessionSnapshot }),
  ];
  const items = buildCalendarQuotaItems(profiles, TZ);

  it("defaults to the weekly window and widens with windowFilter \"all\"", () => {
    expect(filterCalendarQuotaItems(items, DEFAULT_CALENDAR_QUOTA_FILTERS)).toHaveLength(1);
    expect(filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, windowFilter: "all" })).toHaveLength(3);
  });

  it("showQuotas=false hides all quota items", () => {
    expect(filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, showQuotas: false })).toEqual([]);
  });

  it("filters by provider, profile, tone, and window (weekly / all / custom)", () => {
    expect(
      filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, providerFilter: "pi", windowFilter: "all" }),
    ).toHaveLength(2);
    expect(filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, profileFilter: "p1" })).toHaveLength(1);
    expect(
      filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, toneFilter: "red", windowFilter: "all" }),
    ).toHaveLength(1);
    expect(
      filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, toneFilter: "red", windowFilter: "all" })[0]!.id,
    ).toContain("p2");

    expect(filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, windowFilter: "weekly" })).toHaveLength(1);
    expect(filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, windowFilter: "all" })).toHaveLength(3);
    expect(filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, windowFilter: "monthly" })).toHaveLength(1);
    expect(filterCalendarQuotaItems(items, { ...DEFAULT_CALENDAR_QUOTA_FILTERS, windowFilter: "5h" })).toHaveLength(1);
  });

  it("combines provider and tone filters", () => {
    const filtered = filterCalendarQuotaItems(items, {
      ...DEFAULT_CALENDAR_QUOTA_FILTERS,
      providerFilter: "pi",
      toneFilter: "blue",
      windowFilter: "all",
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.id).toContain("p3");
  });
});

describe("quotaItemsInDateRange", () => {
  const items = buildCalendarQuotaItems(weeklyProfiles(), TZ);

  it("includes items whose reset marker falls inside the range", () => {
    expect(quotaItemsInDateRange(items, "2025-01-08", "2025-01-08", TZ)).toHaveLength(1);
    expect(quotaItemsInDateRange(items, "2025-01-01", "2025-01-09", TZ)).toHaveLength(1);
  });

  it("includes days overlapped by the derived weekly span even without a reset that day", () => {
    expect(quotaItemsInDateRange(items, "2025-01-04", "2025-01-05", TZ)).toHaveLength(1);
    expect(quotaItemsInDateRange(items, "2025-01-01", "2025-01-02", TZ)).toHaveLength(1);
  });

  it("excludes items fully outside the range", () => {
    expect(quotaItemsInDateRange(items, "2025-01-10", "2025-01-12", TZ)).toEqual([]);
    expect(quotaItemsInDateRange(items, "2024-12-20", "2024-12-24", TZ)).toEqual([]);
  });
});

describe("quotaItemsForDateKey", () => {
  it("returns only exact-day markers sorted by reset time then remaining %", () => {
    const profiles = [
      profile({
        id: "p1",
        quotaSnapshotJson: JSON.stringify({
          usedPct: 10,
          windows: [{ id: "w1", window: "weekly", usedPct: 90, resetsAt: "2025-01-08T12:00:00.000Z" }],
        }),
      }),
      profile({
        id: "p2",
        quotaSnapshotJson: JSON.stringify({
          usedPct: 5,
          windows: [{ id: "w2", window: "weekly", usedPct: 95, resetsAt: "2025-01-08T06:00:00.000Z" }],
        }),
      }),
      profile({
        id: "p3",
        quotaSnapshotJson: JSON.stringify({
          usedPct: 1,
          windows: [{ id: "w3", window: "weekly", usedPct: 99, resetsAt: "2025-01-09T00:00:00.000Z" }],
        }),
      }),
    ];
    const items = buildCalendarQuotaItems(profiles, TZ);
    const markers = quotaItemsForDateKey(items, "2025-01-08");
    expect(markers.map((m) => m.entry.profileId)).toEqual(["p2", "p1"]);
    expect(quotaItemsForDateKey(items, "2025-01-09").map((m) => m.entry.profileId)).toEqual(["p3"]);
    expect(quotaItemsForDateKey(items, "2025-01-10")).toEqual([]);
  });
});

describe("hasActiveQuotaFilters", () => {
  it("is false for defaults and true for any deviation", () => {
    expect(hasActiveQuotaFilters(DEFAULT_CALENDAR_QUOTA_FILTERS)).toBe(false);
    expect(hasActiveQuotaFilters({ ...DEFAULT_CALENDAR_QUOTA_FILTERS, showQuotas: false })).toBe(false);
    expect(hasActiveQuotaFilters({ ...DEFAULT_CALENDAR_QUOTA_FILTERS, providerFilter: "pi" })).toBe(true);
    expect(hasActiveQuotaFilters({ ...DEFAULT_CALENDAR_QUOTA_FILTERS, profileFilter: "p1" })).toBe(true);
    expect(hasActiveQuotaFilters({ ...DEFAULT_CALENDAR_QUOTA_FILTERS, windowFilter: "all" })).toBe(true);
    expect(hasActiveQuotaFilters({ ...DEFAULT_CALENDAR_QUOTA_FILTERS, toneFilter: "red" })).toBe(true);
  });
});

describe("calendarQuotaItemTitle", () => {
  it("labels the derived range and honest missing-reset state, masking emails", () => {
    const items = buildCalendarQuotaItems(weeklyProfiles(), TZ);
    const title = calendarQuotaItemTitle(items[0]!, true);
    expect(title).toContain("Account 1");
    expect(title).toContain("7d window derived from reset");
    expect(title).toContain("Resets 2025-01-08T00:00:00.000Z");
    expect(title).toContain("Weekly limit refreshes soon");
    expect(title).not.toContain("user@example.com");

    const noReset = buildCalendarQuotaItems(
      [profile({ id: "p9", name: "No Reset", quotaSnapshotJson: weeklyNoResetSnapshot })],
      TZ,
    );
    expect(calendarQuotaItemTitle(noReset[0]!, false)).toContain("No reset timestamp");
  });
});
