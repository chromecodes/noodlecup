import { beforeEach, describe, expect, it } from "vitest";
import { checkAppUpdate, compareSemver, resetAppUpdateCache } from "./app-update-checker.js";

describe("compareSemver", () => {
  it("compares standard semvers and prereleases accurately", () => {
    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
    expect(compareSemver("0.1.0", "v0.1.0")).toBe(0);
    expect(compareSemver("0.2.0", "0.1.9")).toBe(1);
    expect(compareSemver("0.1.0-beta.1", "0.1.0")).toBe(-1);
    expect(compareSemver("0.1.0", "0.1.0-beta.1")).toBe(1);
    expect(compareSemver("not-a-ver", "0.1.0")).toBeNull();
  });
});

describe("checkAppUpdate", () => {
  beforeEach(() => resetAppUpdateCache());

  it("reports no_releases honestly on GitHub 404", async () => {
    const status = await checkAppUpdate(
      { refresh: true },
      {
        currentVersion: "0.1.0",
        repo: "chromecodes/noodlecup",
        now: () => 1_000,
        fetch: async () => new Response("{}", { status: 404 }),
      },
    );
    expect(status.status).toBe("no_releases");
    expect(status.latestVersion).toBeNull();
    expect(status.releaseUrl).toBe("https://github.com/chromecodes/noodlecup/releases");
  });

  it("detects newer release, validates https URL, and caches within TTL", async () => {
    let calls = 0;
    const status1 = await checkAppUpdate(
      {},
      {
        currentVersion: "0.1.0",
        repo: "chromecodes/noodlecup",
        now: () => 10_000,
        fetch: async () => {
          calls += 1;
          return new Response(
            JSON.stringify({
              tag_name: "v0.2.0",
              html_url: "https://github.com/chromecodes/noodlecup/releases/tag/v0.2.0",
              published_at: "2026-12-28T00:00:00Z",
              body: "Release notes",
            }),
            { status: 200 },
          );
        },
      },
    );
    expect(status1).toMatchObject({
      status: "update_available",
      latestVersion: "0.2.0",
      cached: false,
      releaseUrl: "https://github.com/chromecodes/noodlecup/releases/tag/v0.2.0",
    });

    const status2 = await checkAppUpdate(
      {},
      {
        currentVersion: "0.1.0",
        repo: "chromecodes/noodlecup",
        now: () => 20_000,
        fetch: async () => {
          calls += 1;
          throw new Error("should use cache");
        },
      },
    );
    expect(status2.cached).toBe(true);
    expect(calls).toBe(1);
  });

  it("drops unsafe non-https release URLs and handles network errors honestly", async () => {
    const upToDate = await checkAppUpdate(
      { refresh: true },
      {
        currentVersion: "0.2.0",
        repo: "chromecodes/noodlecup",
        now: () => 30_000,
        fetch: async () =>
          new Response(
            JSON.stringify({ tag_name: "v0.2.0", html_url: "javascript:alert(1)" }),
            { status: 200 },
          ),
      },
    );
    expect(upToDate.status).toBe("up_to_date");
    expect(upToDate.releaseUrl).toBeNull();

    const offline = await checkAppUpdate(
      { refresh: true },
      {
        currentVersion: "0.2.0",
        repo: "chromecodes/noodlecup",
        now: () => 40_000,
        fetch: async () => { throw new Error("network down"); },
      },
    );
    expect(offline.status).toBe("unavailable");
  });

  it("disables cleanly when repo is empty", async () => {
    const disabled = await checkAppUpdate(
      { refresh: true },
      { currentVersion: "0.1.0", repo: "" },
    );
    expect(disabled.status).toBe("disabled");
  });
});
