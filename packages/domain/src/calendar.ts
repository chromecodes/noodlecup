import { z } from "zod";

// ---- Time, Date & Calendar module (docs/time-date-calendar-blueprint.md §3) ----
// Zero hardcoded timezones/locales/colors: all formatting happens at the edges
// via Intl with the user's persisted IANA timezone; colors stay semantic
// token keys mapped to theme-isolated `--chart-*` CSS tokens in the console.

export const TimeFormatSchema = z.enum(["12h", "24h"]);
export type TimeFormat = z.infer<typeof TimeFormatSchema>;

export const DateFormatSchema = z.enum(["YYYY-MM-DD", "MM/DD/YYYY", "DD/MM/YYYY", "medium"]);
export type DateFormat = z.infer<typeof DateFormatSchema>;

/** Semantic color tag keys — the console maps these to `--chart-*` tokens. */
export const CalendarColorTokenSchema = z.enum(["primary", "success", "warning", "destructive", "neutral"]);
export type CalendarColorToken = z.infer<typeof CalendarColorTokenSchema>;

export const CalendarEventStatusSchema = z.enum(["scheduled", "completed", "cancelled"]);
export type CalendarEventStatus = z.infer<typeof CalendarEventStatusSchema>;

/** Week start day: 0 = Sunday, 1 = Monday, 6 = Saturday. */
export const WeekStartsOnSchema = z.union([z.literal(0), z.literal(1), z.literal(6)]);
export type WeekStartsOn = z.infer<typeof WeekStartsOnSchema>;

const HH_MM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** `HH:mm` working-hours boundary string (24h clock). */
export const HoursOfDaySchema = z.string().regex(HH_MM_PATTERN, "expected HH:mm (24h)");
export type HoursOfDay = z.infer<typeof HoursOfDaySchema>;

/**
 * Persisted Time & Date settings (singleton row in `time_settings`).
 * `timezone` is a valid IANA name; when `autoDetectTimezone` is true the
 * server resolves the host zone via `Intl.DateTimeFormat().resolvedOptions()`
 * (see `getEffectiveTimeSettings`) and never stores a guessed value.
 */
export const TimeSettingsSchema = z.object({
  timezone: z.string().trim().min(1).max(120),
  autoDetectTimezone: z.boolean(),
  timeFormat: TimeFormatSchema,
  dateFormat: DateFormatSchema,
  weekStartsOn: WeekStartsOnSchema,
  workingHoursStart: HoursOfDaySchema,
  workingHoursEnd: HoursOfDaySchema,
  workingDays: z.array(z.number().int().min(0).max(6)).max(7),
  /** Prepend one honest `[Current local time: …]` line to outgoing harness turns. */
  injectTimeContext: z.boolean(),
  /** Permission guard for agent-facing calendar mutation tools (`calendar_*`). */
  agentCanModifyCalendar: z.boolean(),
  /** Reminder lead time in minutes; `null` = no reminder. Bounded to one week. */
  defaultReminderMinutes: z.number().int().min(0).max(10_080).nullable(),
});
export type TimeSettings = z.infer<typeof TimeSettingsSchema>;

/** Validated defaults; `fallbackTimezone` defaults to `"UTC"` (never guessed). */
export function defaultTimeSettings(fallbackTimezone?: string): TimeSettings {
  return TimeSettingsSchema.parse({
    timezone: fallbackTimezone && fallbackTimezone.trim() ? fallbackTimezone.trim() : "UTC",
    autoDetectTimezone: true,
    timeFormat: "24h",
    dateFormat: "medium",
    weekStartsOn: 1,
    workingHoursStart: "09:00",
    workingHoursEnd: "18:00",
    workingDays: [1, 2, 3, 4, 5],
    injectTimeContext: true,
    agentCanModifyCalendar: true,
    defaultReminderMinutes: 15,
  });
}

