import { spawn } from "node:child_process";
import { basename, isAbsolute, resolve } from "node:path";
import type { GitStatus, ProjectGitBranches, ProjectGitInfo } from "@noodlecup/domain";

const GIT_TIMEOUT_MS = 5000;
const NOT_A_REPO: ProjectGitInfo = { isGitRepo: false, branch: null, detached: false };
const NOT_A_REPO_STATUS: GitStatus = {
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

/**
 * Run `git` with args, resolving trimmed stdout on success or `null` on failure.
 * Never uses a shell.
 */
function runGit(args: string[], cwd: string): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("git", args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ ok: false, stdout: "", stderr: String(e) });
      return;
    }
    let out = "";
    let err = "";
    let settled = false;
    const done = (value: { ok: boolean; stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      done({ ok: false, stdout: "", stderr: "git timed out" });
    }, GIT_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr?.on("data", (chunk: Buffer) => { err += chunk.toString(); });
    child.on("error", (e) => done({ ok: false, stdout: "", stderr: String(e) }));
    child.on("close", (code) => done({ ok: code === 0, stdout: out.trim(), stderr: err.trim() }));
  });
}

/**
 * Read-only git info for a project root. Detached HEADs report the short SHA
 * with `detached: true`; non-git or missing paths return `isGitRepo: false`.
 */
export async function getProjectGitInfo(rootPath: string): Promise<ProjectGitInfo> {
  if (!rootPath) return NOT_A_REPO;
  const branchRes = await runGit(["-C", rootPath, "rev-parse", "--abbrev-ref", "HEAD"], rootPath);
  if (!branchRes.ok || !branchRes.stdout) return NOT_A_REPO;
  if (branchRes.stdout === "HEAD") {
    const shortRes = await runGit(["-C", rootPath, "rev-parse", "--short", "HEAD"], rootPath);
    if (!shortRes.ok || !shortRes.stdout) return NOT_A_REPO;
    return { isGitRepo: true, branch: shortRes.stdout, detached: true };
  }
  return { isGitRepo: true, branch: branchRes.stdout, detached: false };
}

/** Local branches + current HEAD for a project root. */
export async function listProjectGitBranches(rootPath: string): Promise<ProjectGitBranches> {
  if (!rootPath) return { isGitRepo: false, currentBranch: null, detached: false, branches: [] };
  const branchRes = await runGit(["-C", rootPath, "branch", "--format=%(refname:short)"], rootPath);
  if (!branchRes.ok) {
    return { isGitRepo: false, currentBranch: null, detached: false, branches: [] };
  }
  const branches = branchRes.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const headRes = await runGit(["-C", rootPath, "rev-parse", "--abbrev-ref", "HEAD"], rootPath);
  if (!headRes.ok || !headRes.stdout) {
    return { isGitRepo: true, currentBranch: null, detached: false, branches };
  }
  if (headRes.stdout === "HEAD") {
    return { isGitRepo: true, currentBranch: null, detached: true, branches };
  }
  return { isGitRepo: true, currentBranch: headRes.stdout, detached: false, branches };
}

/** True when `git status --porcelain` reports no uncommitted changes. */
export async function isCleanWorkingTree(rootPath: string): Promise<boolean> {
  const res = await runGit(["-C", rootPath, "status", "--porcelain"], rootPath);
  return res.ok && res.stdout.trim().length === 0;
}

export type CheckoutResult = { ok: true } | { ok: false; error: string };

/** Plain `git checkout <branch>` — never `--force`, never a shell. */
export async function checkoutBranch(rootPath: string, branch: string): Promise<CheckoutResult> {
  const name = branch.trim();
  if (name.length === 0 || name.startsWith("-")) {
    return { ok: false, error: "invalid branch name" };
  }
  const res = await runGit(["-C", rootPath, "checkout", name], rootPath);
  if (!res.ok) {
    const detail = res.stderr.split("\n")[0]?.trim() || `git checkout ${name} failed`;
    return { ok: false, error: detail };
  }
  return { ok: true };
}

// ---- Full status + branch mutation (git-flow blueprint §2) ----

/**
 * Cheap pre-flight rejection of branch names git would refuse, so callers get
 * an actionable message without a subprocess: empty, leading `-` (option
 * injection), whitespace, control chars, `..`, `@{`, a trailing `/` or `.`, a
 * `.lock` suffix, and NUL-adjacent junk. `git check-ref-format` stays the
 * final authority — see `resolveBranchName`.
 */
export function validateBranchName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "branch name is empty";
  if (trimmed.startsWith("-")) return "branch name must not start with \"-\"";
  if (/\s/.test(trimmed)) return "branch name must not contain spaces";
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return "branch name must not contain control characters";
  if (trimmed.includes("..")) return "branch name must not contain \"..\"";
  if (trimmed.includes("@{")) return "branch name must not contain \"@{\"";
  if (trimmed.endsWith("/") || trimmed.endsWith(".")) return "branch name must not end with \"/\" or \".\"";
  if (trimmed.endsWith(".lock")) return "branch name must not end with \".lock\"";
  return null;
}

