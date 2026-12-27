import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  APP_COMMANDS,
  buildOpenInInvocation,
  isCommandAvailable,
  openProjectInApp,
} from "./open-in-app.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeTempDir(prefix = "nc-open-in-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeFile(path: string, content = "export {};\n"): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

describe("APP_COMMANDS", () => {
  it("maps every app id to a non-empty command argv", () => {
    expect(APP_COMMANDS.vscode).toEqual(["code"]);
    expect(APP_COMMANDS.cursor).toEqual(["cursor"]);
    expect(APP_COMMANDS.zed).toEqual(["zed"]);
    expect(APP_COMMANDS.files.length).toBeGreaterThan(0);
    expect(APP_COMMANDS.files[0]).toMatch(/^(xdg-open|open|explorer)$/);
  });
});

describe("isCommandAvailable", () => {
  it("finds a binary that always exists and rejects a made-up one", () => {
    expect(isCommandAvailable("sh")).toBe(true);
    expect(isCommandAvailable("definitely-not-a-real-command-xyz")).toBe(false);
  });
});

describe("buildOpenInInvocation", () => {
  it("opens relative files with route-group parens and spaces at line:col", () => {
    const root = makeTempDir();
    const file = makeFile(join(root, "src", "app", "(client)", "page.tsx"));
    expect(
      buildOpenInInvocation(root, "vscode", {
        path: "src/app/(client)/page.tsx",
        line: 12,
        column: 4,
      }),
    ).toEqual({
      ok: true,
      app: "vscode",
      command: "code",
      args: ["-g", `${file}:12:4`],
      cwd: resolve(root),
    });
    expect(buildOpenInInvocation(root, "cursor", { path: "src/app/(client)/page.tsx", line: 3 })).toEqual({
      ok: true,
      app: "cursor",
      command: "cursor",
      args: ["-g", `${file}:3:1`],
      cwd: resolve(root),
    });
    expect(buildOpenInInvocation(root, "zed", { path: "src/app/(client)/page.tsx" })).toEqual({
      ok: true,
      app: "zed",
      command: "zed",
      args: [file],
      cwd: resolve(root),
    });
  });

  it("opens directories as folders without -g for editors and file managers", () => {
    const root = makeTempDir();
    const dir = join(root, "PR Doc", "(docs)");
    mkdirSync(dir, { recursive: true });
    for (const app of ["vscode", "cursor", "zed", "files"] as const) {
      const res = buildOpenInInvocation(root, app, { path: "PR Doc/(docs)" });
      expect(res, app).toMatchObject({ ok: true, app, args: [dir], cwd: resolve(root) });
    }
    // Empty target still opens the project root as a folder.
    expect(buildOpenInInvocation(root, "vscode")).toMatchObject({
      ok: true,
      args: [resolve(root)],
      cwd: resolve(root),
    });
  });

  it("allows explicit absolute files and directories outside the project root", () => {
    const root = makeTempDir();
    const other = makeTempDir();
    const externalFile = makeFile(join(other, "other repo", "report.md"));
    const externalDir = join(other, "personal_doc");
    mkdirSync(externalDir, { recursive: true });

    expect(
      buildOpenInInvocation(root, "vscode", { path: externalFile, line: 5 }),
    ).toEqual({
      ok: true,
      app: "vscode",
      command: "code",
      args: ["-g", `${externalFile}:5:1`],
      cwd: resolve(root),
    });
    // The OS file manager opens the exact target file, not the project root.
    expect(buildOpenInInvocation(root, "files", { path: externalFile })).toMatchObject({
      ok: true,
      command: APP_COMMANDS.files[0],
      args: [externalFile],
    });
    expect(buildOpenInInvocation(root, "vscode", { path: externalDir })).toMatchObject({
      ok: true,
      args: [externalDir],
      cwd: resolve(root),
    });
  });

  it("supports absolute targets when the thread has no project root", () => {
    const other = makeTempDir();
    const externalFile = makeFile(join(other, "notes.md"));
    const externalDir = join(other, "personal_doc");
    mkdirSync(externalDir, { recursive: true });
    const missingRoot = join(tmpdir(), "nc-open-in-missing-root-xyz");
    rmSync(missingRoot, { recursive: true, force: true });

    expect(buildOpenInInvocation(missingRoot, "zed", { path: externalFile })).toMatchObject({
      ok: true,
      args: [externalFile],
      cwd: resolve(other),
    });
    expect(buildOpenInInvocation("", "files", { path: externalDir })).toMatchObject({
      ok: true,
      args: [externalDir],
      cwd: resolve(externalDir),
    });
    // Relative targets still require an existing project root.
    expect(buildOpenInInvocation("", "vscode", { path: "src/app.ts" })).toMatchObject({
      ok: false,
      statusCode: 404,
    });
  });

  it("rejects traversal, control characters, drive paths, and missing targets", () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    makeFile(join(root, "src", "app.ts"));
    const externalFile = makeFile(join(outside, "outside.ts"));

    for (const badPath of [
      "../outside.ts",
      "src/../../outside.ts",
      `${root}/src/../src/app.ts`,
      "src/a\u0000.ts",
      "src/a\n.ts",
      "C:\\Windows\\win.ini",
    ]) {
      expect(buildOpenInInvocation(root, "vscode", { path: badPath }), JSON.stringify(badPath)).toMatchObject({
        ok: false,
        statusCode: 400,
      });
    }
    expect(buildOpenInInvocation(root, "vscode", { path: "src/missing.ts" })).toMatchObject({
      ok: false,
      statusCode: 404,
    });
    expect(
      buildOpenInInvocation(root, "vscode", { path: join(outside, "missing.ts") }),
    ).toMatchObject({ ok: false, statusCode: 404 });
    // Sanity: the absolute existing file itself is valid.
    expect(buildOpenInInvocation(root, "zed", { path: externalFile })).toMatchObject({ ok: true });
  });

  it("rejects relative symlinks that resolve outside the project root", () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    const outsideFile = makeFile(join(outside, "secret.txt"));
    symlinkSync(outsideFile, join(root, "escape.ts"));
    expect(buildOpenInInvocation(root, "vscode", { path: "escape.ts" })).toMatchObject({
      ok: false,
      statusCode: 400,
    });
  });
});

