import { useCallback, useEffect, useState } from "react";
import { FlaskConical, Image as ImageIcon, Loader2, RefreshCw, RotateCw } from "lucide-react";
import { api } from "../../api.js";
import type { TestRunKind, TestRunRecord, WebVitalsSummary } from "../../lib/phaseT9Types.js";
import {
  formatCls,
  formatLatencyMs,
  formatMemoryBytes,
  formatWebVital,
  parseWebVitals,
} from "../../lib/perfFormat.js";
import { cn } from "../../lib/cn.js";
import { Alert } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Dialog, DialogContent, DialogDescription } from "../ui/dialog.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toSelectItems,
} from "../ui/select.js";

const KIND_OPTIONS: Array<{ value: TestRunKind | "all"; label: string }> = [
  { value: "all", label: "All kinds" },
  { value: "preview_verify", label: "Preview verify" },
  { value: "a11y", label: "Accessibility" },
  { value: "playwright", label: "Playwright" },
  { value: "checks", label: "Checks" },
  { value: "deploy_smoke", label: "Deploy smoke" },
  { value: "perf", label: "Perf" },
];

const STATUS_VARIANT = {
  passed: "success",
  failed: "destructive",
  skipped: "muted",
} as const;

/**
 * Phase T9 D2 — Agentic Testing & Perf History tab.
 *
 * Run history from `/api/test-runs` with honest pass/fail/skipped badges,
 * durations, screenshot artifact previews, a Web Vitals summary for `perf`
 * runs (every unreported metric stays an em dash), and Re-run.
 */
