import { useCallback, useEffect, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { Loader2, RotateCcw, Trash2 } from "lucide-react";
import { api, type HarnessCapabilities, type ThreadContext } from "../api.js";
import { cn } from "../lib/cn.js";
import { ContextDonut } from "./ContextDonut.js";
import { Button } from "./ui/button.js";

function toneFor(usedPct: number | null): string {
  if (usedPct === null) return "text-[var(--muted-foreground)]";
  if (usedPct >= 90) return "text-[var(--destructive-text)]";
  if (usedPct >= 75) return "text-[var(--warning-text)]";
  return "text-[var(--muted-foreground)]";
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/**
 * Compact "Context XX%" pill (blueprint §7). Opens a popover with token
 * counts, last-compacted timestamp, a confirm-gated "Compact context" action
 * (hidden when the harness lacks manualCompaction) and "Start fresh context"
 * with an optional handoff-summary toggle. Self-contained: imports Popover
 * directly from @base-ui/react/popover (no ui/popover.tsx dependency).
 */
export function ContextMeter({
  threadId,
  context,
  capabilities,
  isRunning,
  onRefresh,
  onError,
}: {
  threadId: string;
  context: ThreadContext | null;
  capabilities: HarnessCapabilities | null;
  isRunning: boolean;
  onRefresh: () => void;
  onError: (message: string) => void;
}) {
  const [confirmingCompact, setConfirmingCompact] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [withHandoff, setWithHandoff] = useState(true);
  const [busy, setBusy] = useState(false);

  const usedPct = context?.usedPct ?? null;
  const usedTokens = context?.usedTokens ?? null;
  const limitTokens = context?.limitTokens ?? null;
  /** Estimated values (model window + ~4 chars/token) are always shown with a `~` prefix. */
  const estimated = context?.estimated === true;
  const canCompact = capabilities?.manualCompaction === true;
  const hasUsage = usedPct !== null && limitTokens != null;
  const hasEstimateOnly = usedTokens !== null && limitTokens === null;

  useEffect(() => {
    if (!busy) return;
    // Poll context while a compaction/reset is in flight so the pill updates.
    const t = setInterval(onRefresh, 1500);
    return () => clearInterval(t);
  }, [busy, onRefresh]);

  const handleCompact = useCallback(async () => {
    setBusy(true);
    setConfirmingCompact(false);
    try {
      await api.compactThread(threadId);
      onRefresh();
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [threadId, onRefresh, onError]);

  const handleReset = useCallback(async () => {
    setBusy(true);
    setConfirmingReset(false);
    try {
      await api.resetThreadContext(threadId, withHandoff);
      onRefresh();
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [threadId, withHandoff, onRefresh, onError]);

  const pctLabel = hasUsage ? `Context ${estimated ? "~" : ""}${Math.round(usedPct!)}%` : "Context";
  const triggerText = hasUsage
    ? `${estimated ? "~" : ""}${Math.round(usedPct!)}%`
    : hasEstimateOnly
      ? `${estimated ? "~" : ""}${formatTokens(usedTokens!)} tok`
      : "—";

  return (
    <Popover.Root>
      <Popover.Trigger
        className={cn(
          "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-transparent bg-transparent px-2.5 text-xs font-medium outline-none transition hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          toneFor(usedPct),
        )}
        title={
          hasUsage
            ? `${estimated ? "~" : ""}${usedTokens?.toLocaleString()} of ${limitTokens?.toLocaleString()} tokens used${estimated ? " (estimated)" : ""}`
            : hasEstimateOnly
              ? `${estimated ? "~" : ""}${usedTokens?.toLocaleString()} tokens in conversation${estimated ? " (estimated)" : ""}`
              : "Context usage"
        }
        aria-label={pctLabel}
      >
        <ContextDonut pct={hasUsage ? usedPct : null} label={pctLabel} />
        <span className="tabular-nums">{triggerText}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={8} className="z-50">
          <Popover.Popup className="w-[280px] rounded-xl border border-[var(--border)] bg-[var(--popover)] p-3 text-[var(--foreground)] shadow-xl outline-none">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium">Context window</span>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--muted-foreground)]" /> : null}
            </div>

            {hasUsage ? (
              <div className="mt-2 space-y-1 text-xs text-[var(--muted-foreground)]">
                <div className="flex justify-between">
                  <span>Used</span>
                  <span className="font-mono text-[var(--foreground)]">
                    {estimated ? "~" : ""}{formatTokens(usedTokens!)} / {formatTokens(limitTokens!)}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-recessed)]">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      usedPct! >= 90 ? "bg-[var(--destructive)]" : usedPct! >= 75 ? "bg-[var(--warning)]" : "bg-[var(--primary)]",
                    )}
                    style={{ width: `${Math.min(100, Math.max(0, usedPct!))}%` }}
                  />
                </div>
              </div>
            ) : (
              <div className="mt-2 text-xs text-[var(--subtle-foreground)]">
                {hasEstimateOnly
                  ? `${estimated ? "~" : ""}${formatTokens(usedTokens!)} tok in conversation${estimated ? " (estimated)" : ""}`
                  : context?.harnessSessionId
                    ? "No usage data from this harness yet."
                    : "No active session yet."}
              </div>
            )}

            {estimated ? (
              <div className="mt-2 text-[11px] text-[var(--subtle-foreground)]">
                Estimated from conversation (~4 chars/token) · model window limit.
              </div>
            ) : null}

            {context?.lastCompactedAt ? (
              <div className="mt-2 text-[11px] text-[var(--subtle-foreground)]">
                Last compacted {new Date(context.lastCompactedAt).toLocaleString()}
              </div>
            ) : null}

            <div className="mt-3 space-y-2 border-t border-[var(--border-hairline)] pt-2.5">
              {canCompact ? (
                confirmingCompact ? (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-[var(--muted-foreground)]">Compact the conversation context now?</div>
                    <div className="flex gap-1.5">
                      <Button variant="destructiveSolid" size="sm" disabled={busy || isRunning} onClick={() => void handleCompact()}>
                        Compact
                      </Button>
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmingCompact(false)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full justify-start"
                    disabled={busy || isRunning}
                    title={isRunning ? "Wait for the current turn to finish" : "Summarize the conversation to free context"}
                    onClick={() => setConfirmingCompact(true)}
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Compact context</span>
                  </Button>
                )
              ) : null}

              {confirmingReset ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    Start a fresh native context? Chat history stays visible.
                  </div>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                    <input
                      type="checkbox"
                      checked={withHandoff}
                      onChange={(e) => setWithHandoff(e.target.checked)}
                      className="h-3 w-3 accent-[var(--primary)]"
                    />
                    <span>Include a handoff summary in the next message</span>
                  </label>
                  <div className="flex gap-1.5">
                    <Button variant="destructiveSolid" size="sm" disabled={busy || isRunning} onClick={() => void handleReset()}>
                      Start fresh
                    </Button>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmingReset(false)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  disabled={busy || isRunning}
                  onClick={() => setConfirmingReset(true)}
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Start fresh context</span>
                </Button>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}