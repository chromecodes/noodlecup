import type { ProfileRecord } from "@noodlecup/domain";
import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "../../../lib/cn.js";
import {
  computeAccumulatedLimits,
  formatRemainingPct,
  maskAccountLabel,
  maskSensitiveText,
  quotaRemainingTone,
  quotaToneTextClass,
  type AccumulatedWindowSummary,
  type QuotaAccountEntry,
} from "../../../lib/quotaSummary.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../ui/collapsible.js";
import { QuotaBar } from "./QuotaCards.js";

function AccountRows({
  entries,
  hideSensitive,
  showWindowId = false,
}: {
  entries: readonly QuotaAccountEntry[];
  hideSensitive: boolean;
  showWindowId?: boolean;
}) {
  return (
    <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
      {entries.map((entry) => {
        const displayName = maskSensitiveText(entry.profileName, hideSensitive);
        const displayAccount = entry.accountLabel
          ? maskAccountLabel(entry.accountLabel, hideSensitive)
          : null;
        const displaySummary = entry.summary
          ? maskSensitiveText(entry.summary, hideSensitive)
          : null;
        const tone = quotaRemainingTone(entry.leftPct);
        return (
          <div
            key={`${entry.profileId}:${entry.windowId}`}
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs"
            title={displaySummary ?? undefined}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <ProviderIcon
                harnessId={entry.harnessId}
                className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]"
              />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium text-[var(--foreground)]">{displayName}</span>
                  {showWindowId ? (
                    <span className="shrink-0 rounded bg-[var(--surface-recessed)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--subtle-foreground)]">
                      {entry.windowLabel ?? entry.windowId}
                    </span>
                  ) : null}
                </div>
                {displayAccount ? (
                  <div
                    className={cn(
                      "truncate text-[11px] text-[var(--subtle-foreground)]",
                      hideSensitive && "font-mono",
                    )}
                  >
                    {displayAccount}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <div className="w-24 shrink-0">
                  <QuotaBar leftPct={entry.leftPct} />
                </div>
                <span className={cn("w-16 text-right font-mono font-medium tabular-nums", quotaToneTextClass(tone))}>
                  {formatRemainingPct(entry.leftPct)} left
                </span>
              </div>
              <span className="w-20 text-right font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
                {entry.resetPassed ? "reset passed" : entry.countdown ? `↻ ${entry.countdown}` : "—"}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function WindowDropdownCard({
  summary,
  emptyNote,
  defaultOpen,
  hideSensitive,
}: {
  summary: AccumulatedWindowSummary;
  emptyNote: string;
  defaultOpen: boolean;
  hideSensitive: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const hasData = summary.leftPct !== null && summary.usedPct !== null;
  const tone = quotaRemainingTone(summary.leftPct);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)]"
    >
      <CollapsibleTrigger className="w-full rounded-none px-4 py-3.5 hover:bg-[var(--state-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]">
        <div className="flex w-full flex-col gap-2.5 text-left">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <ChevronDown
                className={cn(
                  "h-4 w-4 shrink-0 text-[var(--muted-foreground)] transition-transform duration-150",
                  open && "rotate-180",
                )}
                aria-hidden="true"
              />
              <span className="text-sm font-medium text-[var(--foreground)]">{summary.title}</span>
              <span className="text-[11px] text-[var(--subtle-foreground)]">
                {summary.reportingCount} {summary.reportingCount === 1 ? "account" : "accounts"}
              </span>
            </div>

            <div className="flex shrink-0 items-baseline gap-2.5">
              {hasData ? (
                <>
                  {summary.reportingCount > 1 && summary.sumLeftPct !== null ? (
                    <span className="hidden font-mono text-[11px] tabular-nums text-[var(--subtle-foreground)] sm:inline">
                      {summary.sumLeftPct.toFixed(1)}% / {summary.capacityPct}%
                    </span>
                  ) : null}
                  <span className={cn("font-mono text-xl font-semibold tracking-tight tabular-nums", quotaToneTextClass(tone))}>
                    {summary.leftPct}% left
                  </span>
                </>
              ) : (
                <span className="font-mono text-xl font-semibold tracking-tight tabular-nums text-[var(--subtle-foreground)]">
                  —
                </span>
              )}
            </div>
          </div>

          {hasData ? (
            <>
              <QuotaBar leftPct={summary.leftPct ?? 0} />
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums text-[var(--muted-foreground)]">
                <span>{summary.refreshLine ?? "Reset time not reported"}</span>
                {summary.reportingCount > 1 && summary.sumLeftPct !== null ? (
                  <span className="text-[11px] text-[var(--subtle-foreground)]">
                    mean across {summary.reportingCount} accounts ({summary.sumLeftPct.toFixed(1)}% / {summary.capacityPct}%)
                  </span>
                ) : null}
              </div>
            </>
          ) : (
            <div className="text-xs text-[var(--subtle-foreground)]">{emptyNote}</div>
          )}
        </div>
      </CollapsibleTrigger>

      <CollapsibleContent>
        {summary.entries.length > 0 ? (
          <AccountRows entries={summary.entries} hideSensitive={hideSensitive} />
        ) : (
          <div className="border-t border-[var(--border-hairline)] px-4 py-3 text-xs text-[var(--subtle-foreground)]">
            {emptyNote}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Accumulated limits dropdown metrics for Usage → Limits.
 * Honest math: each window aggregates strictly over accounts that genuinely
 * reported it; missing windows render `—`, never fabricated percentages.
 */
export function AccumulatedLimitsView({
  profiles,
  hideSensitive,
  nowMs,
}: {
  profiles: readonly ProfileRecord[];
  hideSensitive: boolean;
  nowMs: number;
}) {
  const result = useMemo(() => computeAccumulatedLimits(profiles, nowMs), [profiles, nowMs]);
  const [otherOpen, setOtherOpen] = useState(false);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between px-0.5 text-[11px] text-[var(--subtle-foreground)]">
        <span>Accumulated remaining capacity · click a metric to expand accounts</span>
        <span className="font-mono tabular-nums">
          {result.reportingProfileCount} / {result.totalProfileCount} reporting
        </span>
      </div>

      <WindowDropdownCard
        summary={result.weekly}
        emptyNote="No weekly limit reported by connected harnesses."
        defaultOpen={result.weekly.reportingCount > 0}
        hideSensitive={hideSensitive}
      />

      <WindowDropdownCard
        summary={result.session}
        emptyNote="No 5h session limit reported (typically available on Pro & Ultra plans)."
        defaultOpen={result.session.reportingCount > 0}
        hideSensitive={hideSensitive}
      />

      {result.otherEntries.length > 0 ? (
        <Collapsible
          open={otherOpen}
          onOpenChange={setOtherOpen}
          className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)]"
        >
          <CollapsibleTrigger className="w-full rounded-none px-4 py-3 hover:bg-[var(--state-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]">
            <div className="flex w-full items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ChevronDown
                  className={cn(
                    "h-4 w-4 shrink-0 text-[var(--muted-foreground)] transition-transform duration-150",
                    otherOpen && "rotate-180",
                  )}
                  aria-hidden="true"
                />
                <span className="text-sm font-medium text-[var(--foreground)]">Other limits</span>
                <span className="text-[11px] text-[var(--subtle-foreground)]">
                  {result.otherEntries.length} {result.otherEntries.length === 1 ? "window" : "windows"}
                </span>
              </div>
              <span className="text-[11px] text-[var(--subtle-foreground)]">Unclassified window metadata</span>
            </div>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <AccountRows entries={result.otherEntries} hideSensitive={hideSensitive} showWindowId />
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}
