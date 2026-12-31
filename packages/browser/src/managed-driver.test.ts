import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isPlaywrightMcpCommand,
  ManagedCdpDriver,
  normalizeLoopbackCdpUrl,
  resolveDesktopCdpUrl,
  resolvePlaywrightMcpArgs,
} from "./managed-driver.js";

const envKeys = ["NOODLECUP_CDP_URL", "NOODLECUP_HOME"] as const;
const saved: Record<string, string | undefined> = {};
for (const key of envKeys) saved[key] = process.env[key];

afterEach(() => {
  for (const key of envKeys) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("ManagedCdpDriver desktop discovery + gating", () => {
  it("resolves loopback CDP env first, then the desktop discovery file", () => {
    const home = mkdtempSync(join(tmpdir(), "nc-cdp-disc-"));
    try {
      delete process.env.NOODLECUP_CDP_URL;
      process.env.NOODLECUP_HOME = home;
      expect(resolveDesktopCdpUrl()).toBeNull();

      writeFileSync(join(home, "desktop-cdp.json"), JSON.stringify({ httpUrl: "http://127.0.0.1:51234" }));
      expect(resolveDesktopCdpUrl()).toEqual({ url: "http://127.0.0.1:51234", source: "file" });

      // Non-loopback discovery entries are ignored (loopback-only rule).
      writeFileSync(join(home, "desktop-cdp.json"), JSON.stringify({ httpUrl: "http://0.0.0.0:51234" }));
      expect(resolveDesktopCdpUrl()).toBeNull();

      process.env.NOODLECUP_CDP_URL = "http://127.0.0.1:60000/";
      expect(resolveDesktopCdpUrl()).toEqual({ url: "http://127.0.0.1:60000", source: "env" });
      process.env.NOODLECUP_CDP_URL = "http://10.0.0.5:9222";
      expect(resolveDesktopCdpUrl()).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("gates runPlaywright on eval permission before launching any browser", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-driver-"));
    const driver = new ManagedCdpDriver({
      profileKey: "default",
      baseDir: dir,
      connectOverCdp: false,
      policy: { permissionMode: "auto" },
    });
    await expect(driver.runPlaywright("return 1")).rejects.toThrow(/gated/);
    await driver.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("normalizes loopback CDP URLs and rejects non-loopback or malformed values", () => {
    expect(normalizeLoopbackCdpUrl("http://127.0.0.1:9222/")).toBe("http://127.0.0.1:9222");
    expect(normalizeLoopbackCdpUrl("http://localhost:51234")).toBe("http://127.0.0.1:51234");
    expect(normalizeLoopbackCdpUrl("http://[::1]:9222")).toBe("http://127.0.0.1:9222");
    expect(normalizeLoopbackCdpUrl("http://0.0.0.0:9222")).toBeNull();
    expect(normalizeLoopbackCdpUrl("http://10.0.0.5:9222")).toBeNull();
    expect(normalizeLoopbackCdpUrl("http://127.0.0.1:99999")).toBeNull();
    expect(normalizeLoopbackCdpUrl("http://127.0.0.1:0")).toBeNull();
  });

  it("detects @playwright/mcp commands and wires --cdp-endpoint or --headless", () => {
    expect(isPlaywrightMcpCommand("npx", ["-y", "@playwright/mcp@latest"])).toBe(true);
    expect(isPlaywrightMcpCommand("npx", ["-y", "@playwright/mcp"])).toBe(true);
    expect(isPlaywrightMcpCommand("node", ["/tmp/custom-mcp.js"])).toBe(false);

    expect(resolvePlaywrightMcpArgs(["-y", "@playwright/mcp@latest"], "http://localhost:51234")).toEqual([
      "-y",
      "@playwright/mcp@latest",
      "--cdp-endpoint",
      "http://127.0.0.1:51234",
    ]);
    expect(resolvePlaywrightMcpArgs(["-y", "@playwright/mcp@latest"], null)).toEqual([
      "-y",
      "@playwright/mcp@latest",
      "--headless",
    ]);
    expect(resolvePlaywrightMcpArgs(["-y", "@playwright/mcp@latest", "http://0.0.0.0:9222"], "http://0.0.0.0:9222")).toEqual([
      "-y",
      "@playwright/mcp@latest",
      "http://0.0.0.0:9222",
      "--headless",
    ]);
    // Respects explicit user flags.
    expect(resolvePlaywrightMcpArgs(["-y", "@playwright/mcp@latest", "--headed"], "http://127.0.0.1:51234")).toEqual([
      "-y",
      "@playwright/mcp@latest",
      "--headed",
    ]);
    expect(resolvePlaywrightMcpArgs(["-y", "@playwright/mcp@latest", "--cdp-endpoint=http://127.0.0.1:9999"], "http://127.0.0.1:51234")).toEqual([
      "-y",
      "@playwright/mcp@latest",
      "--cdp-endpoint=http://127.0.0.1:9999",
    ]);
  });
});
