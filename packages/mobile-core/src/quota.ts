import type { ProfileRecord } from "@noodlecup/domain";

/** One provider-reported quota window (moved verbatim from console `api.ts`). */
export interface ParsedQuotaWindow {
  id: string;
  label?: string;
  window?: string;
  group?: string;
  usedPct: number;
  resetsAt?: string;
  summary?: string;
}

export interface ParsedQuota {
  usedPct: number;
  resetsAt?: string;
  summary?: string;
  windows?: ParsedQuotaWindow[];
}

/** Parse a profile's persisted quota snapshot JSON; `null` when absent/invalid. */
export function parseQuota(p: ProfileRecord): ParsedQuota | null {
  if (!p.quotaSnapshotJson) return null;
  try {
    const q = JSON.parse(p.quotaSnapshotJson) as {
      usedPct?: unknown;
      resetsAt?: unknown;
      summary?: unknown;
      windows?: unknown;
    };
    if (typeof q.usedPct !== "number" || !Number.isFinite(q.usedPct)) return null;
    const windows = Array.isArray(q.windows)
      ? q.windows
          .filter(
            (w): w is Record<string, unknown> =>
              Boolean(w) &&
              typeof w === "object" &&
              typeof (w as Record<string, unknown>).id === "string" &&
              typeof (w as Record<string, unknown>).usedPct === "number" &&
              Number.isFinite((w as Record<string, unknown>).usedPct),
          )
          .map((w) => ({
            id: String(w.id),
            ...(typeof w.label === "string" && w.label ? { label: w.label } : {}),
            ...(typeof w.window === "string" && w.window ? { window: w.window } : {}),
            ...(typeof w.group === "string" && w.group ? { group: w.group } : {}),
            usedPct: w.usedPct as number,
            ...(typeof w.resetsAt === "string" && w.resetsAt ? { resetsAt: w.resetsAt } : {}),
            ...(typeof w.summary === "string" && w.summary ? { summary: w.summary } : {}),
          }))
      : undefined;
    return {
      usedPct: q.usedPct,
      ...(typeof q.resetsAt === "string" && q.resetsAt ? { resetsAt: q.resetsAt } : {}),
      ...(typeof q.summary === "string" && q.summary ? { summary: q.summary } : {}),
      ...(windows && windows.length > 0 ? { windows } : {}),
    };
  } catch { return null; }
}

/**
 * Pure accumulated-limits, color-threshold, and privacy-masking helpers for
 * Usage → Limits. Honest by construction: never fabricates missing windows
 * (e.g., if harnesses only report weekly limits, `session` returns `null`
 * remaining percentage). React-free, DOM-free, fetch-free — tested in
 * `quota.test.ts`. Extracted from `apps/console/src/lib/quotaSummary.ts`
 * (console re-export shim lands post-merge; see README).
 */

export type QuotaWindowKind = "session" | "weekly" | "other";
export type QuotaTone = "blue" | "yellow" | "red" | "muted";

export interface QuotaAccountEntry {
  profileId: string;
  profileName: string;
  harnessId: string;
  status: string;
  accountLabel: string | null;
  planLabel: string | null;
  windowKind: QuotaWindowKind;
  windowId: string;
  window: string | null;
  group: string | null;
  windowLabel: string | null;
  usedPct: number;
  leftPct: number;
  resetsAt: string | null;
  resetMs: number | null;
  countdown: string | null;
  resetPassed: boolean;
  summary: string | null;
}

export interface AccumulatedWindowSummary {
  kind: QuotaWindowKind;
  windowKey: string;
  title: string;
  reportingCount: number;
  leftPct: number | null;
  usedPct: number | null;
  /** Exact sum of remaining % across reporting accounts (1 decimal). */
  sumLeftPct: number | null;
  /** Total capacity across reporting accounts (`reportingCount * 100`). */
  capacityPct: number;
  nextResetAt: string | null;
  resetCountdown: string | null;
  hasExpiredReset: boolean;
  /** Exact pool % gained when the soonest-resetting future account refreshes. */
  refreshPct: number | null;
  /** Formatted line like `↻ +50% in 3h 44m` or honest status text. */
  refreshLine: string | null;
  /** Sorted contributing account entries for this specific window. */
  entries: QuotaAccountEntry[];
}

