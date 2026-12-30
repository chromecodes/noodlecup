import { useMemo, useState, type ReactNode } from "react";
import {
  buildWeekDays,
  eventAccentClass,
  formatHourLabel,
  groupItemsByDateKey,
  todayDateKeyInZone,
  wallClockTimeInZone,
  weekdayLabels,
} from "../../../lib/calendar.js";
import {
  calendarQuotaItemTitle,
  quotaItemsForDateKey,
  quotaItemsInDateRange,
  type CalendarQuotaItem,
} from "../../../lib/calendarQuota.js";
import { readLimitsPrivacyPref } from "../../../lib/prefs.js";
import {
  formatRemainingPct,
  maskSensitiveText,
  quotaToneBarClass,
  quotaToneTextClass,
} from "../../../lib/quotaSummary.js";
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
  const { anchorKey, settings, items, visibleQuotaItems, openCreate, openEdit, events, moduleCtx, setAnchorKey, setView } =
    useCalendar();
  const [hideSensitive] = useState(() => readLimitsPrivacyPref());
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

  // Read-only quota reset markers per day, sorted by resetMs → leftPct via
  // the shared helper (blueprint §4.4).
  const resetsByDay = useMemo(() => {
    const map = new Map<string, CalendarQuotaItem[]>();
    for (const qi of visibleQuotaItems) {
      if (!qi.resetDateKey || map.has(qi.resetDateKey)) continue;
      map.set(qi.resetDateKey, quotaItemsForDateKey(visibleQuotaItems, qi.resetDateKey));
    }
    return map;
  }, [visibleQuotaItems]);

  // Top indicator bar: derived weekly provider windows spanning each displayed day.
  const spanRowsByDay = useMemo(() => {
    const map = new Map<string, CalendarQuotaItem[]>();
    for (const key of days) {
      const spans = quotaItemsInDateRange(visibleQuotaItems, key, key, timezone).filter(
        (qi) => qi.windowStartMs !== null,
      );
      if (spans.length > 0) map.set(key, spans);
    }
    return map;
  }, [visibleQuotaItems, days, timezone]);
  const hasSpanRow = spanRowsByDay.size > 0;

  const quotaLabelName = (qi: CalendarQuotaItem): string => maskSensitiveText(qi.entry.profileName, hideSensitive);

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

      {/* Provider limit windows spanning displayed days (derived from resetsAt, read-only) */}
      {hasSpanRow ? (
        <div className={cn("grid border-b border-[var(--border-hairline)]", template)}>
          <div className="flex items-start justify-end px-1 pt-1 text-[8px] uppercase tracking-wider text-[var(--subtle-foreground)]">
            Limits
          </div>
          {days.map((key) => {
            const spans = spanRowsByDay.get(key) ?? [];
            return (
              <div key={`sp-${key}`} className="flex min-h-5 flex-col gap-px px-1 py-0.5">
                {spans.map((qi) => (
                  <span
                    key={`sp-${qi.id}`}
                    className="flex items-center gap-1 truncate rounded bg-[var(--surface-recessed)] px-1 py-px text-[9px] leading-tight text-[var(--muted-foreground)]"
                    title={calendarQuotaItemTitle(qi, hideSensitive)}
                  >
                    <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", quotaToneBarClass(qi.tone))} aria-hidden />
                    <span className="truncate">{quotaLabelName(qi)}</span>
                    <span className={cn("ml-auto shrink-0 font-mono tabular-nums", quotaToneTextClass(qi.tone))}>
                      {formatRemainingPct(qi.entry.leftPct)}
                    </span>
                  </span>
                ))}
              </div>
            );
          })}
        </div>
      ) : null}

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
                    "relative flex min-h-11 w-full cursor-pointer flex-col gap-px overflow-hidden border-b border-[var(--border-hairline)] px-1 py-0.5 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] hover:bg-[var(--state-hover)]",
                    inWorking ? "bg-transparent" : "bg-[var(--surface-recessed)]/40",
                  )}
                >
                  {(resetsByDay.get(key) ?? [])
                    .filter(
                      (qi) =>
                        qi.entry.resetMs !== null &&
                        Number(wallClockTimeInZone(timezone, qi.entry.resetMs).slice(0, 2)) === hour,
                    )
                    .map((qi) => {
                      const minutes = Number(wallClockTimeInZone(timezone, qi.entry.resetMs ?? 0).slice(3));
                      const topPct = Math.min(88, (minutes / 60) * 100);
                      return (
                        <span
                          key={`rq-${qi.id}`}
                          className="absolute inset-x-0.5 z-10"
                          style={{ top: `${topPct}%` }}
                        >
                          <span
                            className={cn("block h-0.5 w-full rounded-full", quotaToneBarClass(qi.tone))}
                            aria-hidden
                          />
                          <span
                            className="mt-px flex w-fit max-w-full cursor-default items-center gap-1 truncate rounded border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-1 text-[9px] leading-tight text-[var(--muted-foreground)]"
                            title={calendarQuotaItemTitle(qi, hideSensitive)}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span
                              className={cn("h-1.5 w-1.5 shrink-0 rounded-full", quotaToneBarClass(qi.tone))}
                              aria-hidden
                            />
                            <span className="truncate">↻ {quotaLabelName(qi)}</span>
                            <span
                              className={cn("shrink-0 font-mono tabular-nums", quotaToneTextClass(qi.tone))}
                            >
                              {formatRemainingPct(qi.entry.leftPct)}
                            </span>
                          </span>
                        </span>
                      );
                    })}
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
