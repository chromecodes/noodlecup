import { useEffect, useMemo, useState } from "react";
import { NOODLECUP_VERSION } from "@noodlecup/domain";
import { ArrowUpCircle, Bell, CheckCircle2, ExternalLink, Info, Loader2, RefreshCw, XCircle } from "lucide-react";
import { api, type HarnessUpdateResult } from "../../api.js";
import { getDesktopBridge } from "../../lib/desktopBridge.js";
import { useHarnessUpdates } from "../../state/useHarnessUpdates.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { SettingsGroup, SettingsRow } from "./SettingsPrimitives.js";
import { SettingsSwitchRow } from "./SettingsSwitchRow.js";

/**
 * Unified Updates view:
 * - One shared cooldown-guarded update store synced with ActivityRail & SettingsNavList.
 * - Single overall updater (`POST /api/harnesses/update-all`) driven by persisted
 *   harness update notices captured from both CLI checks and live session stderr.
 * - Honest Noodlecup app release check via `GET /api/app/update-check`.
 */
export function UpdatesSection() {
  const {
    autoCheck,
    harnesses,
    summary,
    checking,
    lastCheckedAt,
    loadError,
    appUpdate,
    appChecking,
    appError,
    refreshHarnesses,
    refreshAppUpdate,
    toggleAutoCheck,
  } = useHarnessUpdates({ watchGlobal: true });

  const [updatingAll, setUpdatingAll] = useState(false);
  const [batchResults, setBatchResults] = useState<HarnessUpdateResult[] | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);

  // Trigger a passive check when opening Updates (respects autoCheck & cooldown).
  useEffect(() => {
    if (!autoCheck) return;
    void refreshHarnesses(false);
    void refreshAppUpdate(false);
  }, [autoCheck, refreshAppUpdate, refreshHarnesses]);

  const handleUpdateAll = async () => {
    setUpdatingAll(true);
    setBatchError(null);
    setBatchResults(null);
    try {
      const res = await api.updateAllHarnesses();
      setBatchResults(res.results);
      await refreshHarnesses(true);
    } catch (e) {
      setBatchError(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdatingAll(false);
    }
  };

  const openReleaseUrl = (url: string) => {
    const desktop = getDesktopBridge();
    if (desktop?.window.openExternal) {
      void desktop.window.openExternal(url);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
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
        description="One updater for every installed harness, driven by real CLI and live-session update notices."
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
          description="Watches harness update notifications app-wide and checks published releases when returning to the app."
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
              <div className="max-w-md space-y-1.5 text-right text-[11px] text-[var(--muted-foreground)]">
                {summary.notifiedHarnesses.map((h) => (
                  <div key={h.harnessId} className="space-y-0.5">
                    <div>
                      <span className="font-medium text-[var(--foreground)]">{h.displayName}</span>
                      {h.version && h.latestVersion ? ` (${h.version} → ${h.latestVersion})` : ""}
                      {h.updateNotice ? `: ${h.updateNotice}` : ""}
                    </div>
                    <div className="text-[10px] text-[var(--subtle-foreground)]">
                      {h.updateSource === "session" ? "Detected from live session" : "Detected from CLI check"}
                      {h.updateDetectedAt ? ` · ${new Date(h.updateDetectedAt).toLocaleString()}` : ""}
                    </div>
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

      <SettingsGroup
        title="Noodlecup app"
        description="Checks published GitHub releases against this build without auto-executing remote binaries."
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={appChecking}
            onClick={() => void refreshAppUpdate(true)}
          >
            {appChecking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{appChecking ? "Checking…" : "Check releases"}</span>
          </Button>
        }
      >
        <SettingsRow
          title={
            appUpdate?.status === "update_available"
              ? `Update available: v${appUpdate.latestVersion}`
              : appUpdate?.status === "up_to_date"
                ? `Up to date (v${appUpdate.currentVersion})`
                : appUpdate?.status === "no_releases"
                  ? "No published releases yet"
                  : appUpdate?.status === "disabled"
                    ? "Release checks disabled"
                    : "Release status"
          }
          description={
            appError ??
            appUpdate?.message ??
            (appChecking ? "Checking published releases…" : "Press Check releases to verify against GitHub.")
          }
          meta={
            appUpdate?.status === "update_available" ? (
              <Badge variant="warning">New release</Badge>
            ) : appUpdate?.status === "up_to_date" ? (
              <Badge variant="outline">Current</Badge>
            ) : null
          }
          actions={
            appUpdate?.releaseUrl ? (
              <Button variant="secondary" size="sm" onClick={() => openReleaseUrl(appUpdate.releaseUrl!)}>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                <span>View releases</span>
              </Button>
            ) : (
              <Info className="h-4 w-4 text-[var(--subtle-foreground)]" aria-hidden="true" />
            )
          }
        />
        {appUpdate?.checkedAt ? (
          <SettingsRow
            title="Last checked"
            actions={
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                {new Date(appUpdate.checkedAt).toLocaleTimeString()}
                {appUpdate.cached ? " (cached)" : ""}
              </span>
            }
          />
        ) : null}
      </SettingsGroup>
    </div>
  );
}