/**
 * Normalize a branch name for git: strip a redundant `refs/heads/` prefix
 * (git would otherwise store `refs/heads/refs/heads/<name>`) and confirm the
 * remainder against `git check-ref-format --branch`.
 */
async function resolveBranchName(rootPath: string, name: string): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const prefixed = "refs/heads/";
  const candidate = name.startsWith(prefixed) ? name.slice(prefixed.length) : name;
  const invalid = validateBranchName(candidate);
  if (invalid) return { ok: false, error: invalid };
  const res = await runGit(["-C", rootPath, "check-ref-format", "--branch", candidate], rootPath);
  if (!res.ok) {
    return { ok: false, error: res.stderr.split("\n")[0]?.trim() || `"${name}" is not a valid branch name` };
  }
  return { ok: true, name: candidate };
}

/** Non-empty lines of `git status --porcelain` — one per changed path. */
function porcelainLines(stdout: string): string[] {
  return stdout.split("\n").map((line) => line.trimEnd()).filter((line) => line.length > 0);
}

/**
 * Resolve a path git reports against the repo root. `--git-dir` prints the
 * relative `.git` for the primary checkout but an absolute path inside
 * `.git/worktrees/<name>` for a linked one; both forms land here.
 */
function toAbsolute(gitPath: string, rootPath: string): string {
  return isAbsolute(gitPath) ? gitPath : resolve(rootPath, gitPath);
}

/**
 * Full git state for a project root: branch, dirty summary, upstream delta,
 * linked-worktree detection, and local branches. Non-git, missing, empty, or
 * commit-less paths return a clean `isGitRepo: false` result.
 */
export async function getGitStatus(rootPath: string): Promise<GitStatus> {
  if (!rootPath) return NOT_A_REPO_STATUS;

  const branchRes = await runGit(["-C", rootPath, "rev-parse", "--abbrev-ref", "HEAD"], rootPath);
  if (!branchRes.ok || !branchRes.stdout) return NOT_A_REPO_STATUS;

  const detached = branchRes.stdout === "HEAD";
  let branch: string | null = branchRes.stdout;
  if (detached) {
    const shortRes = await runGit(["-C", rootPath, "rev-parse", "--short", "HEAD"], rootPath);
    if (!shortRes.ok || !shortRes.stdout) return NOT_A_REPO_STATUS;
    branch = shortRes.stdout;
  }

  const branches = (await runGit(["-C", rootPath, "branch", "--format=%(refname:short)"], rootPath)).stdout
    .split("\n")
    .map((line) => line.trim().replace(/^\*\s+/, ""))
    .filter((line) => line.length > 0);

  const statusRes = await runGit(["-C", rootPath, "status", "--porcelain"], rootPath);
  const changed = porcelainLines(statusRes.stdout);

  // No upstream (or an unreadable one) degrades to a 0/0 delta, not an error.
  const upstreamRes = await runGit(["-C", rootPath, "rev-list", "--left-right", "--count", "HEAD...@{u}"], rootPath);
  const [aheadRaw, behindRaw] = upstreamRes.ok ? upstreamRes.stdout.trim().split(/\s+/) : ["0", "0"];
  const ahead = Number.parseInt(aheadRaw ?? "0", 10);
  const behind = Number.parseInt(behindRaw ?? "0", 10);

  const gitDirRes = await runGit(["-C", rootPath, "rev-parse", "--git-dir"], rootPath);
  const commonRes = await runGit(["-C", rootPath, "rev-parse", "--git-common-dir"], rootPath);
  const isWorktree =
    gitDirRes.ok &&
    commonRes.ok &&
    toAbsolute(gitDirRes.stdout, rootPath) !== toAbsolute(commonRes.stdout, rootPath);

  const topRes = await runGit(["-C", rootPath, "rev-parse", "--show-toplevel"], rootPath);
  const worktreePath = topRes.ok && topRes.stdout ? toAbsolute(topRes.stdout, rootPath) : null;

  return {
    isGitRepo: true,
    branch,
    detached,
    dirty: statusRes.ok && changed.length > 0,
    changedCount: changed.length,
    ahead: Number.isFinite(ahead) ? ahead : 0,
    behind: Number.isFinite(behind) ? behind : 0,
    isWorktree,
    worktreePath,
    worktreeLabel: worktreePath ? (isWorktree ? basename(worktreePath) : "main checkout") : null,
    branches,
  };
}

/**
 * Create a local branch, optionally checking it out. Never `--force`, never a
 * shell: `git checkout -b <name>` or plain `git branch <name>`.
 */
export async function createBranch(rootPath: string, name: string, checkout = true): Promise<CheckoutResult> {
  const resolved = await resolveBranchName(rootPath, name.trim());
  if (!resolved.ok) return { ok: false, error: resolved.error };

  const verb = checkout ? "checkout -b" : "branch";
  const args = checkout ? ["checkout", "-b", resolved.name] : ["branch", resolved.name];
  const res = await runGit(["-C", rootPath, ...args], rootPath);
  if (!res.ok) {
    const detail = res.stderr.split("\n")[0]?.trim() || `git ${verb} ${resolved.name} failed`;
    return { ok: false, error: detail };
  }
  return { ok: true };
}
