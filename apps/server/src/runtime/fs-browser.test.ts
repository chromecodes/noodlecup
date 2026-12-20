import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { createDirectory, getQuickRoots, listDirectories, FsBrowserError } from "./fs-browser.js";

async function expectFsError(promise: Promise<unknown>, statusCode: number): Promise<FsBrowserError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(FsBrowserError);
    expect((e as FsBrowserError).statusCode).toBe(statusCode);
    return e as FsBrowserError;
  }
  throw new Error("expected FsBrowserError");
}

describe("fs-browser", () => {
  const root = join(tmpdir(), `nc-fsb-${process.pid}-${Date.now()}`);

  beforeAll(() => {
    mkdirSync(root, { recursive: true });
    mkdirSync(join(root, "alpha"), { recursive: true });
    mkdirSync(join(root, "Beta"));
    mkdirSync(join(root, "zeta-git"));
    mkdirSync(join(root, "zeta-git", ".git"), { recursive: true });
    mkdirSync(join(root, ".hidden-dir"));
    mkdirSync(join(root, "repo-with-dotfile", ".git"), { recursive: true });
    writeFileSync(join(root, "notes.txt"), "not a directory");
    writeFileSync(join(root, ".dotfile"), "hidden file");
    symlinkSync(join(root, "alpha"), join(root, "link-to-dir"));
    symlinkSync(join(root, "notes.txt"), join(root, "link-to-file"));
    symlinkSync(join(root, "does-not-exist"), join(root, "broken-link"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("lists directories only — files, file symlinks, and broken links are excluded", async () => {
    const res = await listDirectories(root);
    expect(res.path).toBe(root);
    const names = res.entries.map((e) => e.name);
    expect(names).toContain("alpha");
    expect(names).toContain("link-to-dir");
    expect(names).not.toContain("notes.txt");
    expect(names).not.toContain("link-to-file");
    expect(names).not.toContain("broken-link");
    for (const entry of res.entries) expect(existsSync(entry.path)).toBe(true);
  });

  it("hides dotfolders unless showHidden is set", async () => {
    const visible = await listDirectories(root);
    expect(visible.entries.map((e) => e.name)).not.toContain(".hidden-dir");
    expect(visible.entries.every((e) => !e.isHidden)).toBe(true);
    const all = await listDirectories(root, true);
    const hidden = all.entries.find((e) => e.name === ".hidden-dir");
    expect(hidden).toBeDefined();
    expect(hidden?.isHidden).toBe(true);
  });

  it("marks git repos and sorts them first, then case-insensitively by name", async () => {
    const res = await listDirectories(root);
    const zeta = res.entries.find((e) => e.name === "zeta-git");
    expect(zeta?.isGitRepo).toBe(true);
    expect(res.entries.find((e) => e.name === "alpha")?.isGitRepo).toBe(false);
    expect(res.entries.find((e) => e.name === "repo-with-dotfile")?.isGitRepo).toBe(true);
    const names = res.entries.map((e) => e.name);
    // The two git repos lead (sorted among themselves), the rest follow case-insensitively.
    expect(names.slice(0, 2)).toEqual(["repo-with-dotfile", "zeta-git"]);
    expect(names.slice(2)).toEqual(["alpha", "Beta", "link-to-dir"]);
  });

  it("maps missing paths to 404, files to 400, and NUL bytes to 400", async () => {
    await expectFsError(listDirectories(join(root, "missing")), 404);
    await expectFsError(listDirectories(join(root, "notes.txt")), 400);
    await expectFsError(listDirectories(`${root}\0evil`), 400);
  });

  it("reports parentPath as null only at the filesystem root", async () => {
    const res = await listDirectories(root);
    expect(res.parentPath).toBe(dirname(root));
    const slash = await listDirectories("/");
    expect(slash.path).toBe("/");
    expect(slash.parentPath).toBeNull();
  });

  it("quick roots exist on disk, include / and Home, and are deduplicated", () => {
    const roots = getQuickRoots();
    expect(roots.length).toBeGreaterThan(0);
    expect(roots.map((r) => r.label)).toContain("/");
    expect(roots.find((r) => r.label === "Home")?.path).toBe(homedir());
    const paths = roots.map((r) => r.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const r of roots) expect(existsSync(r.path)).toBe(true);
  });

  it("createDirectory creates a folder strictly inside the parent", async () => {
    const created = await createDirectory(root, "brand-new");
    expect(created).toMatchObject({ name: "brand-new", path: join(root, "brand-new"), isGitRepo: false, isHidden: false });
    expect(existsSync(created.path)).toBe(true);
    const hidden = await createDirectory(root, ".dotted-new");
    expect(hidden.isHidden).toBe(true);
    rmSync(hidden.path, { recursive: true, force: true });
  });

  it("createDirectory rejects unsafe names", async () => {
    for (const bad of ["", ".", "..", "a/b", "a\\b", "nul\0byte", "/absolute", "trailing/"]) {
      await expectFsError(createDirectory(root, bad), 400);
    }
  });

  it("createDirectory maps missing parent to 404, duplicates to 409, and NUL parents to 400", async () => {
    await expectFsError(createDirectory(join(root, "missing-parent"), "x"), 404);
    await expectFsError(createDirectory(root, "alpha"), 409);
    await expectFsError(createDirectory(`${root}\0x`, "y"), 400);
  });
});
