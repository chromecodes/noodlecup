import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkoutBranch,
  createBranch,
  getGitStatus,
  getProjectGitDiff,
  getProjectGitInfo,
  isCleanWorkingTree,
  listProjectGitBranches,
  parseUnifiedDiff,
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
    // Trailing newline matters: without it git treats the last line as
    // changed on any edit, inflating numstat additions by one.
    writeFileSync(join(dir, "file.txt"), "hello\n");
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

describe("parseUnifiedDiff", () => {
  it("splits a two-file diff with honest counts and full patches", () => {
    const raw = [
      "diff --git a/a.txt b/a.txt",
      "index 1234567..89abcde 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,2 +1,3 @@",
      " context",
      "-removed line",
      "+added line",
      "+another added",
      "diff --git a/b.txt b/b.txt",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/b.txt",
      "@@ -0,0 +1,1 @@",
      "+fresh content",
    ].join("\n");

    const files = parseUnifiedDiff(raw);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ path: "a.txt", additions: 2, deletions: 1 });
    expect(files[1]).toMatchObject({ path: "b.txt", additions: 1, deletions: 0 });
    expect(files[0]!.patch).toContain("index 1234567");
    expect(files[1]!.patch).toContain("new file mode 100644");
  });

  it("handles deleted files (path from the b/ header fallback)", () => {
    const raw = [
      "diff --git a/gone.txt b/gone.txt",
      "deleted file mode 100644",
      "--- a/gone.txt",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-bye",
    ].join("\n");
    const files = parseUnifiedDiff(raw);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: "gone.txt", additions: 0, deletions: 1 });
  });

  it("returns empty for empty or preamble-only input and never throws", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    expect(parseUnifiedDiff("warning: bogus line\n")).toEqual([]);
    expect(parseUnifiedDiff("\n\n")).toEqual([]);
  });

  it("ignores +++/-- markers inside hunk bodies when counting", () => {
    const raw = [
      "diff --git a/c.txt b/c.txt",
      "--- a/c.txt",
      "+++ b/c.txt",
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n");
    const files = parseUnifiedDiff(raw);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: "c.txt", additions: 1, deletions: 1 });
  });
});

describe("getProjectGitDiff", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("reports staged, unstaged, and untracked changes with counts and patches", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    // Unstaged modification: replaces the single committed line, so git
    // honestly reports 1 addition + 1 deletion.
    writeFileSync(join(repo, "file.txt"), "modified world\n");
    // Staged addition.
    writeFileSync(join(repo, "staged.txt"), "staged content\n");
    git(repo, "add", "staged.txt");
    // Untracked file with a small text preview.
    writeFileSync(join(repo, "fresh.txt"), "brand new\n");

    const diff = await getProjectGitDiff(repo);
    expect(diff.isGitRepo).toBe(true);
    expect(diff.branch).toBe("main");
    expect(diff.truncated).toBe(false);

    const byPath = Object.fromEntries(diff.files.map((f) => [f.path, f]));
    expect(byPath["file.txt"]).toMatchObject({ status: "modified", staged: false });
    expect(byPath["file.txt"]!.additions).toBe(1);
    expect(byPath["file.txt"]!.deletions).toBe(1);
    expect(byPath["file.txt"]!.patch).toContain("diff --git a/file.txt");
    expect(byPath["staged.txt"]).toMatchObject({ status: "added", staged: true });
    expect(byPath["fresh.txt"]).toMatchObject({ status: "untracked", staged: false });
    expect(byPath["fresh.txt"]!.patch).toContain("+brand new");
    expect(diff.totalAdditions).toBeGreaterThanOrEqual(3);
    expect(diff.totalDeletions).toBeGreaterThanOrEqual(1);
  });

  it("reports a clean repo with zero files", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    expect(await getProjectGitDiff(repo)).toEqual({
      isGitRepo: true,
      branch: "main",
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      truncated: false,
    });
  });

  it("detects deleted and renamed files", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    writeFileSync(join(repo, "rename-me.txt"), "content\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "second");
    rmSync(join(repo, "file.txt"));
    git(repo, "mv", "rename-me.txt", "renamed.txt");

    const diff = await getProjectGitDiff(repo);
    const byPath = Object.fromEntries(diff.files.map((f) => [f.path, f]));
    expect(byPath["file.txt"]!.status).toBe("deleted");
    expect(byPath["renamed.txt"]).toMatchObject({ status: "renamed", staged: true });
  });

  it("caps untracked previews safely (binary + oversized) and marks truncation", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    writeFileSync(join(repo, "blob.bin"), Buffer.from([0, 1, 2, 0, 3]));
    writeFileSync(join(repo, "big.txt"), "x".repeat(200_000));

    const diff = await getProjectGitDiff(repo);
    const byPath = Object.fromEntries(diff.files.map((f) => [f.path, f]));
    expect(byPath["blob.bin"]!.patch).toContain("Binary file");
    expect(byPath["big.txt"]!.patch).toContain("preview truncated");
    expect(diff.truncated).toBe(true);
  });

  it("returns a clean non-repo result for plain, missing, and empty paths", async () => {
    const expected = { isGitRepo: false, branch: null, files: [], totalAdditions: 0, totalDeletions: 0, truncated: false };
    const plain = mkdtempSync(join(tmpdir(), "nc-diff-plain-")); dirs.push(plain);
    expect(await getProjectGitDiff(plain)).toEqual(expected);
    expect(await getProjectGitDiff(join(plain, "does-not-exist"))).toEqual(expected);
    expect(await getProjectGitDiff("")).toEqual(expected);

    const empty = makeRepo(false); dirs.push(empty);
    expect(await getProjectGitDiff(empty)).toEqual(expected);
  });
});