export interface AccumulatedLimitsResult {
  session: AccumulatedWindowSummary;
  weekly: AccumulatedWindowSummary;
  /** Additional provider-named windows (e.g. `"monthly"`), each with its own summary. */
  otherWindows: AccumulatedWindowSummary[];
  /** Ordered list of all window summaries: weekly, 5h session, then provider-named windows. */
  windows: AccumulatedWindowSummary[];
  /** Legacy entries lacking both explicit `window` and recognizable weekly/session metadata. */
  otherEntries: QuotaAccountEntry[];
  accounts: QuotaAccountEntry[];
  reportingProfileCount: number;
  totalProfileCount: number;
}

// Strict 5-hour session tokens only (typical on Pro & Ultra plans).
// Deliberately excludes broad tokens like "day"/"daily" which falsely match
// weekly summary strings such as "fully refresh in 1 day, 18 hours".
const SESSION_RE = /(?:^|[^a-z0-9])(session|5h|5[-_ ]?hour|five[-_ ]?hour|short[-_ ]?term)(?:$|[^a-z0-9])/i;
const WEEKLY_RE = /(?:^|[^a-z0-9])(week|weekly|7d|7[-_ ]?day)(?:$|[^a-z0-9])/i;
const EMAIL_RE = /([A-Za-z0-9._%+-])([A-Za-z0-9._%+-]*)@([A-Za-z0-9.-]+)\.([A-Za-z]{2,})/g;

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Consistent 3-tier color tone for remaining quota percentage across ALL
 * Limits metrics:
 * - 100% to 40% left (`>= 40`) → `"blue"` (`--chart-primary` for bar fills)
 * - below 40% and above 10% left (`> 10 && < 40`) → `"yellow"` (`--chart-warning` for bar fills)
 * - 10% and below left (`<= 10`) → `"red"` (`--chart-destructive` for bar fills)
 * - `null` / non-finite → `"muted"`
 */
export function quotaRemainingTone(leftPct: number | null | undefined): QuotaTone {
  if (typeof leftPct !== "number" || !Number.isFinite(leftPct)) return "muted";
  const clamped = clampPct(leftPct);
  if (clamped >= 40) return "blue";
  if (clamped > 10) return "yellow";
  return "red";
}

export function quotaToneBarClass(tone: QuotaTone): string {
  switch (tone) {
    case "blue":
      return "bg-[var(--chart-primary)]";
    case "yellow":
      return "bg-[var(--chart-warning)]";
    case "red":
      return "bg-[var(--chart-destructive)]";
    default:
      return "bg-[var(--subtle-foreground)]";
  }
}

export function quotaToneTextClass(tone: QuotaTone): string {
  switch (tone) {
    case "blue":
      return "text-[var(--primary)]";
    case "yellow":
      return "text-[var(--warning-text)]";
    case "red":
      return "text-[var(--destructive-text)]";
    default:
      return "text-[var(--subtle-foreground)]";
  }
}

export function normalizeWindowKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  return cleaned || null;
}

export function classifyQuotaWindow(meta: {
  window?: string | null;
  id?: string | null;
  label?: string | null;
  summary?: string | null;
}): QuotaWindowKind {
  const explicit = normalizeWindowKey(meta.window);
  if (explicit) {
    if (explicit === "5h" || explicit === "session") return "session";
    if (explicit === "weekly" || explicit === "week") return "weekly";
    return "other";
  }
  const haystack = [meta.id, meta.label, meta.summary].filter(Boolean).join(" ");
  if (SESSION_RE.test(haystack)) return "session";
  if (WEEKLY_RE.test(haystack)) return "weekly";
  return "other";
}

function windowGroupKey(entry: QuotaAccountEntry): string {
  const explicit = normalizeWindowKey(entry.window);
  if (explicit) {
    if (explicit === "week") return "weekly";
    if (explicit === "session") return "5h";
    return explicit;
  }
  if (entry.windowKind === "weekly") return "weekly";
  if (entry.windowKind === "session") return "5h";
  return "other";
}

