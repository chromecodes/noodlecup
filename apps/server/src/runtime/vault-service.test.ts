import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { VaultService, VaultError } from "./vault-service.js";

describe("VaultService", () => {
  let dir: string;
  let home: string;
  let projectDir: string;
  let svc: VaultService;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nc-vault-"));
    home = join(dir, ".noodlecup");
    projectDir = join(dir, "proj");
    mkdirSync(join(projectDir, "docs"), { recursive: true });
    writeFileSync(join(projectDir, "docs", "plan.md"), "# Plan\n\nsteps here\n");
    svc = new VaultService({
      home,
      getProjectDocsRoot: (projectId) => (projectId === "p1" ? join(projectDir, "docs") : null),
    });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("tree, read, write round-trip", async () => {
    await svc.putFile("vault", "ideas/hello.md", "# Hello\n\nworld world\n");
    await svc.putFile("vault", "top.md", "top level\n");
    const tree = await svc.getTree("vault");
    expect(tree.type).toBe("directory");
    const names = (tree.children ?? []).map((c) => c.name);
    expect(names).toContain("ideas");
    expect(names).toContain("top.md");
    const ideas = (tree.children ?? []).find((c) => c.name === "ideas");
    expect(ideas?.children?.[0]?.path).toBe("ideas/hello.md");

    const file = await svc.getFile("vault", "ideas/hello.md");
    expect(file.content).toContain("# Hello");
    expect(file.words).toBe(4);
    expect(file.lines).toBeGreaterThanOrEqual(3);
    expect(file.sizeBytes).toBeGreaterThan(0);
    expect(file.modifiedAt).toBeGreaterThan(0);

    const updated = await svc.putFile("vault", "ideas/hello.md", "# Edited\n");
    expect(updated.content).toBe("# Edited\n");
  });

  it("rejects path traversal and absolute paths", async () => {
    await expect(svc.getFile("vault", "../escape.md")).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.getFile("vault", "a/../../escape.md")).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.putFile("vault", "/etc/passwd.md", "x")).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.deleteFile("vault", "..\\escape.md")).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.getFile("vault", "missing.md")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("rejects symlink escapes for read, write, and delete", async () => {
    const outside = join(dir, "outside.md");
    writeFileSync(outside, "secret\n");
    mkdirSync(join(home, "vault"), { recursive: true });
    symlinkSync(outside, join(home, "vault", "link.md"));
    // Symlinked directory pointing outside the root.
    const outsideDir = join(dir, "outside-dir");
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, "inner.md"), "inner secret\n");
    symlinkSync(outsideDir, join(home, "vault", "linkdir"), "dir");

    await expect(svc.getFile("vault", "link.md")).rejects.toBeInstanceOf(VaultError);
    await expect(svc.getFile("vault", "linkdir/inner.md")).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.putFile("vault", "link.md", "pwned")).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.deleteFile("vault", "link.md")).rejects.toMatchObject({ statusCode: 403 });
    expect(existsSync(outside)).toBe(true);
  });

  it("archive and restore round-trip preserves the original source path", async () => {
    await svc.putFile("scratch", "tmp/draft.md", "# Draft\n");
    const archived = await svc.archiveFile("scratch", "tmp/draft.md");
    expect(archived.source).toBe("archive");
    expect(archived.path).toBe("scratch/tmp/draft.md");
    await expect(svc.getFile("scratch", "tmp/draft.md")).rejects.toMatchObject({ statusCode: 404 });
    const archivedFile = await svc.getFile("archive", "scratch/tmp/draft.md");
    expect(archivedFile.content).toContain("# Draft");

    const restored = await svc.restoreFile("scratch/tmp/draft.md");
    expect(restored).toEqual({ source: "scratch", path: "tmp/draft.md" });
    const back = await svc.getFile("scratch", "tmp/draft.md");
    expect(back.content).toContain("# Draft");
  });

  it("delete removes only regular files inside allowlisted roots", async () => {
    await svc.putFile("vault", "gone.md", "bye\n");
    await svc.deleteFile("vault", "gone.md");
    await expect(svc.getFile("vault", "gone.md")).rejects.toMatchObject({ statusCode: 404 });
    await expect(svc.deleteFile("vault", "gone.md")).rejects.toMatchObject({ statusCode: 404 });
    // Directories are refused.
    await svc.putFile("vault", "dir/file.md", "x\n");
    await expect(svc.deleteFile("vault", "dir")).rejects.toMatchObject({ statusCode: 400 });
  });

  it("project-docs requires explicit confirm for archive/delete and resolves by project", async () => {
    const tree = await svc.getTree("project-docs", { projectId: "p1" });
    expect((tree.children ?? []).map((c) => c.name)).toContain("plan.md");
    await expect(svc.getTree("project-docs", { projectId: "nope" })).rejects.toMatchObject({ statusCode: 404 });

    await expect(svc.archiveFile("project-docs", "plan.md", { projectId: "p1" })).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(svc.deleteFile("project-docs", "plan.md", { projectId: "p1" })).rejects.toMatchObject({
      statusCode: 400,
    });
    const archived = await svc.archiveFile("project-docs", "plan.md", { projectId: "p1", confirm: true });
    expect(archived.path).toBe("project-docs/plan.md");
    await expect(
      svc.restoreFile("project-docs/plan.md", { projectId: "p1" }),
    ).rejects.toMatchObject({ statusCode: 400 });
    const restored = await svc.restoreFile("project-docs/plan.md", { projectId: "p1", confirm: true });
    expect(restored.source).toBe("project-docs");
    expect(existsSync(join(projectDir, "docs", "plan.md"))).toBe(true);
  });

  it("refuses writing non-text extensions and writing into the archive", async () => {
    await expect(svc.putFile("vault", "evil.exe", "x")).rejects.toMatchObject({ statusCode: 400 });
    await expect(svc.putFile("archive", "x.md", "x")).rejects.toMatchObject({ statusCode: 400 });
  });
});
