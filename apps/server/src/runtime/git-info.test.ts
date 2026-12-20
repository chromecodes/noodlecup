import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkoutBranch,
  createBranch,
  getGitStatus,
  getProjectGitInfo,
  isCleanWorkingTree,
  listProjectGitBranches,
  validateBranchName,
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

describe("validateBranchName", () => {
  it("accepts names git accepts", () => {
    for (const name of ["main", "feature/demo", "topic/1", "release-2.1", "a", "1x"]) {
      expect(validateBranchName(name), name).toBeNull();
    }
  });

  it("rejects empty, option-injection, and malformed names", () => {
    for (const name of ["", "   ", "-force", "a b", "bad..name", "a/", "a.", "topic.lock", "x@{y}", "nul\u0000byte"]) {
      expect(validateBranchName(name), JSON.stringify(name)).not.toBeNull();
    }
  });
});

describe("getGitStatus", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("reports a clean repo with its branch list and no worktree", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    git(repo, "branch", "feature/demo");

    const status = await getGitStatus(repo);
    expect(status).toEqual({
      isGitRepo: true,
      branch: "main",
      detached: false,
      dirty: false,
      changedCount: 0,
      ahead: 0,
      behind: 0,
      isWorktree: false,
      worktreePath: repo,
      worktreeLabel: "main checkout",
      branches: expect.arrayContaining(["main", "feature/demo"]),
    });
    expect(status.branches).toHaveLength(2);
  });

  it("flags a dirty working tree and counts every changed path", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    writeFileSync(join(repo, "file.txt"), "modified");
    writeFileSync(join(repo, "new-file.txt"), "untracked");

    const status = await getGitStatus(repo);
    expect(status.dirty).toBe(true);
    expect(status.changedCount).toBe(2);

    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "change");
    const clean = await getGitStatus(repo);
    expect(clean.dirty).toBe(false);
    expect(clean.changedCount).toBe(0);
  });

  it("reports detached HEAD as the short SHA", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    const sha = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "--quiet", "--detach", sha);

    const status = await getGitStatus(repo);
    expect(status.isGitRepo).toBe(true);
    expect(status.detached).toBe(true);
    expect(status.branch).toBe(sha.slice(0, sha.length >= 7 ? 7 : sha.length));
    expect(status.branches).toContain("main");
  });

  it("detects a real linked worktree and labels it by directory", async () => {
    const main = makeRepo(true); dirs.push(main);
    const linked = join(tmpdir(), `nc-linked-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
    dirs.push(linked);
    git(main, "worktree", "add", "--quiet", "-b", "wt-branch", linked);

    const status = await getGitStatus(linked);
    expect(status.isGitRepo).toBe(true);
    expect(status.branch).toBe("wt-branch");
    expect(status.isWorktree).toBe(true);
    expect(status.worktreePath).toBe(linked);
    expect(status.worktreeLabel).toBe(basename(linked));
    // Branches are shared with the primary checkout.
    expect(status.branches).toEqual(expect.arrayContaining(["main", "wt-branch"]));

    const primary = await getGitStatus(main);
    expect(primary.isWorktree).toBe(false);
    expect(primary.worktreeLabel).toBe("main checkout");
    expect(primary.worktreePath).toBe(main);
  });

  it("reports ahead/behind against a configured upstream", async () => {
    const bare = mkdtempSync(join(tmpdir(), "nc-bare-")); dirs.push(bare);
    git(bare, "init", "--quiet", "--bare", "--initial-branch=main");
    const clone = mkdtempSync(join(tmpdir(), "nc-clone-")); dirs.push(clone);
    git(clone, "clone", "--quiet", bare, clone);
    git(clone, "config", "user.email", "test@test.local");
    git(clone, "config", "user.name", "Test");
    git(clone, "checkout", "--quiet", "-B", "main");
    writeFileSync(join(clone, "a.txt"), "a");
    git(clone, "add", ".");
    git(clone, "commit", "--quiet", "-m", "init");
    git(clone, "push", "--quiet", "-u", "origin", "HEAD");

    const synced = await getGitStatus(clone);
    expect(synced).toMatchObject({ isGitRepo: true, branch: "main", ahead: 0, behind: 0 });

    writeFileSync(join(clone, "a.txt"), "ab");
    git(clone, "add", ".");
    git(clone, "commit", "--quiet", "-m", "second");
    expect(await getGitStatus(clone)).toMatchObject({ ahead: 1, behind: 0 });
  });

  it("returns a clean non-repo status for plain, missing, empty, and commit-less paths", async () => {
    const expected = {
      isGitRepo: false,
      branch: null,
      detached: false,
      dirty: false,
      changedCount: 0,
      ahead: 0,
      behind: 0,
      isWorktree: false,
      worktreePath: null,
      worktreeLabel: null,
      branches: [],
    };
    const plain = mkdtempSync(join(tmpdir(), "nc-status-plain-")); dirs.push(plain);
    expect(await getGitStatus(plain)).toEqual(expected);
    expect(await getGitStatus(join(plain, "does-not-exist"))).toEqual(expected);
    expect(await getGitStatus("")).toEqual(expected);

    const empty = makeRepo(false); dirs.push(empty);
    expect(await getGitStatus(empty)).toEqual(expected);
  });
});

describe("createBranch", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("creates and checks out a branch by default", async () => {
    const repo = makeRepo(true); dirs.push(repo);

    const created = await createBranch(repo, "feature/demo");
    expect(created.ok).toBe(true);
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature/demo");
    expect((await getGitStatus(repo)).branches).toEqual(expect.arrayContaining(["main", "feature/demo"]));
  });

  it("creates a branch without checking it out when checkout is false", async () => {
    const repo = makeRepo(true); dirs.push(repo);

    const created = await createBranch(repo, "later", false);
    expect(created.ok).toBe(true);
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect((await getGitStatus(repo)).branches).toContain("later");
  });

  it("strips a redundant refs/heads/ prefix", async () => {
    const repo = makeRepo(true); dirs.push(repo);

    const created = await createBranch(repo, "refs/heads/prefixed");
    expect(created.ok).toBe(true);
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("prefixed");
  });

  it("rejects invalid names and duplicates with an error message", async () => {
    const repo = makeRepo(true); dirs.push(repo);

    for (const name of ["", "-force", "bad..name", "a b", "topic.lock", "a/"]) {
      const rejected = await createBranch(repo, name);
      expect(rejected.ok, name).toBe(false);
      if (!rejected.ok) expect(rejected.error.length).toBeGreaterThan(0);
    }

    const dupe = await createBranch(repo, "main");
    expect(dupe.ok).toBe(false);
    if (!dupe.ok) expect(dupe.error).toMatch(/already exists/i);

    // HEAD is untouched by every rejection above.
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("rejects names in a non-git directory", async () => {
    const plain = mkdtempSync(join(tmpdir(), "nc-create-plain-")); dirs.push(plain);
    expect((await createBranch(plain, "feature/x")).ok).toBe(false);
  });
});