// ---- History graph (git-module-rebuild blueprint §3) ----

import {
  GIT_GRAPH_DEFAULT_LIMIT,
  GIT_GRAPH_MAX_LIMIT,
  GIT_GRAPH_MIN_LIMIT,
  clearProjectPullRequestCache,
  detectBaseBranch,
  getProjectGitGraph,
  listGitWorktrees,
  listProjectPullRequests,
  parseAheadBehindCounts,
  parseGitLog,
  parseGitRefs,
  parseGitWorktrees,
  parsePullRequestsFromGh,
} from "./git-info.js";

describe("parseGitWorktrees", () => {
  it("parses main + linked worktrees with branch, locked, and prunable fields", () => {
    const porcelain = [
      "worktree /repos/main",
      "HEAD 1234567890abcdef1234567890abcdef12345678",
      "branch refs/heads/main",
      "",
      "worktree /repos/linked feature",
      "HEAD abcdef1234567890abcdef1234567890abcdef12",
      "branch refs/heads/feature",
      "locked",
      "",
      "worktree /repos/prunable",
      "HEAD 0123456789abcdef0123456789abcdef01234567",
      "detached",
      "prunable gitdir file points to non-existent location",
      "",
    ].join("\n");
    const worktrees = parseGitWorktrees(porcelain);
    expect(worktrees).toHaveLength(3);
    expect(worktrees[0]).toEqual({
      path: "/repos/main",
      head: "1234567890abcdef1234567890abcdef12345678",
      branch: "main",
      detached: false,
      bare: false,
      locked: false,
      lockReason: null,
      prunable: false,
      isMain: true,
    });
    expect(worktrees[1]).toMatchObject({ path: "/repos/linked feature", branch: "feature", locked: true, lockReason: null, isMain: false });
    expect(worktrees[2]).toMatchObject({ path: "/repos/prunable", detached: true, prunable: true, branch: null, isMain: false });
  });

  it("parses lock reasons with spaces and optional brackets, plus bare worktrees", () => {
    const porcelain = [
      "worktree /repos/bare",
      "bare",
      "",
      "worktree /repos/locked",
      `HEAD ${"a".repeat(40)}`,
      "branch refs/heads/dev",
      "locked [maintenance in progress]",
      "",
    ].join("\n");
    const worktrees = parseGitWorktrees(porcelain);
    expect(worktrees[0]).toMatchObject({ bare: true, head: null, branch: null, isMain: true });
    expect(worktrees[1]).toMatchObject({ locked: true, lockReason: "maintenance in progress" });
  });

  it("returns an empty list for empty input", () => {
    expect(parseGitWorktrees("")).toEqual([]);
  });
});

describe("parseGitRefs", () => {
  it("parses HEAD -> branch, remotes, tags, and slashed names", () => {
    expect(parseGitRefs("HEAD -> main, origin/main, origin/HEAD, tag: v1.0.0, feature/x")).toEqual([
      { kind: "head", name: "HEAD" },
      { kind: "branch", name: "main" },
      { kind: "remote", name: "origin/main" },
      { kind: "tag", name: "v1.0.0" },
      { kind: "remote", name: "feature/x" },
    ]);
  });

  it("ignores bare HEAD and origin/HEAD decorations", () => {
    expect(parseGitRefs("HEAD")).toEqual([]);
    expect(parseGitRefs("origin/HEAD")).toEqual([]);
    expect(parseGitRefs("")).toEqual([]);
  });
});

