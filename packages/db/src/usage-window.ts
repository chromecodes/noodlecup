import type { UsageRange } from "@noodlecup/domain";

/**
 * Pure (SQL-free) timeline-window math for the Usage module
 * (docs/usage-module-t3-popup-blueprint.md §1). Shared by the server route
 * and the repository so window semantics are computed exactly once.
 *
 * `tzOffsetMin` is minutes EAST of UTC (JS convention:
 * `-new Date().getTimezoneOffset()`); all "local" helpers shift by it and
 * then read UTC getters, which is deterministic and DST-free.
 */

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface UsageWindow {
  sinceMs: number;
  untilMs: number;
  granularity: "hour" | "day";
}

/** A pre-event bucket template (aggregation fills the totals). */
export interface UsageBucketTemplate {
  key: string;
  label: string;
  startMs: number;
  endMs: number;
}

const toLocalMs = (utcMs: number, tzOffsetMin: number): number => utcMs + tzOffsetMin * 60_000;

/** UTC instant of local midnight for the calendar day containing `utcMs`. */
export function localDayStartMs(utcMs: number, tzOffsetMin: number): number {
  const shifted = toLocalMs(utcMs, tzOffsetMin);
  return Math.floor(shifted / DAY_MS) * DAY_MS - tzOffsetMin * 60_000;
}

/** Local `YYYY-MM-DD` date key for an instant. */
export function localDateKey(utcMs: number, tzOffsetMin: number): string {
  return new Date(toLocalMs(utcMs, tzOffsetMin)).toISOString().slice(0, 10);
}

/** Local hour 0–23 for an instant. */
export function localHour(utcMs: number, tzOffsetMin: number): number {
  const shifted = ((toLocalMs(utcMs, tzOffsetMin) % DAY_MS) + DAY_MS) % DAY_MS;
  return Math.floor(shifted / HOUR_MS);
}

/** Local weekday abbreviation ("Mon") for an instant. */
export function localWeekday(utcMs: number, tzOffsetMin: number): string {
  return WEEKDAYS[new Date(toLocalMs(utcMs, tzOffsetMin)).getUTCDay()] ?? "";
}

/** Local short date label ("Feb 14") for an instant. */
export function localDayLabel(utcMs: number, tzOffsetMin: number): string {
  const d = new Date(toLocalMs(utcMs, tzOffsetMin));
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** Local `HH:MM` label for an instant. */
export function localHourLabel(utcMs: number, tzOffsetMin: number): string {
  const d = new Date(toLocalMs(utcMs, tzOffsetMin));
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/**
 * Window semantics (blueprint §1):
 * - `24h`: rolling `[now-24h, now]`, hourly buckets.
 * - `1d`: today — local calendar day `[localMidnight, now]`, hourly buckets.
 * - `3d`/`7d`/`30d`: last 3/7/30 local calendar days incl. today, daily buckets.
 */
export function computeUsageWindow(range: UsageRange, nowMs: number, tzOffsetMin: number): UsageWindow {
  switch (range) {
    case "24h":
      return { sinceMs: nowMs - DAY_MS, untilMs: nowMs, granularity: "hour" };
    case "1d":
      return { sinceMs: localDayStartMs(nowMs, tzOffsetMin), untilMs: nowMs, granularity: "hour" };
    case "3d":
      return { sinceMs: localDayStartMs(nowMs, tzOffsetMin) - 2 * DAY_MS, untilMs: nowMs, granularity: "day" };
    case "7d":
      return { sinceMs: localDayStartMs(nowMs, tzOffsetMin) - 6 * DAY_MS, untilMs: nowMs, granularity: "day" };
    case "30d":
      return { sinceMs: localDayStartMs(nowMs, tzOffsetMin) - 29 * DAY_MS, untilMs: nowMs, granularity: "day" };
  }
}

/**
 * Empty bucket templates covering `[sinceMs, untilMs]`: hourly for `24h`/`1d`
 * (UTC-hour-aligned, labelled with local time), daily for `3d`/`7d`/`30d`
 * (local-midnight-aligned). Every instant in the window maps into exactly one
 * template bucket, so aggregated bucket sums always equal overall sums.
 */
export function buildBucketTemplates(
  range: UsageRange,
  sinceMs: number,
  untilMs: number,
  tzOffsetMin: number,
): UsageBucketTemplate[] {
  const templates: UsageBucketTemplate[] = [];
  if (range === "24h" || range === "1d") {
    const start = Math.floor(sinceMs / HOUR_MS) * HOUR_MS;
    const end = Math.max(start + HOUR_MS, Math.ceil(untilMs / HOUR_MS) * HOUR_MS);
    for (let s = start; s < end; s += HOUR_MS) {
      templates.push({ key: new Date(s).toISOString(), label: localHourLabel(s, tzOffsetMin), startMs: s, endMs: s + HOUR_MS });
    }
    return templates;
  }
  const start = localDayStartMs(sinceMs, tzOffsetMin);
  // Calendar-day windows always span their full day count (today included),
  // even when `untilMs` lands exactly on a midnight boundary.
  const days = range === "3d" ? 3 : range === "7d" ? 7 : range === "30d" ? 30 : Math.max(1, Math.ceil((untilMs - start) / DAY_MS));
  for (let i = 0; i < days; i += 1) {
    const s = start + i * DAY_MS;
    templates.push({ key: localDateKey(s, tzOffsetMin), label: localDayLabel(s, tzOffsetMin), startMs: s, endMs: s + DAY_MS });
  }
  return templates;
}