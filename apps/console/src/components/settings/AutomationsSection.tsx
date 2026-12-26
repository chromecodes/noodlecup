import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  GitPullRequest,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  Zap,
} from "lucide-react";
import { api } from "../../api.js";
import type { ScheduledTaskRecord } from "../../lib/connectionsTypes.js";
import { describeSchedule, formatTimestamp, validateCronExpression } from "../../lib/cronLabel.js";
import type { PrWatchRecord } from "../../lib/phaseT9Types.js";
import { cn } from "../../lib/cn.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Input, Textarea } from "../ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

const MODE_OPTIONS = [
  { value: "recurring", label: "Recurring (cron)" },
  { value: "onetime", label: "One-time" },
] as const;

type ScheduleMode = (typeof MODE_OPTIONS)[number]["value"];

interface ScheduleFormState {
  name: string;
  mode: ScheduleMode;
  cron: string;
  runAtLocal: string; // datetime-local value
  prompt: string;
  projectId: string;
  threadId: string;
}

const EMPTY_FORM: ScheduleFormState = {
  name: "",
  mode: "recurring",
  cron: "0 9 * * *",
  runAtLocal: "",
  prompt: "",
  projectId: "",
  threadId: "",
};

/** Convert a `datetime-local` value to epoch ms (invalid/empty → null). */
function localToEpoch(value: string): number | null {
  if (!value.trim()) return null;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : null;
}

