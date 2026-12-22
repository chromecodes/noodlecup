import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_COMMANDS, isCommandAvailable, openProjectInApp } from "./open-in-app.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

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

describe("openProjectInApp", () => {
  it("404s for a missing root path without launching anything", () => {
    const missing = join(tmpdir(), "nc-open-in-missing-root");
    rmSync(missing, { recursive: true, force: true });
    const res = openProjectInApp(missing, "vscode");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.statusCode).toBe(404);
  });

  it("rejects empty paths and unknown apps", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-open-in-")); dirs.push(dir);
    const empty = openProjectInApp("", "vscode");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.statusCode).toBe(404);

    const unknown = openProjectInApp(dir, "notepad" as never);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.statusCode).toBe(400);
  });

  it("501s when the launcher binary is not installed", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-open-in-")); dirs.push(dir);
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
    const dir = mkdtempSync(join(tmpdir(), "nc-open-in-")); dirs.push(dir);
    // `files` resolves to xdg-open/open/explorer; on hosts without any of them
    // the honest result is 501, never a throw or a shell invocation.
    const res = openProjectInApp(dir, "files");
    if (res.ok) expect(res.app).toBe("files");
    else expect([501]).toContain(res.statusCode);
  });
});