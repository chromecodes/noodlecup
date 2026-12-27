import { useCallback, useEffect, useMemo, useState } from "react";
import { NOODLECUP_VERSION } from "@noodlecup/domain";
import { ArrowUpCircle, Bell, CheckCircle2, Info, Loader2, XCircle } from "lucide-react";
import { api, type HarnessUpdateResult, type HarnessVersionInfo } from "../../api.js";
import { readAutoUpdateCheckPref, writeAutoUpdateCheckPref } from "../../lib/prefs.js";
import { summarizeUpdates } from "../../lib/updates.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { SettingsGroup, SettingsRow } from "./SettingsPrimitives.js";
import { SettingsSwitchRow } from "./SettingsSwitchRow.js";

/**
 * Unified Updates view:
 * - Single overall updater (`POST /api/harnesses/update-all`) replacing
 *   separate manual check & per-harness update buttons.
 * - Automatic background check triggered on mount and window focus when
 *   enabled, driven strictly by real harness update notifications.
 */
export function UpdatesSection() {
  const [autoCheck, setAutoCheck] = useState<boolean>(() => readAutoUpdateCheckPref());
  const [harnesses, setHarnesses] = useState<HarnessVersionInfo[] | null>(null);
  const [checking, setChecking] = useState(true);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [updatingAll, setUpdatingAll] = useState(false);
  const [batchResults, setBatchResults] = useState<HarnessUpdateResult[] | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);

  const runCheck = useCallback(async () => {
    setChecking(true);
    setLoadError(null);
    try {
      const res = await api.harnessVersions();
      setHarnesses(res.ok && Array.isArray(res.data) ? res.data : null);
      setLastCheckedAt(Date.now());
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
      setHarnesses(null);
    } finally {
      setChecking(false);
    }
  }, []);

  // Automatic initial check on mount when enabled (or single read so version info stays honest).
  useEffect(() => {
    if (!autoCheck) {
      setChecking(false);
      return;
    }
    void runCheck();
  }, [autoCheck, runCheck]);

  // Automatic re-check when returning to the app window.
  useEffect(() => {
    if (!autoCheck) return;
    const onFocus = () => {
      void runCheck();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [autoCheck, runCheck]);

  const toggleAutoCheck = () => {
    setAutoCheck((prev) => {
      const next = !prev;
      writeAutoUpdateCheckPref(next);
      return next;
    });
  };

  const summary = useMemo(() => summarizeUpdates(harnesses), [harnesses]);

  const handleUpdateAll = async () => {
    setUpdatingAll(true);
    setBatchError(null);
    setBatchResults(null);
    try {
      const res = await api.updateAllHarnesses();
      setBatchResults(res.results);
      if (autoCheck) await runCheck();
    } catch (e) {
      setBatchError(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdatingAll(false);
    }
  };

  const displayNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of harnesses ?? []) map.set(h.harnessId, h.displayName);
    return map;
  }, [harnesses]);

  return (
    <div className="space-y-6">
      <SettingsGroup
        title="Harness updates"
        description="One updater for every installed harness, driven by real update notifications."
        actions={
          <>
            <span className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--surface-recessed)] px-2 py-0.5 font-mono text-[11px] text-[var(--foreground)]">
              v{NOODLECUP_VERSION}
            </span>
            <Button
              variant="default"
              size="sm"
              disabled={updatingAll || (harnesses !== null && summary.updatableCount === 0)}
              onClick={() => void handleUpdateAll()}
            >
              {updatingAll ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ArrowUpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{updatingAll ? "Updating…" : "Update all"}</span>
            </Button>
          </>
        }
      >
        <SettingsRow
          title="Status"
          meta={
            summary.updatesAvailableCount > 0 ? (
              <Badge variant="warning">
                <Bell className="mr-1 h-3 w-3" aria-hidden="true" />
                {summary.updatesAvailableCount} update {summary.updatesAvailableCount === 1 ? "notice" : "notices"}
              </Badge>
            ) : null
          }
          actions={
            <span className="text-xs text-[var(--muted-foreground)]" aria-live="polite">
              {checking
                ? "Checking harness update notifications…"
                : !autoCheck && harnesses === null
                  ? "Automatic update checks are paused."
                  : summary.statusLabel}
              {!checking && lastCheckedAt
                ? ` · Last checked ${new Date(lastCheckedAt).toLocaleTimeString()}`
                : ""}
            </span>
          }
        />

        <SettingsSwitchRow
          label="Automatic update check"
          description="Watches harness update notifications when opening Updates or returning to the app."
          checked={autoCheck}
          onChange={toggleAutoCheck}
        />

        {loadError || batchError ? (
          <SettingsRow
            title="Update errors"
            actions={
              <span className="text-xs text-[var(--destructive-text)]">{loadError ?? batchError}</span>
            }
          />
        ) : null}

        {summary.notifiedHarnesses.length > 0 ? (
          <SettingsRow
            title="Harness update notifications"
            actions={
              <div className="max-w-md space-y-1 text-right text-[11px] text-[var(--muted-foreground)]">
                {summary.notifiedHarnesses.map((h) => (
                  <div key={h.harnessId}>
                    <span className="font-medium text-[var(--foreground)]">{h.displayName}</span>
                    {h.version && h.latestVersion ? ` (${h.version} → ${h.latestVersion})` : ""}
                    {h.updateNotice ? `: ${h.updateNotice}` : ""}
                  </div>
                ))}
              </div>
            }
          />
        ) : null}

        {harnesses && harnesses.some((h) => h.installed) ? (
          <SettingsRow
            title="Installed harnesses"
            actions={
              <div className="flex max-w-md flex-wrap justify-end gap-1.5">
                {harnesses
                  .filter((h) => h.installed)
                  .map((h) => (
                    <span
                      key={h.harnessId}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-recessed)] px-2 py-1 text-[11px] text-[var(--muted-foreground)]"
                      title={h.canUpdate ? h.updateHint : `Manual update: ${h.updateHint}`}
                    >
                      <span className="font-medium text-[var(--foreground)]">{h.displayName}</span>
                      <span className="font-mono">{h.version ?? "unknown"}</span>
                    </span>
                  ))}
              </div>
            }
          />
        ) : null}

        {batchResults ? (
          <div className="divide-y divide-[var(--border-hairline)]">
            {batchResults.length === 0 ? (
              <div className="px-4 py-3 text-xs text-[var(--subtle-foreground)]">
                No installed harnesses support automatic updates.
              </div>
            ) : (
              batchResults.map((result) => (
                <div key={result.harnessId} className="space-y-1 px-4 py-3 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    {result.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" aria-hidden="true" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--destructive-text)]" aria-hidden="true" />
                    )}
                    <span className="font-medium text-[var(--foreground)]">
                      {displayNameById.get(result.harnessId) ?? result.harnessId}
                    </span>
                    <span className={result.ok ? "text-[var(--muted-foreground)]" : "text-[var(--destructive-text)]"}>
                      {result.ok
                        ? result.previousVersion && result.newVersion && result.previousVersion !== result.newVersion
                          ? `Updated ${result.previousVersion} → ${result.newVersion}`
                          : result.newVersion
                            ? `Up to date (${result.newVersion})`
                            : "Update completed"
                        : result.error ?? `Update failed (exit ${result.exitCode ?? "?"})`}
                    </span>
                  </div>
                  {!result.ok && (result.stdout || result.stderr) ? (
                    <pre className="max-h-24 overflow-auto whitespace-pre-wrap font-mono text-[10.5px] text-[var(--muted-foreground)]">
                      {[result.stdout, result.stderr].filter(Boolean).join("\n")}
                    </pre>
                  ) : null}
                </div>
              ))
            )}
          </div>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title="Noodlecup app">
        <SettingsRow
          title="Desktop console self-updates"
          description="Not configured yet. Pull the latest changes from origin/main and rebuild to update the app binary."
          actions={<Info className="h-4 w-4 text-[var(--subtle-foreground)]" aria-hidden="true" />}
        />
      </SettingsGroup>
    </div>
  );
}