describe("parseGitLog", () => {
  it("splits records on \x1e and fields on \x1f, tolerating pipes and unicode in subjects", () => {
    const raw = [
      ["h1", "h1short", "h2 h3", "Alice", "2024-01-02T03:04:05+00:00", 'feat: a | b "quoted" \u00fcn\u00efcode', "HEAD -> main"].join("\u001f"),
      "\u001e",
      ["h2", "h2short", "", "B\u00f3b", "2024-01-01T00:00:00+00:00", "init", ""].join("\u001f"),
      "\u001e",
    ].join("");
    const commits = parseGitLog(raw);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({
      hash: "h1",
      shortHash: "h1short",
      parents: ["h2", "h3"],
      author: "Alice",
      subject: 'feat: a | b "quoted" \u00fcn\u00efcode',
    });
    expect(commits[0]!.refs).toEqual([
      { kind: "head", name: "HEAD" },
      { kind: "branch", name: "main" },
    ]);
    expect(commits[1]!.parents).toEqual([]);
  });

  it("skips incomplete records and returns [] for empty input", () => {
    expect(parseGitLog("")).toEqual([]);
    expect(parseGitLog("\u001ehash\u001fshort\u001f")).toEqual([]);
  });
});

describe("listGitWorktrees", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("marks the main checkout and a linked worktree on a real repo", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    const linked = join(repo, "..", `linked-wt-${Date.now()}`);
    git(repo, "worktree", "add", linked, "-b", "wt-branch");
    dirs.push(linked);

    const worktrees = await listGitWorktrees(repo);
    expect(worktrees).toHaveLength(2);
    expect(worktrees[0]).toMatchObject({ isMain: true, branch: "main", detached: false });
    expect(worktrees[1]).toMatchObject({ isMain: false, branch: "wt-branch", path: linked });
  });

  it("returns [] for non-git paths", async () => {
    const plain = mkdtempSync(join(tmpdir(), "nc-wt-plain-")); dirs.push(plain);
    expect(await listGitWorktrees(plain)).toEqual([]);
    expect(await listGitWorktrees("")).toEqual([]);
  });
});