export function TestsTab({
  projectId,
  onError,
}: {
  projectId: string | null;
  onError?: (message: string) => void;
}) {
  const [runs, setRuns] = useState<TestRunRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [kindFilter, setKindFilter] = useState<TestRunKind | "all">("all");
  const [artifactPreview, setArtifactPreview] = useState<{ run: TestRunRecord; artifactId: string } | null>(null);
  const [rerunningId, setRerunningId] = useState<string | null>(null);
  const [rerunNote, setRerunNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listTestRuns({
        ...(projectId ? { projectId } : {}),
        ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
        limit: 50,
      });
      setRuns(res.ok ? res.data : null);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
      setRuns(null);
    } finally {
      setLoading(false);
    }
  }, [projectId, kindFilter, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRerun = async (run: TestRunRecord) => {
    setRerunningId(run.id);
    setRerunNote(null);
    try {
      const res = await api.runTestRun({
        ...(run.projectId ?? projectId ? { projectId: run.projectId ?? projectId } : {}),
        kind: run.kind,
      });
      if (!res.ok) {
        setRerunNote("Re-run is not available on this server yet.");
      } else {
        setRerunNote("Re-run queued — the history refreshes below when it lands.");
        await load();
      }
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setRerunningId(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header: kind filter + refresh */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] px-2 py-1.5">
        <FlaskConical className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden="true" />
        <Select
          value={kindFilter}
          onValueChange={(v) => setKindFilter((KIND_OPTIONS.some((o) => o.value === v) ? v : "all") as TestRunKind | "all")}
          items={toSelectItems(KIND_OPTIONS.map((o) => ({ value: o.value, label: o.label })))}
        >
          <SelectTrigger aria-label="Test kind filter" className="h-6 w-36 px-2 text-[11px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KIND_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-auto text-[10.5px] text-[var(--subtle-foreground)]">
          {runs !== null ? `${runs.length} run${runs.length === 1 ? "" : "s"}` : ""}
        </span>
        <Button variant="ghost" size="icon-sm" aria-label="Refresh test runs" disabled={loading} onClick={() => void load()}>
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden="true" />
        </Button>
      </div>

      {rerunNote ? (
        <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1 text-[11px] text-[var(--muted-foreground)]">
          {rerunNote}
        </div>
      ) : null}

      {/* History */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>Loading test runs…</span>
          </div>
        ) : runs === null ? (
          <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--subtle-foreground)]">
            Not available on this server yet — the test-run history ships with a newer Noodlecup server.
          </div>
        ) : runs.length === 0 ? (
          <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
            No test runs recorded yet. They appear here from preview verify, a11y, Playwright, checks,
            deploy smoke, and perf runs.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)]">
            {runs.map((run) => {
              const vitals: WebVitalsSummary | null = run.kind === "perf" ? parseWebVitals(run.summaryJson) : null;
              return (
                <div key={run.id} className="px-2.5 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={STATUS_VARIANT[run.status]}>{run.status}</Badge>
                    <span className="font-mono text-[11px] text-[var(--foreground)]">{run.kind}</span>
                    <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                      {formatLatencyMs(run.durationMs)}
                    </span>
                    <span className="ml-auto text-[10px] text-[var(--subtle-foreground)]">
                      {new Date(run.createdAt).toLocaleString()}
                    </span>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={rerunningId === run.id}
                      onClick={() => void handleRerun(run)}
                      title={`Re-run ${run.kind}`}
                    >
                      {rerunningId === run.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <RotateCw className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>Re-run</span>
                    </Button>
                  </div>

                  {/* Screenshot artifacts */}
                  {run.artifactIds.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {run.artifactIds.map((artifactId) => (
                        <button
                          key={artifactId}
                          type="button"
                          onClick={() => setArtifactPreview({ run, artifactId })}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-1.5 py-1 text-[10px] text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                          title="Preview artifact"
                        >
                          <ImageIcon className="h-3 w-3" aria-hidden="true" />
                          <span className="max-w-[120px] truncate font-mono">{artifactId.slice(0, 12)}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {/* Web Vitals summary (perf runs) */}
                  {vitals ? (
                    <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1.5 sm:grid-cols-4">
                      <VitalCell label="TTFB" value={formatWebVital(vitals.ttfbMs, (v) => `${Math.round(v)} ms`)} />
                      <VitalCell label="DOM ready" value={formatWebVital(vitals.domContentLoadedMs, (v) => `${Math.round(v)} ms`)} />
                      <VitalCell label="Load" value={formatWebVital(vitals.loadMs, (v) => `${Math.round(v)} ms`)} />
                      <VitalCell label="LCP" value={formatWebVital(vitals.lcpMs, (v) => `${Math.round(v)} ms`)} />
                      <VitalCell label="CLS" value={formatCls(vitals.cls)} />
                      <VitalCell label="Resources" value={vitals.resourceCount !== null && vitals.resourceCount !== undefined ? String(vitals.resourceCount) : "—"} />
                      <VitalCell label="Transfer" value={formatMemoryBytes(vitals.transferBytes)} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Artifact preview dialog */}
      <Dialog
        open={artifactPreview !== null}
        onOpenChange={(open) => { if (!open) setArtifactPreview(null); }}
      >
        <DialogContent title={artifactPreview ? `Artifact — ${artifactPreview.run.kind}` : "Artifact"} className="max-w-3xl">
          <DialogDescription className="mb-2">
            Rendered test artifact (same-origin, served by the artifacts endpoint).
          </DialogDescription>
          {artifactPreview ? (
            <img
              src={api.artifactImageUrl(artifactPreview.artifactId)}
              alt={`Test artifact ${artifactPreview.artifactId}`}
              className="max-h-[65vh] w-full rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] object-contain"
              onError={(e) => {
                // Honest fallback: the artifact may be gone or not rendered yet.
                const target = e.currentTarget;
                target.style.display = "none";
                target.parentElement?.querySelector("[data-artifact-missing]")?.classList.remove("hidden");
              }}
            />
          ) : null}
          {artifactPreview ? (
            <Alert variant="info" className="mt-2 hidden text-xs" data-artifact-missing>
              This artifact could not be loaded (missing or not yet rendered) — nothing is fabricated.
            </Alert>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function VitalCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-[10.5px]">
      <span className="text-[var(--subtle-foreground)]">{label}</span>
      <span className="font-mono tabular-nums text-[var(--foreground)]">{value}</span>
    </div>
  );
}