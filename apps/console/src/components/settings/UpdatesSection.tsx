import { useCallback, useEffect, useMemo, useState } from "react";
import { NOODLECUP_VERSION } from "@noodlecup/domain";
import { ArrowUpCircle, Bell, CheckCircle2, Info, Loader2, XCircle } from "lucide-react";
import { api, type HarnessUpdateResult, type HarnessVersionInfo } from "../../api.js";
import { cn } from "../../lib/cn.js";
import { readAutoUpdateCheckPref, writeAutoUpdateCheckPref } from "../../lib/prefs.js";
import { summarizeUpdates } from "../../lib/updates.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";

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
      <Card className="space-y-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-[var(--foreground)]">Overall updater</span>
              <span className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-0.5 font-mono text-[11px] text-[var(--foreground)]">
                v{NOODLECUP_VERSION}
              </span>
              {summary.updatesAvailableCount > 0 ? (
                <Badge variant="warning">
                  <Bell className="mr-1 h-3 w-3" aria-hidden="true" />
                  {summary.updatesAvailableCount} update {summary.updatesAvailableCount === 1 ? "notice" : "notices"}
                </Badge>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]" aria-live="polite">
              {checking
                ? "Checking harness update notifications…"
                : !autoCheck && harnesses === null
                  ? "Automatic update checks are paused."
                  : summary.statusLabel}
              {!checking && lastCheckedAt
                ? ` · Last checked ${new Date(lastCheckedAt).toLocaleTimeString()}`
                : ""}
            </p>
          </div>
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
        </div>

        <div className="flex items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--foreground)]">Automatic update check</div>
            <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
              Watches harness update notifications when opening Updates or returning to the app.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoCheck}
            aria-label="Automatic update check"
            onClick={toggleAutoCheck}
            className={cn(
              "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
              autoCheck ? "bg-[var(--primary)]" : "bg-[var(--surface-raised)]",
            )}
          >
            <span
              className={cn(
                "pointer-events-none inline-block h-3.5 w-3.5 rounded-full bg-[var(--background)] transition-transform",
                autoCheck ? "translate-x-4" : "translate-x-0.5",
              )}
            />
          </button>
        </div>

        {loadError ? (
          <div className="text-xs text-[var(--destructive-text)]">{loadError}</div>
        ) : null}
        {batchError ? (
          <div className="text-xs text-[var(--destructive-text)]">{batchError}</div>
        ) : null}

        {summary.notifiedHarnesses.length > 0 ? (
          <div className="space-y-1.5 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-3 py-2.5">
            <div className="text-[11px] font-medium text-[var(--foreground)]">Harness update notifications</div>
            {summary.notifiedHarnesses.map((h) => (
              <div key={h.harnessId} className="text-[11px] text-[var(--muted-foreground)]">
                <span className="font-medium text-[var(--foreground)]">{h.displayName}</span>
                {h.version && h.latestVersion ? ` (${h.version} → ${h.latestVersion})` : ""}
                {h.updateNotice ? `: ${h.updateNotice}` : ""}
              </div>
            ))}
          </div>
        ) : null}

        {harnesses && harnesses.some((h) => h.installed) ? (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {harnesses
              .filter((h) => h.installed)
              .map((h) => (
                <span
                  key={h.harnessId}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 text-[11px] text-[var(--muted-foreground)]"
                  title={h.canUpdate ? h.updateHint : `Manual update: ${h.updateHint}`}
                >
                  <span className="font-medium text-[var(--foreground)]">{h.displayName}</span>
                  <span className="font-mono">{h.version ?? "unknown"}</span>
                </span>
              ))}
          </div>
        ) : null}

        {batchResults ? (
          <div className="divide-y divide-[var(--border-hairline)] rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)]">
            {batchResults.length === 0 ? (
              <div className="px-3 py-2 text-xs text-[var(--subtle-foreground)]">
                No installed harnesses support automatic updates.
              </div>
            ) : (
              batchResults.map((result) => (
                <div key={result.harnessId} className="space-y-1 px-3 py-2 text-[11px]">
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
      </Card>

      <Card className="p-4">
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-[var(--foreground)]">Noodlecup app updates</div>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
              Desktop console self-updates are not configured yet. Pull the latest changes from
              origin/main and rebuild to update the app binary.
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