describe("getProjectGitGraph", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("returns a topo-ordered graph with merge commit, tag, branches, and worktrees", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    git(repo, "checkout", "--quiet", "-b", "feature");
    writeFileSync(join(repo, "f.txt"), "feature\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "feature work");
    const featureSha = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "--quiet", "main");
    writeFileSync(join(repo, "m.txt"), "main\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "main work");
    git(repo, "merge", "--quiet", "--no-ff", "-m", "merge feature", featureSha);
    git(repo, "tag", "v1.0.0");

    const result = await getProjectGitGraph(repo);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.graph;
    expect(graph.isGitRepo).toBe(true);
    expect(graph.currentBranch).toBe("main");
    expect(graph.detachedHead).toBe(false);
    expect(graph.branches).toEqual(expect.arrayContaining(["main", "feature"]));
    expect(graph.truncated).toBe(false);

    const merge = graph.commits.find((c) => c.parents.length === 2);
    expect(merge).toBeDefined();
    expect(merge!.subject).toBe("merge feature");
    expect(merge!.refs.some((r) => r.kind === "branch" && r.name === "main")).toBe(true);

    // Newest first: the merge commit lists before both of its parents.
    const mergeIdx = graph.commits.findIndex((c) => c.subject === "merge feature");
    const featureIdx = graph.commits.findIndex((c) => c.subject === "feature work");
    expect(mergeIdx).toBeGreaterThanOrEqual(0);
    expect(featureIdx).toBeGreaterThan(mergeIdx);
    expect(graph.commits[0]!.parents).toContain(featureSha);
    expect(merge!.refs.some((r) => r.kind === "tag" && r.name === "v1.0.0")).toBe(true);
    expect(merge!.refs.some((r) => r.kind === "head")).toBe(true);

    expect(graph.worktrees.length).toBeGreaterThanOrEqual(1);
    expect(graph.worktrees[0]).toMatchObject({ isMain: true, branch: "main" });
  });

  it("reclassifies slashed local branches that %D alone would call remotes", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    git(repo, "checkout", "--quiet", "-b", "feature/slash");
    writeFileSync(join(repo, "s.txt"), "s\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "slashed branch work");

    const result = await getProjectGitGraph(repo);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const tip = result.graph.commits[0]!;
    expect(tip.refs.some((r) => r.kind === "branch" && r.name === "feature/slash")).toBe(true);
    expect(tip.refs.some((r) => r.kind === "remote" && r.name === "feature/slash")).toBe(false);
  });

  it("filters by branch and reports truncation past the limit", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    git(repo, "checkout", "--quiet", "-b", "spike");
    for (let i = 0; i < 15; i += 1) {
      writeFileSync(join(repo, `s${i}.txt`), `${i}\n`);
      git(repo, "add", ".");
      git(repo, "commit", "--quiet", "-m", `spike ${i}`);
    }
    git(repo, "checkout", "--quiet", "main");

    const filtered = await getProjectGitGraph(repo, { branch: "spike", limit: 12 });
    expect(filtered.ok).toBe(true);
    if (!filtered.ok) return;
    expect(filtered.graph.commits).toHaveLength(12);
    expect(filtered.graph.truncated).toBe(true);
    expect(filtered.graph.currentBranch).toBe("main"); // repo state, not the filter
    expect(filtered.graph.commits.every((c) => c.subject.includes("spike") || c.subject === "init")).toBe(true);

    const main = await getProjectGitGraph(repo, { branch: "main" });
    expect(main.ok).toBe(true);
    if (!main.ok) return;
    expect(main.graph.truncated).toBe(false);
    expect(main.graph.commits.every((c) => !c.subject.includes("spike "))).toBe(true);
  });

  it("rejects invalid branch names cleanly", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    const result = await getProjectGitGraph(repo, { branch: "-evil" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("-");
  });

  it("returns an honest non-git payload for plain, missing, and empty paths", async () => {
    const plain = mkdtempSync(join(tmpdir(), "nc-graph-plain-")); dirs.push(plain);
    for (const p of [plain, join(plain, "nope"), ""]) {
      const result = await getProjectGitGraph(p);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.graph).toEqual({
        isGitRepo: false,
        currentBranch: null,
        detachedHead: false,
        commits: [],
        branches: [],
        worktrees: [],
        truncated: false,
        baseBranch: null,
        branchComparisons: [],
      });
    }
  });

  it("exposes the documented limit bounds", () => {
    expect(GIT_GRAPH_DEFAULT_LIMIT).toBe(80);
    expect(GIT_GRAPH_MIN_LIMIT).toBe(10);
    expect(GIT_GRAPH_MAX_LIMIT).toBe(500);
  });

  it("serves up to the 500-commit cap without truncation on smaller repos", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    for (let i = 0; i < 15; i += 1) {
      writeFileSync(join(repo, `s${i}.txt`), `${i}\n`);
      git(repo, "add", ".");
      git(repo, "commit", "--quiet", "-m", `spike ${i}`);
    }
    const result = await getProjectGitGraph(repo, { limit: 500 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.graph.commits).toHaveLength(16);
    expect(result.graph.truncated).toBe(false);
  });
});

// ---- Base branch comparisons + pull requests (Addendum §3) ----

describe("branch comparisons vs base branch", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("detects main as base and reports honest ahead/behind per branch", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    git(repo, "checkout", "--quiet", "-b", "feature");
    writeFileSync(join(repo, "f.txt"), "feature\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "feature work");
    git(repo, "checkout", "--quiet", "main");
    writeFileSync(join(repo, "m.txt"), "main\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "main work");

    expect(await detectBaseBranch(repo, ["main", "feature"], "feature")).toBe("main");

    const result = await getProjectGitGraph(repo);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.graph.baseBranch).toBe("main");
    const byBranch = new Map((result.graph.branchComparisons ?? []).map((c) => [c.branch, c]));
    expect(byBranch.get("main")).toMatchObject({ branch: "main", baseBranch: "main", ahead: 0, behind: 0 });
    expect(byBranch.get("feature")).toMatchObject({ branch: "feature", baseBranch: "main", ahead: 1, behind: 1 });
  });

  it("parses rev-list left/right counts and rejects garbage", () => {
    expect(parseAheadBehindCounts("2 5")).toEqual({ ahead: 5, behind: 2 });
    expect(parseAheadBehindCounts("0 0")).toEqual({ ahead: 0, behind: 0 });
    expect(parseAheadBehindCounts("junk")).toBeNull();
    expect(parseAheadBehindCounts("")).toBeNull();
    expect(parseAheadBehindCounts("-1 2")).toBeNull();
  });
});

