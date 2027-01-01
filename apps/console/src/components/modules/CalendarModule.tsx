import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Plus } from "lucide-react";
import type { CalendarEventRecord, CalendarFeedItem, TimeSettings } from "@noodlecup/domain";
import { api, type CalendarEventsResponse } from "../../api.js";
import {
  addDays,
  buildMonthGrid,
  buildWeekDays,
  dayBoundsInZone,
  detectTimeZone,
  todayDateKeyInZone,
} from "../../lib/calendar.js";
import {
  DEFAULT_CALENDAR_QUOTA_FILTERS,
  buildCalendarQuotaItems,
  extractQuotaFilterOptions,
  filterCalendarQuotaItems,
  type CalendarQuotaFilters,
  type CalendarQuotaFilterOptions,
  type CalendarQuotaItem,
} from "../../lib/calendarQuota.js";
import { Button } from "../ui/button.js";
import { CalendarNavSlot } from "./calendar/CalendarNav.js";
import { CalendarMonthView } from "./calendar/CalendarMonthView.js";
import { CalendarTimeGrid } from "./calendar/CalendarTimeGrid.js";
import { CalendarAgendaView } from "./calendar/CalendarAgendaView.js";
import { CalendarProviderLimitsStrip } from "./calendar/CalendarProviderLimitsStrip.js";
import { CalendarEventDialog } from "./calendar/CalendarEventDialog.js";
import type { ModuleContext } from "../../modules/types.js";

export type CalendarViewMode = "month" | "week" | "day" | "agenda";

export interface CalendarDialogRequest {
  mode: "create" | "edit";
  dateKey?: string;
  hhmm?: string;
  event?: CalendarEventRecord;
}

interface CalendarModuleState {
  settings: TimeSettings | null;
  items: CalendarFeedItem[];
  events: CalendarEventRecord[];
  loading: boolean;
  error: string | null;
  /** Shell seams (projects list, openThread jump) for the views & dialog. */
  moduleCtx: ModuleContext;
  view: CalendarViewMode;
  setView: (view: CalendarViewMode) => void;
  anchorKey: string;
  setAnchorKey: (dateKey: string) => void;
  showEvents: boolean;
  setShowEvents: (next: boolean) => void;
  showSchedules: boolean;
  setShowSchedules: (next: boolean) => void;
  projectFilter: string | null;
  setProjectFilter: (projectId: string | null) => void;
  /** All live quota items parsed from `moduleCtx.profiles` (blueprint §4.1). */
  quotaItems: CalendarQuotaItem[];
  /** `quotaItems` after applying `quotaFilters` (empty when `showQuotas` is false). */
  visibleQuotaItems: CalendarQuotaItem[];
  /** Data-driven provider/account/window filter options from live data. */
  quotaFilterOptions: CalendarQuotaFilterOptions;
  quotaFilters: CalendarQuotaFilters;
  setQuotaFilters: (
    next: CalendarQuotaFilters | ((prev: CalendarQuotaFilters) => CalendarQuotaFilters),
  ) => void;
  resetQuotaFilters: () => void;
  dialog: CalendarDialogRequest | null;
  openCreate: (dateKey?: string, hhmm?: string) => void;
  openEdit: (event: CalendarEventRecord) => void;
  closeDialog: () => void;
  reload: () => Promise<void>;
  stepAnchor: (direction: -1 | 1) => void;
  goToday: () => void;
}

const CalendarContext = createContext<CalendarModuleState | null>(null);

