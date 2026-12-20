import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ProjectGitBranches } from "@noodlecup/domain";

const run = promisify(execFile);

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** Run a git command inside `rootPath`; never throws, never uses a shell. */
async function git(rootPath: string, args: string[]): Promise<GitResult> {
  try {
    const { stdout } = await run("git", ["-C", rootPath, ...args], { maxBuffer: 4 * 1024 * 1024 });
    return { ok: true, stdout: String(stdout), stderr: "" };
  } catch (e: unknown) {
    const err = e as { stderr?: string; message?: string };
    return { ok: false, stdout: "", stderr: String(err.stderr ?? err.message ?? e) };
  }
}

/**
 * Local branches + current HEAD for a project root. Non-git directories
 * (including missing paths) come back as `{ isGitRepo: false, branches: [] }`
 * instead of an error; detached HEAD reports `detached: true` with a null
 * `currentBranch`; an empty repo (no commits) reports a null current branch.
 */
export async function listProjectGitBranches(rootPath: string): Promise<ProjectGitBranches> {
  const branchRes = await git(rootPath, ["branch", "--format=%(refname:short)"]);
  if (!branchRes.ok) {
    return { isGitRepo: false, currentBranch: null, detached: false, branches: [] };
  }
  const branches = branchRes.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const headRes = await git(rootPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!headRes.ok) {
    // Valid repo without commits yet: no HEAD to resolve.
    return { isGitRepo: true, currentBranch: null, detached: false, branches };
  }
  const head = headRes.stdout.trim();
  if (head === "HEAD") {
    return { isGitRepo: true, currentBranch: null, detached: true, branches };
  }
  return { isGitRepo: true, currentBranch: head, detached: false, branches };
}

/** True when `git status --porcelain` reports no uncommitted changes. */
export async function isCleanWorkingTree(rootPath: string): Promise<boolean> {
  const res = await git(rootPath, ["status", "--porcelain"]);
  return res.ok && res.stdout.trim().length === 0;
}

export type CheckoutResult = { ok: true } | { ok: false; error: string };

/**
 * Plain `git checkout <branch>` — never `--force`, never a shell. Callers
 * must verify the branch exists and the working tree is clean first.
 */
export async function checkoutBranch(rootPath: string, branch: string): Promise<CheckoutResult> {
  const name = branch.trim();
  if (name.length === 0 || name.startsWith("-")) {
    return { ok: false, error: "invalid branch name" };
  }
  const res = await git(rootPath, ["checkout", name]);
  if (!res.ok) {
    const detail = res.stderr.trim().split("\n")[0] ?? `git checkout ${name} failed`;
    return { ok: false, error: detail };
  }
  return { ok: true };
}
