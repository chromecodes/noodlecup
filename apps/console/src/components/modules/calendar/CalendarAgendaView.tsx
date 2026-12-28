import { useMemo, type ReactNode } from "react";
import { Bell } from "lucide-react";
import {
  dateKeyInZone,
  eventColorClass,
  formatDateInZone,
  formatTimeInZone,
  todayDateKeyInZone,
} from "../../../lib/calendar.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { useCalendar } from "../CalendarModule.js";

/**
 * Agenda view (blueprint §6): chronological day-grouped list of both calendar
 * events and scheduled agent prompts for the next 30 days from the anchor.
 */
export function CalendarAgendaView(): ReactNode {
  const { anchorKey, settings, items, openEdit, events, moduleCtx, goToday } = useCalendar();
  const timezone = settings?.timezone ?? "UTC";
  const todayKey = todayDateKeyInZone(timezone);

  const byDay = useMemo(() => {
    const map = new Map<string, typeof items>();
    for (const item of items) {
      const key = dateKeyInZone(timezone, item.startAt);
      const bucket = map.get(key);
      if (bucket) bucket.push(item);
      else map.set(key, [item]);
    }
    for (const bucket of map.values()) {
      bucket.sort((a, b) => a.startAt - b.startAt || a.id.localeCompare(b.id));
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [items, timezone]);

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
          No events or scheduled prompts in this window.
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
                {dayItems.map((item) => (
                  <li key={`${item.kind}:${item.id}`}>
                    <button
                      type="button"
                      onClick={() => openItem(item.kind, item.id, item.threadId)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded-md border border-transparent border-l-2 px-2 py-1.5 text-left transition outline-none hover:border-[var(--border-hairline)] hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                        eventColorClass(item.colorToken),
                      )}
                    >
                      <span className="w-20 shrink-0 font-mono text-[11px]">
                        {item.allDay
                          ? "All-day"
                          : formatTimeInZone(item.startAt, {
                              timezone,
                              timeFormat: settings?.timeFormat ?? "24h",
                            })}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--foreground)]">{item.title}</span>
                      {item.reminderMinutes !== null ? (
                        <Bell className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-label="Reminder set" />
                      ) : null}
                      <Badge variant={item.kind === "schedule" ? "accent" : "muted"}>
                        {item.kind === "schedule" ? "agent prompt" : (item.status ?? "event")}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