export function useCalendar(): CalendarModuleState {
  const ctx = useContext(CalendarContext);
  if (!ctx) throw new Error("Calendar slots must render inside CalendarModuleProvider");
  return ctx;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Fetch window (inclusive date keys) for the active view around `anchorKey`. */
function fetchWindowFor(
  view: CalendarViewMode,
  anchorKey: string,
  _timezone: string,
): { fromKey: string; toKey: string } {
  switch (view) {
    case "month": {
      const parts = anchorKey.split("-").map(Number);
      const grid = buildMonthGrid(parts[0]!, parts[1]! - 1, 1);
      return { fromKey: grid[0]!.dateKey, toKey: grid[grid.length - 1]!.dateKey };
    }
    case "week": {
      const days = buildWeekDays(anchorKey, 1);
      return { fromKey: days[0]!, toKey: days[days.length - 1]! };
    }
    case "day":
      return { fromKey: anchorKey, toKey: anchorKey };
    case "agenda":
      return { fromKey: anchorKey, toKey: addDays(anchorKey, 29) };
  }
}

/**
 * Calendar module provider (docs/time-date-calendar-blueprint.md §6): one
 * shared state for the nav + workspace slots — settings, unified feed,
 * view/anchor, filters, and the event dialog. Data comes exclusively from the
 * server API (`/api/settings/time`, `/api/calendar/events`); zero stubs.
 */
export function CalendarModuleProvider({ children, ctx }: { children: ReactNode; ctx: ModuleContext }) {
  const [settings, setSettings] = useState<TimeSettings | null>(null);
  const [response, setResponse] = useState<CalendarEventsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<CalendarViewMode>("month");
  const [anchorKey, setAnchorKey] = useState<string>(() => todayDateKeyInZone(detectTimeZone()));
  const [showEvents, setShowEvents] = useState(true);
  const [showSchedules, setShowSchedules] = useState(true);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [quotaFilters, setQuotaFilters] = useState<CalendarQuotaFilters>(DEFAULT_CALENDAR_QUOTA_FILTERS);
  const [quotaNowMs, setQuotaNowMs] = useState(() => Date.now());
  const [dialog, setDialog] = useState<CalendarDialogRequest | null>(null);
  const anchorCorrected = useRef(false);
  const onErrorRef = useRef(ctx.onError);
  onErrorRef.current = ctx.onError;

  const timezone = settings?.timezone ?? detectTimeZone();

  // Load effective settings once; correct the anchor to today-in-zone.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.timeSettings();
        if (cancelled) return;
        setSettings(res.effective);
        if (!anchorCorrected.current) {
          anchorCorrected.current = true;
          setAnchorKey(todayDateKeyInZone(res.effective.timezone));
        }
      } catch (e) {
        if (!cancelled) onErrorRef.current?.(errText(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const fetchWindow = useMemo(() => fetchWindowFor(view, anchorKey, timezone), [view, anchorKey, timezone]);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const from = dayBoundsInZone(fetchWindow.fromKey, timezone).startMs;
      const to = dayBoundsInZone(fetchWindow.toKey, timezone).endMs;
      const res = await api.listCalendarEvents({ from, to, includeSchedules: true });
      setResponse(res);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [fetchWindow, timezone]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Gentle 60s poll keeps the unified feed current without WS wiring.
  useEffect(() => {
    const timer = setInterval(() => void reload(), 60_000);
    return () => clearInterval(timer);
  }, [reload]);

  // Shared 60s cadence keeps quota countdowns live without spam (blueprint §4.1).
  useEffect(() => {
    const timer = setInterval(() => setQuotaNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const items = useMemo(() => {
    const all = response?.items ?? [];
    return all.filter((item) => {
      if (item.kind === "event" && !showEvents) return false;
      if (item.kind === "schedule" && !showSchedules) return false;
      if (projectFilter && item.projectId !== projectFilter) return false;
      return true;
    });
  }, [response, showEvents, showSchedules, projectFilter]);

  // Provider quota items react only to live profiles, timezone, and the shared now.
  const quotaItems = useMemo(
    () => buildCalendarQuotaItems(ctx.profiles, timezone, quotaNowMs),
    [ctx.profiles, timezone, quotaNowMs],
  );
  const visibleQuotaItems = useMemo(
    () => filterCalendarQuotaItems(quotaItems, quotaFilters),
    [quotaItems, quotaFilters],
  );
  const quotaFilterOptions = useMemo(
    () => extractQuotaFilterOptions(quotaItems, ctx.profiles),
    [quotaItems, ctx.profiles],
  );
  const resetQuotaFilters = useCallback(() => setQuotaFilters(DEFAULT_CALENDAR_QUOTA_FILTERS), []);

  const openCreate = useCallback((dateKey?: string, hhmm?: string) => {
    setDialog({ mode: "create", ...(dateKey ? { dateKey } : {}), ...(hhmm ? { hhmm } : {}) });
  }, []);
  const openEdit = useCallback((event: CalendarEventRecord) => {
    setDialog({ mode: "edit", event });
  }, []);
  const closeDialog = useCallback(() => setDialog(null), []);

  const stepAnchor = useCallback(
    (direction: -1 | 1) => {
      if (view === "month") {
        // Month step: clamp the day-of-month to the target month's length.
        const parts = anchorKey.split("-").map(Number);
        const target = new Date(Date.UTC(parts[0]!, parts[1]! - 1 + direction, 1));
        const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
        const day = Math.min(parts[2]!, lastDay);
        setAnchorKey(
          `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
        );
        return;
      }
      const stepDays = view === "week" ? 7 : view === "day" ? 1 : 30;
      setAnchorKey(addDays(anchorKey, stepDays * direction));
    },
    [anchorKey, view],
  );

  const goToday = useCallback(() => {
    setAnchorKey(todayDateKeyInZone(timezone));
  }, [timezone]);

  const value: CalendarModuleState = {
    settings,
    items,
    events: response?.events ?? [],
    loading,
    error,
    moduleCtx: ctx,
    view,
    setView,
    anchorKey,
    setAnchorKey,
    showEvents,
    setShowEvents,
    showSchedules,
    setShowSchedules,
    projectFilter,
    setProjectFilter,
    quotaItems,
    visibleQuotaItems,
    quotaFilterOptions,
    quotaFilters,
    setQuotaFilters,
    resetQuotaFilters,
    dialog,
    openCreate,
    openEdit,
    closeDialog,
    reload,
    stepAnchor,
    goToday,
  };

  return <CalendarContext.Provider value={value}>{children}</CalendarContext.Provider>;
}

/** Module Nav Column slot (blueprint §6): clock, mini-month, filters, upcoming. */
export function CalendarModuleNavSlot(): ReactNode {
  return <CalendarNavSlot />;
}

/** Module Workspace Column slot: header + the active calendar view. */
export function CalendarModuleWorkspaceSlot(): ReactNode {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CalendarWorkspaceHeader />
      <CalendarWorkspaceBody />
      <CalendarEventDialogHost />
    </div>
  );
}

function CalendarWorkspaceHeader(): ReactNode {
  const { view, setView, anchorKey, stepAnchor, goToday, openCreate, settings, loading, error } = useCalendar();
  const periodLabel = periodLabelFor(view, anchorKey);
  const views: Array<{ id: CalendarViewMode; label: string }> = [
    { id: "month", label: "Month" },
    { id: "week", label: "Week" },
    { id: "day", label: "Day" },
    { id: "agenda", label: "Agenda" },
  ];
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2 overflow-x-hidden border-b border-[var(--border-hairline)] px-3 py-2">
      <Button variant="ghost" size="icon-sm" onClick={() => stepAnchor(-1)} aria-label="Previous period">
        <Chevron direction="left" />
      </Button>
      <Button variant="ghost" size="icon-sm" onClick={() => stepAnchor(1)} aria-label="Next period">
        <Chevron direction="right" />
      </Button>
      <Button variant="secondary" size="sm" onClick={goToday}>
        Today
      </Button>
      <span className="min-w-0 truncate text-[13px] font-semibold text-[var(--foreground)]" aria-live="polite">
        {periodLabel}
      </span>
      {loading ? <span className="text-[10px] text-[var(--subtle-foreground)]">Loading…</span> : null}
      {error ? <span className="truncate text-[10px] text-[var(--destructive-text)]">{error}</span> : null}
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
        <div className="flex overflow-hidden rounded-md border border-[var(--border)]" role="tablist" aria-label="Calendar view">
          {views.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={view === v.id}
              onClick={() => setView(v.id)}
              className={
                "cursor-pointer px-2.5 py-1.5 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] " +
                (view === v.id
                  ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]")
              }
            >
              {v.label}
            </button>
          ))}
        </div>
        <Button variant="default" size="sm" onClick={() => openCreate()} disabled={!settings}>
          <Plus className="h-3.5 w-3.5" aria-hidden />
          <span>New event</span>
        </Button>
      </div>
    </div>
  );
}

function Chevron({ direction }: { direction: "left" | "right" }): ReactNode {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden
      style={{ transform: direction === "left" ? "rotate(180deg)" : undefined }}
    >
      <path d="M6 3l5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function periodLabelFor(view: CalendarViewMode, anchorKey: string): string {
  const parts = anchorKey.split("-").map(Number);
  if (view === "month") {
    return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(
      new Date(Date.UTC(parts[0]!, parts[1]! - 1, 1)),
    );
  }
  if (view === "day") {
    return new Intl.DateTimeFormat(undefined, {
      weekday: "long",
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!)));
  }
  const span = view === "week" ? 6 : 29;
  const start = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!)),
  );
  const endParts = addDays(anchorKey, span).split("-").map(Number);
  const end = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(endParts[0]!, endParts[1]! - 1, endParts[2]!)));
  return `${start} – ${end}`;
}

function CalendarWorkspaceBody(): ReactNode {
  const { view, quotaFilters } = useCalendar();
  // Compact Weekly Provider Limits strip above the active view (blueprint §4.1).
  const strip = quotaFilters.showQuotas ? <CalendarProviderLimitsStrip /> : null;
  if (view === "month") {
    // Month grid is 7 fractional columns — it fits any viewport (360px+), so
    // no horizontal scroll strip: clamp to the workspace bounds instead.
    return (
      <div className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col">
        {strip}
        <div className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-x-hidden">
          <CalendarMonthView />
        </div>
      </div>
    );
  }
  if (view === "week") {
    // Week time grid (48px gutter + 7 day columns) genuinely needs ~640px:
    // internal overflow-x-auto only, never page-wide overflow.
    return (
      <div className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col">
        {strip}
        <div className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-x-auto">
          <div className="flex min-h-0 min-w-[640px] flex-1 flex-col md:min-w-0">
            <CalendarTimeGrid mode="week" />
          </div>
        </div>
      </div>
    );
  }
  if (view === "day") {
    return (
      <div className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col">
        {strip}
        <CalendarTimeGrid mode="day" />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col">
      {strip}
      <CalendarAgendaView />
    </div>
  );
}

/** Single dialog host so every view can open the create/edit modal. */
function CalendarEventDialogHost(): ReactNode {
  const { dialog, settings, closeDialog, reload, moduleCtx } = useCalendar();
  if (!dialog || !settings) return null;
  return (
    <CalendarEventDialog
      request={dialog}
      settings={settings}
      projects={moduleCtx.projects}
      threads={moduleCtx.threads}
      onClose={closeDialog}
      onSaved={reload}
    />
  );
}
