import { useMemo, useState, type ReactNode } from "react";
import { Loader2, Trash2 } from "lucide-react";
import type { CalendarColorToken, CalendarEventStatus, ProjectRecord, ThreadRecord, TimeSettings } from "@noodlecup/domain";
import { api } from "../../../api.js";
import {
  addDays,
  dayBoundsInZone,
  epochToWallClock,
  isValidTimeZone,
  listSupportedTimeZones,
  todayDateKeyInZone,
  wallClockToEpochMs,
} from "../../../lib/calendar.js";
import { cn } from "../../../lib/cn.js";
import { Button } from "../../ui/button.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { Input } from "../../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../../ui/select.js";
import { Switch } from "../../ui/switch.js";
import { Textarea } from "../../ui/input.js";
import type { CalendarDialogRequest } from "../CalendarModule.js";

const COLOR_TOKENS: CalendarColorToken[] = ["primary", "success", "warning", "destructive", "neutral"];
const REMINDER_OPTIONS: Array<{ value: string; label: string; minutes: number | null }> = [
  { value: "none", label: "None", minutes: null },
  { value: "5", label: "5 minutes", minutes: 5 },
  { value: "10", label: "10 minutes", minutes: 10 },
  { value: "15", label: "15 minutes", minutes: 15 },
  { value: "30", label: "30 minutes", minutes: 30 },
  { value: "60", label: "1 hour", minutes: 60 },
  { value: "1440", label: "1 day", minutes: 1440 },
];
const STATUSES: CalendarEventStatus[] = ["scheduled", "completed", "cancelled"];

