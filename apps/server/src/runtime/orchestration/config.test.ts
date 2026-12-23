import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORCHESTRATION_CONFIG,
  leaseTtlMs,
  resolveOrchestrationConfig,
} from "./config.js";

describe("orchestration config", () => {
  it("exposes blueprint defaults frozen", () => {
    expect(DEFAULT_ORCHESTRATION_CONFIG).toMatchObject({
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
    expect(Object.isFrozen(DEFAULT_ORCHESTRATION_CONFIG)).toBe(true);
  });

  it("merges overrides and derives lease TTL (heartbeat x missed beats)", () => {
    expect(leaseTtlMs()).toBe(30_000);
    const merged = resolveOrchestrationConfig({
      leaseHeartbeatMs: 1000,
      leaseMissedBeatsLimit: 4,
      verificationMaxAttempts: 2,
      checkpointsEnabled: false,
    });
    expect(merged.leaseHeartbeatMs).toBe(1000);
    expect(leaseTtlMs(merged)).toBe(4000);
    expect(merged.verificationMaxAttempts).toBe(2);
    expect(merged.checkpointsEnabled).toBe(false);
    expect(merged.handoverPruneAfterDays).toBe(7);
  });

  it("sanitizes invalid numeric knobs to safe defaults/bounds", () => {
    const merged = resolveOrchestrationConfig({
      leaseHeartbeatMs: Number.NaN,
      leaseMissedBeatsLimit: -3,
      verificationMaxAttempts: Number.NaN,
      checkpointsKeepPerThread: 0,
      checkpointsMaxAgeDays: -1,
      conflictRadarDebounceMs: Number.NaN,
    });
    expect(merged.leaseHeartbeatMs).toBe(15_000);
    expect(merged.leaseMissedBeatsLimit).toBe(2);
    expect(merged.verificationMaxAttempts).toBe(3);
    expect(merged.checkpointsKeepPerThread).toBe(1);
    expect(merged.checkpointsMaxAgeDays).toBe(14);
    expect(merged.conflictRadarDebounceMs).toBe(1500);
    expect(leaseTtlMs(merged)).toBe(30_000);
  });
});
