import { describe, expect, it } from "vitest";
import {
  runDeploySmokeBrowser,
  type DeploySmokeBrowserRunner,
} from "./deploy-smoke-browser.js";

interface RunnerScript {
  openError?: Error;
  httpStatus?: number | null;
  consoleEntries?: Array<{ level?: string; text?: string }>;
  networkEntries?: Array<{ url?: string; method?: string; status?: number; error?: string }>;
  perfMetrics?: { supported?: boolean; ttfbMs?: number | null; domContentLoadedMs?: number | null; loadMs?: number | null; lcpMs?: number | null; cls?: number | null };
  consoleError?: Error;
  networkError?: Error;
  closeError?: Error;
}

function fakeRunner(script: RunnerScript, journal: { calls: string[]; closedWith: Array<string | undefined> }): DeploySmokeBrowserRunner {
  return {
    async open(url) {
      journal.calls.push(`open:${url}`);
      if (script.openError) throw script.openError;
      return {
        ...(script.httpStatus !== undefined ? { httpStatus: script.httpStatus } : {}),
        url,
        tabId: "tab-1",
      };
    },
    async consoleLogs() {
      journal.calls.push("consoleLogs");
      if (script.consoleError) throw script.consoleError;
      return script.consoleEntries ?? [];
    },
    async networkErrors() {
      journal.calls.push("networkErrors");
      if (script.networkError) throw script.networkError;
      return script.networkEntries ?? [];
    },
    async perfMetrics() {
      journal.calls.push("perfMetrics");
      return script.perfMetrics ?? { supported: false };
    },
    async closeTab(tabId) {
      journal.calls.push(`closeTab:${tabId ?? "none"}`);
      journal.closedWith.push(tabId);
      if (script.closeError) throw script.closeError;
    },
  };
}

const loopbackUrl = "http://127.0.0.1:4173/";

describe("runDeploySmokeBrowser — validation", () => {
  it("rejects non-http(s) protocols before touching the runner", async () => {
    let called = false;
    const res = await runDeploySmokeBrowser("ftp://example.com", {
      runner: fakeRunner({}, { calls: [], closedWith: [] }),
      fetchImpl: async () => {
        called = true;
        throw new Error("should not fetch");
      },
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Unsupported protocol/);
    expect(called).toBe(false);
  });

  it("blocks remote URLs unless allowRemote is explicitly true", async () => {
    const blocked = await runDeploySmokeBrowser("https://example.com", {});
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/loopback/i);
    expect(blocked.browserAvailable).toBe(false);
  });
});

describe("runDeploySmokeBrowser — browser unavailable", () => {
  it("never fabricates a pass when no runner is injected", async () => {
    const res = await runDeploySmokeBrowser(loopbackUrl, {});
    expect(res).toMatchObject({
      ok: false,
      browserAvailable: false,
      url: loopbackUrl,
      httpStatus: null,
      consoleErrorCount: 0,
      networkErrorCount: 0,
      vitals: null,
    });
    expect(res.error).toMatch(/browser session not available/);
  });
});