function formatWindowTitle(windowKey: string, entries: readonly QuotaAccountEntry[]): string {
  if (windowKey === "weekly") return "Weekly";
  if (windowKey === "5h") return "5h Session";
  if (windowKey === "session") return "Session";
  const firstLabel = entries.find((e) => e.windowLabel)?.windowLabel?.trim();
  if (firstLabel && entries.every((e) => !e.windowLabel || e.windowLabel.trim() === firstLabel)) {
    return firstLabel;
  }
  return windowKey
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function parseResetMs(resetsAt: string | null | undefined): number | null {
  if (!resetsAt) return null;
  const ms = Date.parse(resetsAt);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Format duration until `resetsAt` relative to `nowMs`.
 * Examples: `"4h 27m"`, `"2d 17h"`, `"42m"`, `"<1m"`, `"now"`, or `null`.
 */
export function formatResetCountdown(resetsAt: string | null | undefined, nowMs: number = Date.now()): string | null {
  const target = parseResetMs(resetsAt);
  if (target === null) return null;
  const diffMs = target - nowMs;
  if (diffMs <= 0) return "now";
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return "<1m";
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

/** Format a remaining percentage cleanly (integer when exact, 1 decimal otherwise). */
export function formatRemainingPct(leftPct: number): string {
  const rounded = round1(clampPct(leftPct));
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function sortWindowEntries(entries: readonly QuotaAccountEntry[]): QuotaAccountEntry[] {
  return [...entries].sort((a, b) => {
    const aFuture = a.resetMs !== null && !a.resetPassed;
    const bFuture = b.resetMs !== null && !b.resetPassed;
    if (aFuture && bFuture) {
      const diff = (a.resetMs ?? Infinity) - (b.resetMs ?? Infinity);
      if (diff !== 0) return diff;
    } else if (aFuture !== bFuture) {
      return aFuture ? -1 : 1;
    }
    return a.leftPct - b.leftPct;
  });
}

function summarizeWindowBucket(
  kind: QuotaWindowKind,
  windowKey: string,
  title: string,
  entries: readonly QuotaAccountEntry[],
  nowMs: number,
): AccumulatedWindowSummary {
  if (entries.length === 0) {
    return {
      kind,
      windowKey,
      title,
      reportingCount: 0,
      leftPct: null,
      usedPct: null,
      sumLeftPct: null,
      capacityPct: 0,
      nextResetAt: null,
      resetCountdown: null,
      hasExpiredReset: false,
      refreshPct: null,
      refreshLine: null,
      entries: [],
    };
  }
  const sorted = sortWindowEntries(entries);
  const sumUsed = sorted.reduce((acc, e) => acc + e.usedPct, 0);
  const sumLeft = sorted.reduce((acc, e) => acc + e.leftPct, 0);
  const meanUsed = clampPct(sumUsed / sorted.length);
  const usedPct = Math.round(meanUsed);
  const leftPct = Math.round(clampPct(100 - meanUsed));
  const sumLeftPct = round1(sumLeft);
  const capacityPct = sorted.length * 100;

  const future = sorted
    .filter((e) => e.resetMs !== null && e.resetMs > nowMs)
    .sort((a, b) => (a.resetMs ?? Infinity) - (b.resetMs ?? Infinity));
  const hasExpiredReset = sorted.some((e) => e.resetPassed);
  const soonest = future[0] ?? null;
  const nextResetAt = soonest?.resetsAt ?? null;
  const resetCountdown = soonest ? formatResetCountdown(soonest.resetsAt, nowMs) : null;
  // When the soonest future account refreshes to 100%, the accumulated pool gains `usedPct / N`.
  const refreshPct = soonest ? Math.round(soonest.usedPct / sorted.length) : null;
  let refreshLine: string | null = null;
  if (resetCountdown && refreshPct !== null && refreshPct > 0) {
    refreshLine = `↻ +${refreshPct}% in ${resetCountdown}`;
  } else if (resetCountdown) {
    refreshLine = `↻ resets in ${resetCountdown}`;
  } else if (hasExpiredReset) {
    refreshLine = "Reset passed — refresh discovery";
  }

  return {
    kind,
    windowKey,
    title,
    reportingCount: sorted.length,
    leftPct,
    usedPct,
    sumLeftPct,
    capacityPct,
    nextResetAt,
    resetCountdown,
    hasExpiredReset,
    refreshPct,
    refreshLine,
    entries: sorted,
  };
}

function entryFromWindow(
  profile: ProfileRecord,
  w: ParsedQuotaWindow,
  nowMs: number,
): QuotaAccountEntry {
  const usedPct = clampPct(w.usedPct);
  const resetMs = parseResetMs(w.resetsAt);
  const resetPassed = resetMs !== null && resetMs <= nowMs;
  return {
    profileId: profile.id,
    profileName: profile.name,
    harnessId: profile.harnessId,
    status: profile.status,
    accountLabel: profile.accountLabel ?? null,
    planLabel: profile.planLabel ?? null,
    windowKind: classifyQuotaWindow({ window: w.window, id: w.id, label: w.label, summary: w.summary }),
    windowId: w.id,
    window: w.window ?? null,
    group: w.group ?? null,
    windowLabel: w.label ?? null,
    usedPct,
    leftPct: round1(clampPct(100 - usedPct)),
    resetsAt: w.resetsAt ?? null,
    resetMs,
    countdown: formatResetCountdown(w.resetsAt, nowMs),
    resetPassed,
    summary: w.summary ?? null,
  };
}

/** Aggregate real persisted quota snapshots across all reporting profiles. */
export function computeAccumulatedLimits(
  profiles: readonly ProfileRecord[],
  nowMs: number = Date.now(),
): AccumulatedLimitsResult {
  const accounts: QuotaAccountEntry[] = [];
  const reportingIds = new Set<string>();
  const seenEntries = new Set<string>();

  const pushUnique = (entry: QuotaAccountEntry) => {
    const key = `${entry.profileId}:${entry.windowId}`;
    if (seenEntries.has(key)) return;
    seenEntries.add(key);
    accounts.push(entry);
  };

  for (const profile of profiles) {
    const quota = parseQuota(profile);
    if (!quota) continue;
    reportingIds.add(profile.id);
    if (quota.windows && quota.windows.length > 0) {
      for (const w of quota.windows) {
        pushUnique(entryFromWindow(profile, w, nowMs));
      }
    } else {
      pushUnique(
        entryFromWindow(
          profile,
          {
            id: "default",
            usedPct: quota.usedPct,
            ...(quota.resetsAt ? { resetsAt: quota.resetsAt } : {}),
            ...(quota.summary ? { summary: quota.summary } : {}),
          },
          nowMs,
        ),
      );
    }
  }

  const grouped = new Map<string, QuotaAccountEntry[]>();
  const otherEntries: QuotaAccountEntry[] = [];
  for (const entry of accounts) {
    const key = windowGroupKey(entry);
    if (key === "other") {
      otherEntries.push(entry);
      continue;
    }
    const list = grouped.get(key) ?? [];
    list.push(entry);
    grouped.set(key, list);
  }

  const weekly = summarizeWindowBucket("weekly", "weekly", "Weekly", grouped.get("weekly") ?? [], nowMs);
  const session = summarizeWindowBucket("session", "5h", "5h Session", grouped.get("5h") ?? [], nowMs);
  const otherWindows = [...grouped.entries()]
    .filter(([key]) => key !== "weekly" && key !== "5h")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entries]) => summarizeWindowBucket("other", key, formatWindowTitle(key, entries), entries, nowMs));

  return {
    session,
    weekly,
    otherWindows,
    windows: [weekly, session, ...otherWindows],
    otherEntries: sortWindowEntries(otherEntries),
    accounts: sortWindowEntries(accounts),
    reportingProfileCount: reportingIds.size,
    totalProfileCount: profiles.length,
  };
}

/** Mask email addresses inside arbitrary display text (names, summaries). */
export function maskSensitiveText(text: string | null | undefined, hidden: boolean): string {
  if (!text) return "";
  if (!hidden) return text;
  return text.replace(EMAIL_RE, (_full, first: string, _rest: string, _host: string, tld: string) => `${first}•••@•••.${tld}`);
}

/** Mask an account identifier (`accountLabel`) when privacy mode is active. */
export function maskAccountLabel(
  label: string | null | undefined,
  hidden: boolean,
  fallback = "Hidden account",
): string {
  if (!label) return "";
  if (!hidden) return label;
  const redacted = maskSensitiveText(label, true);
  if (redacted !== label) return redacted;
  return fallback;
}
