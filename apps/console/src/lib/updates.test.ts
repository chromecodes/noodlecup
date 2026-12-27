import { describe, expect, it } from "vitest";
import type { HarnessVersionInfo } from "../api.js";
import { summarizeUpdates } from "./updates.js";

function harness(overrides: Partial<HarnessVersionInfo> & Pick<HarnessVersionInfo, "harnessId">): HarnessVersionInfo {
  return {
    displayName: overrides.harnessId,
    binary: overrides.harnessId,
    installed: true,
    version: "1.0.0",
    canUpdate: true,
    updateHint: "update",
    error: null,
    latestVersion: null,
    updateAvailable: false,
    updateNotice: null,
    ...overrides,
  };
}

describe("summarizeUpdates", () => {
  it("reports unavailable honestly when server returned null", () => {
    const s = summarizeUpdates(null);
    expect(s.installedCount).toBe(0);
    expect(s.updatableCount).toBe(0);
    expect(s.updatesAvailableCount).toBe(0);
    expect(s.statusLabel).toMatch(/unavailable/i);
  });

  it("reports zero notifications honestly when no harness emitted an update notice", () => {
    const s = summarizeUpdates([
      harness({ harnessId: "pi", version: "1.11.0" }),
      harness({ harnessId: "opencode", version: "2.6.7" }),
      harness({ harnessId: "codex", installed: false, version: null }),
    ]);
    expect(s.installedCount).toBe(2);
    expect(s.updatableCount).toBe(2);
    expect(s.updatesAvailableCount).toBe(0);
    expect(s.statusLabel).toBe("No update notifications reported");
  });

  it("counts only installed harnesses that have a real update notification", () => {
    const s = summarizeUpdates([
      harness({
        harnessId: "pi",
        version: "1.11.0",
        latestVersion: "1.12.0",
        updateAvailable: true,
        updateNotice: "Update available: 1.11.0 -> 1.12.0",
      }),
      harness({ harnessId: "opencode", version: "2.6.7", canUpdate: false }),
      harness({
        harnessId: "claude",
        installed: false,
        updateAvailable: true,
        updateNotice: "should be ignored",
      }),
    ]);
    expect(s.installedCount).toBe(2);
    expect(s.updatableCount).toBe(1);
    expect(s.updatesAvailableCount).toBe(1);
    expect(s.notifiedHarnesses.map((h) => h.harnessId)).toEqual(["pi"]);
    expect(s.statusLabel).toBe("1 update notification detected");
  });
});
