import { useMemo, useState, type ReactNode } from "react";
import {
  buildMonthGrid,
  eventColorClass,
  groupItemsByDateKey,
  todayDateKeyInZone,
} from "../../../lib/calendar.js";
import {
  calendarQuotaItemTitle,
  quotaItemsForDateKey,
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
import { useCalendar } from "../CalendarModule.js";

const MAX_CHIPS = 3;
const MAX_RESET_CHIPS = 2;

/** Jump target used by "+N more" — switches to the day view for that date. */
export interface CalendarChipTarget {
  kind: string;
  id: string;
  threadId: string | null;
}

/**
 * Month view (docs/time-date-calendar-blueprint.md §6): clean 7-column grid
 * respecting `weekStartsOn`, today ring, subtle shading for non-working days,
 * clickable event/schedule chips (max 3 + "+N more"), and quick creation on
 * day-number click. All grouping/formatting reuses the pure lib helpers.
 */
export function CalendarMonthView(): ReactNode {
  const {
    anchorKey,
    settings,
    items,
    visibleQuotaItems,
    openCreate,
    openEdit,
    events,
    moduleCtx,
    setAnchorKey,
    setView,
  } = useCalendar();
  const [hideSensitive] = useState(() => readLimitsPrivacyPref());
  const timezone = settings?.timezone ?? "UTC";
  const parts = anchorKey.split("-").map(Number);
  const todayKey = todayDateKeyInZone(timezone);
  const grid = useMemo(
    () =>
      buildMonthGrid(
        parts[0]!,
        parts[1]! - 1,
        (settings?.weekStartsOn ?? 1) as 0 | 1 | 6,
        todayKey,
      ),
    [parts[0], parts[1], settings?.weekStartsOn, todayKey],
  );
  const workingDays = settings?.workingDays ?? [1, 2, 3, 4, 5];

  const byDay = useMemo(() => groupItemsByDateKey(items, timezone), [items, timezone]);

  // Read-only quota reset markers per day (blueprint §4.4): reused helper
  // keeps the resetMs → leftPct sort order consistent everywhere.
  const resetsByDay = useMemo(() => {
    const map = new Map<string, CalendarQuotaItem[]>();
    for (const qi of visibleQuotaItems) {
      if (!qi.resetDateKey || map.has(qi.resetDateKey)) continue;
      map.set(qi.resetDateKey, quotaItemsForDateKey(visibleQuotaItems, qi.resetDateKey));
    }
    return map;
  }, [visibleQuotaItems]);

  const headLabels = useMemo(() => {
    const names = Array.from({ length: 7 }, (_, i) =>
      new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" }).format(
        new Date(Date.UTC(2023, 0, 1 + i)),
      ),
    );
    const start = settings?.weekStartsOn ?? 1;
    return [...names.slice(start), ...names.slice(0, start)];
  }, [settings?.weekStartsOn]);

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
      <div className="grid grid-cols-7 border-b border-[var(--border-hairline)]">
        {headLabels.map((name, i) => (
          <div
            key={`${name}-${i}`}
            // Tighter mobile labels so all 7 day columns fit 360px cleanly;
            // desktop keeps the roomier tracking/size.
            className="px-1 py-1 text-[9px] font-semibold tracking-wide text-[var(--subtle-foreground)] uppercase sm:px-2 sm:py-1.5 sm:text-[10px] sm:tracking-wider"
          >
            {name}
          </div>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6">
        {grid.map((cell) => {
          const dayItems = byDay.get(cell.dateKey) ?? [];
          const visible = dayItems.slice(0, MAX_CHIPS);
          const overflow = dayItems.length - visible.length;
          const resetChips = (resetsByDay.get(cell.dateKey) ?? []).slice(0, MAX_RESET_CHIPS);
          const resetOverflow = (resetsByDay.get(cell.dateKey) ?? []).length - resetChips.length;
          const isWorkingDay = workingDays.includes(cell.weekday);
          return (
            <div
              key={cell.dateKey}
              className={cn(
                "flex min-h-0 flex-col gap-0.5 border-b border-r border-[var(--border-hairline)] px-1 pt-0.5",
                cell.dateKey === grid[0]!.dateKey && "border-l",
                !cell.inCurrentMonth && "bg-[var(--surface-recessed)]/50",
                cell.inCurrentMonth && !isWorkingDay && "bg-[var(--surface-recessed)]/30",
              )}
            >
              <div className="flex items-center justify-end px-0.5">
                <button
                  type="button"
                  onClick={() => openCreate(cell.dateKey)}
                  aria-label={`Add event on ${cell.dateKey}`}
                  className={cn(
                    "cursor-pointer rounded-full px-1.5 text-[10px] leading-4 transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    cell.isToday
                      ? "bg-[var(--primary)] font-semibold text-[var(--primary-foreground)]"
                      : cell.inCurrentMonth
                        ? "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                        : "text-[var(--subtle-foreground)]/70 hover:bg-[var(--state-hover)]",
                  )}
                >
                  {cell.day}
                </button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col gap-px overflow-hidden">
                {visible.map((item) => (
                  <button
                    key={`${item.kind}:${item.id}`}
                    type="button"
                    onClick={() => openItem(item.kind, item.id, item.threadId)}
                    className={cn(
                      "cursor-pointer truncate rounded border-l-2 px-1 py-0.5 text-left text-[10px] leading-tight outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                      eventColorClass(item.colorToken),
                    )}
                    title={item.title}
                  >
                    {item.allDay ? null : (
                      <span className="font-mono opacity-80">
                        {new Intl.DateTimeFormat(undefined, {
                          timeZone: timezone,
                          hour: "2-digit",
                          minute: "2-digit",
                          hourCycle: settings?.timeFormat === "12h" ? "h12" : "h23",
                        }).format(new Date(item.startAt))}
                      </span>
                    )}{" "}
                    {item.title}
                  </button>
                ))}
                {overflow > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAnchorKey(cell.dateKey);
                      setView("day");
                    }}
                    className="cursor-pointer px-1 text-left text-[10px] text-[var(--muted-foreground)] outline-none hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                    aria-label={`${overflow} more on ${cell.dateKey}`}
                  >
                    +{overflow} more
                  </button>
                ) : null}
                {resetChips.map((qi) => (
                  <button
                    key={`rq-${qi.id}`}
                    type="button"
                    onClick={() => {
                      setAnchorKey(cell.dateKey);
                      setView("day");
                    }}
                    title={calendarQuotaItemTitle(qi, hideSensitive)}
                    aria-label={`Limit reset for ${qi.entry.profileName} on ${cell.dateKey}`}
                    className="flex cursor-pointer items-center gap-1 truncate rounded border-l-2 border-[var(--chart-muted)] bg-[var(--surface-recessed)] px-1 py-0.5 text-left text-[10px] leading-tight outline-none transition hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                  >
                    <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", quotaToneBarClass(qi.tone))} aria-hidden />
                    <span className="truncate text-[var(--muted-foreground)]">
                      {maskSensitiveText(qi.entry.profileName, hideSensitive)}
                    </span>
                    <span className={cn("ml-auto shrink-0 font-mono tabular-nums", quotaToneTextClass(qi.tone))}>
                      {formatRemainingPct(qi.entry.leftPct)}
                    </span>
                  </button>
                ))}
                {resetOverflow > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAnchorKey(cell.dateKey);
                      setView("day");
                    }}
                    className="cursor-pointer px-1 text-left text-[10px] text-[var(--muted-foreground)] outline-none hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                    aria-label={`${resetOverflow} limit resets on ${cell.dateKey}`}
                  >
                    +{resetOverflow} limit resets
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
