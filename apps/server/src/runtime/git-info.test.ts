import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkoutBranch,
  getProjectGitInfo,
  isCleanWorkingTree,
  listProjectGitBranches,
} from "./git-info.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

function makeRepo(withCommit: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "nc-git-"));
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "config", "user.email", "test@test.local");
  git(dir, "config", "user.name", "Test");
  if (withCommit) {
    writeFileSync(join(dir, "file.txt"), "hello");
    git(dir, "add", ".");
    git(dir, "commit", "--quiet", "-m", "init");
  }
  return dir;
}

describe("getProjectGitInfo", () => {
  let dir: string;
  let repo: string;
  let plain: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "nc-git-suite-"));
    repo = makeRepo(true);
    plain = join(dir, "not-a-repo");
    mkdirSync(plain, { recursive: true });
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  it("reports the current branch for a normal repo", async () => {
    const info = await getProjectGitInfo(repo);
    expect(info).toEqual({ isGitRepo: true, branch: "main", detached: false });
  });

  it("reports detached HEAD with the short commit SHA", async () => {
    git(repo, "checkout", "--quiet", "--detach", "HEAD");
    try {
      const info = await getProjectGitInfo(repo);
      expect(info.isGitRepo).toBe(true);
      expect(info.detached).toBe(true);
      expect(info.branch).toMatch(/^[0-9a-f]{7,40}$/);
    } finally {
      git(repo, "checkout", "--quiet", "main");
    }
  });

  it("returns clean non-repo info for a plain directory", async () => {
    expect(await getProjectGitInfo(plain)).toEqual({ isGitRepo: false, branch: null, detached: false });
  });

  it("returns clean non-repo info for a missing path", async () => {
    expect(await getProjectGitInfo(join(dir, "does-not-exist"))).toEqual({ isGitRepo: false, branch: null, detached: false });
  });

  it("returns clean non-repo info for an empty path", async () => {
    expect(await getProjectGitInfo("")).toEqual({ isGitRepo: false, branch: null, detached: false });
  });

  it("returns clean non-repo info for a repo without commits", async () => {
    const empty = makeRepo(false);
    try {
      expect(await getProjectGitInfo(empty)).toEqual({ isGitRepo: false, branch: null, detached: false });
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("git-info branch listing & checkout", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("lists local branches and the current HEAD of a temp repo", async () => {
    const repo = makeRepo(true); dirs.push(repo);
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
    const repo = makeRepo(true); dirs.push(repo);
    const sha = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "--detach", sha);

    const info = await listProjectGitBranches(repo);
    expect(info.isGitRepo).toBe(true);
    expect(info.detached).toBe(true);
    expect(info.currentBranch).toBeNull();
    expect(info.branches).toContain("main");
  });

  it("handles repos without commits", async () => {
    const repo = makeRepo(false); dirs.push(repo);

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
    const repo = makeRepo(true); dirs.push(repo);
    expect(await isCleanWorkingTree(repo)).toBe(true);
    writeFileSync(join(repo, "file.txt"), "modified");
    expect(await isCleanWorkingTree(repo)).toBe(false);
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "change");
    expect(await isCleanWorkingTree(repo)).toBe(true);
    expect(await isCleanWorkingTree(join(repo, "missing"))).toBe(false);
  });

  it("checkoutBranch switches branches and refuses invalid names", async () => {
    const repo = makeRepo(true); dirs.push(repo);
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
