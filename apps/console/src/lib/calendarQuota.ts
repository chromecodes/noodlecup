import type { ProfileRecord } from "@noodlecup/domain";
import {
  DAY_MS,
  dateKeyInZone,
  dayBoundsInZone,
} from "./calendar.js";
import {
  computeAccumulatedLimits,
  maskSensitiveText,
  normalizeWindowKey,
  quotaRemainingTone,
  type QuotaAccountEntry,
  type QuotaTone,
} from "./quotaSummary.js";

/**
 * Pure, React-free bridge between the Usage quota snapshots
 * (`quotaSummary.ts`) and the Calendar module views
 * (docs/calendar-provider-quota-limits-blueprint.md §3).
 *
 * Honest by construction: every field is derived from real `moduleCtx.profiles`
 * quota snapshots via `computeAccumulatedLimits` (never duplicating
 * `classifyQuotaWindow` / `parseQuota` / `quotaRemainingTone`). A weekly range
 * is ONLY derived when a real `resetsAt` exists — a missing reset timestamp
 * stays `null` everywhere and renders as "No reset timestamp".
 */

/** Derived weekly span length: `[resetMs - 7d, resetMs]` from the reset boundary. */
export const WEEK_MS = 7 * DAY_MS;

export interface CalendarQuotaFilters {
  /** Master toggle for the provider-limits strip & reset markers. */
  showQuotas: boolean;
  /** `harnessId` from live profiles, or `null` for all providers. */
  providerFilter: string | null;
  /** `profileId` from live profiles, or `null` for all accounts. */
  profileFilter: string | null;
  /** `"weekly"` (default), `"all"`, or an exact live window key. */
  windowFilter: string;
  /** Remaining-quota tier from `quotaRemainingTone`: blue ≥40%, yellow 10–40%, red ≤10%. */
  toneFilter: "all" | "blue" | "yellow" | "red";
}

export const DEFAULT_CALENDAR_QUOTA_FILTERS: CalendarQuotaFilters = {
  showQuotas: true,
  providerFilter: null,
  profileFilter: null,
  windowFilter: "weekly",
  toneFilter: "all",
};

/** A parsed quota entry wrapped with calendar positioning for the active timezone. */
export interface CalendarQuotaItem {
  /** Stable composite id: `profileId:windowId:group:resetsAt`. */
  id: string;
  entry: QuotaAccountEntry;
  tone: QuotaTone;
  /** `resetMs - 7d` for weekly windows with a real reset timestamp; else `null`. */
  windowStartMs: number | null;
  /** The real `resetMs`; `null` when the snapshot has no reset timestamp. */
  windowEndMs: number | null;
  /** Local `YYYY-MM-DD` of the reset in `timezone`; `null` without a reset. */
  resetDateKey: string | null;
  /** Formatted derived range (e.g. `Dec 24 – Dec 31`); `null` without a weekly reset. */
  rangeLabel: string | null;
}

export interface CalendarQuotaProviderOption {
  value: string;
  label: string;
}

export interface CalendarQuotaAccountOption {
  value: string;
  label: string;
  harnessId: string;
}

export interface CalendarQuotaWindowOption {
  value: string;
  label: string;
}

export interface CalendarQuotaFilterOptions {
  providers: CalendarQuotaProviderOption[];
  accounts: CalendarQuotaAccountOption[];
  windows: CalendarQuotaWindowOption[];
}

/** Canonical filter key for an entry's window (reuses `normalizeWindowKey`). */
export function calendarQuotaWindowKey(entry: QuotaAccountEntry): string {
  const explicit = normalizeWindowKey(entry.window);
  if (explicit) return explicit === "week" ? "weekly" : explicit === "session" ? "5h" : explicit;
  if (entry.windowKind === "weekly") return "weekly";
  if (entry.windowKind === "session") return "5h";
  return normalizeWindowKey(entry.windowId) ?? "other";
}