describe("runDeploySmokeBrowser — happy path", () => {
  it("collects console errors, network errors, vitals, and status; closes the tab", async () => {
    const journal = { calls: [] as string[], closedWith: [] as Array<string | undefined> };
    const res = await runDeploySmokeBrowser(loopbackUrl, {
      runner: fakeRunner(
        {
          consoleEntries: [
            { level: "error", text: "Uncaught TypeError: boom" },
            { level: "info", text: "app ready" },
            { level: "warning", text: "deprecation" },
          ],
          networkEntries: [
            { url: "http://127.0.0.1:4173/api/missing", method: "GET", status: 404, error: "not found" },
          ],
          perfMetrics: { supported: true, ttfbMs: 12, domContentLoadedMs: 60, loadMs: 120, lcpMs: 180, cls: 0.01 },
          httpStatus: 200,
        },
        journal,
      ),
    });
    expect(res.ok).toBe(false); // one console error + one network error
    expect(res.browserAvailable).toBe(true);
    expect(res.httpStatus).toBe(200);
    expect(res.consoleErrorCount).toBe(1);
    expect(res.consoleErrors[0]).toContain("Uncaught TypeError: boom");
    expect(res.consoleErrors[0]).toMatch(/^\[error\]/);
    expect(res.networkErrorCount).toBe(1);
    expect(res.networkErrors[0]).toContain("404");
    expect(res.vitals).toEqual({ ttfbMs: 12, dclMs: 60, loadMs: 120, lcpMs: 180, cls: 0.01 });
    expect(journal.closedWith).toEqual(["tab-1"]);
    expect(journal.calls[journal.calls.length - 1]).toBe("closeTab:tab-1");
  });

  it("reports ok:true for a clean page", async () => {
    const res = await runDeploySmokeBrowser(loopbackUrl, {
      runner: fakeRunner(
        {
          consoleEntries: [{ level: "log", text: "hydrated" }],
          perfMetrics: { supported: true, ttfbMs: 5, domContentLoadedMs: 30, loadMs: 50, lcpMs: 90, cls: 0 },
          httpStatus: 200,
        },
        { calls: [], closedWith: [] },
      ),
    });
    expect(res.ok).toBe(true);
    expect(res.error).toBeNull();
    expect(res.vitals!.lcpMs).toBe(90);
  });
});

describe("runDeploySmokeBrowser — honesty guarantees", () => {
  it("keeps vitals null when the driver does not expose perf metrics", async () => {
    const res = await runDeploySmokeBrowser(loopbackUrl, {
      runner: fakeRunner({ perfMetrics: { supported: false } }, { calls: [], closedWith: [] }),
    });
    expect(res.ok).toBe(true);
    expect(res.vitals).toBeNull();
  });

  it("keeps httpStatus null when both the runner and the probe fail", async () => {
    const res = await runDeploySmokeBrowser(loopbackUrl, {
      runner: fakeRunner({}, { calls: [], closedWith: [] }),
      fetchImpl: async () => {
        throw new Error("probe refused");
      },
    });
    expect(res.httpStatus).toBeNull();
    expect(res.ok).toBe(true);
  });

  it("closes the tab even when console collection throws", async () => {
    const journal = { calls: [] as string[], closedWith: [] as Array<string | undefined> };
    const res = await runDeploySmokeBrowser(loopbackUrl, {
      runner: fakeRunner({ consoleError: new Error("CDP went away") }, journal),
    });
    expect(journal.closedWith).toEqual(["tab-1"]);
    expect(res.consoleErrorCount).toBe(0);
  });

  it("reports open failures honestly and still attempts a close", async () => {
    const journal = { calls: [] as string[], closedWith: [] as Array<string | undefined> };
    const res = await runDeploySmokeBrowser(loopbackUrl, {
      runner: fakeRunner({ openError: new Error("chrome not found") }, journal),
    });
    expect(res.ok).toBe(false);
    expect(res.browserAvailable).toBe(true);
    expect(res.error).toContain("chrome not found");
    expect(journal.closedWith).toEqual([undefined]);
  });

  it("never lets closeTab errors mask the report", async () => {
    const res = await runDeploySmokeBrowser(loopbackUrl, {
      runner: fakeRunner({ closeError: new Error("already closed") }, { calls: [], closedWith: [] }),
    });
    expect(res.ok).toBe(true);
    expect(res.error).toBeNull();
  });

  it("caps error lists to the configured limits", async () => {
    const consoleEntries = Array.from({ length: 40 }, (_, i) => ({ level: "error", text: `e${i}` }));
    const networkEntries = Array.from({ length: 40 }, (_, i) => ({ url: `http://127.0.0.1:9/${i}`, method: "GET", error: "fail" }));
    const res = await runDeploySmokeBrowser(loopbackUrl, {
      runner: fakeRunner({ consoleEntries, networkEntries }, { calls: [], closedWith: [] }),
      consoleLimit: 5,
      networkLimit: 5,
    });
    expect(res.consoleErrors).toHaveLength(5);
    expect(res.consoleErrorCount).toBe(5);
    expect(res.networkErrors).toHaveLength(5);
  });
});
