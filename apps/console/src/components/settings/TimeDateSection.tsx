import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Clock, Loader2 } from "lucide-react";
import type { TimeSettings } from "@noodlecup/domain";
import { api } from "../../api.js";
import {
  detectTimeZone,
  formatDateInZone,
  formatTimeInZone,
  listSupportedTimeZones,
  weekdayLabels,
} from "../../lib/calendar.js";
import { cn } from "../../lib/cn.js";
import { Button } from "../ui/button.js";
import { Input } from "../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";
import { SettingsField, SettingsGroup, SettingsRow } from "./SettingsPrimitives.js";
import { SettingsSwitchRow } from "./SettingsSwitchRow.js";

type LoadState = "loading" | "ready" | "error";
type SaveState = "idle" | "saving" | "saved" | "error";

const WEEKDAY_INDEXES = [0, 1, 2, 3, 4, 5, 6] as const;

/**
 * Settings → Time & Date (docs/time-date-calendar-blueprint.md §6): persisted
 * singleton settings, live clock preview in the effective timezone, and
 * agent-awareness permission switches. Auto-saves via PUT /api/settings/time
 * with honest inline saved/error status — zero localStorage stubs.
 */
export function TimeDateSection() {
  const [settings, setSettings] = useState<TimeSettings | null>(null);
  const [detected, setDetected] = useState<string>("UTC");
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tzFilter, setTzFilter] = useState("");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settingsRef = useRef<TimeSettings | null>(null);
  settingsRef.current = settings;

  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  const load = useCallback(async () => {
    setLoadState("loading");
    setLoadError(null);
    try {
      const res = await api.timeSettings();
      setSettings(res.settings);
      setDetected(res.detectedTimezone || detectTimeZone());
      setLoadState("ready");
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
      setLoadState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback(async (next: TimeSettings) => {
    setSettings(next);
    setSaveState("saving");
    setSaveError(null);
    try {
      const res = await api.updateTimeSettings(next);
      setSettings(res.settings);
      setSaveState("saved");
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => setSaveState("idle"), 2200);
    } catch (e) {
      setSaveState("error");
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const update = useCallback(
    (partial: Partial<TimeSettings>) => {
      const current = settingsRef.current;
      if (!current) return;
      void save({ ...current, ...partial });
    },
    [save],
  );

  // Live clock preview (1s cadence; cheap and honest).
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const allZones = useMemo(() => listSupportedTimeZones(), []);
  const dayLabels = useMemo(() => weekdayLabels(), []);
  const filteredZones = useMemo(() => {
    const needle = tzFilter.trim().toLowerCase();
    if (!needle) return allZones;
    return allZones.filter((z) => z.toLowerCase().includes(needle));
  }, [allZones, tzFilter]);

  if (loadState === "loading") {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-[var(--muted-foreground)]">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Loading time & date settings…
      </div>
    );
  }
  if (loadState === "error" || !settings) {
    return (
      <div className="flex flex-col items-start gap-2 py-10">
        <p className="text-sm text-[var(--destructive-text)]">
          Could not load time &amp; date settings{loadError ? `: ${loadError}` : "."}
        </p>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          Retry
        </Button>
      </div>
    );
  }

  const displayTz = settings.autoDetectTimezone ? detected : settings.timezone;
  const saveStatus: ReactNode =
    saveState === "saving" ? (
      <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Saving…
      </span>
    ) : saveState === "saved" ? (
      <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--success)]">
        <Check className="h-3 w-3" aria-hidden /> All changes saved
      </span>
    ) : saveState === "error" ? (
      <span className="text-[11px] text-[var(--destructive-text)]">
        Save failed{saveError ? `: ${saveError}` : ""}
      </span>
    ) : (
      <span className="text-[11px] text-[var(--subtle-foreground)]">Changes save automatically</span>
    );

  return (
    <div className="flex flex-col gap-4">
      {/* Live preview card — the exact rendering agents & the calendar will use. */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-recessed)] px-4 py-3">
        <div className="flex items-center gap-3">
          <Clock className="h-5 w-5 text-[var(--muted-foreground)]" aria-hidden />
          <div>
            <div className="font-mono text-xl leading-tight text-[var(--foreground)]" aria-live="off">
              {formatTimeInZone(nowMs, { timezone: displayTz, timeFormat: settings.timeFormat })}
            </div>
            <div className="text-xs text-[var(--muted-foreground)]">
              {formatDateInZone(nowMs, { timezone: displayTz, dateFormat: settings.dateFormat })} · {displayTz}
            </div>
          </div>
        </div>
        <div className="flex flex-col items-end gap-0.5 text-right">
          {saveStatus}
          {settings.autoDetectTimezone ? (
            <span className="text-[10px] text-[var(--subtle-foreground)]">
              Auto-detected from this device ({detected})
            </span>
          ) : null}
        </div>
      </div>

      <SettingsGroup title="Timezone & format" description="How times and dates render across the calendar, nav clock, and agent context.">
        <SettingsSwitchRow
          label="Auto-detect timezone"
          description="Use this device's IANA timezone instead of the manually selected one."
          checked={settings.autoDetectTimezone}
          onChange={(next) => update({ autoDetectTimezone: next })}
        />
        <SettingsRow
          title="Timezone"
          description={
            settings.autoDetectTimezone
              ? `Currently auto-detected: ${displayTz}. Turn off auto-detect to choose manually.`
              : "IANA timezone used for all calendar boundaries and formatting."
          }
        >
          <div className="flex w-full max-w-sm flex-col gap-1.5">
            <Input
              type="search"
              value={tzFilter}
              onChange={(e) => setTzFilter(e.target.value)}
              placeholder="Filter timezones…"
              aria-label="Filter timezones"
              disabled={settings.autoDetectTimezone}
              className="h-7 text-xs"
            />
            <Select
              value={settings.timezone}
              disabled={settings.autoDetectTimezone}
              onValueChange={(value) => {
                if (value) update({ timezone: value });
              }}
              items={toSelectItems([{ value: settings.timezone, label: settings.timezone }])}
            >
              <SelectTrigger aria-label="Timezone" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent listClassName="max-h-64">
                {filteredZones.map((zone) => (
                  <SelectItem key={zone} value={zone}>
                    {zone}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </SettingsRow>
        <SettingsRow title="Time format" description="24-hour or 12-hour clock rendering.">
          <Select
            value={settings.timeFormat}
            onValueChange={(value) => {
              if (value === "12h" || value === "24h") update({ timeFormat: value });
            }}
            items={toSelectItems([
              { value: "24h", label: "24-hour" },
              { value: "12h", label: "12-hour (AM/PM)" },
            ])}
          >
            <SelectTrigger aria-label="Time format" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="24h">24-hour</SelectItem>
              <SelectItem value="12h">12-hour (AM/PM)</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow title="Date format" description="Numeric or medium date rendering.">
          <Select
            value={settings.dateFormat}
            onValueChange={(value) => {
              if (value === "YYYY-MM-DD" || value === "MM/DD/YYYY" || value === "DD/MM/YYYY" || value === "medium") {
                update({ dateFormat: value });
              }
            }}
            items={toSelectItems([
              { value: "medium", label: "Medium (Dec 28, 2026)" },
              { value: "YYYY-MM-DD", label: "2026-12-28" },
              { value: "MM/DD/YYYY", label: "12/28/2026" },
              { value: "DD/MM/YYYY", label: "28/12/2026" },
            ])}
          >
            <SelectTrigger aria-label="Date format" className="w-52">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="medium">Medium (Dec 28, 2026)</SelectItem>
              <SelectItem value="YYYY-MM-DD">2026-12-28</SelectItem>
              <SelectItem value="MM/DD/YYYY">12/28/2026</SelectItem>
              <SelectItem value="DD/MM/YYYY">28/12/2026</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow title="Week starts on" description="First day of the week in calendar views.">
          <Select
            value={String(settings.weekStartsOn)}
            onValueChange={(value) => {
              const parsed = Number(value);
              if (parsed === 0 || parsed === 1 || parsed === 6) update({ weekStartsOn: parsed });
            }}
            items={toSelectItems([
              { value: "1", label: dayLabels[1] ?? "Monday" },
              { value: "0", label: dayLabels[0] ?? "Sunday" },
              { value: "6", label: dayLabels[6] ?? "Saturday" },
            ])}
          >
            <SelectTrigger aria-label="Week starts on" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1">{dayLabels[1] ?? "Monday"}</SelectItem>
              <SelectItem value="0">{dayLabels[0] ?? "Sunday"}</SelectItem>
              <SelectItem value="6">{dayLabels[6] ?? "Saturday"}</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Working hours" description="Shaded in calendar grids and reported honestly to agents as within/outside context.">
        <SettingsRow title="Working days" description="Days counted as working time.">
          <div className="flex flex-wrap justify-end gap-1.5" role="group" aria-label="Working days">
            {WEEKDAY_INDEXES.map((index) => {
              const active = settings.workingDays.includes(index);
              return (
                <button
                  key={index}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    const next = active
                      ? settings.workingDays.filter((d) => d !== index)
                      : [...settings.workingDays, index].sort((a, b) => a - b);
                    update({ workingDays: next });
                  }}
                  className={cn(
                    "cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    active
                      ? "border-[var(--ring)] bg-[var(--surface-selected)] text-[var(--foreground)]"
                      : "border-[var(--border)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                  )}
                >
                  {dayLabels[index] ?? String(index)}
                </button>
              );
            })}
          </div>
        </SettingsRow>
        <SettingsRow title="Daily hours" description="Inclusive start, exclusive end (24h clock).">
          <div className="flex items-center gap-2">
            <SettingsField htmlFor="time-working-start" className="w-28">
              <Input
                id="time-working-start"
                type="time"
                value={settings.workingHoursStart}
                onChange={(e) => {
                  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(e.target.value)) update({ workingHoursStart: e.target.value });
                }}
                aria-label="Working hours start"
              />
            </SettingsField>
            <span className="text-xs text-[var(--subtle-foreground)]" aria-hidden>–</span>
            <SettingsField htmlFor="time-working-end" className="w-28">
              <Input
                id="time-working-end"
                type="time"
                value={settings.workingHoursEnd}
                onChange={(e) => {
                  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(e.target.value)) update({ workingHoursEnd: e.target.value });
                }}
                aria-label="Working hours end"
              />
            </SettingsField>
          </div>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Agent awareness" description="How connected harnesses see the current time and may touch the calendar.">
        <SettingsSwitchRow
          label="Inject local time into agent turns"
          description="Prepends one honest [Current local time: …] line to outgoing harness turns — the timeline keeps your clean message text."
          checked={settings.injectTimeContext}
          onChange={(next) => update({ injectTimeContext: next })}
        />
        <SettingsSwitchRow
          label="Allow agents to create & edit calendar events"
          description="Guards the agents' calendar_* tools; when off, mutations return a clear permission error and nothing is written."
          checked={settings.agentCanModifyCalendar}
          onChange={(next) => update({ agentCanModifyCalendar: next })}
        />
        <SettingsRow title="Default reminder lead time" description="Preselected reminder for new events.">
          <Select
            value={settings.defaultReminderMinutes === null ? "none" : String(settings.defaultReminderMinutes)}
            onValueChange={(value) => {
              update({ defaultReminderMinutes: value === "none" ? null : Number(value) });
            }}
            items={toSelectItems([
              { value: "none", label: "None" },
              { value: "5", label: "5 minutes" },
              { value: "10", label: "10 minutes" },
              { value: "15", label: "15 minutes" },
              { value: "30", label: "30 minutes" },
              { value: "60", label: "1 hour" },
              { value: "1440", label: "1 day" },
            ])}
          >
            <SelectTrigger aria-label="Default reminder lead time" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None</SelectItem>
              <SelectItem value="5">5 minutes</SelectItem>
              <SelectItem value="10">10 minutes</SelectItem>
              <SelectItem value="15">15 minutes</SelectItem>
              <SelectItem value="30">30 minutes</SelectItem>
              <SelectItem value="60">1 hour</SelectItem>
              <SelectItem value="1440">1 day</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
