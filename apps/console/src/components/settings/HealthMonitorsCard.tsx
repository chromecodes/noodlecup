import { useCallback, useEffect, useState } from "react";
import { Activity, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../../api.js";
import type { HealthMonitorRecord } from "@noodlecup/domain";
import { formatLatencyMs } from "../../lib/perfFormat.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import { Input } from "../ui/input.js";
import { Switch } from "../ui/switch.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";
import { SettingsEmptyState, SettingsGroup } from "./SettingsPrimitives.js";

interface MonitorFormState {
  name: string;
  url: string;
  expectedStatus: string;
  intervalMs: string;
}

const EMPTY_MONITOR_FORM: MonitorFormState = {
  name: "",
  url: "",
  expectedStatus: "200",
  intervalMs: "60000",
};

/** Fixed, honest interval choices (domain schema clamps to 10s..1h). */
const MONITOR_INTERVAL_OPTIONS = [
  { value: "30000", label: "Every 30 seconds" },
  { value: "60000", label: "Every 1 minute" },
  { value: "300000", label: "Every 5 minutes" },
  { value: "900000", label: "Every 15 minutes" },
  { value: "3600000", label: "Every hour" },
] as const;

/**
 * Endpoint health monitors (priority-dev-tools blueprint D5).
 *
 * Honest by construction: a monitor that has never been checked shows
 * "Not checked yet" (the server keeps last_* NULL until a real check ran),
 * and failures surface the real last error text. Delete is a two-step
 * Dialog — never window.confirm.
 */
export function HealthMonitorsCard() {
  const [monitors, setMonitors] = useState<HealthMonitorRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<MonitorFormState>(EMPTY_MONITOR_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<HealthMonitorRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listHealthMonitors();
      setMonitors(res.ok ? res.data : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setMonitors(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    setFormError(null);
    const name = form.name.trim();
    const url = form.url.trim();
    if (!name || !url) {
      setFormError("Name and URL are required.");
      return;
    }
    const expectedStatus = Number(form.expectedStatus.trim() || "200");
    if (!Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
      setFormError("Expected status must be an HTTP status code (100–599).");
      return;
    }
    const intervalMs = Number(form.intervalMs);
    if (!MONITOR_INTERVAL_OPTIONS.some((o) => o.value === form.intervalMs)) {
      setFormError("Pick a check interval.");
      return;
    }
    setSaving(true);
    try {
      const created = await api.createHealthMonitor({ name, url, expectedStatus, intervalMs });
      setMonitors((prev) => (prev ? [...prev, created] : [created]));
      setAdding(false);
      setForm(EMPTY_MONITOR_FORM);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (monitor: HealthMonitorRecord) => {
    setBusyId(monitor.id);
    setError(null);
    try {
      const updated = await api.patchHealthMonitor(monitor.id, { enabled: !monitor.enabled });
      setMonitors((prev) => (prev ? prev.map((m) => (m.id === updated.id ? updated : m)) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleCheckNow = async (monitor: HealthMonitorRecord) => {
    setCheckingId(monitor.id);
    setError(null);
    try {
      const updated = await api.checkHealthMonitorNow(monitor.id);
      setMonitors((prev) => (prev ? prev.map((m) => (m.id === updated.id ? updated : m)) : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteHealthMonitor(deleteTarget.id);
      setMonitors((prev) => (prev ? prev.filter((m) => m.id !== deleteTarget.id) : prev));
      setDeleteTarget(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <SettingsGroup
      title="Endpoint Health Monitors"
      description="Periodic uptime checks for local or explicitly allowlisted URLs. Results are real measurements — never-checked monitors stay blank instead of guessing."
      divided={false}
      actions={
        <Button
          variant={adding ? "ghost" : "secondary"}
          size="sm"
          onClick={() => (adding ? setAdding(false) : setAdding(true))}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{adding ? "Cancel" : "Add monitor"}</span>
        </Button>
      }
    >
      <div className="space-y-3 p-4">
        {error ? (
          <Alert variant="destructive" className="text-xs">
            {error}
          </Alert>
        ) : null}

        {adding ? (
          <Card className="space-y-3 p-4">
            <div className="text-sm font-medium text-[var(--foreground)]">Add health monitor</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Name</span>
                <Input
                  className="w-full"
                  placeholder="e.g. dev server"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">URL</span>
                <Input
                  className="w-full font-mono text-xs"
                  placeholder="http://127.0.0.1:4317/api/health"
                  value={form.url}
                  onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[var(--muted-foreground)]">Expected status</span>
                <Input
                  className="w-full font-mono text-xs"
                  inputMode="numeric"
                  placeholder="200"
                  value={form.expectedStatus}
                  onChange={(e) => setForm((f) => ({ ...f, expectedStatus: e.target.value }))}
                />
              </label>
              <div className="space-y-1 text-xs">
                <span className="block text-[var(--muted-foreground)]">Check interval</span>
                <Select
                  value={form.intervalMs}
                  onValueChange={(v) => setForm((f) => ({ ...f, intervalMs: v ?? f.intervalMs }))}
                  items={toSelectItems(MONITOR_INTERVAL_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                >
                  <SelectTrigger aria-label="Check interval" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MONITOR_INTERVAL_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="text-[10.5px] text-[var(--subtle-foreground)]">
              Non-loopback URLs are rejected by the server unless remote checks are explicitly enabled
              there — the same SSRF rules as the http_request tool.
            </div>
            {formError ? <div className="text-xs text-[var(--destructive-text)]">{formError}</div> : null}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setAdding(false)}>Cancel</Button>
              <Button variant="default" size="sm" disabled={saving} onClick={() => void handleSave()}>
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                <span>Create monitor</span>
              </Button>
            </div>
          </Card>
        ) : null}

        {loading ? (
          <Card className="flex items-center gap-2 p-6 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading monitors…</span>
          </Card>
        ) : monitors === null ? (
          <SettingsEmptyState
            icon={<Activity />}
            title="Not available on this server yet."
            description="Health monitors ship with a newer Noodlecup server."
          />
        ) : monitors.length === 0 ? (
          <SettingsEmptyState
            icon={<Activity />}
            title="No health monitors yet."
            description="Add a URL to watch — checks run in the background and never fabricate a status."
          />
        ) : (
          <div className="space-y-3">
            {monitors.map((monitor) => {
              const isChecking = checkingId === monitor.id;
              const isBusy = busyId === monitor.id;
              const statusBadge =
                monitor.lastOk === null ? (
                  <Badge variant="muted">Not checked yet</Badge>
                ) : monitor.lastOk ? (
                  <Badge variant="success">
                    {monitor.lastStatus} · {formatLatencyMs(monitor.lastLatencyMs)}
                  </Badge>
                ) : (
                  <Badge
                    variant="destructive"
                    title={monitor.lastError ?? "Check failed"}
                  >
                    {monitor.lastStatus ?? "error"} · {formatLatencyMs(monitor.lastLatencyMs)}
                  </Badge>
                );
              return (
                <Card key={monitor.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-[var(--foreground)]">{monitor.name}</span>
                        {statusBadge}
                        <Badge variant="outline">expects {monitor.expectedStatus}</Badge>
                        {!monitor.enabled ? <Badge variant="muted">paused</Badge> : null}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-[var(--subtle-foreground)]" title={monitor.url}>
                        {monitor.url}
                      </div>
                      {monitor.lastOk === false && monitor.lastError ? (
                        <div className="mt-1 text-[11px] text-[var(--destructive-text)]">{monitor.lastError}</div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Switch
                        checked={monitor.enabled}
                        onCheckedChange={() => void handleToggle(monitor)}
                        disabled={isBusy}
                        ariaLabel={`${monitor.enabled ? "Disable" : "Enable"} ${monitor.name}`}
                      />
                      <Button variant="secondary" size="sm" disabled={isChecking} onClick={() => void handleCheckNow(monitor)}>
                        {isChecking ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>Check now</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete ${monitor.name}`}
                        className="text-[var(--subtle-foreground)] hover:text-[var(--destructive-text)]"
                        onClick={() => setDeleteTarget(monitor)}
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
      </div>

      {/* Two-step delete confirm — never window.confirm */}
      <Dialog open={deleteTarget !== null} onOpenChange={(open) => (open ? null : setDeleteTarget(null))}>
        <DialogContent title={deleteTarget ? `Delete monitor “${deleteTarget.name}”?` : "Delete monitor?"}>
          <DialogDescription className="mb-3">
            This stops background checks for{" "}
            <span className="font-mono text-[var(--foreground)]">{deleteTarget?.url}</span> and removes the
            monitor and its recorded history. This cannot be undone.
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="destructive" size="sm" disabled={deleting} onClick={() => void handleDelete()}>
              {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>Delete monitor</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </SettingsGroup>
  );
}
