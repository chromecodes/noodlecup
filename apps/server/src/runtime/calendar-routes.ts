import type { FastifyInstance } from "fastify";
import type { Repositories } from "@noodlecup/db";
import {
  CreateCalendarEventSchema,
  PatchCalendarEventSchema,
  TimeSettingsSchema,
  type CalendarFeedItem,
  type ScheduledTaskRecord,
  type TimeSettings,
} from "@noodlecup/domain";
import { auditLog } from "../security/audit.js";
import type { Scheduler } from "./scheduler.js";
import {
  buildCalendarFeed,
  buildTimeNowSnapshot,
  detectTimeZone,
  getEffectiveTimeSettings,
  isValidTimeZone,
} from "./time-service.js";

const DATE_MIN_MS = -8_640_000_000_000_000;
const DATE_MAX_MS = 8_640_000_000_000_000;

export interface CalendarRoutesContext {
  repos: Repositories;
  /** Used for optional `schedulePrompt` one-shot rows + `?cancelSchedule=1`. */
  scheduler: Scheduler | null;
  /** WS broadcast hook (`calendar_updated`). */
  broadcast?: (payload: unknown) => void;
}

const bad = (code: number, message: string) => ({ statusCode: code, error: message });

function parseEpochMs(raw: string | undefined): number | null | "invalid" {
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return "invalid";
  return Math.floor(n);
}

/** Merge patch bounds over the stored event and reject inverted ranges. */
function mergedRangeInvalid(
  existing: { startAt: number; endAt: number },
  patch: { startAt?: number; endAt?: number },
): boolean {
  const startAt = patch.startAt ?? existing.startAt;
  const endAt = patch.endAt ?? existing.endAt;
  return endAt < startAt;
}

/**
 * Time & Date settings + calendar events routes (time-date-calendar
 * blueprint §5). Registered once from `app.ts`; zero SQL — everything goes
 * through `repositories.timeSettings` / `repositories.calendarEvents` and the
 * shared `Scheduler`.
 */
