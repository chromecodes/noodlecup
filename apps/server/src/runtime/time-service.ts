import type {
  CalendarEventRecord,
  CalendarFeedItem,
  ScheduledTaskRecord,
  TimeNowSnapshot,
  TimeSettings,
} from "@noodlecup/domain";
import { defaultTimeSettings } from "@noodlecup/domain";
import type { TimeSettingsRepository } from "@noodlecup/db";

const DAY_MS = 86_400_000;

/** Fallback when `Intl` cannot resolve a host zone (never fabricate one). */
export const FALLBACK_TIME_ZONE = "UTC";

/**
 * Validates an IANA timezone via `Intl.DateTimeFormat` — the same mechanism
 * every formatter uses, so anything accepted here formats downstream.
 */
export function isValidTimeZone(timezone: unknown): timezone is string {
  if (typeof timezone !== "string") return false;
  const tz = timezone.trim();
  if (!tz || tz.length > 120) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Host IANA zone via `resolvedOptions()`; honest `"UTC"` fallback. */
export function detectTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(tz) ? tz : FALLBACK_TIME_ZONE;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

/**
 * Resolve persisted settings to the effective config: when
 * `autoDetectTimezone` is enabled and the host reports a valid IANA zone, the
 * stored `timezone` field is overridden (it stays persisted for when
 * auto-detect is switched off).
 */
export function getEffectiveTimeSettings(repo: TimeSettingsRepository): TimeSettings {
  const settings = repo.get();
  if (!settings.autoDetectTimezone) return settings;
  const host = detectTimeZone();
  if (host === settings.timezone) return settings;
  return { ...settings, timezone: host };
}

/** Named calendar parts (year/month/day/…) for `atMs` in `timezone`. */
function partsInZone(timezone: string, atMs: number, opts: Intl.DateTimeFormatOptions): Map<string, string> {
  const fmt = new Intl.DateTimeFormat(undefined, { timeZone: timezone, ...opts });
  const parts = fmt.formatToParts(new Date(atMs));
  const map = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== "literal") map.set(part.type, part.value);
  }
  return map;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * Minutes east of UTC for `timezone` at `atMs`, computed purely from Intl
 * parts (target-zone wall clock vs UTC wall clock) — no locale hardcoding.
 */
