import { useEffect, useMemo, useState } from "react";
import {
  PermissionModeSchema,
  WorkspaceModeSchema,
  defaultThreadSettings,
  type PermissionMode,
  type ProfileDiscovery,
  type ProfileRecord,
  type ThreadSettings as ServerThreadSettings,
  type WorkspaceMode,
} from "@noodlecup/domain";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../../api.js";
import {
  SNOOZE_RULE_KIND_OPTIONS,
  SNOOZE_WEEKDAYS,
  buildLiveModelOptions,
  clampInactiveDays,
  clampSnoozeHours,
  formatSnoozeMenuSummary,
  nextSnoozeRuleId,
  permissionModeLabel,
  resolveSnoozeOptions,
  workspaceModeLabel,
  type SnoozeRule,
  type SnoozeRuleKind,
} from "../../lib/threadSettings.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Input } from "../ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";
import { SettingsSwitchRow } from "./SettingsSwitchRow.js";
import { ThreadImportSection } from "./threads/ThreadImportSection.js";

export interface ThreadsSectionProps {
  profiles: ProfileRecord[];
  discoveries?: Record<string, ProfileDiscovery>;
  onDataChanged?: () => void | Promise<void>;
  onOpenThread?: (threadId: string) => void;
  threadSettings?: ServerThreadSettings;
  onUpdateThreadSettings?: (next: ServerThreadSettings) => void | Promise<unknown>;
}

/**
 * Settings → Threads: server-persisted project/thread defaults, editable snooze
 * menu rules with live scheduling & duplicate/past validation, usage-limit &
 * auto-settle policies, text generation defaults, and the local session importer.
 */
