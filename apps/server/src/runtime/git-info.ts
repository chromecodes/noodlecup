import { spawn } from "node:child_process";
import type { ProjectGitBranches, ProjectGitInfo } from "@noodlecup/domain";

const GIT_TIMEOUT_MS = 5000;
const NOT_A_REPO: ProjectGitInfo = { isGitRepo: false, branch: null, detached: false };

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
