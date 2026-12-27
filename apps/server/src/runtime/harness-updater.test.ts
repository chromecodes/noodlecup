import { describe, expect, it } from "vitest";
import { createRepositories, openDb } from "@noodlecup/db";
import {
  createDbNoticeStore,
  findHarnessUpdateSpec,
  getHarnessVersions,
  parseCliVersion,
  parseHarnessUpdateNotice,
  recordHarnessUpdateNotice,
  resolveNpmPrefixFromBinary,
  resolveUpdateInvocation,
  updateAllHarnesses,
  updateHarness,
  type HarnessUpdateNotice,
} from "./harness-updater.js";

describe("parseCliVersion", () => {
  it("extracts semver versions cleanly from varied CLI outputs", () => {
    expect(parseCliVersion("1.11.0\n")).toBe("1.11.0");
    expect(parseCliVersion("opencode v2.6.7")).toBe("2.6.7");
    expect(parseCliVersion("2.1.357 (Claude Code)")).toBe("2.1.357");
    expect(parseCliVersion("codex-cli 0.180.0")).toBe("0.180.0");
    expect(parseCliVersion("   \n")).toBeNull();
  });
});

describe("getHarnessVersions", () => {
  it("returns honest null version when binary is missing", async () => {
    const list = await getHarnessVersions({
      binaryExists: () => false,
      runCommand: async () => {
        throw new Error("should not be called");
      },
    });
    expect(list.length).toBeGreaterThan(0);
    for (const item of list) {
      expect(item.installed).toBe(false);
      expect(item.version).toBeNull();
    }
  });

  it("reads installed versions honestly via injected runner", async () => {
    const list = await getHarnessVersions({
      binaryExists: (cmd) => cmd === "pi" || cmd === "opencode",
      runCommand: async (cmd) => ({
        stdout: cmd === "pi" ? "1.11.0" : "opencode v2.6.7",
        stderr: "",
        code: 0,
      }),
    });
    const pi = list.find((h) => h.harnessId === "pi");
    const opencode = list.find((h) => h.harnessId === "opencode");
    expect(pi).toMatchObject({ installed: true, version: "1.11.0", canUpdate: true });
    expect(opencode).toMatchObject({ installed: true, version: "2.6.7", canUpdate: true });
  });
});

describe("updateHarness", () => {
  it("rejects unknown harness IDs outside the allowlist", async () => {
    const res = await updateHarness("not-a-real-cli");
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Unsupported harness/i);
  });

  it("runs allowlisted opencode upgrade command without shell interpolation", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    let versionChecks = 0;
    const res = await updateHarness("opencode", {
      binaryExists: () => true,
      runCommand: async (cmd, args) => {
        calls.push({ cmd, args });
        if (args[0] === "--version") {
          versionChecks += 1;
          return { stdout: versionChecks === 1 ? "opencode v2.6.6" : "opencode v2.6.7", stderr: "", code: 0 };
        }
        return { stdout: "Updated to 2.6.7", stderr: "", code: 0 };
      },
    });
    expect(res.ok).toBe(true);
    expect(res.previousVersion).toBe("2.6.6");
    expect(res.newVersion).toBe("2.6.7");
    expect(calls).toContainEqual({ cmd: "opencode", args: ["upgrade"] });
  });

  it("pins npm updates to the nvm prefix & sibling npm owning the installed pi binary", async () => {
    const nvmPrefix = "/home/u/.nvm/versions/node/v26.14.0";
    const piBin = `${nvmPrefix}/bin/pi`;
    const piReal = `${nvmPrefix}/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`;
    const nvmNpm = `${nvmPrefix}/bin/npm`;

    expect(resolveNpmPrefixFromBinary(piBin, piReal, () => false)).toBe(nvmPrefix);

    const spec = findHarnessUpdateSpec("pi")!;
    const inv = resolveUpdateInvocation(spec, {
      resolveBinaryPath: (cmd) => (cmd === "pi" ? piBin : null),
      realpath: () => piReal,
      fileExists: (p) => p === nvmNpm,
    });
    expect(inv?.cmd).toBe(nvmNpm);
    expect(inv?.args).toEqual(["--prefix", nvmPrefix, "install", "-g", "@earendil-works/pi-coding-agent@latest"]);
    expect(inv?.env?.PATH?.startsWith(`${nvmPrefix}/bin:`)).toBe(true);

    const calls: Array<{ cmd: string; args: string[] }> = [];
    const res = await updateHarness("pi", {
      binaryExists: () => true,
      resolveBinaryPath: (cmd) => (cmd === "pi" ? piBin : null),
      realpath: () => piReal,
      fileExists: (p) => p === nvmNpm,
      runCommand: async (cmd, args) => {
        calls.push({ cmd, args });
        if (args[0] === "--version") return { stdout: "1.11.0", stderr: "", code: 0 };
        return { stdout: "added 1 package", stderr: "", code: 0 };
      },
    });
    expect(res.ok).toBe(true);
    expect(calls).toContainEqual({
      cmd: nvmNpm,
      args: ["--prefix", nvmPrefix, "install", "-g", "@earendil-works/pi-coding-agent@latest"],
    });
  });

  it("falls back cleanly to plain npm when the harness binary has no resolvable prefix", () => {
    const spec = findHarnessUpdateSpec("codex")!;
    const inv = resolveUpdateInvocation(spec, {
      resolveBinaryPath: () => null,
      fileExists: () => false,
    });
    expect(inv).toEqual({ cmd: "npm", args: ["install", "-g", "@openai/codex@latest"] });
  });
});

