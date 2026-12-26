import { describe, expect, it } from "vitest";
import { describeSchedule, formatTimestamp, validateCronExpression } from "./cronLabel.js";

describe("validateCronExpression", () => {
  it("accepts standard 5-field expressions", () => {
    for (const expr of [
      "* * * * *",
      "*/5 * * * *",
      "0 9 * * *",
      "30 8 * * MON",
      "0 0 1 1 *",
      "15 12 1,15 * *",
      "0-30/10 * * * *",
      "*/15 9-17 * * 1-5",
      "0 0 * * 7", // 7 = Sunday
      "0 9 * jan-mar *",
    ]) {
      expect(validateCronExpression(expr), expr).toEqual({ ok: true, error: null });
    }
  });

  it("rejects empty and wrong-field-count expressions helpfully", () => {
    expect(validateCronExpression("").ok).toBe(false);
    expect(validateCronExpression("   ").error).toContain("empty");
    expect(validateCronExpression("* * * *").error).toContain("Expected 5 fields");
    expect(validateCronExpression("* * * * * *").error).toContain("Expected 5 fields");
  });

  it("rejects out-of-range values with the field named", () => {
    expect(validateCronExpression("60 * * * *").error).toContain("minute");
    expect(validateCronExpression("* 24 * * *").error).toContain("hour");
    expect(validateCronExpression("* * 0 * *").error).toContain("day-of-month");
    expect(validateCronExpression("* * 32 * *").error).toContain("day-of-month");
    expect(validateCronExpression("* * * 13 *").error).toContain("month");
    expect(validateCronExpression("* * * * 8").error).toContain("day-of-week");
  });

  it("rejects garbage atoms and bad names", () => {
    expect(validateCronExpression("a b c d e").ok).toBe(false);
    expect(validateCronExpression("* * * JANUARY *").error).toContain("month");
    expect(validateCronExpression("* * * * Funday").error).toContain("day-of-week");
  });

  it("rejects bad steps and inverted ranges", () => {
    expect(validateCronExpression("*/0 * * * *").error).toContain("step");
    expect(validateCronExpression("*/ * * * *").error).toContain("step");
    expect(validateCronExpression("5-2 * * * *").error).toContain("before start");
    expect(validateCronExpression("1-2-3 * * * *").error).toContain("-");
  });

  it("rejects stray commas in lists", () => {
    expect(validateCronExpression("0,,9 * * * *").error).toContain("empty list item");
    expect(validateCronExpression("0, * * * *").error).toContain("empty list item");
  });
});

describe("describeSchedule", () => {
  it("labels unscheduled tasks honestly", () => {
    expect(describeSchedule(null, null)).toBe("Not scheduled");
    expect(describeSchedule("", null)).toBe("Not scheduled");
  });

  it("labels one-time tasks with their timestamp (runAt wins over cron)", () => {
    const ts = new Date("2026-03-15T09:30:00").getTime();
    expect(describeSchedule(null, ts)).toBe(`One-time: ${formatTimestamp(ts)}`);
    expect(describeSchedule("0 9 * * *", ts)).toBe(`One-time: ${formatTimestamp(ts)}`);
    expect(describeSchedule(null, ts)).toContain("One-time:");
  });

  it("describes common recurring patterns", () => {
    expect(describeSchedule("* * * * *", null)).toBe("Every minute");
    expect(describeSchedule("*/5 * * * *", null)).toBe("Every 5 minutes");
    expect(describeSchedule("*/30 * * * *", null)).toBe("Every 30 minutes");
    expect(describeSchedule("0 * * * *", null)).toBe("Hourly at :00");
    expect(describeSchedule("15 * * * *", null)).toBe("Hourly at :15");
    expect(describeSchedule("0 */2 * * *", null)).toBe("Every 2 hours at :00");
    expect(describeSchedule("0 9 * * *", null)).toBe("Daily at 09:00");
    expect(describeSchedule("30 23 * * *", null)).toBe("Daily at 23:30");
  });

  it("describes weekly, monthly, and annual patterns", () => {
    expect(describeSchedule("30 8 * * MON", null)).toBe("Weekly on Monday at 08:30");
    expect(describeSchedule("0 9 * * 0", null)).toBe("Weekly on Sunday at 09:00");
    expect(describeSchedule("0 9 * * 7", null)).toBe("Weekly on Sunday at 09:00");
    expect(describeSchedule("0 9 * * 1,3,5", null)).toBe("Weekly on Monday, Wednesday, Friday at 09:00");
    expect(describeSchedule("0 12 1 * *", null)).toBe("Monthly on day 1 at 12:00");
    expect(describeSchedule("0 9 15 3 *", null)).toBe("Annually on March 15 at 09:00");
  });

  it("falls back to an honest custom-cron label for invalid or complex expressions", () => {
    expect(describeSchedule("bogus", null)).toBe("Custom cron: bogus");
    expect(describeSchedule("0 9 * * 1-5", null)).toBe("Custom cron: 0 9 * * 1-5");
    expect(describeSchedule("0 9,17 * * *", null)).toBe("Custom cron: 0 9,17 * * *");
  });
});

describe("formatTimestamp", () => {
  it("formats a timestamp compactly (month, day, year, 24h time)", () => {
    const ts = new Date("2026-01-05T08:05:00").getTime();
    const out = formatTimestamp(ts);
    expect(out).toContain("Jan");
    expect(out).toContain("2026");
    expect(out).toMatch(/08:05/);
  });
});