/** Convert epoch ms back to a `datetime-local` input value (or ""). */
function epochToLocal(ts: number | null): string {
  if (ts === null || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Settings → Automations (Phase T4–T7 blueprint §4.3): scheduled prompts —
 * recurring cron or one-time runs — with live cron validation, human-readable
 * schedule labels, run-now, enable/disable, and delete. Phase T9.3 adds the
 * Watched PRs card (PR watch push wakeups). Missing Track A endpoints degrade
 * to a calm notice.
 */
export function AutomationsSection({ onOpenThread }: { onOpenThread?: (threadId: string) => void } = {}) {
  const [tasks, setTasks] = useState<ScheduledTaskRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // ---- Phase T9.3: Watched PRs ----
  const [watches, setWatches] = useState<PrWatchRecord[] | null>(null);
  const [watchesLoading, setWatchesLoading] = useState(true);
  const [watchBusyId, setWatchBusyId] = useState<string | null>(null);

  const loadWatches = useCallback(async () => {
    setWatchesLoading(true);
    try {
      const res = await api.listPrWatches();
      setWatches(res.ok ? res.data : null);
    } catch {
      setWatches(null);
    } finally {
      setWatchesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWatches();
  }, [loadWatches]);

  const handleUnwatch = async (watch: PrWatchRecord) => {
    setWatchBusyId(watch.id);
    try {
      await api.deletePrWatch(watch.id);
      await loadWatches();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWatchBusyId(null);
    }
  };

  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ScheduleFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listSchedules();
      setTasks(res.ok ? res.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setTasks(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const cronCheck = useMemo(
    () => (form.mode === "recurring" && form.cron.trim() ? validateCronExpression(form.cron) : null),
    [form.mode, form.cron],
  );

  const startAdd = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
    setFormError(null);
    setAdding(true);
  };

  const startEdit = (task: ScheduledTaskRecord) => {
    setForm({
      name: task.name,
      mode: task.runAt !== null ? "onetime" : "recurring",
      cron: task.cronExpression ?? "0 9 * * *",
      runAtLocal: epochToLocal(task.runAt),
      prompt: task.prompt,
      projectId: task.projectId ?? "",
      threadId: task.threadId ?? "",
    });
    setEditingId(task.id);
    setFormError(null);
    setAdding(true);
  };

  const handleSave = async () => {
    setFormError(null);
    const name = form.name.trim();
    const prompt = form.prompt.trim();
    if (!name || !prompt) {
      setFormError("Name and prompt are required.");
      return;
    }
    let cronExpression: string | null = null;
    let runAt: number | null = null;
    if (form.mode === "recurring") {
      const check = validateCronExpression(form.cron);
      if (!check.ok) {
        setFormError(check.error ?? "Invalid cron expression.");
        return;
      }
      cronExpression = form.cron.trim();
    } else {
      runAt = localToEpoch(form.runAtLocal);
      if (runAt === null) {
        setFormError("Pick a date and time for the one-time run.");
        return;
      }
    }
    const body = {
      name,
      prompt,
      cronExpression,
      runAt,
      ...(form.projectId.trim() ? { projectId: form.projectId.trim() } : {}),
      ...(form.threadId.trim() ? { threadId: form.threadId.trim() } : {}),
    };
    setSaving(true);
    try {
      if (editingId) {
        const updated = await api.patchSchedule(editingId, body);
        setTasks((prev) => (prev ? prev.map((t) => (t.id === updated.id ? updated : t)) : prev));
      } else {
        const created = await api.createSchedule(body);
        setTasks((prev) => (prev ? [...prev, created] : [created]));
      }
      setAdding(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (task: ScheduledTaskRecord) => {
    setBusyId(task.id);
    setError(null);
    try {
      const updated = await api.patchSchedule(task.id, { enabled: !task.enabled });
      setTasks((prev) => (prev ? prev.map((t) => (t.id === updated.id ? updated : t)) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (task: ScheduledTaskRecord) => {
    setBusyId(task.id);
    setError(null);
    try {
      await api.deleteSchedule(task.id);
      setTasks((prev) => (prev ? prev.filter((t) => t.id !== task.id) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (task: ScheduledTaskRecord) => {
    setBusyId(task.id);
    setError(null);
    try {
      await api.runScheduleNow(task.id);
      await load(); // refresh last-run status honestly from the server
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[var(--muted-foreground)]">
          Scheduled prompts run by the server scheduler — recurring cron expressions or one-time runs.
        </p>
        <Button variant={adding ? "ghost" : "secondary"} size="sm" onClick={() => (adding ? setAdding(false) : startAdd())}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{adding ? "Cancel" : "New automation"}</span>
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive" className="text-xs">
          {error}
        </Alert>
      ) : null}

      {adding ? (
        <Card className="space-y-3 p-4">
          <div className="text-sm font-medium text-[var(--foreground)]">
            {editingId ? "Edit automation" : "New automation"}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-[var(--muted-foreground)]">Name</span>
              <Input className="w-full" placeholder="e.g. morning digest" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </label>
            <div className="space-y-1 text-xs">
              <span className="block text-[var(--muted-foreground)]">Mode</span>
              <Select
                value={form.mode}
                onValueChange={(v) => setForm((f) => ({ ...f, mode: v === "onetime" ? "onetime" : "recurring" }))}
                items={toSelectItems(MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
              >
                <SelectTrigger aria-label="Schedule mode" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MODE_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {form.mode === "recurring" ? (
            <div className="space-y-1 text-xs">
              <label className="block space-y-1">
                <span className="text-[var(--muted-foreground)]">Cron expression (minute hour day-of-month month day-of-week)</span>
                <Input
                  className="w-full font-mono text-xs"
                  placeholder="*/5 * * * *"
                  value={form.cron}
                  onChange={(e) => setForm((f) => ({ ...f, cron: e.target.value }))}
                />
              </label>
              {cronCheck ? (
                cronCheck.ok ? (
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--success)]">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    <span>{describeSchedule(form.cron, null)}</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--destructive-text)]">
                    <AlertCircle className="h-3 w-3" aria-hidden="true" />
                    <span>{cronCheck.error}</span>
                  </div>
                )
              ) : null}
            </div>
          ) : (
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--muted-foreground)]">Run at</span>
              <Input
                className="w-full font-mono text-xs"
                type="datetime-local"
                value={form.runAtLocal}
                onChange={(e) => setForm((f) => ({ ...f, runAtLocal: e.target.value }))}
              />
            </label>
          )}

          <label className="block space-y-1 text-xs">
            <span className="text-[var(--muted-foreground)]">Prompt</span>
            <Textarea
              rows={3}
              className="w-full text-xs"
              placeholder="What should the agent do when this fires?…"
              value={form.prompt}
              onChange={(e) => setForm((f) => ({ ...f, prompt: e.target.value }))}
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-[var(--muted-foreground)]">Project id (optional)</span>
              <Input className="w-full font-mono text-xs" placeholder="leave blank for none" value={form.projectId} onChange={(e) => setForm((f) => ({ ...f, projectId: e.target.value }))} />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-[var(--muted-foreground)]">Thread id (optional)</span>
              <Input className="w-full font-mono text-xs" placeholder="post the prompt into this thread" value={form.threadId} onChange={(e) => setForm((f) => ({ ...f, threadId: e.target.value }))} />
            </label>
          </div>

          {formError ? <div className="text-xs text-[var(--destructive-text)]">{formError}</div> : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => { setAdding(false); setEditingId(null); }}>Cancel</Button>
            <Button
              variant="default"
              size="sm"
              disabled={saving || (form.mode === "recurring" && cronCheck !== null && !cronCheck.ok)}
              onClick={() => void handleSave()}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              <span>Save automation</span>
            </Button>
          </div>
        </Card>
      ) : null}

      {loading ? (
        <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading automations…</span>
        </Card>
      ) : tasks === null ? (
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          <CalendarClock className="mx-auto mb-2 h-5 w-5" aria-hidden="true" />
          <p>Not available on this server yet.</p>
          <p className="mt-1">The scheduler ships with a newer Noodlecup server.</p>
        </Card>
      ) : tasks.length === 0 ? (
        <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
          No automations yet. Schedule a recurring digest, a nightly audit, or a one-time prompt.
        </Card>
      ) : (
        <div className="space-y-3">
          {tasks.map((task) => {
            const isBusy = busyId === task.id;
            return (
              <Card key={task.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CalendarClock className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                      <span className="text-sm font-medium text-[var(--foreground)]">{task.name}</span>
                      <Badge variant="outline">{describeSchedule(task.cronExpression, task.runAt)}</Badge>
                      <Badge variant={task.enabled ? "success" : "muted"}>{task.enabled ? "Enabled" : "Disabled"}</Badge>
                      {task.lastStatus ? (
                        <Badge variant={task.lastStatus === "ok" ? "success" : "destructive"}>
                          {task.lastStatus === "ok" ? (
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <AlertCircle className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>last run {task.lastStatus}</span>
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs text-[var(--muted-foreground)]">{task.prompt}</p>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--subtle-foreground)]">
                      {task.lastRunAt !== null ? <span>Last ran {formatTimestamp(task.lastRunAt)}</span> : <span>Never run</span>}
                      {task.nextRunAt !== null ? <span>Next {formatTimestamp(task.nextRunAt)}</span> : null}
                      {task.threadId ? <span className="font-mono">thread {task.threadId.slice(0, 8)}</span> : null}
                    </div>
                    {task.lastStatus === "error" && task.lastError ? (
                      <div className="mt-1.5 rounded-md border border-[var(--surface-destructive-border)] bg-[var(--surface-destructive)] px-2.5 py-1.5 text-[11px] text-[var(--destructive-text)]">
                        {task.lastError}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button variant="secondary" size="sm" disabled={isBusy} onClick={() => void handleRunNow(task)}>
                      {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Zap className="h-3.5 w-3.5" aria-hidden="true" />}
                      <span>Run now</span>
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Edit ${task.name}`} onClick={() => startEdit(task)}>
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={task.enabled}
                      aria-label={`${task.enabled ? "Disable" : "Enable"} ${task.name}`}
                      disabled={isBusy}
                      onClick={() => void handleToggle(task)}
                      className={cn(
                        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50",
                        task.enabled ? "bg-[var(--primary)]" : "bg-[var(--surface-recessed)]",
                      )}
                    >
                      <span
                        className={cn(
                          "inline-block h-3.5 w-3.5 rounded-full bg-[var(--foreground)] transition-transform",
                          task.enabled ? "translate-x-[18px]" : "translate-x-[2px]",
                        )}
                      />
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={isBusy}
                      aria-label={`Delete ${task.name}`}
                      className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                      onClick={() => void handleDelete(task)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* ================= Phase T9.3: Watched PRs ================= */}
      <section className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--foreground)]">
            <GitPullRequest className="h-4 w-4 text-[var(--muted-foreground)]" aria-hidden="true" />
            Watched PRs
          </h2>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            Pull requests the server watches for checks, comments, reviews, conflicts, merge, and close —
            state changes wake the linked thread.
          </p>
        </div>

        {watchesLoading ? (
          <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading PR watches…</span>
          </Card>
        ) : watches === null ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            <p>Not available on this server yet.</p>
            <p className="mt-1">The PR watcher ships with a newer Noodlecup server.</p>
          </Card>
        ) : watches.length === 0 ? (
          <Card className="p-6 text-center text-xs text-[var(--subtle-foreground)]">
            No PR watches yet — start one from the Git Diff tab of a thread.
          </Card>
        ) : (
          <div className="space-y-3">
            {watches.map((watch) => (
              <Card key={watch.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <GitPullRequest className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                      {watch.url ? (
                        <a
                          href={watch.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="truncate font-mono text-sm font-medium text-[var(--foreground)] hover:text-[var(--primary)] hover:underline"
                          title={watch.url}
                        >
                          {watch.repository}#{watch.prNumber}
                        </a>
                      ) : (
                        <span className="truncate font-mono text-sm font-medium text-[var(--foreground)]">
                          {watch.repository}#{watch.prNumber}
                        </span>
                      )}
                      <Badge variant={watch.status === "watching" ? "success" : watch.status === "paused" ? "warning" : "muted"}>
                        {watch.status}
                      </Badge>
                      <Badge variant="outline">until {watch.untilState === "merged" ? "merged" : "checks finish"}</Badge>
                      {watch.lastChecksState ? (
                        <Badge
                          variant={
                            watch.lastChecksState === "pass"
                              ? "success"
                              : watch.lastChecksState === "fail"
                                ? "destructive"
                                : "muted"
                          }
                        >
                          checks: {watch.lastChecksState}
                        </Badge>
                      ) : null}
                      {watch.lastMergeable === false ? <Badge variant="destructive">conflict</Badge> : null}
                      {watch.lastPrState ? <Badge variant="muted">{watch.lastPrState.toLowerCase()}</Badge> : null}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--subtle-foreground)]">
                      {watch.lastCheckedAt !== null ? <span>Last checked {formatTimestamp(watch.lastCheckedAt)}</span> : <span>Never checked</span>}
                      {watch.lastReviewCount !== null ? <span>{watch.lastReviewCount} reviews</span> : null}
                      {watch.lastCommentCount !== null ? <span>{watch.lastCommentCount} comments</span> : null}
                      {watch.threadId ? <span className="font-mono">thread {watch.threadId.slice(0, 8)}</span> : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {watch.threadId ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!onOpenThread}
                        title={onOpenThread ? "Open the watched thread" : "Open a thread from the sidebar first"}
                        onClick={() => { if (watch.threadId && onOpenThread) onOpenThread(watch.threadId); }}
                      >
                        <span>Open thread</span>
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={watchBusyId === watch.id}
                      aria-label={`Unwatch ${watch.repository}#${watch.prNumber}`}
                      className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                      onClick={() => void handleUnwatch(watch)}
                    >
                      {watchBusyId === watch.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