describe("parsePullRequestsFromGh + listProjectPullRequests", () => {
  const dirs: string[] = [];
  afterEach(() => {
    clearProjectPullRequestCache();
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  const ghJson = JSON.stringify([
    {
      number: 12,
      title: "Add thing",
      state: "OPEN",
      isDraft: true,
      headRefName: "feature",
      baseRefName: "main",
      url: "https://github.com/o/r/pull/12",
      mergeCommit: null,
      author: { login: "ada" },
      updatedAt: "2026-12-20T00:00:00Z",
    },
    {
      number: 9,
      title: "Merged work",
      state: "MERGED",
      isDraft: false,
      headRefName: "old",
      baseRefName: "main",
      url: "http://github.com/o/r/pull/9",
      mergeCommit: { oid: "a".repeat(40) },
      author: "bob",
      updatedAt: null,
    },
    { number: "bad", state: "OPEN" },
    { number: 3, title: "unknown state", state: "UNKNOWN" },
  ]);

  it("parses real rows, nulls unsafe URLs, and skips invalid rows", () => {
    const prs = parsePullRequestsFromGh(ghJson);
    expect(prs).toHaveLength(2);
    expect(prs[0]).toEqual({
      number: 12,
      title: "Add thing",
      state: "OPEN",
      isDraft: true,
      headRefName: "feature",
      baseRefName: "main",
      url: "https://github.com/o/r/pull/12",
      mergeCommitOid: null,
      author: "ada",
      updatedAt: "2026-12-20T00:00:00Z",
    });
    // http:// is not https: -> honest null (never handed to the browser/OS).
    expect(prs[1]).toMatchObject({ number: 9, state: "MERGED", url: null, mergeCommitOid: "a".repeat(40), author: "bob" });
    expect(parsePullRequestsFromGh("not json")).toEqual([]);
    expect(parsePullRequestsFromGh("{}")).toEqual([]);
    expect(parsePullRequestsFromGh("[]")).toEqual([]);
  });

  it("lists PRs through the injected gh runner with the documented args", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    const seenArgs: string[][] = [];
    const result = await listProjectPullRequests(repo, {
      runGh: async (args) => {
        seenArgs.push(args);
        return { ok: true, stdout: ghJson };
      },
    });
    expect(seenArgs[0]).toEqual([
      "pr", "list", "--state", "all", "--limit", "40", "--json",
      "number,title,state,isDraft,headRefName,baseRefName,url,mergeCommit,author,updatedAt",
    ]);
    expect(result.available).toBe(true);
    expect(result.reason).toBeNull();
    expect(result.defaultBranch).toBe("main");
    expect(result.prs).toHaveLength(2);
  });

  it("reports honest unavailable states for missing gh and unauthenticated sessions", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    const missing = await listProjectPullRequests(repo, {
      runGh: async () => ({ ok: false, error: "spawn gh ENOENT" }),
    });
    expect(missing).toMatchObject({ available: false, prs: [] });
    expect(missing.reason).toContain("not installed");

    const unauthenticated = await listProjectPullRequests(repo, {
      refresh: true,
      runGh: async () => ({ ok: false, error: "gh: authentication required" }),
    });
    expect(unauthenticated).toMatchObject({ available: false, prs: [] });
    expect(unauthenticated.reason).toContain("not authenticated");

    expect(await listProjectPullRequests("")).toMatchObject({ available: false, prs: [] });
  });

  it("caches for 60s and refresh bypasses the cache", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    let calls = 0;
    const runGh = async () => {
      calls += 1;
      return { ok: true as const, stdout: "[]" };
    };
    await listProjectPullRequests(repo, { runGh });
    await listProjectPullRequests(repo, { runGh });
    expect(calls).toBe(1);
    await listProjectPullRequests(repo, { runGh, refresh: true });
    expect(calls).toBe(2);
  });
});

// ---- Single-commit detail (Git Graph+ addendum) ----

import {
  getCommitDetail,
  isValidCommitHash,
  parseCommitNameStatus,
  parseCommitNumstat,
} from "./git-info.js";