export function timeZoneOffsetMinutes(timezone: string, atMs: number): number {
  const read = (tz: string): number => {
    const p = partsInZone(tz, atMs, {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
    return (
      Date.UTC(
        Number(p.get("year")),
        Number(p.get("month")) - 1,
        Number(p.get("day")),
        Number(p.get("hour")) % 24,
        Number(p.get("minute")),
      ) / 60_000
    );
  };
  if (timezone === FALLBACK_TIME_ZONE) return 0;
  return read(timezone) - read(FALLBACK_TIME_ZONE);
}

function formatOffset(offsetMin: number): string {
  const sign = offsetMin < 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  return `UTC${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

/** Local 0-based weekday (0=Sun..6=Sat) for the local calendar date of `atMs`. */
export function weekdayInZone(timezone: string, atMs: number): number {
  const p = partsInZone(timezone, atMs, { year: "numeric", month: "numeric", day: "numeric" });
  return new Date(Date.UTC(Number(p.get("year")), Number(p.get("month")) - 1, Number(p.get("day")))).getUTCDay();
}

/** ISO-8601 week number (1–53) for the local calendar date of `atMs`. */
export function isoWeekInZone(timezone: string, atMs: number): number {
  const p = partsInZone(timezone, atMs, { year: "numeric", month: "numeric", day: "numeric" });
  const y = Number(p.get("year"));
  const m = Number(p.get("month"));
  const d = Number(p.get("day"));
  const date = new Date(Date.UTC(y, m - 1, d));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
}

/** Local `HH:mm` (24h) wall-clock time in `timezone`. */
export function localTimeInZone(timezone: string, atMs: number): string {
  const p = partsInZone(timezone, atMs, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${pad2(Number(p.get("hour")) % 24)}:${p.get("minute")}`;
}

/** Local `YYYY-MM-DD` calendar date key in `timezone`. */
export function localDateInZone(timezone: string, atMs: number): string {
  const p = partsInZone(timezone, atMs, { year: "numeric", month: "numeric", day: "numeric" });
  return `${p.get("year")}-${pad2(Number(p.get("month")))}-${pad2(Number(p.get("day")))}`;
}

/** True when `localTime` (HH:mm) sits inside [start, end). */
function withinHours(localTime: string, start: string, end: string): boolean {
  return localTime >= start && localTime < end;
}

/** Honest current-time snapshot (blueprint §5 `buildTimeNowSnapshot`). */
export function buildTimeNowSnapshot(settings: TimeSettings, nowMs: number = Date.now()): TimeNowSnapshot {
  const tz = isValidTimeZone(settings.timezone) ? settings.timezone : FALLBACK_TIME_ZONE;
  const localTime = localTimeInZone(tz, nowMs);
  const weekdayNum = weekdayInZone(tz, nowMs);
  const weekday = partsInZone(tz, nowMs, { weekday: "short" }).get("weekday") ?? "";
  const withinDay = settings.workingDays.includes(weekdayNum);
  const withinWorkingHours = withinDay && withinHours(localTime, settings.workingHoursStart, settings.workingHoursEnd);
  return {
    epochMs: nowMs,
    utcIso: new Date(nowMs).toISOString(),
    timezone: tz,
    localDate: localDateInZone(tz, nowMs),
    localTime,
    localDateTime: `${localDateInZone(tz, nowMs)} ${localTime}`,
    weekday,
    isoWeek: isoWeekInZone(tz, nowMs),
    utcOffset: formatOffset(timeZoneOffsetMinutes(tz, nowMs)),
    withinWorkingHours,
    timeFormat: settings.timeFormat,
    dateFormat: settings.dateFormat,
  };
}

/**
 * One concise, honest local-time line prepended to outgoing harness turns
 * (blueprint §5 `formatAgentTimeContext`) — `[Current local time: Mon, Dec 28,
 * 2026, 07:12 UTC+04:00 (Asia/Dubai) · Working hours: 09:00–18:00 (outside)]`.
 */
export function formatAgentTimeContext(settings: TimeSettings, nowMs: number = Date.now()): string {
  const snapshot = buildTimeNowSnapshot(settings, nowMs);
  const p = partsInZone(snapshot.timezone, nowMs, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const dateLabel = `${p.get("weekday")}, ${p.get("month")} ${p.get("day")}, ${p.get("year")}`;
  return `[Current local time: ${dateLabel}, ${snapshot.localTime} ${snapshot.utcOffset} (${snapshot.timezone}) · Working hours: ${settings.workingHoursStart}–${settings.workingHoursEnd} (${snapshot.withinWorkingHours ? "within" : "outside"})]`;
}

/** Effective schedule instant: next computed run, else the one-shot `runAt`. */
function scheduleInstantMs(task: ScheduledTaskRecord): number | null {
  return task.nextRunAt ?? task.runAt ?? null;
}

/**
 * Merge calendar events (overlapping `[fromMs, toMs]`) with enabled scheduled
 * tasks anchored in the same window (blueprint §5 `buildCalendarFeed`).
 * Output is chronological; schedules never carry an end bound.
 */
export function buildCalendarFeed(input: {
  events: CalendarEventRecord[];
  schedules: ScheduledTaskRecord[];
  fromMs: number;
  toMs: number;
}): CalendarFeedItem[] {
  const { events, schedules, fromMs, toMs } = input;
  const items: CalendarFeedItem[] = [];
  for (const event of events) {
    if (event.endAt < fromMs || event.startAt > toMs) continue;
    items.push({
      kind: "event",
      id: event.id,
      title: event.title,
      startAt: event.startAt,
      endAt: event.endAt,
      allDay: event.allDay,
      colorToken: event.colorToken,
      status: event.status,
      timezone: event.timezone,
      projectId: event.projectId,
      threadId: event.threadId,
      reminderMinutes: event.reminderMinutes,
      scheduledTaskId: event.scheduledTaskId,
      prompt: null,
      cronExpression: null,
      scheduleLastStatus: null,
    });
  }
  for (const task of schedules) {
    if (!task.enabled) continue;
    const at = scheduleInstantMs(task);
    if (at === null || at < fromMs || at > toMs) continue;
    items.push({
      kind: "schedule",
      id: task.id,
      title: task.name,
      startAt: at,
      endAt: null,
      allDay: false,
      colorToken: "primary",
      status: null,
      timezone: null,
      projectId: task.projectId,
      threadId: task.threadId,
      reminderMinutes: null,
      scheduledTaskId: null,
      prompt: task.prompt,
      cronExpression: task.cronExpression,
      scheduleLastStatus: task.lastStatus,
    });
  }
  return items.sort((a, b) => a.startAt - b.startAt || a.id.localeCompare(b.id));
}

/** Settings resolved for one honest server restart (used by app wiring). */
export function effectiveOrDefault(repo: TimeSettingsRepository): TimeSettings {
  try {
    return getEffectiveTimeSettings(repo);
  } catch {
    return defaultTimeSettings(FALLBACK_TIME_ZONE);
  }
}
