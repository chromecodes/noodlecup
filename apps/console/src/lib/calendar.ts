/**
 * Pure, React-free calendar/timezone helpers for the Calendar module &
 * Time & Date settings (docs/time-date-calendar-blueprint.md §6).
 *
 * Zero hardcoded timezones/locales: everything resolves through `Intl` with
 * the user's persisted IANA zone and the runtime's default locale. Zero
 * colors: tokens stay semantic keys mapped to `--chart-*` CSS token classes.
 */

import type {
  CalendarColorToken,
  CalendarFeedItem,
  DateFormat,
  TimeFormat,
  TimeSettings,
} from "@noodlecup/domain";

export const DAY_MS = 86_400_000;

/** JS Date min/max in ms — used as open range bounds for feed merging. */
export const DATE_MIN_MS = -8_640_000_000_000_000;
export const DATE_MAX_MS = 8_640_000_000_000_000;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** Named Intl parts (year/month/day/…) for `atMs` rendered in `timezone`. */
function partsInZone(timezone: string, atMs: number, opts: Intl.DateTimeFormatOptions): Map<string, string> {
  const fmt = new Intl.DateTimeFormat(undefined, { timeZone: timezone, ...opts });
  const map = new Map<string, string>();
  for (const part of fmt.formatToParts(new Date(atMs))) {
    if (part.type !== "literal") map.set(part.type, part.value);
  }
  return map;
}

/**
 * Minutes east of UTC for `timezone` at `atMs`, computed purely from Intl
 * parts (target-zone wall clock vs UTC wall clock) — no locale hardcoding.
 */
export function tzOffsetMinutes(timezone: string, atMs: number): number {
  if (timezone === "UTC") return 0;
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
  return read(timezone) - read("UTC");
}

/** Real IANA zone list via `Intl.supportedValuesOf` with an honest fallback. */
export function listSupportedTimeZones(): string[] {
  try {
    const supported = Intl.supportedValuesOf("timeZone");
    if (Array.isArray(supported) && supported.length > 0) return [...supported];
  } catch {
    /* older runtime: fall through to detected + UTC */
  }
  const detected = detectTimeZone();
  return detected === "UTC" ? ["UTC"] : [detected, "UTC"];
}

/** Host IANA zone via `resolvedOptions()`; honest `"UTC"` fallback. */
export function detectTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz === "string" && tz) return tz;
  } catch {
    /* fall through */
  }
  return "UTC";
}

export function isValidTimeZone(timezone: unknown): timezone is string {
  if (typeof timezone !== "string" || !timezone.trim()) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone.trim() });
    return true;
  } catch {
    return false;
  }
}

/** Local `YYYY-MM-DD` date key for an instant in `timezone`. */
export function dateKeyInZone(timezone: string, atMs: number): string {
  const p = partsInZone(timezone, atMs, { year: "numeric", month: "numeric", day: "numeric" });
  return `${p.get("year")}-${pad2(Number(p.get("month")))}-${pad2(Number(p.get("day")))}`;
}

/** Today's `YYYY-MM-DD` key in `timezone`. */
export function todayDateKeyInZone(timezone: string): string {
  return dateKeyInZone(timezone, Date.now());
}