describe("parseHarnessUpdateNotice & updateAllHarnesses", () => {
  it("extracts real update notifications and ignores normal version output", () => {
    expect(parseHarnessUpdateNotice("1.11.0\n", "1.11.0")).toBeNull();
    expect(parseHarnessUpdateNotice("Update available: 1.11.0 -> 1.12.0", "1.11.0", 123)).toEqual({
      latestVersion: "1.12.0",
      message: "Update available: 1.11.0 -> 1.12.0",
      detectedAt: 123,
    });
    expect(parseHarnessUpdateNotice("New version 2.7.0 available", "2.6.7", 456)).toEqual({
      latestVersion: "2.7.0",
      message: "New version 2.7.0 available",
      detectedAt: 456,
    });
  });

  it("surfaces notices via getHarnessVersions and clears them after successful updateAllHarnesses", async () => {
    const notices = new Map<string, HarnessUpdateNotice>();
    let opencodeVersion = "2.6.6";
    const deps = {
      updateNotices: notices,
      binaryExists: (cmd: string) => cmd === "opencode",
      runCommand: async (_cmd: string, args: string[]) => {
        if (args[0] === "--version") {
          return opencodeVersion === "2.6.6"
            ? { stdout: `opencode v${opencodeVersion}`, stderr: "Update available: 2.6.6 -> 2.6.7", code: 0 }
            : { stdout: `opencode v${opencodeVersion}`, stderr: "", code: 0 };
        }
        opencodeVersion = "2.6.7";
        return { stdout: "Updated", stderr: "", code: 0 };
      },
    };

    const before = await getHarnessVersions(deps);
    const ocBefore = before.find((h) => h.harnessId === "opencode");
    expect(ocBefore?.updateAvailable).toBe(true);
    expect(ocBefore?.latestVersion).toBe("2.6.7");

    const batch = await updateAllHarnesses(deps);
    expect(batch.ok).toBe(true);
    expect(batch.results).toHaveLength(1);
    expect(batch.results[0]).toMatchObject({ harnessId: "opencode", previousVersion: "2.6.6", newVersion: "2.6.7" });

    const after = await getHarnessVersions(deps);
    const ocAfter = after.find((h) => h.harnessId === "opencode");
    expect(ocAfter?.updateAvailable).toBe(false);
    expect(ocAfter?.latestVersion).toBeNull();
  });

  it("redacts incidental secret tokens inside captured update notices", () => {
    const parsed = parseHarnessUpdateNotice(
      "Update available: 1.0.0 -> 1.1.0 (token sk-proj-1234567890abcdefghijklmnop)",
      "1.0.0",
      999,
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.latestVersion).toBe("1.1.0");
    expect(parsed?.message).not.toContain("sk-proj-1234567890abcdefghijklmnop");
    expect(parsed?.message).toMatch(/REDACTED/i);
  });

  it("persists session-sourced notices in SQLite via createDbNoticeStore and reports source/detectedAt", async () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const store = createDbNoticeStore(repos.harnessUpdateNotices);

    const recorded = recordHarnessUpdateNotice(
      "pi",
      "New version 1.12.5 available",
      null,
      store,
      1700000123000,
      "session",
    );
    expect(recorded?.source).toBe("session");

    const versions = await getHarnessVersions({
      noticeStore: store,
      binaryExists: (cmd) => cmd === "pi",
      runCommand: async () => ({ stdout: "1.12.0", stderr: "", code: 0 }),
    });
    const pi = versions.find((h) => h.harnessId === "pi");
    expect(pi).toMatchObject({
      updateAvailable: true,
      latestVersion: "1.12.5",
      updateSource: "session",
      updateDetectedAt: 1700000123000,
    });
    db.close();
  });
});
