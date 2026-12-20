import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getProjectGitInfo } from "./git-info.js";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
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