/** Human label for a window key from the real entries reporting it. */
export function calendarQuotaWindowLabel(key: string, entries: readonly QuotaAccountEntry[]): string {
  if (key === "weekly") return "Weekly";
  if (key === "5h") return "5h session";
  const firstLabel = entries.find((e) => e.windowLabel)?.windowLabel?.trim();
  if (firstLabel && entries.every((e) => !e.windowLabel || e.windowLabel.trim() === firstLabel)) {
    return firstLabel;
  }
  const titled = key
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return titled || key;
}

/** `Dec 24 – Dec 31` (locale-aware short month/day), years shown when they differ. */
function formatMsRangeLabel(startMs: number, endMs: number, timezone: string): string {
  const day = (ms: number): string =>
    new Intl.DateTimeFormat(undefined, { timeZone: timezone, month: "short", day: "numeric" }).format(new Date(ms));
  const startYear = dateKeyInZone(timezone, startMs).slice(0, 4);
  const endYear = dateKeyInZone(timezone, endMs).slice(0, 4);
  if (startYear === endYear) return `${day(startMs)} – ${day(endMs)}`;
  return `${day(startMs)}, ${startYear} – ${day(endMs)}, ${endYear}`;
}

/**
 * Wrap every live quota entry (via `computeAccumulatedLimits`) with calendar
 * positioning. Profiles without quota snapshots simply produce no items.
 */
export function buildCalendarQuotaItems(
  profiles: readonly ProfileRecord[],
  timezone: string,
  nowMs: number = Date.now(),
): CalendarQuotaItem[] {
  const { accounts } = computeAccumulatedLimits(profiles, nowMs);
  return accounts.map((entry) => {
    const windowEndMs = entry.resetMs;
    // Derived 7-day weekly window — only from a REAL reset timestamp.
    const windowStartMs =
      entry.windowKind === "weekly" && windowEndMs !== null ? windowEndMs - WEEK_MS : null;
    const resetDateKey = windowEndMs !== null ? dateKeyInZone(timezone, windowEndMs) : null;
    const rangeLabel =
      windowStartMs !== null && windowEndMs !== null ? formatMsRangeLabel(windowStartMs, windowEndMs, timezone) : null;
    return {
      id: `${entry.profileId}:${entry.windowId}:${entry.group ?? ""}:${entry.resetsAt ?? "none"}`,
      entry,
      tone: quotaRemainingTone(entry.leftPct),
      windowStartMs,
      windowEndMs,
      resetDateKey,
      rangeLabel,
    };
  });
}

/**
 * Data-driven filter options from live items + profiles — zero hardcoded
 * provider, account, or window lists. Providers/accounts come from real
 * profiles (option labels carry raw account labels; callers apply
 * `maskSensitiveText` when privacy mode is on). Windows are the distinct
 * real keys present in the parsed snapshots, `"weekly"` pinned first.
 */
export function extractQuotaFilterOptions(
  items: readonly CalendarQuotaItem[],
  profiles: readonly ProfileRecord[],
): CalendarQuotaFilterOptions {
  const providers = [...new Set(profiles.map((p) => p.harnessId))]
    .sort((a, b) => a.localeCompare(b))
    .map((harnessId) => ({ value: harnessId, label: harnessId }));

  const seenProfiles = new Set<string>();
  const accounts: CalendarQuotaAccountOption[] = [];
  for (const p of profiles) {
    if (seenProfiles.has(p.id)) continue;
    seenProfiles.add(p.id);
    const label = p.accountLabel ? `${p.name} (${p.accountLabel})` : p.name;
    accounts.push({ value: p.id, label, harnessId: p.harnessId });
  }
  accounts.sort((a, b) => a.label.localeCompare(b.label));

  const byKey = new Map<string, QuotaAccountEntry[]>();
  for (const item of items) {
    const key = calendarQuotaWindowKey(item.entry);
    const list = byKey.get(key);
    if (list) list.push(item.entry);
    else byKey.set(key, [item.entry]);
  }
  const windows = [...byKey.entries()]
    .sort(([a], [b]) => (a === "weekly" ? -1 : b === "weekly" ? 1 : a.localeCompare(b)))
    .map(([key, entries]) => ({ value: key, label: calendarQuotaWindowLabel(key, entries) }));

  return { providers, accounts, windows };
}

