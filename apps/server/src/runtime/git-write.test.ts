import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  commitStaged,
  pushBranch,
  stagePaths,
  unstagePaths,
  validateGitRelPaths,
} from "./git-info.js";

const dirs: string[] = [];
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "nc-gitwrite-"));
  dirs.push(dir);
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "config", "user.email", "test@test.local");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "file.txt"), "hello\n");
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "init");
  return dir;
}
function makeBareRemote(): string {
  const dir = mkdtempSync(join(tmpdir(), "nc-bare-remote-"));
  dirs.push(dir);
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", dir], { encoding: "utf8" });
  return dir;
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("git write helpers", () => {
  it("validates relative paths safely", () => {
    expect(validateGitRelPaths(["src/a.ts", "./b.txt", "dir\\c.txt"])).toEqual([
      "src/a.ts",
      "b.txt",
      "dir/c.txt",
    ]);
    for (const bad of [["/etc/passwd"], ["../evil"], ["a/../b"], ["-rf"], [""], ["a\u0000b"]]) {
      expect(typeof validateGitRelPaths(bad)).toBe("string");
    }
    expect(typeof validateGitRelPaths(undefined)).toBe("string");
  });

  it("stages explicit paths and whole tree, unstages, and commits staged work", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "file.txt"), "changed\n");
    writeFileSync(join(repo, "new.txt"), "new\n");

    // Staging invalid/empty requests is rejected.
    expect(await stagePaths(repo, {})).toMatchObject({ ok: false });
    expect(await stagePaths(repo, { paths: ["../escape"] })).toMatchObject({ ok: false });
    expect(await unstagePaths(repo, {})).toMatchObject({ ok: false });

    expect(await stagePaths(repo, { paths: ["file.txt"] })).toEqual({ ok: true });
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("file.txt");
    expect(await stagePaths(repo, { all: true })).toEqual({ ok: true });
    expect(git(repo, "diff", "--cached", "--name-only").split("\n").sort()).toEqual(["file.txt", "new.txt"]);

    expect(await unstagePaths(repo, { paths: ["new.txt"] })).toEqual({ ok: true });
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("file.txt");
    expect(await unstagePaths(repo, { all: true })).toEqual({ ok: true });
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("");
    // Unstage never touches working files.
    expect(readFileSync(join(repo, "file.txt"), "utf8")).toBe("changed\n");

    // Nothing staged -> clean rejection, no commit created.
    const headBefore = git(repo, "rev-parse", "HEAD");
    expect(await commitStaged(repo, "nothing yet")).toMatchObject({
      ok: false,
      code: "nothing_staged",
    });
    expect(git(repo, "rev-parse", "HEAD")).toBe(headBefore);
    // Blank commit messages are rejected.
    expect(await commitStaged(repo, "   ")).toMatchObject({ ok: false });

    await stagePaths(repo, { all: true });
    const committed = await commitStaged(repo, "second commit");
    expect(committed.ok).toBe(true);
    if (committed.ok) {
      expect(committed.message).toBe("second commit");
      expect(committed.hash).toMatch(/^[0-9a-f]{40,64}$/);
      expect(git(repo, "rev-parse", "HEAD")).toBe(committed.hash);
      expect(git(repo, "log", "-1", "--format=%s")).toBe("second commit");
    }
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("pushes to a configured remote without force and surfaces non-fast-forward failures", async () => {
    const repo = makeRepo();
    const remote = makeBareRemote();
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "--quiet", "-u", "origin", "main");

    writeFileSync(join(repo, "file.txt"), "pushed\n");
    await stagePaths(repo, { all: true });
    await commitStaged(repo, "local change");

    const ok = await pushBranch(repo, { remote: "origin", branch: "main" });
    expect(ok.ok).toBe(true);
    expect(ok.remote).toBe("origin");
    expect(ok.branch).toBe("main");
    expect(execFileSync("git", ["--git-dir", remote, "rev-parse", "refs/heads/main"], { encoding: "utf8" }).trim())
      .toBe(git(repo, "rev-parse", "HEAD"));

    // Create a divergent commit in a second clone and push it to origin.
    const other = mkdtempSync(join(tmpdir(), "nc-gitwrite-other-"));
    dirs.push(other);
    execFileSync("git", ["clone", "--quiet", remote, other]);
    git(other, "config", "user.email", "other@test.local");
    git(other, "config", "user.name", "Other");
    writeFileSync(join(other, "other.txt"), "other\n");
    git(other, "add", ".");
    git(other, "commit", "--quiet", "-m", "remote ahead");
    git(other, "push", "--quiet", "origin", "main");
    const remoteHead = execFileSync("git", ["--git-dir", remote, "rev-parse", "refs/heads/main"], { encoding: "utf8" }).trim();

    // Local commits another divergent change; plain push must fail (never forced).
    writeFileSync(join(repo, "local.txt"), "local\n");
    await stagePaths(repo, { all: true });
    await commitStaged(repo, "diverged");
    const rejected = await pushBranch(repo, {});
    expect(rejected.ok).toBe(false);
    expect(rejected.remote).toBe("origin");
    expect(rejected.branch).toBe("main");
    expect(rejected.output.length).toBeGreaterThan(0);
    // Remote untouched: no force push happened.
    expect(execFileSync("git", ["--git-dir", remote, "rev-parse", "refs/heads/main"], { encoding: "utf8" }).trim())
      .toBe(remoteHead);
    expect(existsSync(join(remote, "local.txt"))).toBe(false);

    // Invalid remote/branch inputs fail cleanly.
    expect((await pushBranch(repo, { remote: "--force" })).ok).toBe(false);
    expect((await pushBranch(repo, { branch: "-f" })).ok).toBe(false);
  });
});
