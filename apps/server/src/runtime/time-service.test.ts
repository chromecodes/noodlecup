import { describe, expect, it } from "vitest";
import { openDb, createRepositories } from "@noodlecup/db";
import {
  buildCalendarFeed,
  buildTimeNowSnapshot,
  detectTimeZone,
  formatAgentTimeContext,
  getEffectiveTimeSettings,
  isValidTimeZone,
  timeZoneOffsetMinutes,
} from "./time-service.js";
import { defaultTimeSettings } from "@noodlecup/domain";

// Fixed instants (UTC): Monday 2026-12-28 03:12Z.
const DEC_28_2026_0312Z = Date.parse("2026-12-28T03:12:00Z");
// Sunday 2026-12-27 22:12 in New York (EST, UTC-5) / 07:12 Monday in Dubai.
const HOUR_MS = 3_600_000;

describe("isValidTimeZone", () => {
  it("accepts real IANA zones and rejects junk honestly", () => {
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Asia/Dubai")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
    expect(isValidTimeZone(null)).toBe(false);
  });

  it("detectTimeZone falls back to UTC only when Intl fails", () => {
    const tz = detectTimeZone();
    expect(isValidTimeZone(tz)).toBe(true);
  });
});

describe("getEffectiveTimeSettings", () => {
  it("overrides the stored zone while auto-detect is on and keeps it when off", () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    try {
      repos.timeSettings.put({
        ...defaultTimeSettings("Europe/Paris"),
        timezone: "Europe/Paris",
        autoDetectTimezone: true,
      });
      const auto = getEffectiveTimeSettings(repos.timeSettings);
      expect(auto.timezone).toBe(detectTimeZone());

      repos.timeSettings.put({ ...auto, timezone: "Europe/Paris", autoDetectTimezone: false });
      expect(getEffectiveTimeSettings(repos.timeSettings).timezone).toBe("Europe/Paris");
    } finally {
      db.close();
    }
  });
});

describe("buildTimeNowSnapshot", () => {
  it("computes zone-correct local date/time, offset, weekday, and ISO week", () => {
    const base = defaultTimeSettings("Asia/Dubai");
    const dubai = buildTimeNowSnapshot({ ...base, timezone: "Asia/Dubai" }, DEC_28_2026_0312Z);
    expect(dubai.timezone).toBe("Asia/Dubai");
    expect(dubai.localDate).toBe("2026-12-28");
    expect(dubai.localTime).toBe("07:12");
    expect(dubai.utcOffset).toBe("UTC+04:00");
    expect(dubai.isoWeek).toBe(53); // Mon 2026-12-28 belongs to ISO week 53 of 2026
    expect(dubai.withinWorkingHours).toBe(false); // 07:12 < 09:00

    const ny = buildTimeNowSnapshot({ ...base, timezone: "America/New_York" }, DEC_28_2026_0312Z);
    expect(ny.localDate).toBe("2026-12-27");
    expect(ny.localTime).toBe("22:12");
    expect(ny.utcOffset).toBe("UTC-05:00");
    expect(ny.withinWorkingHours).toBe(false); // Sunday not a working day
    expect(ny.utcIso).toBe(new Date(DEC_28_2026_0312Z).toISOString());
  });

  it("marks within-working-hours only on working days inside [start, end)", () => {
    const base = defaultTimeSettings("Asia/Dubai");
    const within = buildTimeNowSnapshot(
      { ...base, timezone: "Asia/Dubai", workingHoursStart: "05:00", workingHoursEnd: "08:00" },
      DEC_28_2026_0312Z,
    );
    expect(within.withinWorkingHours).toBe(true);

    const offDay = buildTimeNowSnapshot(
      { ...base, timezone: "Asia/Dubai", workingHoursStart: "05:00", workingHoursEnd: "08:00", workingDays: [2] },
      DEC_28_2026_0312Z,
    );
    expect(offDay.withinWorkingHours).toBe(false);
  });

  it("computes offsets without hardcoding a locale", () => {
    expect(timeZoneOffsetMinutes("Asia/Dubai", DEC_28_2026_0312Z)).toBe(240);
    expect(timeZoneOffsetMinutes("America/New_York", DEC_28_2026_0312Z)).toBe(-300);
    expect(timeZoneOffsetMinutes("UTC", DEC_28_2026_0312Z)).toBe(0);
  });
});