export function ThreadsSection({
  profiles,
  discoveries,
  onDataChanged,
  onOpenThread,
  threadSettings: controlledSettings,
  onUpdateThreadSettings,
}: ThreadsSectionProps) {
  const [localSettings, setLocalSettings] = useState<ServerThreadSettings>(() => controlledSettings ?? defaultThreadSettings());
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const settings = controlledSettings ?? localSettings;

  useEffect(() => {
    if (controlledSettings) {
      setLocalSettings(controlledSettings);
      return;
    }
    let cancelled = false;
    void api
      .threadSettings()
      .then((s) => {
        if (!cancelled) setLocalSettings(s);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [controlledSettings]);

  const update = (patch: Partial<ServerThreadSettings>) => {
    const next: ServerThreadSettings = { ...settings, ...patch };
    setLocalSettings(next);
    setSaveState("saving");
    const persist = onUpdateThreadSettings
      ? Promise.resolve(onUpdateThreadSettings(next))
      : api.updateThreadSettings(next);
    void persist
      .then(() => setSaveState("saved"))
      .catch(() => setSaveState("error"));
  };

  const liveModels = useMemo(() => buildLiveModelOptions(profiles, discoveries), [profiles, discoveries]);
  const modelSelectItems = useMemo(
    () =>
      toSelectItems([
        { value: "", label: "Profile / auto default" },
        ...liveModels.map((m) => ({ value: m.value, label: m.label })),
      ]),
    [liveModels],
  );
  const fallbackModelItems = useMemo(
    () =>
      toSelectItems([
        { value: "", label: "None" },
        ...liveModels.map((m) => ({ value: m.value, label: m.label })),
      ]),
    [liveModels],
  );
  const textGenModelItems = useMemo(
    () =>
      toSelectItems([
        { value: "", label: "Auto / default" },
        ...liveModels.map((m) => ({ value: m.value, label: m.label })),
      ]),
    [liveModels],
  );

  const permissionItems = useMemo(
    () =>
      toSelectItems(
        PermissionModeSchema.options.map((mode) => ({
          value: mode,
          label: permissionModeLabel(mode),
        })),
      ),
    [],
  );

  const workspaceItems = useMemo(
    () =>
      toSelectItems(
        WorkspaceModeSchema.options.map((mode) => ({
          value: mode,
          label: workspaceModeLabel(mode),
        })),
      ),
    [],
  );

  const resolvedSnooze = useMemo(() => resolveSnoozeOptions(settings.snoozeOptions), [settings.snoozeOptions]);
  const snoozeSummary = useMemo(() => formatSnoozeMenuSummary(resolvedSnooze), [resolvedSnooze]);

  const updateSnoozeRule = (id: string, patch: Partial<SnoozeRule>) => {
    const next = settings.snoozeOptions.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule));
    update({ snoozeOptions: next });
  };

  const addSnoozeRule = () => {
    const newRule: SnoozeRule = {
      id: nextSnoozeRuleId(settings.snoozeOptions),
      kind: "after_hours",
      hours: 2,
      time: "09:00",
      weekday: 1,
    };
    update({ snoozeOptions: [...settings.snoozeOptions, newRule] });
  };

  const removeSnoozeRule = (id: string) => {
    if (settings.snoozeOptions.length <= 1) return;
    update({ snoozeOptions: settings.snoozeOptions.filter((r) => r.id !== id) });
  };

  return (
    <div className="space-y-6">
      {/* 1. New projects */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-medium text-[var(--foreground)]">New projects</h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Starting folder and clone layout used when adding or cloning repositories.
            </p>
          </div>
          {saveState === "saving" ? (
            <Badge variant="muted">Saving…</Badge>
          ) : saveState === "error" ? (
            <Badge variant="warning">Save failed</Badge>
          ) : saveState === "saved" ? (
            <Badge variant="success">Synced</Badge>
          ) : null}
        </div>

        <div className="mt-4 space-y-3 divide-y divide-[var(--border-hairline)]">
          <div className="pb-3">
            <label htmlFor="project-start-dir" className="text-[13px] font-medium text-[var(--foreground)]">
              Add project starts in
            </label>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Initial path for the Add Project browser and repository clones. Leave empty to use <code className="font-mono">~/</code>.
            </p>
            <Input
              id="project-start-dir"
              value={settings.projectStartDir}
              onChange={(e) => update({ projectStartDir: e.target.value })}
              placeholder="~/"
              className="mt-2 max-w-md font-mono text-xs"
            />
          </div>

          <SettingsSwitchRow
            label="Clone into host folders"
            description="Clone repositories into <base>/<host>/<owner>/<repo> under the folder above (like ghq)."
            checked={settings.cloneIntoHostFolders}
            onChange={(cloneIntoHostFolders) => update({ cloneIntoHostFolders })}
          />
        </div>
      </Card>

      {/* 2. New threads */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-medium text-[var(--foreground)]">New threads</h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Defaults applied automatically whenever a new thread is created.
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="mb-1 text-[13px] font-medium text-[var(--foreground)]">Model</div>
            <Select
              value={settings.defaultModel}
              onValueChange={(v) => update({ defaultModel: v || "" })}
              items={modelSelectItems}
            >
              <SelectTrigger aria-label="Default model" className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">Profile / auto default</SelectItem>
                {liveModels.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    <span className="truncate">{m.label}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1 text-[11px] text-[var(--subtle-foreground)]">
              {liveModels.length > 0
                ? "Populated from live discovered provider models."
                : "No discovered models yet — refresh Providers to load models."}
            </p>
          </div>

          <div>
            <div className="mb-1 text-[13px] font-medium text-[var(--foreground)]">Fallback model</div>
            <Select
              value={settings.fallbackModel}
              onValueChange={(v) => update({ fallbackModel: v || "" })}
              items={fallbackModelItems}
            >
              <SelectTrigger aria-label="Fallback model" className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">None</SelectItem>
                {liveModels.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    <span className="truncate">{m.label}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1 text-[11px] text-[var(--subtle-foreground)]">
              Automatically switches and retries once when a turn hits a rate or usage limit.
            </p>
          </div>

          <div>
            <div className="mb-1 text-[13px] font-medium text-[var(--foreground)]">Permissions</div>
            <Select
              value={settings.defaultPermissionMode}
              onValueChange={(v) => {
                const parsed = PermissionModeSchema.safeParse(v);
                if (parsed.success) update({ defaultPermissionMode: parsed.data as PermissionMode });
              }}
              items={permissionItems}
            >
              <SelectTrigger aria-label="Default permissions" className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PermissionModeSchema.options.map((mode) => (
                  <SelectItem key={mode} value={mode}>{permissionModeLabel(mode)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1 text-[11px] text-[var(--subtle-foreground)]">
              From <code className="font-mono">PermissionModeSchema</code>.
            </p>
          </div>

          <div>
            <div className="mb-1 text-[13px] font-medium text-[var(--foreground)]">Workspace</div>
            <Select
              value={settings.defaultWorkspaceMode}
              onValueChange={(v) => {
                const parsed = WorkspaceModeSchema.safeParse(v);
                if (parsed.success) update({ defaultWorkspaceMode: parsed.data as WorkspaceMode });
              }}
              items={workspaceItems}
            >
              <SelectTrigger aria-label="Default workspace" className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WorkspaceModeSchema.options.map((mode) => (
                  <SelectItem key={mode} value={mode}>{workspaceModeLabel(mode)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1 text-[11px] text-[var(--subtle-foreground)]">
              Default workspace mode applied to new threads.
            </p>
          </div>
        </div>
      </Card>

      {/* 3. Snooze */}
      <Card className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-medium text-[var(--foreground)]">Snooze</h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Configure snooze presets sorted soonest-first. Duplicate or past-today times are flagged automatically.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={addSnoozeRule}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add option
          </Button>
        </div>

        <div className="mt-3 space-y-2">
          {resolvedSnooze.map((entry) => {
            const { rule } = entry;
            return (
              <div
                key={rule.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-2"
              >
                <div className="w-[144px]">
                  <Select
                    value={rule.kind}
                    onValueChange={(v) => {
                      if (v === "after_hours" || v === "today_at" || v === "tomorrow_at" || v === "weekday_at") {
                        updateSnoozeRule(rule.id, { kind: v as SnoozeRuleKind });
                      }
                    }}
                    items={toSelectItems(SNOOZE_RULE_KIND_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
                  >
                    <SelectTrigger aria-label="Snooze rule type" className="py-1 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SNOOZE_RULE_KIND_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {rule.kind === "after_hours" ? (
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="number"
                      min={1}
                      max={168}
                      value={rule.hours}
                      aria-label="Snooze hours"
                      onChange={(e) => updateSnoozeRule(rule.id, { hours: clampSnoozeHours(e.target.value) })}
                      className="w-20 py-1 text-xs"
                    />
                    <span className="text-xs text-[var(--muted-foreground)]">
                      {rule.hours === 1 ? "hour" : "hours"}
                    </span>
                  </div>
                ) : (
                  <>
                    {rule.kind === "weekday_at" ? (
                      <div className="w-[90px]">
                        <Select
                          value={String(rule.weekday)}
                          onValueChange={(v) => updateSnoozeRule(rule.id, { weekday: Number(v) })}
                          items={toSelectItems(SNOOZE_WEEKDAYS.map((day, idx) => ({ value: String(idx), label: day })))}
                        >
                          <SelectTrigger aria-label="Snooze weekday" className="py-1 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {SNOOZE_WEEKDAYS.map((day, idx) => (
                              <SelectItem key={day} value={String(idx)}>{day}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                    <Input
                      type="time"
                      value={rule.time}
                      aria-label="Snooze time"
                      onChange={(e) => updateSnoozeRule(rule.id, { time: e.target.value || "09:00" })}
                      className="w-[110px] py-1 text-xs"
                    />
                  </>
                )}

                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  <Badge variant={entry.warning ? "warning" : "muted"}>
                    {entry.label}
                    {rule.kind !== "weekday_at" && rule.kind !== "today_at" ? ` · ${entry.timeHint}` : ""}
                  </Badge>
                  {entry.warning ? <Badge variant="warning">{entry.warning}</Badge> : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeSnoozeRule(rule.id)}
                    disabled={settings.snoozeOptions.length <= 1}
                    aria-label={`Remove snooze option ${entry.label}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>

        <p className="mt-3 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2.5 py-1.5 text-[11px] text-[var(--muted-foreground)]">
          {snoozeSummary}
        </p>
      </Card>

      {/* 4. Usage limits */}
      <Card className="p-4">
        <div>
          <h2 className="text-sm font-medium text-[var(--foreground)]">Usage limits</h2>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            How threads react when a provider hits rate or usage limits.
          </p>
        </div>

        <div className="mt-2 divide-y divide-[var(--border-hairline)]">
          <SettingsSwitchRow
            label="Resume after usage limits"
            description="Auto-resume threads when usage limits reset. Cancellable per thread."
            checked={settings.resumeAfterUsageLimits}
            onChange={(resumeAfterUsageLimits) => update({ resumeAfterUsageLimits })}
          />
          <SettingsSwitchRow
            label="Snooze until limits reset"
            description="Snooze threads until usage limits reset; enable auto-resume to continue the agent after reset."
            checked={settings.snoozeUntilLimitsReset}
            onChange={(snoozeUntilLimitsReset) => update({ snoozeUntilLimitsReset })}
          />
        </div>
      </Card>

      {/* 5. Auto-settle */}
      <Card className="p-4">
        <div>
          <h2 className="text-sm font-medium text-[var(--foreground)]">Auto-settle</h2>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            Automatically settle merged or inactive sidebar threads. New activity un-settles them.
          </p>
        </div>

        <div className="mt-2 divide-y divide-[var(--border-hairline)]">
          <SettingsSwitchRow
            label="Auto-settle merged threads"
            description="Settle a thread when its pull request merges. Closed PRs still settle automatically."
            checked={settings.autoSettleMerged}
            onChange={(autoSettleMerged) => update({ autoSettleMerged })}
          />
          <SettingsSwitchRow
            label="Auto-settle inactive threads"
            description="Sidebar threads with no activity for the duration below settle automatically."
            checked={settings.autoSettleInactive}
            onChange={(autoSettleInactive) => update({ autoSettleInactive })}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <label htmlFor="auto-settle-days" className="text-[13px] font-medium text-[var(--foreground)]">
                Days of inactivity before auto-settle
              </label>
              <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                Integer between 1 and 365 days. Any new activity un-settles automatically.
              </p>
            </div>
            <Input
              id="auto-settle-days"
              type="number"
              min={1}
              max={365}
              value={settings.autoSettleInactiveDays}
              onChange={(e) => update({ autoSettleInactiveDays: clampInactiveDays(e.target.value) })}
              className="w-24 text-xs"
            />
          </div>
          <SettingsSwitchRow
            label="Keep threads with a PR"
            description="Inactivity does not settle threads with an open pull request. Merge or close still do."
            checked={settings.keepThreadsWithPr}
            onChange={(keepThreadsWithPr) => update({ keepThreadsWithPr })}
          />
        </div>
      </Card>

      {/* 6. Text generation */}
      <Card className="p-4">
        <div>
          <h2 className="text-sm font-medium text-[var(--foreground)]">Text generation</h2>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            Model and suggestions used for thread titles and next-prompt predictions.
          </p>
        </div>

        <div className="mt-3 space-y-3 divide-y divide-[var(--border-hairline)]">
          <div className="pb-3">
            <div className="mb-1 text-[13px] font-medium text-[var(--foreground)]">Text generation model</div>
            <p className="mb-2 text-xs text-[var(--muted-foreground)]">
              Model used for thread titles and other generated text.
            </p>
            <Select
              value={settings.textGenerationModel}
              onValueChange={(v) => update({ textGenerationModel: v || "" })}
              items={textGenModelItems}
            >
              <SelectTrigger aria-label="Text generation model" className="max-w-md text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">Auto / default</SelectItem>
                {liveModels.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    <span className="truncate">{m.label}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <SettingsSwitchRow
            label="Suggest next prompt"
            description="Show a predicted next message in an empty composer after an idle turn completes."
            note="Press Tab to accept the inline suggestion into the composer."
            checked={settings.suggestNextPrompt}
            onChange={(suggestNextPrompt) => update({ suggestNextPrompt })}
          />
        </div>
      </Card>

      {/* 7. Redesigned local thread/session importer */}
      <ThreadImportSection onDataChanged={onDataChanged} {...(onOpenThread ? { onOpenThread } : {})} />
    </div>
  );
}
