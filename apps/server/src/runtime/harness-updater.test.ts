import { describe, expect, it } from "vitest";
import {
  getHarnessVersions,
  parseCliVersion,
  updateHarness,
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
});
