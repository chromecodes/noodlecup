import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export type BrowserFamily = "chrome" | "chromium" | "edge" | "brave" | "unknown";

export interface ChromeDetection {
  path: string;
  family: BrowserFamily;
  source: "env" | "system" | "playwright-cache";
}

export interface ChromeDetectDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  /** Injectable executable check (defaults to stat + X_OK). */
  isExecutable?: (filePath: string) => boolean;
  /** Injectable directory listing for optional playwright-core cache discovery. */
  listDir?: (dir: string) => string[];
}

/** True when path exists, is a regular file (following symlinks) and is executable. */
export function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const ENV_OVERRIDE_KEYS = [
  "NOODLECUP_BROWSER_EXECUTABLE",
  "NOODLECUP_CHROME_PATH",
  "CHROME_PATH",
  "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH",
] as const;

/** Infer browser family from an executable path or filename. */
export function inferBrowserFamily(filePath: string): BrowserFamily {
  const name = basename(filePath).toLowerCase();
  if (name.includes("edge") || name.includes("msedge")) return "edge";
  if (name.includes("brave")) return "brave";
  if (name.includes("chromium")) return "chromium";
  if (name.includes("chrome")) return "chrome";
  return "unknown";
}

interface Candidate {
  path: string;
  family: BrowserFamily;
}

function linuxCandidates(homeDir: string): Candidate[] {
  return [
    { path: "/usr/bin/google-chrome", family: "chrome" },
    { path: "/usr/bin/google-chrome-stable", family: "chrome" },
    { path: "/opt/google/chrome/google-chrome", family: "chrome" },
    { path: "/usr/bin/chromium", family: "chromium" },
    { path: "/usr/bin/chromium-browser", family: "chromium" },
    { path: "/snap/bin/chromium", family: "chromium" },
    { path: "/usr/bin/microsoft-edge", family: "edge" },
    { path: "/usr/bin/microsoft-edge-stable", family: "edge" },
    { path: "/opt/microsoft/msedge/msedge", family: "edge" },
    { path: "/usr/bin/brave-browser", family: "brave" },
    { path: "/usr/bin/brave", family: "brave" },
    { path: join(homeDir, ".local/bin/google-chrome"), family: "chrome" },
    { path: join(homeDir, ".local/bin/chromium"), family: "chromium" },
  ];
}

function darwinCandidates(homeDir: string): Candidate[] {
  const apps: Array<[string, BrowserFamily]> = [
    ["Google Chrome.app/Contents/MacOS/Google Chrome", "chrome"],
    ["Chromium.app/Contents/MacOS/Chromium", "chromium"],
    ["Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "edge"],
    ["Brave Browser.app/Contents/MacOS/Brave Browser", "brave"],
  ];
  const out: Candidate[] = [];
  for (const [rel, family] of apps) {
    out.push({ path: join("/Applications", rel), family });
    out.push({ path: join(homeDir, "Applications", rel), family });
  }
  return out;
}

function windowsCandidates(env: NodeJS.ProcessEnv, homeDir: string): Candidate[] {
  const roots = [
    env.PROGRAMFILES,
    env["PROGRAMFILES(X86)"],
    env.LOCALAPPDATA,
    join(homeDir, "AppData", "Local"),
  ].filter((v): v is string => typeof v === "string" && v.length > 0);
  const rels: Array<[string, BrowserFamily]> = [
    ["Google/Chrome/Application/chrome.exe", "chrome"],
    ["Chromium/Application/chrome.exe", "chromium"],
    ["Microsoft/Edge/Application/msedge.exe", "edge"],
    ["BraveSoftware/Brave-Browser/Application/brave.exe", "brave"],
  ];
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const root of roots) {
    for (const [rel, family] of rels) {
      const candidate = join(root, rel);
      if (!seen.has(candidate)) {
        seen.add(candidate);
        out.push({ path: candidate, family });
      }
    }
  }
  return out;
}

function systemCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, homeDir: string): Candidate[] {
  if (platform === "darwin") return darwinCandidates(homeDir);
  if (platform === "win32") return windowsCandidates(env, homeDir);
  return linuxCandidates(homeDir);
}

function playwrightCacheCandidates(platform: NodeJS.Platform, homeDir: string, listDir: (dir: string) => string[]): Candidate[] {
  const cacheRoots = [join(homeDir, ".cache", "ms-playwright"), join(homeDir, "Library", "Caches", "ms-playwright")];
  const out: Candidate[] = [];
  for (const root of cacheRoots) {
    let entries: string[] = [];
    try {
      entries = listDir(root);
    } catch {
      entries = [];
    }
    for (const entry of entries.filter((e) => /^chromium-\d+$/.test(e)).sort().reverse()) {
      const dir = join(root, entry);
      if (platform === "darwin") {
        out.push({ path: join(dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"), family: "chromium" });
        out.push({ path: join(dir, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"), family: "chromium" });
      } else if (platform === "win32") {
        out.push({ path: join(dir, "chrome-win64", "chrome.exe"), family: "chromium" });
        out.push({ path: join(dir, "chrome-win", "chrome.exe"), family: "chromium" });
      } else {
        out.push({ path: join(dir, "chrome-linux64", "chrome"), family: "chromium" });
        out.push({ path: join(dir, "chrome-linux", "chrome"), family: "chromium" });
      }
    }
  }
  return out;
}

/**
 * Detect a system Chrome/Chromium/Edge/Brave executable without hardcoding a
 * single path and without downloading a browser. Browser profiles are managed
 * separately by ManagedCdpDriver; this function only finds the binary.
 */
export function detectChrome(deps: ChromeDetectDeps = {}): ChromeDetection | null {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const homeDir = deps.homeDir ?? homedir();
  const isExecutable = deps.isExecutable ?? isExecutableFile;
  const listDir = deps.listDir ?? ((dir: string) => readdirSync(dir));

  for (const key of ENV_OVERRIDE_KEYS) {
    const override = env[key];
    if (typeof override === "string" && override.trim()) {
      const candidate = override.trim();
      if (isExecutable(candidate)) {
        return { path: candidate, family: inferBrowserFamily(candidate), source: "env" };
      }
    }
  }

  for (const candidate of systemCandidates(platform, env, homeDir)) {
    if (isExecutable(candidate.path)) {
      return { path: candidate.path, family: candidate.family, source: "system" };
    }
  }

  for (const candidate of playwrightCacheCandidates(platform, homeDir, listDir)) {
    if (isExecutable(candidate.path)) {
      return { path: candidate.path, family: candidate.family, source: "playwright-cache" };
    }
  }

  return null;
}

/** Convenience accessor returning just the executable path, or null. */
export function detectChromePath(deps: ChromeDetectDeps = {}): string | null {
  return detectChrome(deps)?.path ?? null;
}

/** Human-readable diagnostics when no executable is found (never includes secrets). */
export function describeChromeSearch(deps: ChromeDetectDeps = {}): string {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const homeDir = deps.homeDir ?? homedir();
  const candidates = systemCandidates(platform, env, homeDir).map((c) => c.path);
  const overrideKeys = ENV_OVERRIDE_KEYS.filter((k) => Boolean(env[k]?.trim()));
  return `Searched env overrides [${overrideKeys.join(", ") || "none"}] and system candidates [${candidates.join(", ")}]. Set NOODLECUP_BROWSER_EXECUTABLE to override.`;
}