function addHour(hhmm: string): string {
  const parts = hhmm.split(":").map(Number);
  const h = parts[0] ?? 9;
  const m = parts[1] ?? 0;
  return `${String((h + 1) % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

interface FormState {
  title: string;
  description: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  timezone: string;
  colorToken: CalendarColorToken;
  reminderMinutes: number | null;
  status: CalendarEventStatus;
}

/**
 * Create / Edit / Delete event dialog (docs/time-date-calendar-blueprint.md
 * §6). Reuses shared Dialog/Input/Select/Switch primitives (zero native
 * controls, zero window.confirm — deletion is a two-step inline confirm).
 * The optional "Also schedule agent prompt" section creates a REAL linked
 * `scheduled_tasks` row via the server route.
 */
export function CalendarEventDialog({
  request,
  settings,
  projects,
  threads,
  onClose,
  onSaved,
}: {
  request: CalendarDialogRequest;
  settings: TimeSettings;
  projects: ProjectRecord[];
  threads: ThreadRecord[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}): ReactNode {
  const editing = request.mode === "edit" && request.event ? request.event : null;
  const timezone = editing && isValidTimeZone(editing.timezone) ? editing.timezone : settings.timezone;
  const zones = useMemo(() => listSupportedTimeZones(), []);

  const initial = useMemo<FormState>(() => {
    if (editing) {
      const start = epochToWallClock(editing.startAt, timezone);
      const end = epochToWallClock(editing.endAt, timezone);
      return {
        title: editing.title,
        description: editing.description,
        allDay: editing.allDay,
        startDate: start.dateKey,
        startTime: start.hhmm,
        endDate: end.hhmm === "00:00" && editing.allDay ? end.dateKey : end.dateKey,
        endTime: end.hhmm,
        timezone,
        colorToken: editing.colorToken,
        reminderMinutes: editing.reminderMinutes,
        status: editing.status,
      };
    }
    const dateKey = request.dateKey ?? todayDateKeyInZone(settings.timezone);
    const hhmm = request.hhmm ?? "09:00";
    return {
      title: "",
      description: "",
      allDay: false,
      startDate: dateKey,
      startTime: hhmm,
      endDate: hhmm >= "23:00" ? addDays(dateKey, 1) : dateKey,
      endTime: addHour(hhmm),
      timezone: settings.timezone,
      colorToken: "primary",
      reminderMinutes: settings.defaultReminderMinutes,
      status: "scheduled",
    };
  }, [editing, request.dateKey, request.hhmm, settings, timezone]);

  const [form, setForm] = useState<FormState>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [cancelLinkedSchedule, setCancelLinkedSchedule] = useState(true);
  // Optional linked agent prompt (create mode only).
  const [schedulePrompt, setSchedulePrompt] = useState("");
  const [withSchedule, setWithSchedule] = useState(false);
  const [scheduleProjectId, setScheduleProjectId] = useState<string | null>(request.event?.projectId ?? null);
  const [scheduleThreadId, setScheduleThreadId] = useState<string | null>(request.event?.threadId ?? null);

  const patch = (partial: Partial<FormState>): void => setForm((cur) => ({ ...cur, ...partial }));

  const startAt = form.allDay
    ? dayBoundsInZone(form.startDate, form.timezone).startMs
    : wallClockToEpochMs(form.startDate, form.startTime, form.timezone);
  const endAt = form.allDay
    ? dayBoundsInZone(form.endDate, form.timezone).endMs - 1
    : wallClockToEpochMs(form.endDate, form.endTime, form.timezone);
  const rangeInvalid = !Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt < startAt;

  const projectOptions = projects;
  const threadOptions = scheduleProjectId ? threads.filter((t) => t.projectId === scheduleProjectId) : threads;

  const submit = async (): Promise<void> => {
    if (!form.title.trim()) {
      setError("A title is required.");
      return;
    }
    if (rangeInvalid) {
      setError("The end must be at or after the start.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        await api.patchCalendarEvent(editing.id, {
          title: form.title.trim(),
          description: form.description,
          allDay: form.allDay,
          startAt,
          endAt,
          timezone: form.timezone,
          colorToken: form.colorToken,
          reminderMinutes: form.reminderMinutes,
          status: form.status,
        });
      } else {
        await api.createCalendarEvent({
          title: form.title.trim(),
          description: form.description || undefined,
          allDay: form.allDay,
          startAt,
          endAt,
          timezone: form.timezone,
          colorToken: form.colorToken,
          reminderMinutes: form.reminderMinutes,
          ...(withSchedule && schedulePrompt.trim()
            ? {
                schedulePrompt: schedulePrompt.trim(),
                ...(scheduleProjectId ? { projectId: scheduleProjectId } : {}),
                ...(scheduleThreadId ? { threadId: scheduleThreadId } : {}),
              }
            : {}),
        });
      }
      await onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (!editing) return;
    setSaving(true);
    setError(null);
    try {
      await api.deleteCalendarEvent(editing.id, cancelLinkedSchedule && editing.scheduledTaskId !== null);
      await onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent title={editing ? "Edit event" : "New event"} onClose={onClose}>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[13px] font-medium text-[var(--foreground)]">Title</span>
            <Input
              value={form.title}
              onChange={(e) => patch({ title: e.target.value })}
              placeholder="Team standup"
              autoFocus
              aria-label="Event title"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[13px] font-medium text-[var(--foreground)]">Description</span>
            <Textarea
              value={form.description}
              onChange={(e) => patch({ description: e.target.value })}
              rows={2}
              placeholder="Optional notes"
              aria-label="Event description"
            />
          </label>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[var(--foreground)]">All-day</span>
            <Switch
              checked={form.allDay}
              onCheckedChange={(next) => patch({ allDay: next })}
              ariaLabel="All-day event"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-[var(--muted-foreground)]">Starts</span>
              <Input
                type="date"
                value={form.startDate}
                onChange={(e) => patch({ startDate: e.target.value })}
                aria-label="Start date"
              />
              {form.allDay ? null : (
                <Input
                  type="time"
                  value={form.startTime}
                  onChange={(e) => patch({ startTime: e.target.value })}
                  aria-label="Start time"
                  className="mt-1"
                />
              )}
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-[var(--muted-foreground)]">Ends</span>
              <Input
                type="date"
                value={form.endDate}
                onChange={(e) => patch({ endDate: e.target.value })}
                aria-label="End date"
              />
              {form.allDay ? null : (
                <Input
                  type="time"
                  value={form.endTime}
                  onChange={(e) => patch({ endTime: e.target.value })}
                  aria-label="End time"
                  className="mt-1"
                />
              )}
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-[var(--muted-foreground)]">Timezone</span>
              <Select
                value={form.timezone}
                onValueChange={(value) => {
                  if (value) patch({ timezone: value });
                }}
                items={toSelectItems([{ value: form.timezone, label: form.timezone }])}
              >
                <SelectTrigger aria-label="Event timezone">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent listClassName="max-h-64">
                  {zones.map((zone) => (
                    <SelectItem key={zone} value={zone}>
                      {zone}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-[var(--muted-foreground)]">Color</span>
              <Select
                value={form.colorToken}
                onValueChange={(value) => {
                  if (value === "primary" || value === "success" || value === "warning" || value === "destructive" || value === "neutral") {
                    patch({ colorToken: value });
                  }
                }}
                items={toSelectItems(COLOR_TOKENS.map((token) => ({ value: token, label: token })))}
              >
                <SelectTrigger aria-label="Event color">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {COLOR_TOKENS.map((token) => (
                    <SelectItem key={token} value={token}>
                      {token}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-[var(--muted-foreground)]">Reminder</span>
              <Select
                value={form.reminderMinutes === null ? "none" : String(form.reminderMinutes)}
                onValueChange={(value) => {
                  const option = REMINDER_OPTIONS.find((o) => o.value === value);
                  patch({ reminderMinutes: option ? option.minutes : null });
                }}
                items={toSelectItems(REMINDER_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
              >
                <SelectTrigger aria-label="Reminder lead time">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REMINDER_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            {editing ? (
              <label className="flex flex-col gap-1">
                <span className="text-[12px] text-[var(--muted-foreground)]">Status</span>
                <Select
                  value={form.status}
                  onValueChange={(value) => {
                    if (value === "scheduled" || value === "completed" || value === "cancelled") {
                      patch({ status: value });
                    }
                  }}
                  items={toSelectItems(STATUSES.map((status) => ({ value: status, label: status })))}
                >
                  <SelectTrigger aria-label="Event status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STATUSES.map((status) => (
                      <SelectItem key={status} value={status}>
                        {status}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            ) : null}
          </div>

          {/* Optional linked agent prompt (create mode only) — a real scheduled_tasks row. */}
          {!editing ? (
            <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-recessed)] p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[var(--foreground)]">Also schedule agent prompt</div>
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Creates a real one-shot scheduled task that fires when the event starts.
                  </p>
                </div>
                <Switch
                  checked={withSchedule}
                  onCheckedChange={setWithSchedule}
                  ariaLabel="Also schedule agent prompt"
                />
              </div>
              {withSchedule ? (
                <div className="mt-2.5 flex flex-col gap-2">
                  <Textarea
                    value={schedulePrompt}
                    onChange={(e) => setSchedulePrompt(e.target.value)}
                    rows={2}
                    placeholder="Prompt to run at event start…"
                    aria-label="Agent prompt"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <Select
                      value={scheduleProjectId ?? "none"}
                      onValueChange={(value) => {
                        setScheduleProjectId(value === "none" ? null : value);
                        setScheduleThreadId(null);
                      }}
                      items={toSelectItems([
                        { value: "none", label: "No project" },
                        ...projectOptions.map((p) => ({ value: p.id, label: p.name })),
                      ])}
                    >
                      <SelectTrigger aria-label="Prompt project">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No project</SelectItem>
                        {projectOptions.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={scheduleThreadId ?? "none"}
                      onValueChange={(value) => setScheduleThreadId(value === "none" ? null : value)}
                      items={toSelectItems([
                        { value: "none", label: "No thread" },
                        ...threadOptions.map((t) => ({ value: t.id, label: t.title })),
                      ])}
                    >
                      <SelectTrigger aria-label="Prompt thread">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No thread</SelectItem>
                        {threadOptions.map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            {t.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Two-step inline delete confirm (zero window.confirm). */}
          {editing ? (
            confirmDelete ? (
              <div className="rounded-[var(--radius)] border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] p-3">
                <p className="text-[12px] text-[var(--destructive-text)]">Delete this event? This cannot be undone.</p>
                {editing.scheduledTaskId ? (
                  <label className="mt-1.5 flex cursor-pointer items-center gap-2 text-[11px] text-[var(--destructive-text)]">
                    <input
                      type="checkbox"
                      checked={cancelLinkedSchedule}
                      onChange={(e) => setCancelLinkedSchedule(e.target.checked)}
                      className="h-3.5 w-3.5 cursor-pointer accent-[var(--destructive)]"
                    />
                    Also cancel the linked agent prompt
                  </label>
                ) : null}
                <div className="mt-2 flex justify-end gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(false)}>
                    Keep event
                  </Button>
                  <Button variant="destructiveSolid" size="sm" onClick={() => void remove()} disabled={saving}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    <span>Delete event</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex justify-start">
                <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)} className="text-[var(--destructive-text)]">
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  <span>Delete…</span>
                </Button>
              </div>
            )
          ) : null}

          {error ? (
            <p className="text-[12px] text-[var(--destructive-text)]" role="alert">
              {error}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-hairline)] pt-3">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={() => void submit()}
              disabled={saving || rangeInvalid}
              className={cn(rangeInvalid && "opacity-50")}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
              <span>{editing ? "Save changes" : "Create event"}</span>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

