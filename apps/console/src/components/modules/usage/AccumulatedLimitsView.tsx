import type { ProfileRecord } from "@noodlecup/domain";
import { useMemo } from "react";
import { cn } from "../../../lib/cn.js";
import {
  computeAccumulatedLimits,
  maskAccountLabel,
  maskSensitiveText,
  type AccumulatedWindowSummary,
} from "../../../lib/quotaSummary.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { QuotaBar } from "./QuotaCards.js";

function WindowHeroCard({
  summary,
}: {
  summary: AccumulatedWindowSummary;
}) {
  const hasData = summary.leftPct !== null && summary.usedPct !== null;
  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-[var(--foreground)]">{summary.title}</span>
        {summary.reportingCount > 0 ? (
          <span className="text-[11px] text-[var(--subtle-foreground)]">
            {summary.reportingCount} {summary.reportingCount === 1 ? "account" : "accounts"}
          </span>
        ) : null}
      </div>

      {hasData ? (
        <>
          <div className="mt-2 font-mono text-3xl font-semibold tracking-tight tabular-nums text-[var(--foreground)]">
            {summary.leftPct}% left
          </div>
          <div className="mt-3">
            <QuotaBar usedPct={summary.usedPct ?? 0} />
          </div>
          <div className="mt-2.5 text-xs tabular-nums text-[var(--muted-foreground)]">
            {summary.refreshLine ?? "Reset time not reported"}
          </div>
        </>
      ) : (
        <>
          <div className="mt-2 font-mono text-3xl font-semibold tracking-tight tabular-nums text-[var(--subtle-foreground)]">
            —
          </div>
          <div className="mt-3 text-xs text-[var(--subtle-foreground)]">
            No {summary.title.toLowerCase()} limit reported by connected harnesses.
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Accumulated limits overview for Usage → Limits.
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

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <WindowHeroCard summary={result.session} />
        <WindowHeroCard summary={result.weekly} />
      </div>

      <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)]">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3.5 py-2.5">
          <span className="text-xs font-medium text-[var(--foreground)]">Included accounts</span>
          <span className="font-mono text-[11px] tabular-nums text-[var(--subtle-foreground)]">
            {result.reportingProfileCount} / {result.totalProfileCount} reporting
          </span>
        </div>

        {result.accounts.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
            No accounts have reported quota snapshots yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[11px] text-[var(--subtle-foreground)]">
                  <th scope="col" className="px-3.5 py-2 font-medium">Account</th>
                  <th scope="col" className="px-3.5 py-2 font-medium">Window</th>
                  <th scope="col" className="px-3.5 py-2 font-medium">Remaining</th>
                  <th scope="col" className="px-3.5 py-2 font-medium">Reset</th>
                </tr>
              </thead>
              <tbody>
                {result.accounts.map((entry) => {
                  const displayName = maskSensitiveText(entry.profileName, hideSensitive);
                  const displayAccount = entry.accountLabel
                    ? maskAccountLabel(entry.accountLabel, hideSensitive)
                    : null;
                  const displaySummary = entry.summary
                    ? maskSensitiveText(entry.summary, hideSensitive)
                    : null;
                  return (
                    <tr
                      key={`${entry.profileId}:${entry.windowId}`}
                      className="border-b border-[var(--border-hairline)] last:border-b-0"
                    >
                      <td className="max-w-[260px] px-3.5 py-2.5">
                        <div className="flex items-center gap-2">
                          <ProviderIcon
                            harnessId={entry.harnessId}
                            className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]"
                          />
                          <div className="min-w-0">
                            <div className="truncate font-medium text-[var(--foreground)]">
                              {displayName}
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
                      </td>
                      <td className="px-3.5 py-2.5 capitalize text-[var(--muted-foreground)]">
                        {entry.windowKind === "other" ? entry.windowId : entry.windowKind}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <div className="flex min-w-[120px] items-center gap-2">
                          <div className="w-20 shrink-0">
                            <QuotaBar usedPct={entry.usedPct} />
                          </div>
                          <span className="font-mono tabular-nums text-[var(--foreground)]">
                            {Math.round(entry.leftPct)}% left
                          </span>
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 font-mono tabular-nums text-[var(--muted-foreground)]" title={displaySummary ?? undefined}>
                        {entry.countdown ? `↻ ${entry.countdown}` : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
