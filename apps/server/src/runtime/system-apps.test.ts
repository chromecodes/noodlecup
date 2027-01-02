import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractAppImageVersion,
  launchAppDetached,
  listSystemApps,
  parseDesktopEntry,
} from "./system-apps.js";

const dirs: string[] = [];

function tempDir(prefix = "nc-sysapps-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("system-apps", () => {
  it("parses .desktop files, extracts AppImage versions, filters, deduplicates, limits, and skips missing flatpak/snap", async () => {
    const root = tempDir();
    const appsDir = join(root, "Applications");
    const desktopDir1 = join(root, "desktop1");
    const desktopDir2 = join(root, "desktop2");
    mkdirSync(appsDir, { recursive: true });
    mkdirSync(desktopDir1, { recursive: true });
    mkdirSync(desktopDir2, { recursive: true });

    // Executable AppImage with version in name
    const metrolistPath = join(appsDir, "Metrolist-1.2.3-x86_64.AppImage");
    writeFileSync(metrolistPath, "#!/bin/sh\nexit 0\n");
    chmodSync(metrolistPath, 0o755);

    // Non-executable AppImage should be skipped
    const nonExec = join(appsDir, "Ignored-0.1.0.AppImage");
    writeFileSync(nonExec, "not executable");
    chmodSync(nonExec, 0o644);

    // Duplicate .desktop entries across two dirs
    const deskContent = [
      "[Desktop Entry]",
      "Type=Application",
      "Name=Alpha Editor",
      'Exec="/usr/bin/alpha" %U',
      "X-AppImage-Version=2.4.1",
      "",
      "[Desktop Action New]",
      "Name=Should Be Ignored",
      "Exec=/usr/bin/wrong",
    ].join("\n");
    writeFileSync(join(desktopDir1, "alpha.desktop"), deskContent);
    writeFileSync(join(desktopDir2, "alpha.desktop"), deskContent);

    // NoDisplay=true should be skipped
    writeFileSync(
      join(desktopDir1, "hidden.desktop"),
      "[Desktop Entry]\nType=Application\nName=Hidden Tool\nExec=/usr/bin/hidden\nNoDisplay=true\n",
    );

    expect(extractAppImageVersion("Metrolist-1.2.3-x86_64.AppImage")).toBe("1.2.3");
    expect(extractAppImageVersion("App-2.0.0-beta.1-arm64.AppImage")).toBe("2.0.0-beta.1");
    expect(extractAppImageVersion("Metrolist.AppImage")).toBeNull();
    expect(parseDesktopEntry(deskContent, join(desktopDir1, "alpha.desktop"))).toEqual({
      name: "Alpha Editor",
      path: "/usr/bin/alpha",
      version: "2.4.1",
      source: "desktop",
      id: "alpha",
    });

    const missingBinaries = await listSystemApps(
      {},
      {
        homeDir: root,
        desktopDirs: [desktopDir1, desktopDir2],
        appImageDirs: [appsDir],
        runCommand: async () => ({ ok: false, stdout: "" }),
      },
    );
    expect(missingBinaries.total).toBe(2);
    expect(missingBinaries.truncated).toBe(false);
    expect(missingBinaries.apps.map((a) => a.name)).toEqual(["Alpha Editor", "Metrolist-1.2.3-x86_64"]);

    const queried = await listSystemApps(
      { query: "metrolist" },
      {
        homeDir: root,
        desktopDirs: [desktopDir1],
        appImageDirs: [appsDir],
        runCommand: async () => ({ ok: false, stdout: "" }),
      },
    );
    expect(queried.total).toBe(1);
    expect(queried.apps[0]).toMatchObject({
      source: "appimage",
      version: "1.2.3",
      path: metrolistPath,
    });

    const withPackages = await listSystemApps(
      { limit: 2 },
      {
        homeDir: root,
        desktopDirs: [desktopDir1],
        appImageDirs: [appsDir],
        runCommand: async (cmd) => {
          if (cmd === "flatpak") {
            return { ok: true, stdout: "org.example.Chat\tExample Chat\t3.0.1\n" };
          }
          if (cmd === "snap") {
            return {
              ok: true,
              stdout: "Name    Version  Rev  Tracking  Publisher  Notes\nfirefox 130.0    4848 stable    mozilla    -\n",
            };
          }
          return { ok: false, stdout: "" };
        },
      },
    );
    expect(withPackages.total).toBe(4);
    expect(withPackages.apps).toHaveLength(2);
    expect(withPackages.truncated).toBe(true);
  });

  it("launchAppDetached reports stayedAlive, strips ELECTRON_RUN_AS_NODE, reports early exits, and rejects invalid paths", async () => {
    const root = tempDir();
    const outFile = join(root, "env-check.txt");
    const aliveScript = join(root, "stay-alive.js");
    const exitScript = join(root, "exit-fast.js");

    writeFileSync(
      aliveScript,
      [
        'const fs = require("node:fs");',
        `fs.writeFileSync(${JSON.stringify(outFile)}, String(process.env.ELECTRON_RUN_AS_NODE ?? "UNSET"));`,
        "setTimeout(() => process.exit(0), 2000);",
      ].join("\n"),
    );
    writeFileSync(exitScript, "process.exit(7);\n");

    const prevEnv = process.env.ELECTRON_RUN_AS_NODE;
    process.env.ELECTRON_RUN_AS_NODE = "1";
    try {
      const aliveRes = await launchAppDetached({
        executable: process.execPath,
        args: [aliveScript],
        cwd: root,
        waitMs: 300,
      });
      expect(aliveRes.ok).toBe(true);
      expect(aliveRes.stayedAlive).toBe(true);
      expect(typeof aliveRes.pid).toBe("number");
      expect(aliveRes.exitCode).toBeNull();
      expect(aliveRes.error).toBeNull();
      if (aliveRes.pid) {
        try { process.kill(aliveRes.pid, "SIGTERM"); } catch { /* already exited */ }
      }

      const fsMod = await import("node:fs");
      expect(fsMod.readFileSync(outFile, "utf8")).toBe("UNSET");

      const earlyRes = await launchAppDetached({
        executable: process.execPath,
        args: [exitScript],
        waitMs: 1000,
      });
      expect(earlyRes.ok).toBe(false);
      expect(earlyRes.stayedAlive).toBe(false);
      expect(earlyRes.exitCode).toBe(7);

      const missingRes = await launchAppDetached({
        executable: join(root, "does-not-exist"),
      });
      expect(missingRes.ok).toBe(false);
      expect(missingRes.pid).toBeNull();
      expect(missingRes.error).toMatch(/not found/i);

      const dirRes = await launchAppDetached({
        executable: root,
      });
      expect(dirRes.ok).toBe(false);
      expect(dirRes.pid).toBeNull();
      expect(dirRes.error).toMatch(/not a file/i);
    } finally {
      if (prevEnv === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = prevEnv;
    }
  });
});