describe("commit detail parsers", () => {
  it("parses name-status rows, keeping the destination path for renames", () => {
    expect(parseCommitNameStatus("M\tsrc/a.ts\nA\tnew.txt\nR100\told.txt\tnew-name.txt\n\n")).toEqual([
      { path: "src/a.ts", status: "M" },
      { path: "new.txt", status: "A" },
      { path: "new-name.txt", status: "R" },
    ]);
    expect(parseCommitNameStatus("")).toEqual([]);
  });

  it("parses numstat counts, with binary rows as honest nulls", () => {
    const counts = parseCommitNumstat("3\t1\tsrc/a.ts\n-\t-\tblob.bin\n2\t0\told.txt => renamed.txt\n");
    expect(counts.get("src/a.ts")).toEqual({ additions: 3, deletions: 1 });
    expect(counts.get("blob.bin")).toEqual({ additions: null, deletions: null });
    expect(counts.get("renamed.txt")).toEqual({ additions: 2, deletions: 0 });
  });

  it("accepts only strict 7-40 char hex SHAs", () => {
    expect(isValidCommitHash("abc1234")).toBe(true);
    expect(isValidCommitHash("a".repeat(40))).toBe(true);
    expect(isValidCommitHash("ABCDEF1")).toBe(true);
    for (const bad of ["", "abc12", "a".repeat(41), "zzzzzzz", "abc1234;rm -rf", "-evil", "HEAD", "abc 1234"]) {
      expect(isValidCommitHash(bad), bad).toBe(false);
    }
  });
});

describe("getCommitDetail", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("returns metadata, root-commit files, counts, and patch for a normal commit", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    const head = git(repo, "rev-parse", "HEAD");
    const result = await getCommitDetail(repo, head);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.detail.hash).toBe(head);
    expect(result.detail.shortHash).toBe(head.slice(0, 7));
    expect(result.detail.parents).toEqual([]);
    expect(result.detail.author).toBe("Test");
    expect(result.detail.authorEmail).toBe("test@test.local");
    expect(result.detail.subject).toBe("init");
    expect(result.detail.files).toEqual([{ path: "file.txt", status: "A", additions: 1, deletions: 0 }]);
    expect(result.detail.patch).toContain("+hello");
    expect(result.detail.patchTruncated).toBe(false);
  });

  it("reports modifications with parents and commit body", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    const first = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "file.txt"), "hello world\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "second subject", "-m", "body line one\nbody line two");
    const head = git(repo, "rev-parse", "HEAD");

    const result = await getCommitDetail(repo, head);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.detail.subject).toBe("second subject");
    expect(result.detail.body).toContain("body line one");
    expect(result.detail.body).toContain("body line two");
    expect(result.detail.parents).toEqual([first]);
    expect(result.detail.files).toEqual([{ path: "file.txt", status: "M", additions: 1, deletions: 1 }]);
    expect(result.detail.patch).toContain("+hello world");
    // Short hashes resolve too.
    const byShort = await getCommitDetail(repo, head.slice(0, 7));
    expect(byShort.ok).toBe(true);
    if (byShort.ok) expect(byShort.detail.hash).toBe(head);
  });

  it("reports binary files with null counts", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    writeFileSync(join(repo, "blob.bin"), Buffer.from([0, 1, 2, 0, 3]));
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "add binary");
    const head = git(repo, "rev-parse", "HEAD");

    const result = await getCommitDetail(repo, head);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.detail.files).toEqual([{ path: "blob.bin", status: "A", additions: null, deletions: null }]);
  });

  it("details a merge commit against its first parent", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    git(repo, "checkout", "--quiet", "-b", "feature");
    writeFileSync(join(repo, "f.txt"), "feature\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "feature work");
    const featureSha = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "--quiet", "main");
    writeFileSync(join(repo, "m.txt"), "main\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "main work");
    git(repo, "merge", "--quiet", "--no-ff", "-m", "merge feature", featureSha);
    const head = git(repo, "rev-parse", "HEAD");

    const result = await getCommitDetail(repo, head);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.detail.parents).toHaveLength(2);
    expect(result.detail.parents[1]).toBe(featureSha);
    expect(result.detail.files.map((f) => f.path)).toContain("f.txt");
    expect(result.detail.refs.some((r) => r.kind === "branch" && r.name === "main")).toBe(true);
  });

  it("rejects invalid hashes before any git call and 404s unknown hex", async () => {
    const repo = makeRepo(true); dirs.push(repo);
    for (const bad of ["", "abc12", "not-a-sha", "abc1234;rm", "-evil", "HEAD"]) {
      const result = await getCommitDetail(repo, bad);
      expect(result.ok, bad).toBe(false);
      if (!result.ok) expect(result.code).toBe("invalid_hash");
    }
    const missing = await getCommitDetail(repo, "deadbeef");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("not_found");
    const noRepo = await getCommitDetail(join(repo, "missing-dir"), "deadbeef");
    expect(noRepo.ok).toBe(false);
  });
});