/** Full persisted calendar event (epoch ms UTC everywhere). */
export const CalendarEventRecordSchema = z.object({
  id: z.string(),
  actorId: z.string(),
  projectId: z.string().nullable(),
  threadId: z.string().nullable(),
  /** Linked `scheduled_tasks` row created via `schedulePrompt` (nullable). */
  scheduledTaskId: z.string().nullable(),
  title: z.string(),
  description: z.string(),
  startAt: z.number(),
  endAt: z.number(),
  allDay: z.boolean(),
  timezone: z.string(),
  colorToken: CalendarColorTokenSchema,
  reminderMinutes: z.number().int().nullable(),
  status: CalendarEventStatusSchema,
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type CalendarEventRecord = z.infer<typeof CalendarEventRecordSchema>;

export const CreateCalendarEventSchema = z
  .object({
    actorId: z.string().min(1).optional(),
    projectId: z.string().min(1).nullable().optional(),
    threadId: z.string().min(1).nullable().optional(),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(5_000).optional(),
    startAt: z.number().int(),
    endAt: z.number().int(),
    allDay: z.boolean().optional(),
    timezone: z.string().trim().min(1).max(120).optional(),
    colorToken: CalendarColorTokenSchema.optional(),
    reminderMinutes: z.number().int().min(0).max(10_080).nullable().optional(),
    /**
     * Optional agent prompt; when present the server creates a real
     * `scheduled_tasks` row via `SchedulerService` (one-shot `runAt` at the
     * event start) and links its id on the event.
     */
    schedulePrompt: z.string().trim().min(1).max(100_000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.endAt < value.startAt) {
      ctx.addIssue({ code: "custom", message: "endAt must be greater than or equal to startAt" });
    }
  });
export type CreateCalendarEventInput = z.infer<typeof CreateCalendarEventSchema>;

export const PatchCalendarEventSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(5_000).optional(),
    startAt: z.number().int().optional(),
    endAt: z.number().int().optional(),
    allDay: z.boolean().optional(),
    timezone: z.string().trim().min(1).max(120).optional(),
    colorToken: CalendarColorTokenSchema.optional(),
    reminderMinutes: z.number().int().min(0).max(10_080).nullable().optional(),
    status: CalendarEventStatusSchema.optional(),
    projectId: z.string().min(1).nullable().optional(),
    threadId: z.string().min(1).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    // Only validates the pair when both bounds arrive together; the route
    // re-checks merged bounds against the stored event otherwise.
    if (value.startAt !== undefined && value.endAt !== undefined && value.endAt < value.startAt) {
      ctx.addIssue({ code: "custom", message: "endAt must be greater than or equal to startAt" });
    }
  });
export type PatchCalendarEventInput = z.infer<typeof PatchCalendarEventSchema>;

/** Honest current-time snapshot for the configured timezone (GET /api/time/now). */
export const TimeNowSnapshotSchema = z.object({
  epochMs: z.number(),
  utcIso: z.string(),
  timezone: z.string(),
  /** Local `YYYY-MM-DD` in the configured timezone. */
  localDate: z.string(),
  /** Local `HH:mm` (24h) in the configured timezone. */
  localTime: z.string(),
  localDateTime: z.string(),
  /** Short weekday name (e.g. `Mon`) via Intl for the configured locale. */
  weekday: z.string(),
  /** ISO-8601 week number (1–53). */
  isoWeek: z.number().int().min(1).max(53),
  /** E.g. `UTC+04:00` / `UTC-05:30` / `UTC+00:00`. */
  utcOffset: z.string(),
  withinWorkingHours: z.boolean(),
  timeFormat: TimeFormatSchema,
  dateFormat: DateFormatSchema,
});
export type TimeNowSnapshot = z.infer<typeof TimeNowSnapshotSchema>;

/**
 * Unified read model merging `calendar_events` (`kind: "event"`) with enabled
 * `scheduled_tasks` (`kind: "schedule"`, anchored at `nextRunAt ?? runAt`).
 */
export const CalendarFeedItemSchema = z.object({
  kind: z.enum(["event", "schedule"]),
  id: z.string(),
  title: z.string(),
  startAt: z.number(),
  /** Exclusive end; schedules have none (single instant) → `null`. */
  endAt: z.number().nullable(),
  allDay: z.boolean(),
  colorToken: CalendarColorTokenSchema,
  /** Event status; `null` for schedules. */
  status: CalendarEventStatusSchema.nullable(),
  timezone: z.string().nullable(),
  projectId: z.string().nullable(),
  threadId: z.string().nullable(),
  reminderMinutes: z.number().int().nullable(),
  /** Set on `kind: "event"` when the event links a scheduled task. */
  scheduledTaskId: z.string().nullable(),
  /** Prompt text for `kind: "schedule"` (null for events). */
  prompt: z.string().nullable(),
  cronExpression: z.string().nullable(),
  /** Last run status of the linked schedule (null for events / never-run). */
  scheduleLastStatus: z.string().nullable(),
});
export type CalendarFeedItem = z.infer<typeof CalendarFeedItemSchema>;