/** Local `HH:mm` (24h) wall-clock time in `timezone`. */
export function wallClockTimeInZone(timezone: string, atMs: number): string {
  const p = partsInZone(timezone, atMs, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${pad2(Number(p.get("hour")) % 24)}:${p.get("minute")}`;
}

/** `{ dateKey, hhmm }` wall-clock decomposition in `timezone`. */
export function epochToWallClock(atMs: number, timezone: string): { dateKey: string; hhmm: string } {
  return { dateKey: dateKeyInZone(timezone, atMs), hhmm: wallClockTimeInZone(timezone, atMs) };
}

/** Epoch ms of the local wall clock `hhmm` on `dateKey` in `timezone`. */
export function wallClockToEpochMs(dateKey: string, hhmm: string, timezone: string): number {
  const guess = Date.parse(`${dateKey}T${hhmm}:00Z`);
  if (!Number.isFinite(guess)) return NaN;
  // Two offset iterations converge for normal zones and DST-edge days.
  let ms = guess - tzOffsetMinutes(timezone, guess) * 60_000;
  ms = guess - tzOffsetMinutes(timezone, ms) * 60_000;
  return ms;
}

/** Parse a `YYYY-MM-DD` key into UTC day numbers (no timezone math). */
export function dateKeyToParts(dateKey: string): { year: number; monthIndex: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const monthIndex = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return null;
  return { year, monthIndex, day };
}

/** `YYYY-MM-DD` from UTC day numbers. */
export function dateKeyFromParts(year: number, monthIndex: number, day: number): string {
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

/** Add `n` days (UTC-safe) to a `YYYY-MM-DD` key. */
export function addDays(dateKey: string, n: number): string {
  const parts = dateKeyToParts(dateKey);
  if (!parts) return dateKey;
  const shifted = new Date(Date.UTC(parts.year, parts.monthIndex, parts.day + n));
  return dateKeyFromParts(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
}

/** 0-based UTC weekday (0=Sun..6=Sat) of a `YYYY-MM-DD` key. */
export function weekdayOfDateKey(dateKey: string): number {
  const parts = dateKeyToParts(dateKey);
  if (!parts) return 0;
  return new Date(Date.UTC(parts.year, parts.monthIndex, parts.day)).getUTCDay();
}

/**
 * Inclusive [startMs, endMsExclusive) of local `dateKey` in `timezone`.
 * Two offset iterations per bound handle DST-edge days honestly.
 */
export function dayBoundsInZone(dateKey: string, timezone: string): { startMs: number; endMs: number } {
  const guess = Date.parse(`${dateKey}T00:00:00Z`);
  const startMs = (() => {
    let ms = guess - tzOffsetMinutes(timezone, guess) * 60_000;
    ms = guess - tzOffsetMinutes(timezone, ms) * 60_000;
    return ms;
  })();
  const nextKey = addDays(dateKey, 1);
  const nextGuess = Date.parse(`${nextKey}T00:00:00Z`);
  const endMs = (() => {
    let ms = nextGuess - tzOffsetMinutes(timezone, nextGuess) * 60_000;
    ms = nextGuess - tzOffsetMinutes(timezone, ms) * 60_000;
    return ms;
  })();
  return { startMs, endMs: Math.max(endMs, startMs) };
}

/** Short weekday labels ordered Sun-first (user's locale via Intl). */
export function weekdayLabels(): string[] {
  // 2023-01-01 was a Sunday; stepping from it gives all 7 short names.
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" });
  return Array.from({ length: 7 }, (_, i) =>
    fmt.format(new Date(Date.UTC(2023, 0, 1 + i))),
  );
}

export interface MonthCell {
  dateKey: string;
  year: number;
  monthIndex: number;
  day: number;
  /** 0=Sun..6=Sat absolute weekday of the cell. */
  weekday: number;
  inCurrentMonth: boolean;
  isToday: boolean;
}

/**
 * 42-cell (6×7) month grid starting on the `weekStartsOn`-aligned day on or
 * before the 1st. `todayKey` defaults to today's system-local key; callers
 * rendering in another zone pass `todayDateKeyInZone(tz)`.
 */
export function buildMonthGrid(
  year: number,
  monthIndex: number,
  weekStartsOn: 0 | 1 | 6,
  todayKey: string = todayDateKeyInZone(detectTimeZone()),
): MonthCell[] {
  const firstKey = dateKeyFromParts(year, monthIndex, 1);
  const firstWeekday = weekdayOfDateKey(firstKey);
  const back = (firstWeekday - weekStartsOn + 7) % 7;
  const gridStart = addDays(firstKey, -back);
  const cells: MonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const key = addDays(gridStart, i);
    const parts = dateKeyToParts(key);
    const weekday = weekdayOfDateKey(key);
    cells.push({
      dateKey: key,
      year: parts?.year ?? year,
      monthIndex: parts?.monthIndex ?? monthIndex,
      day: parts?.day ?? 1,
      weekday,
      inCurrentMonth: parts ? parts.year === year && parts.monthIndex === monthIndex : false,
      isToday: key === todayKey,
    });
  }
  return cells;
}

/** The 7 `YYYY-MM-DD` keys of the week (per `weekStartsOn`) containing `anchorDateKey`. */
export function buildWeekDays(anchorDateKey: string, weekStartsOn: 0 | 1 | 6): string[] {
  const anchorWeekday = weekdayOfDateKey(anchorDateKey);
  const back = (anchorWeekday - weekStartsOn + 7) % 7;
  const start = addDays(anchorDateKey, -back);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/**
 * Bucket feed items across every local day they overlap — multi-day events
 * appear on each spanned day (capped at one leap year of buckets for safety).
 */
export function groupItemsByDateKey(
  items: CalendarFeedItem[],
  timezone: string,
): Map<string, CalendarFeedItem[]> {
  const buckets = new Map<string, CalendarFeedItem[]>();
  for (const item of items) {
    const endBound = item.endAt ?? item.startAt;
    let cursorKey = dateKeyInZone(timezone, Math.max(item.startAt, DATE_MIN_MS));
    let guard = 0;
    while (guard < 366) {
      guard += 1;
      const { startMs, endMs } = dayBoundsInZone(cursorKey, timezone);
      const overlaps = item.startAt < endMs && endBound >= startMs;
      if (!overlaps && startMs > endBound) break;
      if (overlaps) {
        const bucket = buckets.get(cursorKey);
        if (bucket) bucket.push(item);
        else buckets.set(cursorKey, [item]);
      }
      if (startMs > endBound) break;
      cursorKey = addDays(cursorKey, 1);
    }
  }
  for (const bucket of buckets.values()) {
    bucket.sort((a, b) => a.startAt - b.startAt || a.id.localeCompare(b.id));
  }
  return buckets;
}

/**
 * Semantic token classes for event chips — strictly `--chart-*` OKLCH tokens,
 * zero hex/rgb/hsl anywhere.
 */
export function eventColorClass(token: CalendarColorToken): string {
  switch (token) {
    case "success":
      return "border-[var(--chart-success)] bg-[color-mix(in_oklch,var(--chart-success)_16%,transparent)] text-[var(--chart-success)]";
    case "warning":
      return "border-[var(--chart-warning)] bg-[color-mix(in_oklch,var(--chart-warning)_16%,transparent)] text-[var(--chart-warning)]";
    case "destructive":
      return "border-[var(--chart-destructive)] bg-[color-mix(in_oklch,var(--chart-destructive)_16%,transparent)] text-[var(--chart-destructive)]";
    case "neutral":
      return "border-[var(--chart-muted)] bg-[color-mix(in_oklch,var(--chart-muted)_20%,transparent)] text-[var(--muted-foreground)]";
    case "primary":
    default:
      return "border-[var(--chart-primary)] bg-[color-mix(in_oklch,var(--chart-primary)_16%,transparent)] text-[var(--chart-primary)]";
  }
}

/** Left border accent only (used inside dense time-grid rows). */
export function eventAccentClass(token: CalendarColorToken): string {
  switch (token) {
    case "success":
      return "border-l-[var(--chart-success)]";
    case "warning":
      return "border-l-[var(--chart-warning)]";
    case "destructive":
      return "border-l-[var(--chart-destructive)]";
    case "neutral":
      return "border-l-[var(--chart-muted)]";
    case "primary":
    default:
      return "border-l-[var(--chart-primary)]";
  }
}

/** Items still ongoing or starting after `nowMs`, soonest first, capped. */
export function upcomingItems(items: CalendarFeedItem[], nowMs: number, limit: number): CalendarFeedItem[] {
  const endBound = (item: CalendarFeedItem): number => item.endAt ?? item.startAt;
  return items
    .filter((item) => endBound(item) >= nowMs)
    .sort((a, b) => a.startAt - b.startAt || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, limit));
}

/** `HH:mm` (24h) or `h:mm AM/PM` label for a grid hour row. */
export function formatHourLabel(hour: number, timeFormat: TimeFormat): string {
  const h = ((hour % 24) + 24) % 24;
  if (timeFormat === "12h") {
    const period = h < 12 ? "AM" : "PM";
    const twelve = h % 12 === 0 ? 12 : h % 12;
    return `${twelve}:00 ${period}`;
  }
  return `${pad2(h)}:00`;
}

/** Honest date formatting honoring the persisted `dateFormat` setting. */
export function formatDateInZone(epochMs: number, settings: Pick<TimeSettings, "timezone" | "dateFormat">): string {
  const tz = isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
  if (settings.dateFormat === "medium") {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: tz,
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(new Date(epochMs));
  }
  const p = partsInZone(tz, epochMs, { year: "numeric", month: "2-digit", day: "2-digit" });
  const y = p.get("year") ?? "";
  const m = p.get("month") ?? "";
  const d = p.get("day") ?? "";
  switch (settings.dateFormat) {
    case "MM/DD/YYYY":
      return `${m}/${d}/${y}`;
    case "DD/MM/YYYY":
      return `${d}/${m}/${y}`;
    case "YYYY-MM-DD":
    default:
      return `${y}-${m}-${d}`;
  }
}

/** Honest time formatting honoring the persisted `timeFormat` setting. */
export function formatTimeInZone(epochMs: number, settings: Pick<TimeSettings, "timezone" | "timeFormat">): string {
  const tz = isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
  if (settings.timeFormat === "12h") {
    const p = partsInZone(tz, epochMs, { hour: "numeric", minute: "2-digit", hour12: true });
    const period = p.get("dayPeriod") ?? "";
    return `${p.get("hour")}:${p.get("minute")} ${period.toUpperCase()}`;
  }
  return wallClockTimeInZone(tz, epochMs);
}

/** `date time` convenience composite. */
export function formatDateTimeInZone(
  epochMs: number,
  settings: Pick<TimeSettings, "timezone" | "timeFormat" | "dateFormat">,
): string {
  return `${formatDateInZone(epochMs, settings)} ${formatTimeInZone(epochMs, settings)}`;
}

/** Short label for a feed item's time (all-day events say "All-day"). */
export function feedItemTimeLabel(item: CalendarFeedItem, settings: TimeSettings): string {
  if (item.allDay) return "All-day";
  return formatTimeInZone(item.startAt, settings);
}