describe("formatAgentTimeContext", () => {
  it("emits exactly one concise bracketed line with zone + working-hours honesty", () => {
    const line = formatAgentTimeContext(
      { ...defaultTimeSettings("Asia/Dubai"), timezone: "Asia/Dubai" },
      DEC_28_2026_0312Z,
    );
    expect(line.startsWith("[Current local time: ")).toBe(true);
    expect(line.endsWith("]")).toBe(true);
    expect(line).toContain("(Asia/Dubai)");
    expect(line).toContain("UTC+04:00");
    expect(line).toContain("Working hours: 09:00–18:00 (outside)");
    expect(line.split("\n")).toHaveLength(1);

    const within = formatAgentTimeContext(
      {
        ...defaultTimeSettings("Asia/Dubai"),
        timezone: "Asia/Dubai",
        workingHoursStart: "05:00",
        workingHoursEnd: "08:00",
      },
      DEC_28_2026_0312Z,
    );
    expect(within).toContain("(within)");
  });
});

describe("buildCalendarFeed", () => {
  const fromMs = DEC_28_2026_0312Z;
  const toMs = fromMs + 48 * HOUR_MS;

  it("merges overlapping events with in-window enabled schedules, chronologically", () => {
    const events = [
      {
        id: "ev-1",
        actorId: "local-user",
        projectId: null,
        threadId: null,
        scheduledTaskId: null,
        title: "Standup",
        description: "",
        startAt: fromMs + HOUR_MS,
        endAt: fromMs + 2 * HOUR_MS,
        allDay: false,
        timezone: "Asia/Dubai",
        colorToken: "primary" as const,
        reminderMinutes: 15,
        status: "scheduled" as const,
        createdAt: fromMs,
        updatedAt: fromMs,
      },
      // Outside the window → excluded.
      {
        id: "ev-2",
        actorId: "local-user",
        projectId: null,
        threadId: null,
        scheduledTaskId: null,
        title: "Too late",
        description: "",
        startAt: toMs + HOUR_MS,
        endAt: toMs + 2 * HOUR_MS,
        allDay: false,
        timezone: "UTC",
        colorToken: "neutral" as const,
        reminderMinutes: null,
        status: "scheduled" as const,
        createdAt: fromMs,
        updatedAt: fromMs,
      },
    ];
    const schedules = [
      {
        id: "sch-1",
        actorId: "local-user",
        projectId: null,
        threadId: "t1",
        name: "Nightly digest",
        prompt: "summarize",
        cronExpression: "0 9 * * *",
        runAt: null,
        enabled: true,
        lastRunAt: null,
        lastStatus: null,
        lastError: null,
        nextRunAt: fromMs + 30 * 60_000,
        createdAt: fromMs,
        updatedAt: fromMs,
      },
      {
        id: "sch-2",
        actorId: "local-user",
        projectId: null,
        threadId: null,
        name: "Disabled",
        prompt: "nope",
        cronExpression: null,
        runAt: fromMs + 10 * 60_000,
        enabled: false,
        lastRunAt: null,
        lastStatus: null,
        lastError: null,
        nextRunAt: null,
        createdAt: fromMs,
        updatedAt: fromMs,
      },
    ];

    const feed = buildCalendarFeed({ events, schedules, fromMs, toMs });
    expect(feed.map((i) => `${i.kind}:${i.id}`)).toEqual(["schedule:sch-1", "event:ev-1"]);
    expect(feed[1]).toMatchObject({
      kind: "event",
      title: "Standup",
      endAt: fromMs + 2 * HOUR_MS,
      status: "scheduled",
      reminderMinutes: 15,
    });
    expect(feed[0]).toMatchObject({
      kind: "schedule",
      title: "Nightly digest",
      endAt: null,
      prompt: "summarize",
      cronExpression: "0 9 * * *",
    });
  });
});
