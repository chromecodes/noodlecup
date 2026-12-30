import { useMemo, useState, type ReactNode } from "react";
import { Bell } from "lucide-react";
import type { CalendarFeedItem } from "@noodlecup/domain";
import {
  addDays,
  dateKeyInZone,
  eventColorClass,
  formatDateInZone,
  formatTimeInZone,
  todayDateKeyInZone,
} from "../../../lib/calendar.js";
import {
  calendarQuotaItemTitle,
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
import { Button } from "../../ui/button.js";
import { useCalendar } from "../CalendarModule.js";

/** One agenda row: a feed item or a read-only provider limit reset marker. */
interface AgendaRow {
  atMs: number;
  id: string;
  feed?: CalendarFeedItem;
  quota?: CalendarQuotaItem;
}

/**
 * Agenda view (blueprint §6): chronological day-grouped list of both calendar
 * events and scheduled agent prompts for the next 30 days from the anchor.
 */
export function CalendarAgendaView(): ReactNode {
  const { anchorKey, settings, items, visibleQuotaItems, openEdit, events, moduleCtx, goToday } = useCalendar();
  const timezone = settings?.timezone ?? "UTC";
  const todayKey = todayDateKeyInZone(timezone);
  const [hideSensitive] = useState(() => readLimitsPrivacyPref());

  // Reset markers inside the 30-day agenda window (blueprint §4.4).
  const quotaInRange = useMemo(
    () => quotaItemsInDateRange(visibleQuotaItems, anchorKey, addDays(anchorKey, 29), timezone),
    [visibleQuotaItems, anchorKey, timezone],
  );

  const byDay = useMemo(() => {
    const map = new Map<string, AgendaRow[]>();
    const push = (key: string, row: AgendaRow): void => {
      const bucket = map.get(key);
      if (bucket) bucket.push(row);
      else map.set(key, [row]);
    };
    for (const item of items) {
      push(dateKeyInZone(timezone, item.startAt), {
        atMs: item.startAt,
        id: `${item.kind}:${item.id}`,
        feed: item,
      });
    }
    for (const qi of quotaInRange) {
      if (!qi.resetDateKey || qi.entry.resetMs === null) continue;
      push(qi.resetDateKey, { atMs: qi.entry.resetMs, id: `quota:${qi.id}`, quota: qi });
    }
    for (const bucket of map.values()) {
      bucket.sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [items, quotaInRange, timezone]);

  const openItem = (kind: string, id: string, threadId: string | null): void => {
    if (kind === "schedule") {
      if (threadId) moduleCtx.openThread(threadId);
      return;
    }
    const record = events.find((e) => e.id === id);
    if (record) openEdit(record);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] text-[var(--muted-foreground)]">
          {formatDateInZone(Date.parse(`${anchorKey}T00:00:00Z`), {
            timezone: "UTC",
            dateFormat: settings?.dateFormat ?? "medium",
          })}{" "}
          + 30 days
        </span>
        <Button variant="secondary" size="xs" onClick={goToday}>
          Jump to today
        </Button>
      </div>
      {byDay.length === 0 ? (
        <p className="py-8 text-center text-xs text-[var(--subtle-foreground)]">
          No events, scheduled prompts, or provider limit resets in this window.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {byDay.map(([dayKey, dayItems]) => (
            <section key={dayKey}>
              <header
                className={cn(
                  "mb-1.5 flex items-center gap-2 border-b border-[var(--border-hairline)] pb-1",
                  dayKey === todayKey && "text-[var(--foreground)]",
                )}
              >
                <span className="text-[12px] font-semibold text-[var(--foreground)]">
                  {formatDateInZone(Date.parse(`${dayKey}T12:00:00Z`), {
                    timezone,
                    dateFormat: settings?.dateFormat ?? "medium",
                  })}
                </span>
                {dayKey === todayKey ? <Badge variant="accent">today</Badge> : null}
                <span className="ml-auto text-[10px] text-[var(--subtle-foreground)]">
                  {dayItems.length} {dayItems.length === 1 ? "item" : "items"}
                </span>
              </header>
              <ul className="flex flex-col gap-1">
                {dayItems.map((row) =>
                  row.feed ? (
                    <li key={row.id}>
                      <button
                        type="button"
                        onClick={() => openItem(row.feed!.kind, row.feed!.id, row.feed!.threadId)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2 rounded-md border border-transparent border-l-2 px-2 py-1.5 text-left transition outline-none hover:border-[var(--border-hairline)] hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                          eventColorClass(row.feed.colorToken),
                        )}
                      >
                        <span className="w-20 shrink-0 font-mono text-[11px]">
                          {row.feed.allDay
                            ? "All-day"
                            : formatTimeInZone(row.feed.startAt, {
                                timezone,
                                timeFormat: settings?.timeFormat ?? "24h",
                              })}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--foreground)]">
                          {row.feed.title}
                        </span>
                        {row.feed.reminderMinutes !== null ? (
                          <Bell className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-label="Reminder set" />
                        ) : null}
                        <Badge variant={row.feed.kind === "schedule" ? "accent" : "muted"}>
                          {row.feed.kind === "schedule" ? "agent prompt" : (row.feed.status ?? "event")}
                        </Badge>
                      </button>
                    </li>
                  ) : row.quota ? (
                    <li key={row.id}>
                      {/* Read-only provider limit reset marker (blueprint §4.4). */}
                      <div
                        className="flex w-full items-center gap-2 rounded-md border border-transparent border-l-2 border-l-[var(--chart-muted)] bg-[var(--surface-recessed)]/40 px-2 py-1.5"
                        title={calendarQuotaItemTitle(row.quota, hideSensitive)}
                      >
                        <span
                          className={cn("h-1.5 w-1.5 shrink-0 rounded-full", quotaToneBarClass(row.quota.tone))}
                          aria-hidden
                        />
                        <span className="w-20 shrink-0 font-mono text-[11px]">
                          {formatTimeInZone(row.quota.entry.resetMs ?? 0, {
                            timezone,
                            timeFormat: settings?.timeFormat ?? "24h",
                          })}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--foreground)]">
                          {maskSensitiveText(row.quota.entry.profileName, hideSensitive)}
                          <span className="text-[var(--muted-foreground)]">
                            {row.quota.rangeLabel ? ` · ${row.quota.rangeLabel} (7d derived)` : " · No reset timestamp"}
                          </span>
                        </span>
                        <span
                          className={cn("shrink-0 font-mono text-[11px] tabular-nums", quotaToneTextClass(row.quota.tone))}
                        >
                          {formatRemainingPct(row.quota.entry.leftPct)} left
                        </span>
                        <Badge variant="muted">Limit reset</Badge>
                      </div>
                    </li>
                  ) : null,
                )}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
