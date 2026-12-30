import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Clock, Plus } from "lucide-react";
import {
  buildMonthGrid,
  dateKeyInZone,
  formatDateInZone,
  formatTimeInZone,
  todayDateKeyInZone,
  upcomingItems,
  weekdayLabels,
} from "../../../lib/calendar.js";
import { hasActiveQuotaFilters } from "../../../lib/calendarQuota.js";
import { readLimitsPrivacyPref } from "../../../lib/prefs.js";
import { maskSensitiveText } from "../../../lib/quotaSummary.js";
import { cn } from "../../../lib/cn.js";
import { Button } from "../../ui/button.js";
import { Badge } from "../../ui/badge.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../../ui/select.js";
import { useCalendar } from "../CalendarModule.js";

/**
 * Module Nav Column slot (blueprint §6): live digital clock (30s cadence),
 * compact mini-month picker, Today jump, filter toggles, project filter, and
 * a concise Upcoming list. Fully data-driven from the server feed.
 */
export function CalendarNavSlot(): ReactNode {
  const {
    settings,
    items,
    anchorKey,
    setAnchorKey,
    goToday,
    showEvents,
    setShowEvents,
    showSchedules,
    setShowSchedules,
    projectFilter,
    setProjectFilter,
    quotaFilters,
    setQuotaFilters,
    resetQuotaFilters,
    quotaFilterOptions,
    moduleCtx,
    openCreate,
    openEdit,
    events,
  } = useCalendar();

  const timezone = settings?.timezone ?? "UTC";
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const todayKey = todayDateKeyInZone(timezone);
  const miniParts = anchorKey.split("-").map(Number);
  const miniGrid = useMemo(
    () => buildMonthGrid(miniParts[0]!, miniParts[1]! - 1, (settings?.weekStartsOn ?? 1) as 0 | 1 | 6, todayKey),
    [miniParts[0], miniParts[1], settings?.weekStartsOn, todayKey],
  );
  const weekLabels = useMemo(() => {
    const labels = weekdayLabels();
    const start = settings?.weekStartsOn ?? 1;
    return [...labels.slice(start), ...labels.slice(0, start)];
  }, [settings?.weekStartsOn]);

  const upcoming = useMemo(() => upcomingItems(items, nowMs, 5), [items, nowMs]);
  const projectOptions = moduleCtx.projects;
  // Privacy-by-default masking, shared with Usage → Limits via the same pref.
  const [hideSensitive] = useState(() => readLimitsPrivacyPref());

  // Data-driven quota filter options (blueprint §4.3): accounts narrowed to
  // the selected provider; non-weekly windows listed after the defaults.
  const accountOptions = useMemo(
    () =>
      quotaFilterOptions.accounts.filter(
        (a) => !quotaFilters.providerFilter || a.harnessId === quotaFilters.providerFilter,
      ),
    [quotaFilterOptions.accounts, quotaFilters.providerFilter],
  );
  const selectedAccount = quotaFilters.profileFilter
    ? quotaFilterOptions.accounts.find((a) => a.value === quotaFilters.profileFilter)
    : null;
  const nonWeeklyWindows = useMemo(
    () => quotaFilterOptions.windows.filter((w) => w.value !== "weekly"),
    [quotaFilterOptions.windows],
  );
  const toneOptions: Array<{ value: "all" | "blue" | "yellow" | "red"; label: string }> = [
    { value: "all", label: "All statuses" },
    { value: "blue", label: "Healthy ≥40%" },
    { value: "yellow", label: "Warning 10–40%" },
    { value: "red", label: "Low ≤10%" },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {/* Live clock */}
      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2.5">
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden />
          <span className="font-mono text-lg leading-tight text-[var(--foreground)]" aria-live="off">
            {formatTimeInZone(nowMs, { timezone, timeFormat: settings?.timeFormat ?? "24h" })}
          </span>
        </div>
        <div className="mt-0.5 truncate text-[11px] text-[var(--muted-foreground)]">
          {formatDateInZone(nowMs, {
            timezone,
            dateFormat: settings?.dateFormat ?? "medium",
          })}{" "}
          · {timezone}
        </div>
      </div>

      {/* Mini month picker */}
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[10px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
            {new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(
              new Date(Date.UTC(miniParts[0]!, miniParts[1]! - 1, 1)),
            )}
          </span>
          <Button variant="secondary" size="xs" onClick={goToday}>
            Today
          </Button>
        </div>
        <div className="grid grid-cols-7 gap-px" role="grid" aria-label="Mini month picker">
          {weekLabels.map((label, i) => (
            <div key={`h-${i}`} className="pb-1 text-center text-[9px] text-[var(--subtle-foreground)]" aria-hidden>
              {label.slice(0, 2)}
            </div>
          ))}
          {miniGrid.map((cell) => {
            const selected = cell.dateKey === anchorKey;
            return (
              <button
                key={cell.dateKey}
                type="button"
                onClick={() => setAnchorKey(cell.dateKey)}
                aria-label={cell.dateKey}
                aria-current={cell.isToday ? "date" : undefined}
                className={cn(
                  "flex h-6 cursor-pointer items-center justify-center rounded text-[10px] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  selected
                    ? "bg-[var(--primary)] font-semibold text-[var(--primary-foreground)]"
                    : cell.isToday
                      ? "border border-[var(--ring)] text-[var(--foreground)] hover:bg-[var(--state-hover)]"
                      : cell.inCurrentMonth
                        ? "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                        : "text-[var(--subtle-foreground)]/60 hover:bg-[var(--state-hover)]",
                )}
              >
                {cell.day}
              </button>
            );
          })}
        </div>
      </div>

      {/* New event shortcut */}
      <Button variant="default" size="sm" className="w-full" onClick={() => openCreate(anchorKey)} disabled={!settings}>
        <Plus className="h-3.5 w-3.5" aria-hidden />
        <span>New event</span>
      </Button>

      {/* Filters */}
      <div className="flex flex-col gap-1.5">
        <span className="text-[10px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">Filters</span>
        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--muted-foreground)]">
          <input
            type="checkbox"
            checked={showEvents}
            onChange={(e) => setShowEvents(e.target.checked)}
            className="h-3.5 w-3.5 cursor-pointer accent-[var(--primary)]"
          />
          Events
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--muted-foreground)]">
          <input
            type="checkbox"
            checked={showSchedules}
            onChange={(e) => setShowSchedules(e.target.checked)}
            className="h-3.5 w-3.5 cursor-pointer accent-[var(--primary)]"
          />
          Agent schedules
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--muted-foreground)]">
          <input
            type="checkbox"
            checked={quotaFilters.showQuotas}
            onChange={(e) => setQuotaFilters((prev) => ({ ...prev, showQuotas: e.target.checked }))}
            className="h-3.5 w-3.5 cursor-pointer accent-[var(--primary)]"
          />
          Provider limits
        </label>
        {quotaFilters.showQuotas ? (
          <div className="mt-1 flex flex-col gap-1.5 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)]/40 p-2">
            {/* Provider filter: live harnesses only, never a hardcoded list. */}
            <Select
              value={quotaFilters.providerFilter ?? "all"}
              onValueChange={(value) => {
                const nextProvider = value === "all" ? null : value;
                setQuotaFilters((prev) => {
                  const keepAccount =
                    prev.profileFilter === null ||
                    quotaFilterOptions.accounts.some(
                      (a) => a.value === prev.profileFilter && (nextProvider === null || a.harnessId === nextProvider),
                    );
                  return {
                    ...prev,
                    providerFilter: nextProvider,
                    ...(keepAccount ? {} : { profileFilter: null }),
                  };
                });
              }}
              items={toSelectItems([
                { value: "all", label: "All providers" },
                ...quotaFilterOptions.providers.map((p) => ({ value: p.value, label: p.label })),
              ])}
            >
              <SelectTrigger aria-label="Provider filter" className="h-7 text-[11px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All providers</SelectItem>
                {quotaFilterOptions.providers.map((p) => (
                  <SelectItem key={p.value} value={p.value}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* Account filter: profiles matching the selected provider. */}
            <Select
              value={quotaFilters.profileFilter ?? "all"}
              onValueChange={(value) =>
                setQuotaFilters((prev) => ({ ...prev, profileFilter: value === "all" ? null : value }))
              }
              items={toSelectItems([
                { value: "all", label: "All accounts" },
                ...(selectedAccount && !accountOptions.some((a) => a.value === selectedAccount.value)
                  ? [
                      {
                        value: selectedAccount.value,
                        label: maskSensitiveText(selectedAccount.label, hideSensitive),
                      },
                    ]
                  : []),
                ...accountOptions.map((a) => ({ value: a.value, label: maskSensitiveText(a.label, hideSensitive) })),
              ])}
            >
              <SelectTrigger aria-label="Account filter" className="h-7 text-[11px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All accounts</SelectItem>
                {selectedAccount && !accountOptions.some((a) => a.value === selectedAccount.value) ? (
                  <SelectItem key={selectedAccount.value} value={selectedAccount.value}>
                    {maskSensitiveText(selectedAccount.label, hideSensitive)}
                  </SelectItem>
                ) : null}
                {accountOptions.map((a) => (
                  <SelectItem key={a.value} value={a.value}>
                    {maskSensitiveText(a.label, hideSensitive)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* Window filter: weekly is the default focus; other live windows follow. */}
            <Select
              value={quotaFilters.windowFilter}
              onValueChange={(value) => setQuotaFilters((prev) => ({ ...prev, windowFilter: value ?? prev.windowFilter }))}
              items={toSelectItems([
                { value: "weekly", label: "Weekly limits" },
                { value: "all", label: "All windows" },
                ...nonWeeklyWindows.map((w) => ({ value: w.value, label: w.label })),
              ])}
            >
              <SelectTrigger aria-label="Quota window filter" className="h-7 text-[11px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="weekly">Weekly limits</SelectItem>
                <SelectItem value="all">All windows</SelectItem>
                {nonWeeklyWindows.map((w) => (
                  <SelectItem key={w.value} value={w.value}>
                    {w.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* Status filter: quotaRemainingTone tiers (≥40% / 10–40% / ≤10%). */}
            <Select
              value={quotaFilters.toneFilter}
              onValueChange={(value) =>
                setQuotaFilters((prev) => ({
                  ...prev,
                  toneFilter: value === "blue" || value === "yellow" || value === "red" ? value : "all",
                }))
              }
              items={toSelectItems(toneOptions)}
            >
              <SelectTrigger aria-label="Quota status filter" className="h-7 text-[11px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {toneOptions.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {hasActiveQuotaFilters(quotaFilters) ? (
              <Button variant="secondary" size="xs" className="w-full" onClick={resetQuotaFilters}>
                Reset filters
              </Button>
            ) : null}
          </div>
        ) : null}
        <Select
          value={projectFilter ?? "all"}
          onValueChange={(value) => setProjectFilter(value === "all" ? null : value)}
          items={toSelectItems([{ value: "all", label: "All projects" }])}
        >
          <SelectTrigger aria-label="Project filter" className="h-7 text-[11px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All projects</SelectItem>
            {projectOptions.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Upcoming */}
      <div className="flex min-h-0 flex-col">
        <span className="mb-1.5 text-[10px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
          Upcoming
        </span>
        {upcoming.length === 0 ? (
          <p className="text-[11px] leading-relaxed text-[var(--subtle-foreground)]">Nothing upcoming in this window.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {upcoming.map((item) => (
              <li key={`${item.kind}:${item.id}`}>
                <button
                  type="button"
                  onClick={() => {
                    if (item.kind === "event") {
                      const record = events.find((e) => e.id === item.id);
                      if (record) openEdit(record);
                      return;
                    }
                    if (item.threadId) moduleCtx.openThread(item.threadId);
                  }}
                  className="w-full cursor-pointer rounded-md border border-transparent px-1.5 py-1 text-left transition hover:border-[var(--border-hairline)] hover:bg-[var(--state-hover)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                  <div className="truncate text-[11.5px] font-medium text-[var(--foreground)]">{item.title}</div>
                  <div className="flex items-center gap-1.5 text-[10px] text-[var(--muted-foreground)]">
                    <span>{dateKeyInZone(timezone, item.startAt)}</span>
                    <span>·</span>
                    <span>{item.allDay ? "All-day" : formatTimeInZone(item.startAt, { timezone, timeFormat: settings?.timeFormat ?? "24h" })}</span>
                    <Badge variant={item.kind === "schedule" ? "accent" : "muted"} className="ml-auto">
                      {item.kind === "schedule" ? "prompt" : "event"}
                    </Badge>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