/**
 * Apply the calendar quota filters. `showQuotas: false` hides everything;
 * `windowFilter` `"all"` matches every window, `"weekly"` only weekly ones,
 * and any other value matches the exact live window key / kind / window field.
 */
export function filterCalendarQuotaItems(
  items: readonly CalendarQuotaItem[],
  filters: CalendarQuotaFilters,
): CalendarQuotaItem[] {
  if (!filters.showQuotas) return [];
  return items.filter((item) => {
    const e = item.entry;
    if (filters.providerFilter !== null && e.harnessId !== filters.providerFilter) return false;
    if (filters.profileFilter !== null && e.profileId !== filters.profileFilter) return false;
    if (filters.windowFilter !== "all") {
      if (filters.windowFilter === "weekly") {
        if (e.windowKind !== "weekly") return false;
      } else if (
        calendarQuotaWindowKey(e) !== filters.windowFilter &&
        e.windowKind !== filters.windowFilter &&
        normalizeWindowKey(e.window) !== filters.windowFilter
      ) {
        return false;
      }
    }
    if (filters.toneFilter !== "all" && item.tone !== filters.toneFilter) return false;
    return true;
  });
}

/**
 * Items visible in the inclusive date-key range `[fromKey, toKey]`: either a
 * reset marker lands on a day in the range, or the derived weekly span
 * `[windowStartMs, windowEndMs]` overlaps it (so weekly capacity bars stay
 * visible across every day of the active week/month view).
 */
export function quotaItemsInDateRange(
  items: readonly CalendarQuotaItem[],
  fromKey: string,
  toKey: string,
  timezone: string,
): CalendarQuotaItem[] {
  const fromMs = dayBoundsInZone(fromKey, timezone).startMs;
  const toMs = dayBoundsInZone(toKey, timezone).endMs;
  return items.filter((item) => {
    if (item.resetDateKey !== null && item.resetDateKey >= fromKey && item.resetDateKey <= toKey) return true;
    if (item.windowStartMs !== null && item.windowEndMs !== null) {
      return item.windowStartMs < toMs && item.windowEndMs >= fromMs;
    }
    return false;
  });
}

/** Reset markers occurring strictly on `dateKey`, soonest reset first, then lowest remaining %. */
export function quotaItemsForDateKey(items: readonly CalendarQuotaItem[], dateKey: string): CalendarQuotaItem[] {
  return items
    .filter((item) => item.resetDateKey === dateKey)
    .sort(
      (a, b) =>
        (a.entry.resetMs ?? Number.POSITIVE_INFINITY) - (b.entry.resetMs ?? Number.POSITIVE_INFINITY) ||
        a.entry.leftPct - b.entry.leftPct,
    );
}

/** True when any quota filter differs from its default (drives the Reset button). */
export function hasActiveQuotaFilters(filters: CalendarQuotaFilters): boolean {
  return (
    filters.providerFilter !== null ||
    filters.profileFilter !== null ||
    filters.windowFilter !== DEFAULT_CALENDAR_QUOTA_FILTERS.windowFilter ||
    filters.toneFilter !== DEFAULT_CALENDAR_QUOTA_FILTERS.toneFilter
  );
}

/** Multi-line tooltip for a reset chip/marker. `hideSensitive` masks emails. */
export function calendarQuotaItemTitle(item: CalendarQuotaItem, hideSensitive: boolean): string {
  const e = item.entry;
  const name = maskSensitiveText(e.profileName, hideSensitive);
  const account = e.accountLabel ? ` (${maskSensitiveText(e.accountLabel, hideSensitive)})` : "";
  const lines = [
    `${name}${account}`,
    item.rangeLabel ? `${item.rangeLabel} — 7d window derived from reset` : "No reset timestamp",
    e.resetsAt ? `Resets ${e.resetsAt}` : null,
    e.group ? `Window group: ${e.group}` : null,
    e.summary ? maskSensitiveText(e.summary, hideSensitive) : null,
  ].filter(Boolean);
  return lines.join("\n");
}
