import { useCallback, useEffect, useState } from "react";
import { NOODLECUP_VERSION } from "@noodlecup/domain";
import { ArrowUpCircle, CheckCircle2, Info, Loader2, RefreshCw, XCircle } from "lucide-react";
import { api, type HarnessUpdateResult, type HarnessVersionInfo } from "../../api.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";

/**
 * Updates: current Noodlecup version plus an honest Harness Updater card
 * backed by `GET /api/harnesses/versions` and `POST /api/harnesses/:id/update`.
 * Versions are always read live from installed CLIs (`null` when missing or
 * unreadable) — never fabricated.
 */
export function UpdatesSection() {
  const [harnesses, setHarnesses] = useState<HarnessVersionInfo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, HarnessUpdateResult>>({});

  const checkVersions = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.harnessVersions();
      setHarnesses(res.ok && Array.isArray(res.data) ? res.data : null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
      setHarnesses(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void checkVersions();
  }, [checkVersions]);

  const handleUpdate = async (harnessId: string) => {
    setUpdatingId(harnessId);
    try {
      const res = await api.updateHarness(harnessId);
      setResults((prev) => ({ ...prev, [harnessId]: res }));
      await checkVersions();
    } catch (e) {
      setResults((prev) => ({
        ...prev,
        [harnessId]: {
          ok: false,
          harnessId,
          previousVersion: null,
          newVersion: null,
          exitCode: null,
          stdout: "",
          stderr: "",
          error: e instanceof Error ? e.message : String(e),
        },
      }));
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <Card className="p-4">
        <div className="text-sm font-medium text-[var(--foreground)]">Current version</div>
        <div className="mt-2.5 inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 font-mono text-xs text-[var(--foreground)]">
          v{NOODLECUP_VERSION}
        </div>
      </Card>

      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-medium text-[var(--foreground)]">Harnesses</div>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
              Inspect installed CLI versions and run allowlisted updates directly.
            </p>
          </div>
          <Button variant="secondary" size="sm" disabled={loading} onClick={() => void checkVersions()}>
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>Check versions</span>
          </Button>
        </div>

        {loadError ? (
          <div className="mt-3 text-xs text-[var(--destructive-text)]">{loadError}</div>
        ) : loading && harnesses === null ? (
          <div className="mt-3 flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>Checking installed harness CLIs…</span>
          </div>
        ) : harnesses === null ? (
          <div className="mt-3 text-xs text-[var(--subtle-foreground)]">
            Harness version checks are not available on this server yet.
          </div>
        ) : (
          <div className="mt-3 divide-y divide-[var(--border-hairline)] rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)]">
            {harnesses.map((h) => {
              const result = results[h.harnessId];
              const isUpdating = updatingId === h.harnessId;
              return (
                <div key={h.harnessId} className="space-y-2 px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 text-xs font-medium text-[var(--foreground)]">{h.displayName}</span>
                    <span className="font-mono text-[11px] text-[var(--subtle-foreground)]">{h.binary}</span>
                    {!h.installed ? (
                      <Badge variant="muted">Not installed</Badge>
                    ) : h.version ? (
                      <Badge variant="outline" className="font-mono">{h.version}</Badge>
                    ) : (
                      <Badge variant="warning">Version unknown</Badge>
                    )}
                    <span className="flex-1" />
                    {h.canUpdate ? (
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={isUpdating || updatingId !== null}
                        onClick={() => void handleUpdate(h.harnessId)}
                      >
                        {isUpdating ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <ArrowUpCircle className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>{isUpdating ? "Updating…" : "Update"}</span>
                      </Button>
                    ) : (
                      <span className="text-[11px] text-[var(--subtle-foreground)]">Manual update</span>
                    )}
                  </div>
                  {h.error ? (
                    <div className="text-[11px] text-[var(--warning-text)]">{h.error}</div>
                  ) : null}
                  {!h.canUpdate ? (
                    <div className="text-[11px] text-[var(--subtle-foreground)]">{h.updateHint}</div>
                  ) : null}
                  {result ? (
                    <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--background)] px-2.5 py-2 text-[11px]">
                      <div className="flex items-center gap-1.5">
                        {result.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" aria-hidden="true" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--destructive-text)]" aria-hidden="true" />
                        )}
                        <span className={result.ok ? "text-[var(--foreground)]" : "text-[var(--destructive-text)]"}>
                          {result.ok
                            ? result.previousVersion && result.newVersion && result.previousVersion !== result.newVersion
                              ? `Updated ${result.previousVersion} → ${result.newVersion}`
                              : result.newVersion
                                ? `Up to date (${result.newVersion})`
                                : "Update completed"
                            : result.error ?? `Update failed (exit ${result.exitCode ?? "?"})`}
                        </span>
                      </div>
                      {(result.stdout || result.stderr) ? (
                        <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[10.5px] text-[var(--muted-foreground)]">
                          {[result.stdout, result.stderr].filter(Boolean).join("\n")}
                        </pre>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card className="p-4">
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-[var(--foreground)]">Noodlecup app updates</div>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
              Automatic update checks for the desktop console are not configured yet. Pull the latest
              changes from origin/main and rebuild to update.
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