describe("openProjectInApp", () => {
  it("404s for a missing root path without launching anything", () => {
    const missing = join(tmpdir(), "nc-open-in-missing-root");
    rmSync(missing, { recursive: true, force: true });
    const res = openProjectInApp(missing, "vscode");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.statusCode).toBe(404);
  });

  it("rejects empty paths and unknown apps", () => {
    const dir = makeTempDir();
    const empty = openProjectInApp("", "vscode");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.statusCode).toBe(404);

    const unknown = openProjectInApp(dir, "notepad" as never);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.statusCode).toBe(400);
  });

  it("501s when the launcher binary is not installed", () => {
    const dir = makeTempDir();
    expect(existsSync(dir)).toBe(true);
    const res = openProjectInApp(dir, "zed");
    // Either the host truly has zed (spawn ok) or it does not (501) — never a crash.
    if (!res.ok) {
      expect(res.statusCode).toBe(501);
      expect(res.error).toMatch(/zed/);
    } else {
      expect(res.app).toBe("zed");
    }
  });

  it("succeeds for a real command available on every POSIX host", () => {
    const dir = makeTempDir();
    // `files` resolves to xdg-open/open/explorer; on hosts without any of them
    // the honest result is 501, never a throw or a shell invocation.
    const res = openProjectInApp(dir, "files");
    if (res.ok) expect(res.app).toBe("files");
    else expect([501]).toContain(res.statusCode);
  });

  it("spawns fixed argv without a shell and passes weird filenames verbatim", () => {
    const root = makeTempDir();
    const rel = "src/weird; name (v1).ts";
    const target = makeFile(join(root, rel));
    const calls: Array<{
      command: string;
      args: string[];
      opts: { cwd: string; detached: true; stdio: "ignore"; windowsHide: true };
    }> = [];
    const res = openProjectInApp(
      root,
      "files",
      { path: rel },
      {
        isAvailable: (command) => command === APP_COMMANDS.files[0],
        spawnDetached: (command, args, opts) => {
          calls.push({ command, args, opts });
        },
      },
    );
    expect(res).toEqual({ ok: true, app: "files" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.command).toBe(APP_COMMANDS.files[0]);
    expect(calls[0]!.args).toEqual([target]);
    expect(calls[0]!.opts).toMatchObject({ cwd: resolve(root), detached: true, stdio: "ignore" });
  });

  it("returns 501 without spawning when the launcher is unavailable", () => {
    const root = makeTempDir();
    let spawned = false;
    const res = openProjectInApp(
      root,
      "vscode",
      {},
      {
        isAvailable: () => false,
        spawnDetached: () => {
          spawned = true;
        },
      },
    );
    expect(res).toMatchObject({ ok: false, statusCode: 501 });
    expect(spawned).toBe(false);
  });
});
