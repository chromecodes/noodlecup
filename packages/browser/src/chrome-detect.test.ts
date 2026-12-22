import { describe, expect, it } from "vitest";
import {
  describeChromeSearch,
  detectChrome,
  detectChromePath,
  inferBrowserFamily,
  isExecutableFile,
} from "./chrome-detect.js";

const linuxExecutables = (paths: string[]) => ({
  platform: "linux" as const,
  homeDir: "/home/tester",
  env: {} as NodeJS.ProcessEnv,
  isExecutable: (filePath: string) => paths.includes(filePath),
  listDir: () => [] as string[],
});

describe("chrome-detect", () => {
  it("prefers an executable environment override over system browsers", () => {
    const custom = "/opt/custom/chrome";
    const result = detectChrome({
      ...linuxExecutables([custom, "/usr/bin/google-chrome"]),
      env: { NOODLECUP_BROWSER_EXECUTABLE: custom },
    });
    expect(result).toEqual({ path: custom, family: "chrome", source: "env" });
  });

  it("ignores non-executable overrides and finds system Chrome/Chromium", () => {
    const fromChrome = detectChrome({
      ...linuxExecutables(["/usr/bin/google-chrome", "/snap/bin/chromium"]),
      env: { CHROME_PATH: "/does/not/exist" },
    });
    expect(fromChrome).toEqual({ path: "/usr/bin/google-chrome", family: "chrome", source: "system" });

    const fromChromium = detectChrome({
      ...linuxExecutables(["/snap/bin/chromium"]),
      env: { CHROME_PATH: "/does/not/exist" },
    });
    expect(fromChromium).toEqual({ path: "/snap/bin/chromium", family: "chromium", source: "system" });
  });

  it("supports the other documented env override keys", () => {
    for (const key of ["NOODLECUP_CHROME_PATH", "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH", "CHROME_PATH"]) {
      const result = detectChrome({
        ...linuxExecutables(["/custom/browser"]),
        env: { [key]: "/custom/browser" },
      });
      expect(result?.source).toBe("env");
      expect(result?.path).toBe("/custom/browser");
    }
  });

  it("falls back to playwright-core cache candidates when no system browser exists", () => {
    const cached = "/home/tester/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome";
    const result = detectChrome({
      platform: "linux",
      homeDir: "/home/tester",
      env: {},
      isExecutable: (filePath) => filePath === cached,
      listDir: (dir) => (dir.endsWith("ms-playwright") ? ["chromium-1190", "chromium-1200", "other"] : []),
    });
    expect(result).toEqual({ path: cached, family: "chromium", source: "playwright-cache" });
  });

  it("returns null when no browser binary is found and describes the search safely", () => {
    const deps = linuxExecutables([]);
    expect(detectChrome(deps)).toBeNull();
    expect(detectChromePath(deps)).toBeNull();
    const description = describeChromeSearch({
      ...deps,
      env: { NOODLECUP_BROWSER_EXECUTABLE: "/secret/path", BRAVE_API_KEY: "super-secret-key" },
    });
    expect(description).toContain("NOODLECUP_BROWSER_EXECUTABLE");
    expect(description).toContain("/usr/bin/google-chrome");
    expect(description).not.toContain("super-secret-key");
    expect(description).not.toContain("/secret/path");
  });

  it("infers browser families from executable names", () => {
    expect(inferBrowserFamily("/usr/bin/google-chrome")).toBe("chrome");
    expect(inferBrowserFamily("/snap/bin/chromium")).toBe("chromium");
    expect(inferBrowserFamily("C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe")).toBe("edge");
    expect(inferBrowserFamily("/usr/bin/brave-browser")).toBe("brave");
    expect(inferBrowserFamily("/usr/bin/firefox")).toBe("unknown");
  });

  it("checks real executable files", () => {
    expect(isExecutableFile(process.execPath)).toBe(true);
    expect(isExecutableFile("/definitely/not/here")).toBe(false);
    expect(isExecutableFile("/tmp")).toBe(false);
  });
});
