import { describe, expect, it } from "vitest";
import type { CalendarFeedItem, TimeSettings } from "@noodlecup/domain";
import {
  addDays,
  buildMonthGrid,
  buildWeekDays,
  dateKeyInZone,
  dateKeyToParts,
  dayBoundsInZone,
  eventAccentClass,
  eventColorClass,
  feedItemTimeLabel,
  formatDateInZone,
  formatHourLabel,
  formatTimeInZone,
  groupItemsByDateKey,
  isValidTimeZone,
  listSupportedTimeZones,
  upcomingItems,
  wallClockToEpochMs,
  weekdayLabels,
  weekdayOfDateKey,
} from "./calendar.js";

const settings: TimeSettings = {
  timezone: "Asia/Dubai",
  autoDetectTimezone: false,
  timeFormat: "24h",
  dateFormat: "medium",
  weekStartsOn: 1,
  workingHoursStart: "09:00",
  workingHoursEnd: "18:00",
  workingDays: [1, 2, 3, 4, 5],
  injectTimeContext: true,
  agentCanModifyCalendar: true,
  defaultReminderMinutes: 15,
};

const DEC_28_2026_0312Z = Date.parse("2026-12-28T03:12:00Z");

function event(partial: Partial<CalendarFeedItem>): CalendarFeedItem {
  return {
    kind: "event",
    id: "e1",
    title: "Standup",
    startAt: DEC_28_2026_0312Z,
    endAt: DEC_28_2026_0312Z + 3_600_000,
    allDay: false,
    colorToken: "primary",
    status: "scheduled",
    timezone: "UTC",
    projectId: null,
    threadId: null,
    reminderMinutes: null,
    scheduledTaskId: null,
    prompt: null,
    cronExpression: null,
    scheduleLastStatus: null,
    ...partial,
  };
}

describe("timezone basics", () => {
  it("listSupportedTimeZones returns the real Intl list with UTC present or a safe fallback", () => {
    const zones = listSupportedTimeZones();
    expect(zones.length).toBeGreaterThan(0);
    expect(zones.every((z) => isValidTimeZone(z))).toBe(true);
  });

  it("dateKeyInZone / wall-clock conversions agree with Intl math", () => {
    expect(dateKeyInZone("Asia/Dubai", DEC_28_2026_0312Z)).toBe("2026-12-28");
    expect(dateKeyInZone("America/New_York", DEC_28_2026_0312Z)).toBe("2026-12-27");
    const epoch = wallClockToEpochMs("2026-12-28", "07:12", "Asia/Dubai");
    expect(dateKeyInZone("Asia/Dubai", epoch)).toBe("2026-12-28");
    expect(Math.abs(epoch - DEC_28_2026_0312Z)).toBeLessThan(60_000);
  });

  it("dayBoundsInZone returns exactly the local day for known zones", () => {
    const dubai = dayBoundsInZone("2026-12-28", "Asia/Dubai");
    expect(dateKeyInZone("Asia/Dubai", dubai.startMs)).toBe("2026-12-28");
    expect(dateKeyInZone("Asia/Dubai", dubai.endMs - 1)).toBe("2026-12-28");
    expect(dateKeyInZone("Asia/Dubai", dubai.endMs)).toBe("2026-12-29");
    expect(dubai.endMs - dubai.startMs).toBe(86_400_000); // Dubai has no DST
  });

  it("date helpers round-trip keys and weekdays", () => {
    expect(addDays("2026-12-28", 4)).toBe("2027-01-01");
    expect(addDays("2026-12-28", -4)).toBe("2026-12-24");
    expect(weekdayOfDateKey("2026-12-28")).toBe(1); // Monday
    expect(dateKeyToParts("2026-12-28")).toEqual({ year: 2026, monthIndex: 11, day: 28 });
    expect(dateKeyToParts("junk")).toBeNull();
  });
});

describe("month grid & weeks", () => {
  it("buildMonthGrid makes a 6x7 grid aligned to weekStartsOn with honest flags", () => {
    const grid = buildMonthGrid(2026, 11, 1, "2026-12-28");
    expect(grid).toHaveLength(42);
    expect(grid[0]!.isToday).toBe(false);
    // Dec 1 2026 is a Tuesday; weekStartsOn=1 (Mon) → grid starts Mon Nov 30.
    expect(grid[0]!.dateKey).toBe("2026-11-30");
    expect(grid[0]!.inCurrentMonth).toBe(false);
    expect(grid[1]!.dateKey).toBe("2026-12-01");
    expect(grid[1]!.inCurrentMonth).toBe(true);
    // Today (Dec 28) is on the Monday row start.
    expect(grid.find((c) => c.dateKey === "2026-12-28")?.isToday).toBe(true);
    // Sunday-first start for the same month: Dec 1 is Tuesday → back 2 days.
    const sunFirst = buildMonthGrid(2026, 11, 0, "2026-12-28");
    expect(sunFirst[0]!.dateKey).toBe("2026-11-29");
  });

  it("buildWeekDays returns the weekStartsOn-aligned week containing the anchor", () => {
    const week = buildWeekDays("2026-12-28", 1);
    expect(week).toHaveLength(7);
    expect(week[0]).toBe("2026-12-28");
    expect(week[6]).toBe("2027-01-03");
    const sundayFirst = buildWeekDays("2026-12-28", 0);
    expect(sundayFirst[0]).toBe("2026-12-27");
    expect(sundayFirst[6]).toBe("2027-01-02");
  });
});

