import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { formatTimeInZone } from "../../../lib/calendar.js";
import {
  calendarQuotaItemTitle,
  calendarQuotaWindowKey,
  calendarQuotaWindowLabel,
  hasActiveQuotaFilters,
  type CalendarQuotaItem,
} from "../../../lib/calendarQuota.js";
import { readLimitsPrivacyPref } from "../../../lib/prefs.js";
import {
  formatRemainingPct,
  maskAccountLabel,
  maskSensitiveText,
  quotaToneBarClass,
  quotaToneTextClass,
} from "../../../lib/quotaSummary.js";
import { cn } from "../../../lib/cn.js";
import { Badge } from "../../ui/badge.js";
import { Button } from "../../ui/button.js";
import { ProviderIcon } from "../../ProviderIcon.js";
import { QuotaBar } from "../usage/QuotaCards.js";
import { useCalendar } from "../CalendarModule.js";

/**
 * Compact Weekly Provider Limits strip above the calendar workspace
 * (docs/calendar-provider-quota-limits-blueprint.md §4.2). Every card is
 * derived from live `moduleCtx.profiles` quota snapshots — honest by
 * construction: profiles without a reset timestamp show "No reset timestamp"
 * and derived 7-day ranges are always labeled as derived from `resetsAt`.
 * Single horizontally scrollable row so narrow (<768px) viewports stay clean.
 */
export function CalendarProviderLimitsStrip(): ReactNode {
  const { settings, quotaItems, visibleQuotaItems, quotaFilters, resetQuotaFilters, setAnchorKey } = useCalendar();
  const [collapsed, setCollapsed] = useState(false);
  const [hideSensitive] = useState(() => readLimitsPrivacyPref());
  const timezone = settings?.timezone ?? "UTC";
  const timeFormat = settings?.timeFormat ?? "24h";

  const items = visibleQuotaItems;
  const hasReporting = quotaItems.length > 0;

  return (
    <section className="shrink-0 border-b border-[var(--border-hairline)] px-3 py-2" aria-label="Weekly provider limits">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand provider limits" : "Collapse provider limits"}
          className="flex h-4 w-4 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] outline-none hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          {collapsed ? <ChevronRight className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
        </button>
        <span className="text-[10px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
          Provider limits
        </span>
        <span className="rounded-full bg-[var(--surface-recessed)] px-1.5 text-[10px] tabular-nums text-[var(--muted-foreground)]">
          {items.length}
        </span>
        <span
          className="ml-auto hidden truncate text-[9px] text-[var(--subtle-foreground)] sm:block"
          title="Weekly ranges show the 7 days derived backwards from each reset timestamp (resetsAt − 7d → resetsAt)"
        >
          7d window derived from reset
        </span>
      </div>
      {!collapsed ? (
        items.length === 0 ? (
          <div className="mt-1.5 flex items-center gap-2 rounded-[var(--radius)] border border-dashed border-[var(--border)] px-3 py-2.5">
            <p className="min-w-0 flex-1 text-[11px] text-[var(--muted-foreground)]">
              {hasReporting ? "No provider limits match these filters." : "No provider quota has been reported yet."}
            </p>
            {hasReporting && hasActiveQuotaFilters(quotaFilters) ? (
              <Button variant="secondary" size="xs" onClick={resetQuotaFilters}>
                Clear filters
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="mt-1.5 flex gap-2 overflow-x-auto pb-1">
            {items.map((item) => (
              <LimitsStripCard
                key={item.id}
                item={item}
                timezone={timezone}
                timeFormat={timeFormat}
                hideSensitive={hideSensitive}
                onJump={(dateKey) => setAnchorKey(dateKey)}
              />
            ))}
          </div>
        )
      ) : null}
    </section>
  );
}

const STRIP_CARD_CLASS =
  "w-[220px] shrink-0 rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2.5 text-left";

function LimitsStripCard({
  item,
  timezone,
  timeFormat,
  hideSensitive,
  onJump,
}: {
  item: CalendarQuotaItem;
  timezone: string;
  timeFormat: "12h" | "24h";
  hideSensitive: boolean;
  onJump: (dateKey: string) => void;
}): ReactNode {
  const { entry, tone, rangeLabel, resetDateKey, windowStartMs, windowEndMs } = item;
  const name = maskSensitiveText(entry.profileName, hideSensitive);
  const account = entry.accountLabel ? maskAccountLabel(entry.accountLabel, hideSensitive) : null;
  const windowKey = calendarQuotaWindowKey(entry);
  const windowLabel = entry.windowLabel?.trim() || calendarQuotaWindowLabel(windowKey, [entry]);
  const countdown = entry.resetPassed ? "Reset passed" : entry.countdown ? `↻ ${entry.countdown}` : null;
  const resetTime = entry.resetMs !== null ? formatTimeInZone(entry.resetMs, { timezone, timeFormat }) : null;
  const derivedRangeTitle =
    windowStartMs !== null && windowEndMs !== null
      ? `7d window derived from reset timestamp: ${new Date(windowStartMs).toISOString()} – ${new Date(windowEndMs).toISOString()}`
      : undefined;
  const title = calendarQuotaItemTitle(item, hideSensitive);

  const content = (
    <>
      <div className="flex items-center gap-1.5">
        <ProviderIcon harnessId={entry.harnessId} className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-[var(--foreground)]">{name}</span>
        <span className={cn("shrink-0 font-mono text-[11px] font-medium tabular-nums", quotaToneTextClass(tone))}>
          {formatRemainingPct(entry.leftPct)} left
        </span>
      </div>
      <div className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-[var(--subtle-foreground)]">
        <span className="truncate">{[account, entry.planLabel].filter(Boolean).join(" · ") || entry.harnessId}</span>
        <Badge variant="muted" className="ml-auto shrink-0">
          {windowLabel}
        </Badge>
      </div>
      <div className="mt-1.5">
        <QuotaBar leftPct={entry.leftPct} label={`${windowLabel} quota: ${formatRemainingPct(entry.leftPct)} left`} />
      </div>
      <div className="mt-1.5 truncate text-[10px] text-[var(--muted-foreground)]">
        {rangeLabel ? (
          <>
            <span title={derivedRangeTitle}>{rangeLabel}</span>
            {resetTime ? <span> · resets {resetTime}</span> : null}
          </>
        ) : (
          <span>No reset timestamp</span>
        )}
        {countdown ? <span className="ml-1">{countdown}</span> : null}
      </div>
    </>
  );

  // Quick click: jump the calendar anchor to the reset day when known.
  if (resetDateKey !== null) {
    return (
      <button
        type="button"
        onClick={() => onJump(resetDateKey)}
        title={title}
        aria-label={`${name} ${windowLabel}: jump to reset on ${resetDateKey}`}
        className={cn(
          STRIP_CARD_CLASS,
          "cursor-pointer outline-none transition hover:border-[var(--border)] hover:bg-[var(--state-hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        )}
      >
        {content}
      </button>
    );
  }
  return (
    <div className={STRIP_CARD_CLASS} title={title}>
      {content}
    </div>
  );
}
