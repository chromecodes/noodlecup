import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkoutBranch, isCleanWorkingTree, listProjectGitBranches } from "./git-info.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

/** Fresh repo on branch `main` with one commit; returns the repo path. */
function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "nc-gitinfo-"));
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "test@noodlecup.local");
  git(dir, "config", "user.name", "Noodlecup Test");
  writeFileSync(join(dir, "a.txt"), "a");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "init");
  return dir;
}

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("git-info", () => {
  it("lists local branches and the current HEAD of a temp repo", async () => {
    const repo = initRepo(); dirs.push(repo);
    git(repo, "branch", "feature/demo");

    const info = await listProjectGitBranches(repo);
    expect(info).toEqual({
      isGitRepo: true,
      currentBranch: "main",
      detached: false,
      branches: expect.arrayContaining(["main", "feature/demo"]),
    });
    expect(info.branches).toHaveLength(2);
  });

  it("detects detached HEAD", async () => {
    const repo = initRepo(); dirs.push(repo);
    const sha = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "--detach", sha);

    const info = await listProjectGitBranches(repo);
    expect(info.isGitRepo).toBe(true);
    expect(info.detached).toBe(true);
    expect(info.currentBranch).toBeNull();
    expect(info.branches).toContain("main");
  });

  it("handles repos without commits", async () => {
    const repo = mkdtempSync(join(tmpdir(), "nc-gitinfo-empty-")); dirs.push(repo);
    git(repo, "init", "-b", "main");

    const info = await listProjectGitBranches(repo);
    expect(info).toEqual({ isGitRepo: true, currentBranch: null, detached: false, branches: [] });
  });

  it("returns isGitRepo false for non-git and missing directories", async () => {
    const plain = mkdtempSync(join(tmpdir(), "nc-gitinfo-plain-")); dirs.push(plain);
    expect(await listProjectGitBranches(plain)).toEqual({
      isGitRepo: false,
      currentBranch: null,
      detached: false,
      branches: [],
    });
    expect(await listProjectGitBranches(join(plain, "does-not-exist"))).toEqual({
      isGitRepo: false,
      currentBranch: null,
      detached: false,
      branches: [],
    });
  });

  it("isCleanWorkingTree tracks uncommitted changes", async () => {
    const repo = initRepo(); dirs.push(repo);
    expect(await isCleanWorkingTree(repo)).toBe(true);
    writeFileSync(join(repo, "a.txt"), "modified");
    expect(await isCleanWorkingTree(repo)).toBe(false);
    git(repo, "add", ".");
    git(repo, "commit", "-m", "change");
    expect(await isCleanWorkingTree(repo)).toBe(true);
    expect(await isCleanWorkingTree(join(repo, "missing"))).toBe(false);
  });

  it("checkoutBranch switches branches and refuses invalid names", async () => {
    const repo = initRepo(); dirs.push(repo);
    git(repo, "branch", "feature/demo");

    const bad = await checkoutBranch(repo, "-force");
    expect(bad.ok).toBe(false);
    const missing = await checkoutBranch(repo, "nope");
    expect(missing.ok).toBe(false);

    const ok = await checkoutBranch(repo, "feature/demo");
    expect(ok.ok).toBe(true);
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature/demo");
  });
});
