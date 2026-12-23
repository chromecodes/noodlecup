/**
 * Orchestration tuning knobs (Track A master blueprint §5). Defaults live here
 * only; modules accept a resolved config instead of hardcoding timings.
 */
export interface OrchestrationConfig {
  /** Lease watchdog sweep interval. */
  leaseHeartbeatMs: number;
  /** Lease TTL = heartbeat × this limit (default 30s). */
  leaseMissedBeatsLimit: number;
  /** Maximum verification attempts before human escalation. */
  verificationMaxAttempts: number;
  /** (M1 telemetry knob) Escalate after N observed file handovers. */
  worktreePromoteOnHandovers: number;
  /** (M1 telemetry knob) Escalate after N touched files. */
  worktreePromoteOnTouchedFiles: number;
  /** Completed handovers become prunable after this many days. */
  handoverPruneAfterDays: number;
  /** Enable automatic turn checkpoint refs. */
  checkpointsEnabled: boolean;
  /** Number of newest checkpoint refs kept per thread. */
  checkpointsKeepPerThread: number;
  /** Checkpoints older than this are pruned even within keepPerThread. */
  checkpointsMaxAgeDays: number;
  /** Enable read-only conflict radar. */
  conflictRadarEnabled: boolean;
  /** Debounce window for conflict radar emits. */
  conflictRadarDebounceMs: number;
}

export const DEFAULT_ORCHESTRATION_CONFIG: Readonly<OrchestrationConfig> = Object.freeze({
  leaseHeartbeatMs: 15_000,
  leaseMissedBeatsLimit: 2,
  verificationMaxAttempts: 3,
  worktreePromoteOnHandovers: 3,
  worktreePromoteOnTouchedFiles: 8,
  handoverPruneAfterDays: 7,
  checkpointsEnabled: true,
  checkpointsKeepPerThread: 20,
  checkpointsMaxAgeDays: 14,
  conflictRadarEnabled: true,
  conflictRadarDebounceMs: 1500,
});

export function resolveOrchestrationConfig(
  overrides: Partial<OrchestrationConfig> = {},
): OrchestrationConfig {
  const merged: OrchestrationConfig = { ...DEFAULT_ORCHESTRATION_CONFIG, ...overrides };
  // Guard numeric knobs against NaN/negative values.
  const positive = (value: number, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
  merged.leaseHeartbeatMs = positive(merged.leaseHeartbeatMs, DEFAULT_ORCHESTRATION_CONFIG.leaseHeartbeatMs);
  merged.leaseMissedBeatsLimit = Math.max(1, positive(merged.leaseMissedBeatsLimit, DEFAULT_ORCHESTRATION_CONFIG.leaseMissedBeatsLimit));
  merged.verificationMaxAttempts = Math.max(1, Math.floor(positive(merged.verificationMaxAttempts, DEFAULT_ORCHESTRATION_CONFIG.verificationMaxAttempts)));
  merged.worktreePromoteOnHandovers = Math.max(1, Math.floor(positive(merged.worktreePromoteOnHandovers, DEFAULT_ORCHESTRATION_CONFIG.worktreePromoteOnHandovers)));
  merged.worktreePromoteOnTouchedFiles = Math.max(1, Math.floor(positive(merged.worktreePromoteOnTouchedFiles, DEFAULT_ORCHESTRATION_CONFIG.worktreePromoteOnTouchedFiles)));
  merged.handoverPruneAfterDays = positive(merged.handoverPruneAfterDays, DEFAULT_ORCHESTRATION_CONFIG.handoverPruneAfterDays);
  merged.checkpointsKeepPerThread = Math.max(1, Math.floor(positive(merged.checkpointsKeepPerThread, DEFAULT_ORCHESTRATION_CONFIG.checkpointsKeepPerThread)));
  merged.checkpointsMaxAgeDays = positive(merged.checkpointsMaxAgeDays, DEFAULT_ORCHESTRATION_CONFIG.checkpointsMaxAgeDays);
  merged.conflictRadarDebounceMs = positive(merged.conflictRadarDebounceMs, DEFAULT_ORCHESTRATION_CONFIG.conflictRadarDebounceMs);
  return merged;
}

/** Lease TTL derived from interval × missed beats (default 15s × 2 = 30s). */
export function leaseTtlMs(config: OrchestrationConfig = DEFAULT_ORCHESTRATION_CONFIG): number {
  return config.leaseHeartbeatMs * config.leaseMissedBeatsLimit;
}
