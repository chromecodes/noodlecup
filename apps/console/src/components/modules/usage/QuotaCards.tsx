import type { ProfileRecord } from "@noodlecup/domain";
import { parseQuota } from "../../../api.js";
import { cn } from "../../../lib/cn.js";
import {
  formatRemainingPct,
  formatResetCountdown,
  maskAccountLabel,
  maskSensitiveText,
  parseResetMs,
  quotaRemainingTone,
  quotaToneBarClass,
  quotaToneTextClass,
} from "../../../lib/quotaSummary.js";
import { ProviderIcon } from "../../ProviderIcon.js";

/**
 * Shared remaining-quota progress bar across ALL Limits views.
 * Width and color both reflect `% left` using `quotaRemainingTone`:
 * 100–40% blue (`--chart-primary`), <40% yellow (`--chart-warning`), <=10% red (`--chart-destructive`).
 */
export function QuotaBar({ leftPct, label }: { leftPct: number; label?: string }) {
  const clampedLeft = Math.min(100, Math.max(0, Number.isFinite(leftPct) ? leftPct : 0));
  const tone = quotaRemainingTone(clampedLeft);
  return (
    <div
      className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-recessed)]"
      role="img"
      aria-label={label ?? `Quota ${formatRemainingPct(clampedLeft)} left`}
    >
      <div
        className={cn("h-full rounded-full transition-all", quotaToneBarClass(tone))}
        style={{ width: `${clampedLeft}%` }}
      />
    </div>
  );
}

/**
 * Provider Accounts & Quotas grid (Limits tab). Honest by construction:
 * `parseQuota` returns null when a harness never reported a quota snapshot,
 * which renders "Quota not reported" — never a fabricated percentage.
 */
export function QuotaCards({
  profiles,
  hideSensitive = false,
  nowMs,
}: {
  profiles: readonly ProfileRecord[];
  hideSensitive?: boolean;
  nowMs?: number;
}) {
  if (profiles.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
        No provider accounts yet.
      </div>
    );
  }
  const refNow = nowMs ?? Date.now();
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {profiles.map((profile) => {
        const quota = parseQuota(profile);
        const displayName = maskSensitiveText(profile.name, hideSensitive);
        const displayAccount = profile.accountLabel
          ? maskAccountLabel(profile.accountLabel, hideSensitive)
          : null;
        const displaySummary = quota?.summary
          ? maskSensitiveText(quota.summary, hideSensitive)
          : null;
        const resetMs = quota?.resetsAt ? parseResetMs(quota.resetsAt) : null;
        const resetPassed = resetMs !== null && resetMs <= refNow;
        const countdown = quota?.resetsAt ? formatResetCountdown(quota.resetsAt, refNow) : null;
        const leftPct = quota ? Math.min(100, Math.max(0, 100 - quota.usedPct)) : null;
        const tone = quotaRemainingTone(leftPct);
        return (
          <div
            key={profile.id}
            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3.5"
          >
            <div className="flex items-center gap-2">
              <ProviderIcon harnessId={profile.harnessId} className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--foreground)]" title={displayName}>
                {displayName}
              </span>
              <span className="shrink-0 text-[11px] text-[var(--subtle-foreground)]">{profile.status}</span>
            </div>
            <div className="mt-0.5 truncate text-[11px] text-[var(--subtle-foreground)]">
              {[displayAccount, profile.planLabel].filter(Boolean).join(" · ") || profile.harnessId}
            </div>
            {quota && leftPct !== null ? (
              <div className="mt-2.5">
                <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
                  <span>{resetPassed ? "Reset passed" : countdown ? `↻ ${countdown}` : "Quota"}</span>
                  <span className={cn("font-mono font-medium tabular-nums", quotaToneTextClass(tone))}>
                    {formatRemainingPct(leftPct)} left
                  </span>
                </div>
                <QuotaBar leftPct={leftPct} />
                {displaySummary ? (
                  <div className="mt-1 truncate text-[11px] text-[var(--subtle-foreground)]" title={displaySummary}>
                    {displaySummary}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="mt-2.5 text-[11px] text-[var(--subtle-foreground)]">Quota not reported</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
