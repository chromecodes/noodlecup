import { useMemo, type ReactNode } from "react";
import {
  buildWeekDays,
  eventAccentClass,
  formatHourLabel,
  groupItemsByDateKey,
  todayDateKeyInZone,
  wallClockTimeInZone,
  weekdayLabels,
} from "../../../lib/calendar.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { useCalendar } from "../CalendarModule.js";

const HOURS = Array.from({ length: 24 }, (_, i) => i);

/** Grid template: fixed time gutter + N equal day columns. */
function gridTemplate(mode: "week" | "day"): string {
  return mode === "week"
    ? "grid-cols-[48px_repeat(7,minmax(0,1fr))]"
    : "grid-cols-[48px_minmax(0,1fr)]";
}

function weekdayIndexOfDateKey(dateKey: string): number {
  const parts = dateKey.split("-").map(Number);
  return new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!)).getUTCDay();
}

/**
 * Shared time grid for Week & Day views (docs/time-date-calendar-blueprint.md
 * §6): hour rows with working-hours shading, an all-day strip, clickable hour
 * slots for quick creation, and accent-colored chips per day column.
 */
export function CalendarTimeGrid({ mode }: { mode: "week" | "day" }): ReactNode {
  const { anchorKey, settings, items, openCreate, openEdit, events, moduleCtx, setAnchorKey, setView } = useCalendar();
  const timezone = settings?.timezone ?? "UTC";
  const weekStartsOn = (settings?.weekStartsOn ?? 1) as 0 | 1 | 6;
  const days = useMemo(
    () => (mode === "day" ? [anchorKey] : buildWeekDays(anchorKey, weekStartsOn)),
    [mode, anchorKey, weekStartsOn],
  );
  const workingDays = settings?.workingDays ?? [1, 2, 3, 4, 5];
  const workStart = settings?.workingHoursStart ?? "09:00";
  const workEnd = settings?.workingHoursEnd ?? "18:00";
  const timeFormat = settings?.timeFormat ?? "24h";
  const todayKey = todayDateKeyInZone(timezone);
  const template = gridTemplate(mode);

  const byDay = useMemo(() => groupItemsByDateKey(items, timezone), [items, timezone]);
  const dayNames = useMemo(() => weekdayLabels(), []);

  const openItem = (kind: string, id: string, threadId: string | null): void => {
    if (kind === "schedule") {
      if (threadId) moduleCtx.openThread(threadId);
      return;
    }
    const record = events.find((e) => e.id === id);
    if (record) openEdit(record);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Day header row (gutter + day columns) */}
      <div className={cn("grid border-b border-[var(--border-hairline)]", template)}>
        <div />
        {days.map((key) => {
          const isToday = key === todayKey;
          const parts = key.split("-").map(Number);
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                if (mode === "week") {
                  setAnchorKey(key);
                  setView("day");
                }
              }}
              className={cn(
                "flex flex-col items-center gap-0.5 px-1 py-1.5 text-center outline-none transition focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]",
                mode === "week" && "cursor-pointer hover:bg-[var(--state-hover)]",
                isToday && "bg-[var(--surface-selected)]",
              )}
            >
              <span className="text-[10px] text-[var(--subtle-foreground)]">{dayNames[weekdayIndexOfDateKey(key)]}</span>
              <span
                className={cn(
                  "flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[12px]",
                  isToday
                    ? "bg-[var(--primary)] font-semibold text-[var(--primary-foreground)]"
                    : "text-[var(--foreground)]",
                )}
              >
                {parts[2]}
              </span>
            </button>
          );
        })}
      </div>

      {/* All-day strip */}
      <div className={cn("grid border-b border-[var(--border-hairline)]", template)}>
        <div className="flex items-start justify-end px-1 pt-1 text-[9px] text-[var(--subtle-foreground)]">All-day</div>
        {days.map((key) => {
          const allDay = (byDay.get(key) ?? []).filter((i) => i.allDay);
          return (
            <div key={`ad-${key}`} className="flex min-h-7 flex-col gap-px px-1 py-0.5">
              {allDay.map((item) => (
                <button
                  key={`ad-${item.kind}:${item.id}`}
                  type="button"
                  onClick={() => openItem(item.kind, item.id, item.threadId)}
                  className={cn(
                    "cursor-pointer truncate rounded border-l-2 bg-[var(--surface-recessed)] px-1 py-0.5 text-left text-[10px] text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    eventAccentClass(item.colorToken),
                  )}
                  title={item.title}
                >
                  {item.title}
                </button>
              ))}
            </div>
          );
        })}
      </div>

      {/* Hour rows */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {HOURS.map((hour) => (
          <div key={hour} className={cn("grid", template)}>
            <div className="min-h-11 border-r border-b border-[var(--border-hairline)] px-1 pt-0.5 text-right text-[9px] text-[var(--subtle-foreground)]">
              {formatHourLabel(hour, timeFormat)}
            </div>
            {days.map((key) => {
              const hourLabel = formatHourLabel(hour, "24h");
              const inWorking =
                hourLabel >= workStart && hourLabel < workEnd && workingDays.includes(weekdayIndexOfDateKey(key));
              const hourItems = (byDay.get(key) ?? []).filter((item) => {
                if (item.allDay) return false;
                return Number(wallClockTimeInZone(timezone, item.startAt).slice(0, 2)) === hour;
              });
              return (
                <button
                  key={`${key}-${hour}`}
                  type="button"
                  onClick={() => openCreate(key, `${String(hour).padStart(2, "0")}:00`)}
                  aria-label={`Add event on ${key} at ${formatHourLabel(hour, timeFormat)}`}
                  className={cn(
                    "flex min-h-11 w-full cursor-pointer flex-col gap-px overflow-hidden border-b border-[var(--border-hairline)] px-1 py-0.5 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] hover:bg-[var(--state-hover)]",
                    inWorking ? "bg-transparent" : "bg-[var(--surface-recessed)]/40",
                  )}
                >
                  {hourItems.map((item) => (
                    <span
                      key={`${item.kind}:${item.id}`}
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        openItem(item.kind, item.id, item.threadId);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.stopPropagation();
                          openItem(item.kind, item.id, item.threadId);
                        }
                      }}
                      className={cn(
                        "w-full cursor-pointer truncate rounded border-l-2 bg-[var(--surface-raised)] px-1 py-0.5 text-left text-[10px] text-[var(--foreground)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                        eventAccentClass(item.colorToken),
                      )}
                      title={item.title}
                    >
                      {item.title}
                      {item.kind === "schedule" ? (
                        <Badge variant="accent" className="ml-1 align-middle">
                          prompt
                        </Badge>
                      ) : null}
                    </span>
                  ))}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