export function registerCalendarRoutes(app: FastifyInstance, ctx: CalendarRoutesContext): void {
  const { repos, scheduler } = ctx;
  const broadcast = ctx.broadcast ?? (() => {});

  // ---- Current time snapshot ----
  app.get("/api/time/now", async () => {
    const settings = getEffectiveTimeSettings(repos.timeSettings);
    const snapshot = buildTimeNowSnapshot(settings);
    return { snapshot, settings };
  });

  // ---- Time & Date settings (singleton) ----
  app.get("/api/settings/time", async () => {
    const settings = repos.timeSettings.get();
    const detectedTimezone = detectTimeZone();
    return {
      settings,
      detectedTimezone,
      effective: getEffectiveTimeSettings(repos.timeSettings),
    };
  });

  app.put("/api/settings/time", async (req, reply) => {
    const parsed = TimeSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(bad(400, "invalid time settings payload"));
    }
    const next: TimeSettings = parsed.data;
    if (!isValidTimeZone(next.timezone)) {
      return reply.code(400).send(bad(400, `invalid IANA timezone: ${next.timezone}`));
    }
    if (next.workingHoursEnd <= next.workingHoursStart) {
      return reply.code(400).send(bad(400, "workingHoursEnd must be after workingHoursStart"));
    }
    const saved = repos.timeSettings.put(next);
    auditLog(repos, "calendar-routes", "settings.time.update", { type: "time_settings", id: "default" }, "ok", {
      timezone: saved.timezone,
      autoDetectTimezone: saved.autoDetectTimezone,
      injectTimeContext: saved.injectTimeContext,
      agentCanModifyCalendar: saved.agentCanModifyCalendar,
    });
    broadcast({ type: "settings_time", settings: saved });
    return { settings: saved, detectedTimezone: detectTimeZone() };
  });

  // ---- Calendar events ----
  app.get("/api/calendar/events", async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const fromMs = parseEpochMs(q.from);
    if (fromMs === "invalid") return reply.code(400).send(bad(400, "invalid from filter"));
    const toMs = parseEpochMs(q.to);
    if (toMs === "invalid") return reply.code(400).send(bad(400, "invalid to filter"));
    if (fromMs !== null && toMs !== null && toMs < fromMs) {
      return reply.code(400).send(bad(400, "to must be greater than or equal to from"));
    }
    const projectId = q.projectId !== undefined && q.projectId !== "" ? q.projectId : undefined;
    const threadId = q.threadId !== undefined && q.threadId !== "" ? q.threadId : undefined;
    const includeSchedules = q.includeSchedules !== "0";

    const events = repos.calendarEvents.list({
      ...(fromMs !== null ? { from: fromMs } : {}),
      ...(toMs !== null ? { to: toMs } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
    });
    const enabledSchedules: ScheduledTaskRecord[] = scheduler
      ? scheduler.list().filter((t) => t.enabled)
      : [];
    const anchored = enabledSchedules.filter((task) => {
      const at = task.nextRunAt ?? task.runAt ?? null;
      if (at === null) return false;
      if (fromMs !== null && at < fromMs) return false;
      if (toMs !== null && at > toMs) return false;
      return true;
    });
    const items: CalendarFeedItem[] = buildCalendarFeed({
      events,
      schedules: includeSchedules ? anchored : [],
      fromMs: fromMs ?? DATE_MIN_MS,
      toMs: toMs ?? DATE_MAX_MS,
    });
    const settings = getEffectiveTimeSettings(repos.timeSettings);
    return {
      events,
      items,
      schedules: includeSchedules ? anchored : [],
      time: buildTimeNowSnapshot(settings),
      window: { fromMs, toMs },
    };
  });

  app.post("/api/calendar/events", async (req, reply) => {
    const parsed = CreateCalendarEventSchema.safeParse(req.body);
    if (!parsed.success) {
      const first = parsed.error.issues[0]?.message ?? "invalid calendar event payload";
      return reply.code(400).send(bad(400, first));
    }
    const input = parsed.data;
    if (input.timezone !== undefined && !isValidTimeZone(input.timezone)) {
      return reply.code(400).send(bad(400, `invalid IANA timezone: ${input.timezone}`));
    }
    // Optional linked agent prompt: a real one-shot `scheduled_tasks` row via
    // the shared Scheduler (never a stub).
    let scheduledTaskId: string | null = null;
    if (input.schedulePrompt !== undefined) {
      if (!scheduler) return reply.code(503).send(bad(503, "scheduler is not available"));
      const name = `Calendar: ${input.title}`.slice(0, 200);
      const task = scheduler.create({
        name,
        prompt: input.schedulePrompt,
        runAt: input.startAt,
        ...(input.projectId !== undefined && input.projectId !== null ? { projectId: input.projectId } : {}),
        ...(input.threadId !== undefined && input.threadId !== null ? { threadId: input.threadId } : {}),
        enabled: true,
      });
      scheduledTaskId = task.id;
    }
    const created = repos.calendarEvents.create({
      actorId: input.actorId ?? "calendar-routes",
      projectId: input.projectId ?? null,
      threadId: input.threadId ?? null,
      title: input.title,
      description: input.description ?? "",
      startAt: input.startAt,
      endAt: input.endAt,
      allDay: input.allDay === true,
      timezone: input.timezone ?? detectTimeZone(),
      colorToken: input.colorToken ?? "primary",
      reminderMinutes: input.reminderMinutes ?? null,
      scheduledTaskId,
    });
    auditLog(repos, input.actorId ?? "calendar-routes", "calendar.event.create", { type: "calendar_event", id: created.id }, "ok", {
      title: created.title,
      startAt: created.startAt,
      scheduledTaskId,
      scheduled: input.schedulePrompt !== undefined,
    });
    broadcast({ type: "calendar_updated", action: "create", event: created });
    return reply.code(201).send(created);
  });

  app.patch("/api/calendar/events/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = repos.calendarEvents.get(id);
    if (!existing) return reply.code(404).send(bad(404, "calendar event not found"));
    const parsed = PatchCalendarEventSchema.safeParse(req.body);
    if (!parsed.success) {
      const first = parsed.error.issues[0]?.message ?? "invalid calendar event patch";
      return reply.code(400).send(bad(400, first));
    }
    if (mergedRangeInvalid(existing, parsed.data)) {
      return reply.code(400).send(bad(400, "endAt must be greater than or equal to startAt"));
    }
    if (parsed.data.timezone !== undefined && !isValidTimeZone(parsed.data.timezone)) {
      return reply.code(400).send(bad(400, `invalid IANA timezone: ${parsed.data.timezone}`));
    }
    const updated = repos.calendarEvents.patch(id, parsed.data);
    if (!updated) return reply.code(404).send(bad(404, "calendar event not found"));
    auditLog(repos, "calendar-routes", "calendar.event.update", { type: "calendar_event", id }, "ok", {
      fields: Object.keys(parsed.data),
    });
    broadcast({ type: "calendar_updated", action: "update", event: updated });
    return updated;
  });

  app.delete("/api/calendar/events/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as Record<string, string | undefined>;
    const existing = repos.calendarEvents.get(id);
    if (!existing) return reply.code(404).send(bad(404, "calendar event not found"));
    let scheduleCancelled = false;
    if (q.cancelSchedule === "1" && existing.scheduledTaskId && scheduler) {
      scheduleCancelled = scheduler.remove(existing.scheduledTaskId);
    }
    const deleted = repos.calendarEvents.delete(id);
    if (!deleted) return reply.code(404).send(bad(404, "calendar event not found"));
    auditLog(repos, "calendar-routes", "calendar.event.delete", { type: "calendar_event", id }, "ok", {
      scheduledTaskId: existing.scheduledTaskId,
      scheduleCancelled,
    });
    broadcast({ type: "calendar_updated", action: "delete", eventId: id });
    return { ok: true, scheduleCancelled };
  });
}
