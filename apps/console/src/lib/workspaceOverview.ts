import type { ThreadStats } from "@noodlecup/domain";
import type { ListeningPortRecord, RelayStatusView } from "../api.js";
import type { ScheduledTaskRecord, ServiceInstanceRecord } from "./connectionsTypes.js";
import type { ProcessListResult } from "./phaseT9Types.js";
import { countSubagentsByStatus, type SubagentSummary } from "./subagents.js";

/** Tabs inside the floating Workspace Overview popover. */
export type OverviewTabId = "overview" | "services" | "tasks" | "subagents";

/** Aggregated live snapshot fetched only while the overview popover is open. */
export interface WorkspaceOverviewSnapshot {
  services: readonly ServiceInstanceRecord[] | null;
  processes: ProcessListResult | null;
  schedules: readonly ScheduledTaskRecord[] | null;
  subagents: readonly SubagentSummary[] | null;
  threadStats: ThreadStats | null;
  relay: RelayStatusView | null;
  /** Live listening TCP ports; `null` when the endpoint is unavailable. */
  ports: readonly ListeningPortRecord[] | null;
}

/** Honest summary counts derived from `WorkspaceOverviewSnapshot` (`null` = unavailable). */
export interface WorkspaceOverviewSummary {
  servicesRunning: number | null;
  servicesTotal: number | null;
  servicesErrored: number | null;
  processesCount: number | null;
  processesRssBytes: number | null;
  tasksEnabled: number | null;
  tasksTotal: number | null;
  tasksErrored: number | null;
  subagentsRunning: number | null;
  subagentsErrored: number | null;
  subagentsTotal: number | null;
  /** Unique listening port numbers (IPv4+IPv6 dual-bind of one port counts as 1); `null` when unavailable. */
  portsCount: number | null;
  activeBadgeCount: number;
  errorCount: number;
  hasError: boolean;
}

export const EMPTY_WORKSPACE_OVERVIEW_SNAPSHOT: WorkspaceOverviewSnapshot = {
  services: null,
  processes: null,
  schedules: null,
  subagents: null,
  threadStats: null,
  relay: null,
  ports: null,
};

function finiteNonNegative(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function sumReportedRss(processes: ProcessListResult): number | null {
  if (finiteNonNegative(processes.summary?.totalRssBytes)) {
    return processes.summary.totalRssBytes;
  }
  let total = 0;
  let reported = 0;
  for (const proc of processes.processes) {
    if (finiteNonNegative(proc.rssBytes)) {
      total += proc.rssBytes;
      reported += 1;
    }
  }
  return reported > 0 ? total : null;
}

/**
 * Compute honest overview counts from a live snapshot.
 * Unavailable sections stay `null` rather than fabricating zeros.
 */
export function summarizeWorkspaceOverview(
  snapshot: WorkspaceOverviewSnapshot,
): WorkspaceOverviewSummary {
  let servicesRunning: number | null = null;
  let servicesTotal: number | null = null;
  let servicesErrored: number | null = null;
  if (snapshot.services !== null) {
    servicesTotal = snapshot.services.length;
    servicesRunning = 0;
    servicesErrored = 0;
    for (const s of snapshot.services) {
      if (s.status === "running") servicesRunning += 1;
      else if (s.status === "errored") servicesErrored += 1;
    }
  }

  let processesCount: number | null = null;
  let processesRssBytes: number | null = null;
  if (snapshot.processes !== null) {
    processesCount = finiteNonNegative(snapshot.processes.summary?.activeCount)
      ? snapshot.processes.summary.activeCount
      : snapshot.processes.processes.length;
    processesRssBytes = sumReportedRss(snapshot.processes);
  }

  let tasksEnabled: number | null = null;
  let tasksTotal: number | null = null;
  let tasksErrored: number | null = null;
  if (snapshot.schedules !== null) {
    tasksTotal = snapshot.schedules.length;
    tasksEnabled = 0;
    tasksErrored = 0;
    for (const t of snapshot.schedules) {
      if (t.enabled) tasksEnabled += 1;
      if (t.lastStatus === "error") tasksErrored += 1;
    }
  }

  let subagentsRunning: number | null = null;
  let subagentsErrored: number | null = null;
  let subagentsTotal: number | null = null;
  if (snapshot.subagents !== null) {
    const counts = countSubagentsByStatus(snapshot.subagents);
    subagentsTotal = counts.total;
    subagentsRunning = counts.running;
    subagentsErrored = counts.error;
  }

  // Unique port numbers so an IPv4+IPv6 dual-bind of the same port counts once.
  let portsCount: number | null = null;
  if (snapshot.ports !== null) {
    portsCount = new Set(snapshot.ports.map((p) => p.port)).size;
  }

  const relayErrored = snapshot.relay?.state === "error" ? 1 : 0;
  const activeBadgeCount = (servicesRunning ?? 0) + (subagentsRunning ?? 0);
  const errorCount = (servicesErrored ?? 0) + (tasksErrored ?? 0) + (subagentsErrored ?? 0) + relayErrored;

  return {
    servicesRunning,
    servicesTotal,
    servicesErrored,
    processesCount,
    processesRssBytes,
    tasksEnabled,
    tasksTotal,
    tasksErrored,
    subagentsRunning,
    subagentsErrored,
    subagentsTotal,
    portsCount,
    activeBadgeCount,
    errorCount,
    hasError: errorCount > 0,
  };
}

/**
 * Rounded integer cache hit percentage (`0..100`) when `inputTokens > 0` and
 * `cacheReadTokens` is a finite non-negative number; otherwise `null`.
 */
export function computeCacheHitPct(
  stats: Pick<ThreadStats, "inputTokens" | "cacheReadTokens"> | null | undefined,
): number | null {
  if (!stats) return null;
  const input = stats.inputTokens;
  const cacheRead = stats.cacheReadTokens;
  if (typeof input !== "number" || !Number.isFinite(input) || input <= 0) return null;
  if (typeof cacheRead !== "number" || !Number.isFinite(cacheRead) || cacheRead < 0) return null;
  const pct = Math.round((cacheRead / input) * 100);
  return Math.max(0, Math.min(100, pct));
}

/**
 * Compact relative time label for past and future epochs (`"5m ago"`, `"in 2h"`, `"now"`).
 * Returns `"—"` when `ts` is null, undefined, or non-finite.
 */
export function formatRelativeTimeShort(
  ts: number | null | undefined,
  now: number = Date.now(),
): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts) || !Number.isFinite(now)) {
    return "—";
  }
  const diffMs = ts - now;
  const absSec = Math.floor(Math.abs(diffMs) / 1000);
  if (absSec < 5) return "now";

  let unit: string;
  if (absSec < 60) {
    unit = `${absSec}s`;
  } else {
    const absMin = Math.floor(absSec / 60);
    if (absMin < 60) {
      unit = `${absMin}m`;
    } else {
      const absHours = Math.floor(absMin / 60);
      if (absHours < 24) {
        unit = `${absHours}h`;
      } else {
        unit = `${Math.floor(absHours / 24)}d`;
      }
    }
  }
  return diffMs > 0 ? `in ${unit}` : `${unit} ago`;
}

/** Compute the highest reported CPU% across processes, or `null` when none report CPU. */
export function totalProcessCpuPct(processes: ProcessListResult | null): number | null {
  if (!processes) return null;
  let total = 0;
  let reported = 0;
  for (const proc of processes.processes) {
    if (finiteNonNegative(proc.cpuPct)) {
      total += proc.cpuPct;
      reported += 1;
    }
  }
  return reported > 0 ? total : null;
}