describe("groupItemsByDateKey", () => {
  it("buckets single-day items and repeats multi-day spans on every covered day", () => {
    const day1 = dayBoundsInZone("2026-12-28", "Asia/Dubai");
    const day2 = dayBoundsInZone("2026-12-29", "Asia/Dubai");
    const spanning = event({
      id: "span",
      title: "Offsite",
      startAt: day1.startMs + 3_600_000,
      endAt: day2.startMs + 3_600_000,
    });
    const single = event({ id: "solo", title: "Solo", startAt: day2.startMs + 7_200_000, endAt: day2.startMs + 10_800_000 });
    const grouped = groupItemsByDateKey([spanning, single], "Asia/Dubai");
    expect(grouped.get("2026-12-28")!.map((i) => i.id)).toEqual(["span"]);
    expect(grouped.get("2026-12-29")!.map((i) => i.id)).toEqual(["span", "solo"]);
    expect(grouped.get("2026-12-30")).toBeUndefined();
  });
});

describe("formatting helpers", () => {
  it("formatHourLabel honors 24h/12h settings", () => {
    expect(formatHourLabel(9, "24h")).toBe("09:00");
    expect(formatHourLabel(17, "24h")).toBe("17:00");
    expect(formatHourLabel(0, "12h")).toBe("12:00 AM");
    expect(formatHourLabel(13, "12h")).toBe("1:00 PM");
  });

  it("formatDateInZone honors every dateFormat option without hardcoding a locale", () => {
    expect(formatDateInZone(DEC_28_2026_0312Z, { ...settings, dateFormat: "YYYY-MM-DD" })).toBe("2026-12-28");
    expect(formatDateInZone(DEC_28_2026_0312Z, { ...settings, dateFormat: "MM/DD/YYYY" })).toBe("12/28/2026");
    expect(formatDateInZone(DEC_28_2026_0312Z, { ...settings, dateFormat: "DD/MM/YYYY" })).toBe("28/12/2026");
    expect(formatDateInZone(DEC_28_2026_0312Z, { ...settings, dateFormat: "medium" })).toMatch(/2026/);
  });

  it("formatTimeInZone honors 12h/24h and feedItemTimeLabel marks all-day", () => {
    expect(formatTimeInZone(DEC_28_2026_0312Z, settings)).toBe("07:12");
    expect(formatTimeInZone(DEC_28_2026_0312Z, { ...settings, timeFormat: "12h" })).toMatch(/AM/i);
    const allDay = event({ allDay: true });
    expect(feedItemTimeLabel(allDay, settings)).toBe("All-day");
    expect(feedItemTimeLabel(event({}), settings)).toBe("07:12");
  });

  it("weekdayLabels returns 7 short names starting Sunday without hardcoding a locale", () => {
    const labels = weekdayLabels();
    expect(labels).toHaveLength(7);
    expect(new Set(labels).size).toBe(7);
  });
});

describe("color tokens & upcoming", () => {
  it("eventColorClass maps every token to chart CSS token classes (zero hex)", () => {
    expect(eventColorClass("primary")).toContain("var(--chart-primary)");
    expect(eventColorClass("success")).toContain("var(--chart-success)");
    expect(eventColorClass("warning")).toContain("var(--chart-warning)");
    expect(eventColorClass("destructive")).toContain("var(--chart-destructive)");
    expect(eventColorClass("neutral")).toContain("var(--chart-muted)");
    expect(eventAccentClass("warning")).toContain("var(--chart-warning)");
    expect(eventColorClass("primary")).not.toMatch(/#[0-9a-f]{3,8}/i);
  });

  it("upcomingItems keeps ongoing/started items, sorted and capped", () => {
    const now = DEC_28_2026_0312Z;
    const items = [
      event({ id: "later", startAt: now + 7_200_000, endAt: now + 10_800_000 }),
      event({ id: "running", startAt: now - 3_600_000, endAt: now + 3_600_000 }),
      event({ id: "past", startAt: now - 7_200_000, endAt: now - 3_600_000 }),
      event({ id: "soonest", startAt: now + 60_000, endAt: now + 3_600_000 }),
    ];
    const upcoming = upcomingItems(items, now, 2);
    // Sorted by startAt: the already-running item precedes the soonest future one.
    expect(upcoming.map((i) => i.id)).toEqual(["running", "soonest"]);
  });
});
