import { spawn } from "node:child_process";
import type { ProjectGitInfo } from "@noodlecup/domain";

const GIT_TIMEOUT_MS = 5000;
const NOT_A_REPO: ProjectGitInfo = { isGitRepo: false, branch: null, detached: false };

/**
 * Run `git` with args, resolving the trimmed stdout on success or `null` on
 * any failure (missing binary, non-repo dir, non-zero exit, timeout).
 * Read-only: only `rev-parse` is ever invoked by callers.
 */
function runGit(args: string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("git", args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve(null);
      return;
    }
    let out = "";
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      done(null);
    }, GIT_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr?.on("data", () => { /* discard */ });
    child.on("error", () => done(null));
    child.on("close", (code) => done(code === 0 ? out.trim() : null));
  });
}

/**
 * Read-only git info for a project root. Returns
 * `{ isGitRepo: false, branch: null, detached: false }` cleanly when the
 * directory is not a git repo, does not exist, or `git` is unavailable.
 * Detached HEADs report the short commit SHA with `detached: true`.
 */
export async function getProjectGitInfo(rootPath: string): Promise<ProjectGitInfo> {
  if (!rootPath) return NOT_A_REPO;
  const branch = await runGit(["-C", rootPath, "rev-parse", "--abbrev-ref", "HEAD"], rootPath);
  if (branch === null || branch.length === 0) return NOT_A_REPO;
  if (branch === "HEAD") {
    // Detached HEAD: `--abbrev-ref` reports literal "HEAD"; fall back to the
    // short SHA so the UI can still show something meaningful.
    const short = await runGit(["-C", rootPath, "rev-parse", "--short", "HEAD"], rootPath);
    if (short === null || short.length === 0) return NOT_A_REPO;
    return { isGitRepo: true, branch: short, detached: true };
  }
  return { isGitRepo: true, branch, detached: false };
}