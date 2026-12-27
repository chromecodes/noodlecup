import { describe, expect, it } from "vitest";
import type { AppUpdateStatus, HarnessVersionInfo } from "../api.js";
import { createUpdateStore, UPDATE_CHECK_COOLDOWN_MS } from "./updateStore.js";

function makeHarness(overrides: Partial<HarnessVersionInfo> = {}): HarnessVersionInfo {
  return {
    harnessId: "pi",
    displayName: "Pi",
    binary: "pi",
    installed: true,
    version: "1.11.0",
    canUpdate: true,
    updateHint: "npm install -g @earendil-works/pi-coding-agent@latest",
    error: null,
    ...overrides,
  };
}

describe("createUpdateStore", () => {
  it("deduplicates concurrent checks, enforces cooldown, and updates summary count", async () => {
    let clock = 1_000;
    let calls = 0;
    let auto = true;
    const store = createUpdateStore({
      now: () => clock,
      readAutoCheck: () => auto,
      writeAutoCheck: (v) => { auto = v; },
      fetchHarnesses: async () => {
        calls += 1;
        return {
          ok: true,
          data: [
            makeHarness({
              updateAvailable: true,
              latestVersion: "1.12.0",
              updateNotice: "Update available: 1.11.0 -> 1.12.0",
              updateSource: "session",
              updateDetectedAt: clock,
            }),
          ],
        };
      },
      fetchAppUpdate: async () => ({ ok: true, data: null }),
    });

    await Promise.all([store.checkHarnesses(), store.checkHarnesses()]);
    expect(calls).toBe(1);
    expect(store.getSnapshot().summary.updatesAvailableCount).toBe(1);

    clock += 60_000;
    await store.checkHarnesses();
    expect(calls).toBe(1);

    clock += UPDATE_CHECK_COOLDOWN_MS;
    await store.checkHarnesses();
    expect(calls).toBe(2);

    await store.checkHarnesses({ force: true });
    expect(calls).toBe(3);
  });

  it("skips passive checks when autoCheck is disabled while allowing forced checks", async () => {
    let harnessCalls = 0;
    let appCalls = 0;
    let auto = false;
    const appStatus: AppUpdateStatus = {
      status: "no_releases",
      currentVersion: "0.1.0",
      latestVersion: null,
      releaseUrl: "https://github.com/chromecodes/noodlecup/releases",
      publishedAt: null,
      releaseNotes: null,
      checkedAt: 5_000,
      message: "No published GitHub releases yet.",
      cached: false,
    };
    const store = createUpdateStore({
      now: () => 5_000,
      readAutoCheck: () => auto,
      writeAutoCheck: (v) => { auto = v; },
      fetchHarnesses: async () => {
        harnessCalls += 1;
        return { ok: true, data: [makeHarness()] };
      },
      fetchAppUpdate: async () => {
        appCalls += 1;
        return { ok: true, data: appStatus };
      },
    });

    await store.checkHarnesses();
    await store.checkAppUpdate();
    expect(harnessCalls).toBe(0);
    expect(appCalls).toBe(0);

    await store.checkAppUpdate({ force: true });
    expect(appCalls).toBe(1);
    expect(store.getSnapshot().appUpdate?.status).toBe("no_releases");

    store.setAutoCheck(true);
    expect(store.getSnapshot().autoCheck).toBe(true);
    await store.checkHarnesses();
    expect(harnessCalls).toBe(1);
  });
});
