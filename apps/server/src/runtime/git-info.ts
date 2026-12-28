import { spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import type {
  GitBranchComparison,
  GitCommitDetail,
  GitCommitFileChange,
  GitCommitResult,
  GitCommitNode,
  GitDiffFile,
  GitPullRequest,
  GitPushResult,
  GitRef,
  GitStatus,
  GitWorktreeInfo,
  ProjectGitBranches,
  ProjectGitDiff,
  ProjectGitGraph,
  ProjectGitInfo,
  ProjectGitPrs,
} from "@noodlecup/domain";
import { runGhDefault, type GhRunner } from "./pr-watcher.js";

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

export interface RunGitOptions {
  leadingWhitespace?: boolean;
  /** Preserve stdout byte-for-byte (used for merge-file/content plumbing). */
  raw?: boolean;
  /** Optional stdin content. */
  input?: string | Buffer;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface GitRunResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run `git` with args, resolving stdout/exit code. Never uses a shell. By
 * default stdout is trimmed (single-line callers); multi-line output whose
 * first column is whitespace-significant — porcelain, numstat, patches —
 * passes `{ leadingWhitespace: true }` so the exact bytes survive (only the
 * trailing newline is stripped). `{ raw: true }` preserves exact stdout.
 */
export function runGit(
  args: string[],
  cwd: string,
  opts: RunGitOptions = {},
): Promise<GitRunResult> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("git", args, {
        cwd,
        windowsHide: true,
        stdio: [opts.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
        ...(opts.env ? { env: opts.env } : {}),
      });
    } catch (e) {
      resolve({ ok: false, code: null, stdout: "", stderr: String(e) });
      return;
    }
    let out = "";
    let err = "";
    let settled = false;
    const done = (value: GitRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      done({ ok: false, code: null, stdout: "", stderr: "git timed out" });
    }, opts.timeoutMs ?? GIT_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr?.on("data", (chunk: Buffer) => { err += chunk.toString(); });
    child.on("error", (e) => done({ ok: false, code: null, stdout: "", stderr: String(e) }));
    child.on("close", (code) => {
      let stdout: string;
      if (opts.raw) stdout = out;
      else if (opts.leadingWhitespace) stdout = out.replace(/\r?\n$/, "");
      else stdout = out.trim();
      done({ ok: code === 0, code, stdout, stderr: err.trim() });
    });
    if (opts.input !== undefined) {
      try {
        child.stdin?.end(opts.input);
      } catch { /* child gone */ }
    }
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
  const res = await runGit(["-C", rootPath, "status", "--porcelain"], rootPath, { leadingWhitespace: true });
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

  const statusRes = await runGit(["-C", rootPath, "status", "--porcelain"], rootPath, { leadingWhitespace: true });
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

// ---- History graph (git-module-rebuild blueprint §3) ----

/** ASCII record separator between `git log` entries — never appears in commit data. */
const LOG_RECORD_SEP = "\u001e";
/** ASCII field separator between `git log` fields — never appears in commit data. */
const LOG_FIELD_SEP = "\u001f";
/** Number of `git log` fields per record: hash, short, parents, author, date, subject, refs. */
const LOG_FIELD_COUNT = 7;

/** Default and clamping bounds for the number of graph commits per request. */
export const GIT_GRAPH_DEFAULT_LIMIT = 80;
export const GIT_GRAPH_MIN_LIMIT = 10;
export const GIT_GRAPH_MAX_LIMIT = 500;

const NOT_A_REPO_GRAPH: ProjectGitGraph = {
  isGitRepo: false,
  currentBranch: null,
  detachedHead: false,
  commits: [],
  branches: [],
  worktrees: [],
  truncated: false,
  baseBranch: null,
  branchComparisons: [],
};

export type GitGraphResult = { ok: true; graph: ProjectGitGraph } | { ok: false; error: string };

/**
 * Parse `git worktree list --porcelain` output. Pure: no I/O, never throws on
 * garbage. Each blank-line-separated record becomes one `GitWorktreeInfo`; the
 * first record is the main checkout (`isMain: true`). Locked/prunable reasons
 * keep their raw text (optional surrounding `[...]` is stripped).
 */
export function parseGitWorktrees(porcelain: string): GitWorktreeInfo[] {
  const worktrees: GitWorktreeInfo[] = [];
  let current: GitWorktreeInfo | null = null;

  const flush = () => {
    if (!current) return;
    if (worktrees.length === 0) current.isMain = true;
    worktrees.push(current);
    current = null;
  };

  const stripBrackets = (raw: string): string | null => {
    const text = raw.trim();
    if (text.length === 0) return null;
    return text.startsWith("[") && text.endsWith("]") && text.length >= 2 ? text.slice(1, -1) : text;
  };

  for (const rawLine of porcelain.split("\n")) {
    const line = rawLine.trimEnd();
    if (line.length === 0) {
      flush();
      continue;
    }
    const spaceIdx = line.indexOf(" ");
    const key = spaceIdx === -1 ? line : line.slice(0, spaceIdx);
    const value = spaceIdx === -1 ? "" : line.slice(spaceIdx + 1);
    switch (key) {
      case "worktree":
        flush();
        current = {
          path: value,
          head: null,
          branch: null,
          detached: false,
          bare: false,
          locked: false,
          lockReason: null,
          prunable: false,
          isMain: false,
        };
        break;
      case "HEAD":
        if (current) current.head = value || null;
        break;
      case "branch":
        if (current) current.branch = value.startsWith("refs/heads/") ? value.slice("refs/heads/".length) : value;
        break;
      case "detached":
        if (current) current.detached = true;
        break;
      case "bare":
        if (current) current.bare = true;
        break;
      case "locked":
        if (current) {
          current.locked = true;
          current.lockReason = stripBrackets(value);
        }
        break;
      case "prunable":
        if (current) current.prunable = true;
        break;
      default:
        break; // unknown porcelain field: ignore, keep the record honest
    }
  }
  flush();
  return worktrees;
}

/** Linked worktrees of a repo root, main checkout first. Empty when non-git. */
export async function listGitWorktrees(rootPath: string): Promise<GitWorktreeInfo[]> {
  if (!rootPath) return [];
  const res = await runGit(["-C", rootPath, "worktree", "list", "--porcelain"], rootPath, {
    leadingWhitespace: true,
  });
  if (!res.ok) return [];
  return parseGitWorktrees(res.stdout);
}

/**
 * Parse `%D` decorate output (`HEAD -> main, origin/main, tag: v1.0.0, feat/x`)
 * into refs. Bare `HEAD` (detached) and `origin/HEAD` pointers are ignored;
 * `HEAD -> <name>` emits a head ref plus the target as a branch ref. Pure.
 */
export function parseGitRefs(raw: string): GitRef[] {
  const text = raw.trim();
  if (text.length === 0) return [];
  const refs: GitRef[] = [];
  for (const part of text.split(",")) {
    const piece = part.trim();
    if (piece.length === 0) continue;
    const arrow = piece.indexOf("->");
    if (arrow >= 0) {
      const target = piece.slice(arrow + 2).trim();
      if (target.length === 0 || target === "origin/HEAD") continue;
      refs.push({ kind: "head", name: "HEAD" });
      refs.push({ kind: "branch", name: target });
      continue;
    }
    if (piece === "HEAD" || piece === "origin/HEAD") continue;
    if (piece.startsWith("tag: ")) {
      const tag = piece.slice("tag: ".length).trim();
      if (tag.length > 0) refs.push({ kind: "tag", name: tag });
      continue;
    }
    if (piece.includes("/")) {
      refs.push({ kind: "remote", name: piece });
      continue;
    }
    refs.push({ kind: "branch", name: piece });
  }
  return refs;
}

/**
 * Parse `git log` output produced with the `\x1f`-separated / `\x1e`-terminated
 * format from `getProjectGitGraph`. Subjects containing `|`, quotes, or unicode
 * never break parsing. Incomplete records are skipped. Pure.
 */
export function parseGitLog(raw: string): GitCommitNode[] {
  const commits: GitCommitNode[] = [];
  for (const record of raw.split(LOG_RECORD_SEP)) {
    const trimmed = record.replace(/^\r?\n/, "");
    if (trimmed.trim().length === 0) continue;
    const fields = trimmed.split(LOG_FIELD_SEP);
    if (fields.length < LOG_FIELD_COUNT) continue;
    const [hash = "", shortHash = "", parentsRaw = "", author = "", authorDate = "", subject = "", refsRaw = ""] = fields;
    if (!hash || !shortHash) continue;
    commits.push({
      hash,
      shortHash,
      parents: parentsRaw.split(" ").filter((p) => p.length > 0),
      author,
      authorDate,
      subject,
      refs: parseGitRefs(refsRaw ?? ""),
    });
  }
  return commits;
}

// ---- Base branch + ahead/behind vs base + pull requests (Addendum §3) ----

/** Hard cap on per-branch comparison subprocesses per graph request. */
export const GIT_BRANCH_COMPARISON_LIMIT = 40;

/**
 * Detect the real default/base branch — never assumed: the `origin/HEAD`
 * symbolic-ref target first, then existing local `main`, `master`, then the
 * current branch. Every candidate is verified against refs that actually
 * exist (`branches` list, then `rev-parse --verify`); `null` when none check
 * out (e.g. an empty repo). A remote-only default keeps its `origin/<name>`
 * form so `rev-list <base>...<branch>` stays honest.
 */
export async function detectBaseBranch(
  rootPath: string,
  branches: readonly string[],
  currentBranch: string | null,
): Promise<string | null> {
  if (!rootPath) return null;
  let originCandidate: string | null = null;
  const symref = await runGit(["-C", rootPath, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], rootPath);
  if (symref.ok && symref.stdout.includes("/")) {
    originCandidate = symref.stdout.slice(symref.stdout.indexOf("/") + 1) || null;
  }
  const candidates = [originCandidate, "main", "master", currentBranch].filter(
    (c): c is string => typeof c === "string" && c.length > 0,
  );
  for (const candidate of candidates) {
    if (branches.includes(candidate)) return candidate;
  }
  for (const candidate of candidates) {
    const local = await runGit(["-C", rootPath, "rev-parse", "--verify", "--quiet", `refs/heads/${candidate}`], rootPath);
    if (local.ok) return candidate;
  }
  if (originCandidate) {
    const remote = await runGit(
      ["-C", rootPath, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${originCandidate}`],
      rootPath,
    );
    if (remote.ok) return `origin/${originCandidate}`;
  }
  return null;
}

/**
 * Parse `git rev-list --left-right --count <base>...<branch>` output
 * (`"<behind> <ahead>"`): left = commits only in base, right = only in the
 * branch. Pure; `null` on garbage so callers can skip honestly.
 */
export function parseAheadBehindCounts(stdout: string): { ahead: number; behind: number } | null {
  const [leftRaw = "", rightRaw = ""] = stdout.trim().split(/\s+/);
  const behind = Number.parseInt(leftRaw, 10);
  const ahead = Number.parseInt(rightRaw, 10);
  if (!Number.isFinite(ahead) || !Number.isFinite(behind) || ahead < 0 || behind < 0) return null;
  return { ahead, behind };
}

/**
 * Honest per-branch ahead/behind vs `baseBranch`, capped at
 * `GIT_BRANCH_COMPARISON_LIMIT` branches. Branches whose rev-list fails are
 * skipped (never reported as 0/0).
 */
export async function computeBranchComparisons(
  rootPath: string,
  branches: readonly string[],
  baseBranch: string,
): Promise<GitBranchComparison[]> {
  const comparisons: GitBranchComparison[] = [];
  for (const branch of branches.slice(0, GIT_BRANCH_COMPARISON_LIMIT)) {
    const res = await runGit(["-C", rootPath, "rev-list", "--left-right", "--count", `${baseBranch}...${branch}`], rootPath);
    if (!res.ok) continue;
    const counts = parseAheadBehindCounts(res.stdout);
    if (!counts) continue;
    comparisons.push({ branch, baseBranch, ahead: counts.ahead, behind: counts.behind });
  }
  return comparisons;
}

/** `https:`-only URL gate for gh-reported links; anything else becomes `null`. */
function httpsUrlOrNull(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Parse `gh pr list --json …` stdout into normalized `GitPullRequest[]`.
 * Pure: invalid rows are skipped, unsafe (non-https) URLs degrade to `null`,
 * and garbage/non-array payloads yield `[]` — never fabricated PRs.
 */
export function parsePullRequestsFromGh(stdout: string): GitPullRequest[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const prs: GitPullRequest[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    const number = obj.number;
    if (typeof number !== "number" || !Number.isInteger(number) || number <= 0) continue;
    const stateRaw = typeof obj.state === "string" ? obj.state.trim().toUpperCase() : "";
    if (stateRaw !== "OPEN" && stateRaw !== "MERGED" && stateRaw !== "CLOSED") continue;
    const mergeCommit = obj.mergeCommit;
    const mergeCommitOid =
      typeof mergeCommit === "string" && mergeCommit.trim().length > 0
        ? mergeCommit.trim()
        : typeof mergeCommit === "object" && mergeCommit !== null && typeof (mergeCommit as Record<string, unknown>).oid === "string"
          ? ((mergeCommit as Record<string, unknown>).oid as string).trim() || null
          : null;
    const authorRaw = obj.author;
    const author =
      typeof authorRaw === "string" && authorRaw.trim().length > 0
        ? authorRaw.trim()
        : typeof authorRaw === "object" && authorRaw !== null && typeof (authorRaw as Record<string, unknown>).login === "string"
          ? ((authorRaw as Record<string, unknown>).login as string).trim() || null
          : null;
    prs.push({
      number,
      title: typeof obj.title === "string" ? obj.title : "",
      state: stateRaw,
      isDraft: obj.isDraft === true,
      headRefName: typeof obj.headRefName === "string" ? obj.headRefName : "",
      baseRefName: typeof obj.baseRefName === "string" ? obj.baseRefName : "",
      url: httpsUrlOrNull(obj.url),
      mergeCommitOid,
      author,
      updatedAt: typeof obj.updatedAt === "string" && obj.updatedAt.trim().length > 0 ? obj.updatedAt : null,
    });
  }
  return prs;
}

const PR_CACHE_TTL_MS = 60_000;
const prListCache = new Map<string, { at: number; value: ProjectGitPrs }>();

/** Drop every cached PR list (also the test seam for cache isolation). */
export function clearProjectPullRequestCache(): void {
  prListCache.clear();
}

function prUnavailableReason(error: string): string {
  if (/not installed|ENOENT/i.test(error)) return "GitHub CLI (gh) is not installed";
  if (/not a git repository/i.test(error)) return "not a git repository";
  if (/auth|login|401|403|credential/i.test(error)) return "gh is not authenticated (run `gh auth login`)";
  const firstLine = error.split(/\r?\n/)[0]?.trim() ?? "";
  return firstLine.length > 0 ? firstLine.slice(0, 300) : "gh pr list failed";
}

/**
 * Real pull requests for a project root via the GitHub CLI, reusing the
 * `pr-watcher.ts` gh-runner convention (`spawn("gh", args, { cwd })`, arg
 * array only) with a 5s timeout. Missing `gh`, unauthenticated sessions, and
 * non-GitHub repos return honest `{ available: false, reason, prs: [] }`.
 * Results (including honest failures) cache for 60s per root; `refresh`
 * bypasses the cache.
 */
export async function listProjectPullRequests(
  rootPath: string,
  opts: { refresh?: boolean; runGh?: GhRunner; now?: () => number } = {},
): Promise<ProjectGitPrs> {
  if (!rootPath) return { available: false, reason: "project root missing", defaultBranch: null, prs: [] };
  const now = opts.now ?? (() => Date.now());
  const cacheKey = rootPath;
  if (opts.refresh !== true) {
    const cached = prListCache.get(cacheKey);
    if (cached && now() - cached.at < PR_CACHE_TTL_MS) return cached.value;
  }

  const branchesResult = await listProjectGitBranches(rootPath);
  const baseBranch = await detectBaseBranch(rootPath, branchesResult.branches, branchesResult.currentBranch);
  const runGh: GhRunner =
    opts.runGh ?? ((args) => runGhDefault(args, { cwd: rootPath, timeoutMs: 5000 }));
  const res = await runGh([
    "pr",
    "list",
    "--state",
    "all",
    "--limit",
    "40",
    "--json",
    "number,title,state,isDraft,headRefName,baseRefName,url,mergeCommit,author,updatedAt",
  ]);

  const value: ProjectGitPrs = res.ok
    ? { available: true, reason: null, defaultBranch: baseBranch, prs: parsePullRequestsFromGh(res.stdout) }
    : { available: false, reason: prUnavailableReason(res.error), defaultBranch: baseBranch, prs: [] };
  prListCache.set(cacheKey, { at: now(), value });
  return value;
}

/**
 * Full history graph for a project root: topo-ordered commit nodes (newest
 * first), local branches, and worktrees. With `branch` set, only commits
 * reachable from that local branch are listed; the name is validated with
 * `validateBranchName` and rejected cleanly. `limit` clamps to 10–500
 * (default 80); `truncated` reports that the list was cut. Non-git, missing,
 * or empty paths return a clean `isGitRepo: false` result.
 */
export async function getProjectGitGraph(
  rootPath: string,
  opts: { limit?: number; branch?: string } = {},
): Promise<GitGraphResult> {
  if (!rootPath) return { ok: true, graph: NOT_A_REPO_GRAPH };

  const gitDirRes = await runGit(["-C", rootPath, "rev-parse", "--git-dir"], rootPath);
  if (!gitDirRes.ok) return { ok: true, graph: NOT_A_REPO_GRAPH };

  const requested = opts.limit ?? GIT_GRAPH_DEFAULT_LIMIT;
  const limit = Math.min(
    GIT_GRAPH_MAX_LIMIT,
    Math.max(GIT_GRAPH_MIN_LIMIT, Number.isFinite(requested) ? Math.trunc(requested) : GIT_GRAPH_DEFAULT_LIMIT),
  );

  let branchFilter: string | null = null;
  if (opts.branch !== undefined && opts.branch !== null && opts.branch.trim().length > 0) {
    const invalid = validateBranchName(opts.branch);
    if (invalid) return { ok: false, error: invalid };
    branchFilter = opts.branch.trim();
  }

  const formatArgs = [
    "log",
    "--topo-order",
    `--max-count=${limit + 1}`,
    `--format=%H${LOG_FIELD_SEP}%h${LOG_FIELD_SEP}%P${LOG_FIELD_SEP}%an${LOG_FIELD_SEP}%aI${LOG_FIELD_SEP}%s${LOG_FIELD_SEP}%D${LOG_RECORD_SEP}`,
  ];
  const logRes = branchFilter
    ? await runGit(["-C", rootPath, ...formatArgs, `refs/heads/${branchFilter}`], rootPath, { leadingWhitespace: true })
    : await runGit(["-C", rootPath, ...formatArgs, "--all"], rootPath, { leadingWhitespace: true });
  if (!logRes.ok) {
    return {
      ok: false,
      error: logRes.stderr.split("\n")[0]?.trim() || "git log failed",
    };
  }
  const allCommits = parseGitLog(logRes.stdout);
  const truncated = allCommits.length > limit;

  const branchesResult = await listProjectGitBranches(rootPath);
  const worktrees = await listGitWorktrees(rootPath);
  const baseBranch = await detectBaseBranch(rootPath, branchesResult.branches, branchesResult.currentBranch);
  const branchComparisons = baseBranch
    ? await computeBranchComparisons(rootPath, branchesResult.branches, baseBranch)
    : [];

  // `%D` alone cannot tell a slashed local branch (`feature/x`) from a remote
  // ref (`origin/main`); the real branch list can. Data-driven correction,
  // never a hardcoded remote-name list.
  const branchSet = new Set(branchesResult.branches);
  const correctRefKind = (refs: GitRef[]): GitRef[] =>
    refs.map((ref) => (ref.kind === "remote" && branchSet.has(ref.name) ? { ...ref, kind: "branch" as const } : ref));
  const commits = (truncated ? allCommits.slice(0, limit) : allCommits).map((commit) => ({
    ...commit,
    refs: correctRefKind(commit.refs),
  }));

  return {
    ok: true,
    graph: {
      isGitRepo: true,
      currentBranch: branchesResult.currentBranch,
      detachedHead: branchesResult.detached,
      commits,
      branches: branchesResult.branches,
      worktrees,
      truncated,
      baseBranch,
      branchComparisons,
    },
  };
}

// ---- Single-commit detail (git-graph-plus addendum) ----

/** Strict hex SHA gate: 7–40 hex chars, nothing else ever reaches git. */
const COMMIT_HASH_RE = /^[0-9a-fA-F]{7,40}$/;

export function isValidCommitHash(hash: string): boolean {
  return COMMIT_HASH_RE.test(hash);
}

export type GitCommitDetailResult =
  | { ok: true; detail: GitCommitDetail }
  | { ok: false; error: string; code: "invalid_hash" | "not_found" | "git_failed" };

/** Destination path from a numstat rename (`old => new`, `dir/{old => new}`). */
function numstatPath(raw: string): string {
  const path = raw.trim();
  const arrow = path.indexOf(" => ");
  if (arrow < 0) return path;
  const after = path.slice(arrow + 4).replace(/\}$/, "");
  const before = path.slice(0, arrow);
  const brace = before.lastIndexOf("{");
  return brace >= 0 ? `${before.slice(0, brace)}${after}` : after;
}

/**
 * Parse `git diff --name-status` lines (`M\tpath`, `R100\told\tnew`) into
 * `{ path, status }` rows (destination path kept for renames). Pure.
 */
export function parseCommitNameStatus(raw: string): Array<{ path: string; status: string }> {
  const rows: Array<{ path: string; status: string }> = [];
  for (const line of raw.split("\n")) {
    if (line.trim().length === 0) continue;
    const fields = line.split("\t");
    const code = (fields[0] ?? "").trim();
    if (code.length === 0) continue;
    const status = code[0]!.toUpperCase();
    const path = (fields[fields.length - 1] ?? "").trim();
    if (path.length === 0) continue;
    rows.push({ path, status });
  }
  return rows;
}

/**
 * Parse `git diff --numstat` lines (`add\tdel\tpath`) into counts per path.
 * Binary rows (`-\t-\tpath`) map to `null` counts — honest, never 0.
 */
export function parseCommitNumstat(raw: string): Map<string, { additions: number | null; deletions: number | null }> {
  const counts = new Map<string, { additions: number | null; deletions: number | null }>();
  for (const line of raw.split("\n")) {
    if (line.trim().length === 0) continue;
    const tab1 = line.indexOf("\t");
    if (tab1 < 0) continue;
    const tab2 = line.indexOf("\t", tab1 + 1);
    if (tab2 < 0) continue;
    const addRaw = line.slice(0, tab1).trim();
    const delRaw = line.slice(tab1 + 1, tab2).trim();
    const path = numstatPath(line.slice(tab2 + 1));
    if (path.length === 0) continue;
    counts.set(path, {
      additions: /^\d+$/.test(addRaw) ? Number(addRaw) : null,
      deletions: /^\d+$/.test(delRaw) ? Number(delRaw) : null,
    });
  }
  return counts;
}

/**
 * Full detail of one commit: metadata + refs (`git show -s`), changed files
 * (`--name-status` + `--numstat` vs the first parent; roots diff against the
 * empty tree via `diff-tree --root`), and a bounded unified patch capped at
 * `GIT_DIFF_MAX_PATCH_BYTES`. Read-only: argument-array `runGit` only, and the
 * hash must pass the strict hex gate before any git call.
 */
export async function getCommitDetail(rootPath: string, hash: string): Promise<GitCommitDetailResult> {
  const target = typeof hash === "string" ? hash.trim() : "";
  if (!COMMIT_HASH_RE.test(target)) {
    return { ok: false, error: "invalid commit hash", code: "invalid_hash" };
  }
  if (!rootPath) return { ok: false, error: "commit not found", code: "not_found" };

  const metaFormat = `%H${LOG_FIELD_SEP}%h${LOG_FIELD_SEP}%P${LOG_FIELD_SEP}%an${LOG_FIELD_SEP}%ae${LOG_FIELD_SEP}%aI${LOG_FIELD_SEP}%s${LOG_FIELD_SEP}%D${LOG_FIELD_SEP}%b${LOG_RECORD_SEP}`;
  const metaRes = await runGit(["-C", rootPath, "show", "-s", `--format=${metaFormat}`, target], rootPath, {
    leadingWhitespace: true,
  });
  if (!metaRes.ok) return { ok: false, error: "commit not found", code: "not_found" };

  const record = metaRes.stdout.replace(/^\r?\n/, "").split(LOG_RECORD_SEP)[0] ?? "";
  const fields = record.split(LOG_FIELD_SEP);
  if (fields.length < 8) return { ok: false, error: "commit not found", code: "not_found" };
  const [fullHash = "", shortHash = "", parentsRaw = "", author = "", authorEmail = "", authorDate = "", subject = "", refsRaw = "", ...bodyParts] = fields;
  const body = bodyParts.join(LOG_FIELD_SEP).replace(/\n$/, "");
  const parents = parentsRaw.split(" ").filter((p) => p.length > 0);
  if (!fullHash) return { ok: false, error: "commit not found", code: "not_found" };

  const isRoot = parents.length === 0;
  const base = parents[0] ?? null;
  const nameStatusArgs = isRoot
    ? ["diff-tree", "--root", "--no-commit-id", "--name-status", "-r", fullHash]
    : ["diff", "--name-status", base!, fullHash];
  const numstatArgs = isRoot
    ? ["diff-tree", "--root", "--no-commit-id", "--numstat", "-r", fullHash]
    : ["diff", "--numstat", base!, fullHash];
  const patchArgs = isRoot
    ? ["show", "--patch", "--format=", fullHash]
    : ["diff", "--no-color", base!, fullHash];

  const [nameStatusRes, numstatRes, patchRes] = await Promise.all([
    runGit(["-C", rootPath, ...nameStatusArgs], rootPath, { leadingWhitespace: true }),
    runGit(["-C", rootPath, ...numstatArgs], rootPath, { leadingWhitespace: true }),
    runGit(["-C", rootPath, ...patchArgs], rootPath, { leadingWhitespace: true }),
  ]);

  const counts = numstatRes.ok ? parseCommitNumstat(numstatRes.stdout) : new Map<string, { additions: number | null; deletions: number | null }>();
  const files: GitCommitFileChange[] = (nameStatusRes.ok ? parseCommitNameStatus(nameStatusRes.stdout) : []).map((row) => {
    const c = counts.get(row.path);
    return { path: row.path, status: row.status, additions: c?.additions ?? null, deletions: c?.deletions ?? null };
  });

  // Reuse the unified-diff splitter to validate the patch shape when present.
  const rawPatch = patchRes.ok ? patchRes.stdout : "";
  void parseUnifiedDiff(rawPatch);
  const patchTruncated = rawPatch.length > GIT_DIFF_MAX_PATCH_BYTES;
  const patch = patchTruncated ? rawPatch.slice(0, GIT_DIFF_MAX_PATCH_BYTES) : rawPatch;

  // `%D` alone cannot tell a slashed local branch from a remote ref.
  const branchesResult = await listProjectGitBranches(rootPath);
  const branchSet = new Set(branchesResult.branches);
  const refs = parseGitRefs(refsRaw).map((ref) =>
    ref.kind === "remote" && branchSet.has(ref.name) ? { ...ref, kind: "branch" as const } : ref,
  );

  return {
    ok: true,
    detail: { hash: fullHash, shortHash, parents, author, authorEmail, authorDate, subject, body, refs, files, patch, patchTruncated },
  };
}

// ---- Working-tree diff (git-diff blueprint §2) ----

/** Hard cap on the total patch payload; exceeding it sets `truncated: true`. */
export const GIT_DIFF_MAX_PATCH_BYTES = 200 * 1024;
/** Per-untracked-file preview cap so huge/binary files never blow up memory. */
export const GIT_DIFF_UNTRACKED_PREVIEW_BYTES = 8 * 1024;

const EMPTY_DIFF: ProjectGitDiff = {
  isGitRepo: false,
  branch: null,
  files: [],
  totalAdditions: 0,
  totalDeletions: 0,
  truncated: false,
};

/** One file's slice of a unified diff, as produced by `parseUnifiedDiff`. */
export interface ParsedDiffFile {
  path: string;
  additions: number;
  deletions: number;
  /** Full raw patch text for this file, header lines included. */
  patch: string;
}

/** Strip the `a/`/`b/` prefix (and any trailing tab metadata) from a diff header path. */
function diffPathFromHeaderLine(raw: string): string | null {
  let p = raw.trim();
  const tab = p.indexOf("\t");
  if (tab >= 0) p = p.slice(0, tab);
  if (p.length === 0) return null;
  return p.replace(/^a\//, "").replace(/^b\//, "");
}

/** Destination path from a `diff --git a/x b/y` header line; null when unparseable. */
function headerPath(header: string[]): string | null {
  const first = header[0] ?? "";
  const match = /^diff --git a\/(.+) b\/(.+)$/.exec(first);
  return match ? (match[2] as string) : null;
}

/**
 * Split raw unified-diff text (`git diff` output) into per-file patches with
 * honest `+`/`-` line counts. Pure: no I/O, no git, never throws on garbage.
 */
export function parseUnifiedDiff(raw: string): ParsedDiffFile[] {
  const files: ParsedDiffFile[] = [];
  let current: { header: string[]; path: string | null; additions: number; deletions: number } | null = null;

  const flush = () => {
    if (!current) return;
    const path = current.path ?? headerPath(current.header);
    if (path !== null) {
      files.push({
        path,
        additions: current.additions,
        deletions: current.deletions,
        patch: current.header.join("\n"),
      });
    }
    current = null;
  };

  for (const line of raw.split("\n")) {
    if (line.startsWith("diff --git ")) {
      flush();
      current = { header: [line], path: null, additions: 0, deletions: 0 };
      continue;
    }
    if (!current) continue; // preamble before the first `diff --git` carries no file
    current.header.push(line);
    if (line.startsWith("+++ ")) {
      const p = diffPathFromHeaderLine(line.slice(4));
      if (p !== null && p !== "/dev/null") current.path = p;
    } else if (line.startsWith("--- ")) {
      if (current.path === null) {
        const p = diffPathFromHeaderLine(line.slice(4));
        if (p !== null && p !== "/dev/null") current.path = p;
      }
    } else if (line.startsWith("+")) {
      current.additions += 1;
    } else if (line.startsWith("-")) {
      current.deletions += 1;
    }
  }
  flush();
  return files;
}

/** Map one `git status --porcelain` XY pair onto the domain diff status. */
function classifyPorcelain(x: string, y: string): { status: GitDiffFile["status"]; staged: boolean } {
  if (x === "?" && y === "?") return { status: "untracked", staged: false };
  const worktreeCode = y !== " " && y !== "?" ? y : x;
  const staged = x !== " " && x !== "?";
  switch (worktreeCode) {
    case "D": return { status: "deleted", staged };
    case "A": return { status: "added", staged: true };
    case "R": return { status: "renamed", staged: true };
    case "C": return { status: "added", staged: true };
    default: return { status: "modified", staged };
  }
}

/**
 * Rename-aware path extraction: porcelain reports `R  old -> new`, numstat
 * reports `old => new`. Both keep the destination path only.
 */
function porcelainPath(rawPath: string): string {
  for (const sep of [" -> ", " => "]) {
    const arrow = rawPath.indexOf(sep);
    if (arrow >= 0) return rawPath.slice(arrow + sep.length);
  }
  return rawPath;
}

/**
 * Bounded preview of an untracked file rendered as a synthetic "new file"
 * patch. Binary content reports no patch; oversized content is capped and
 * `truncated` reports whether the preview itself was cut. `additions` is the
 * previewed line count — untracked files have no numstat entry, so this is
 * the honest "+N" for a brand-new file.
 */
function untrackedPreview(relPath: string, absPath: string): { patch: string; truncated: boolean; additions: number } {
  let fd: number | null = null;
  let buffer: Buffer;
  let sizeExceeded = false;
  try {
    fd = openSync(absPath, "r");
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { patch: "", truncated: false, additions: 0 };
    sizeExceeded = stat.size > GIT_DIFF_UNTRACKED_PREVIEW_BYTES;
    buffer = Buffer.alloc(Math.min(stat.size, GIT_DIFF_UNTRACKED_PREVIEW_BYTES));
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    buffer = buffer.subarray(0, read);
  } catch {
    return { patch: "", truncated: false, additions: 0 };
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* already closed */ } }
  }

  if (buffer.includes(0)) {
    return { patch: `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\nBinary file ${relPath} not shown\n`, truncated: false, additions: 0 };
  }

  const text = buffer.toString("utf8");
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const previewLines = lines.slice(0, 200);
  // A byte-capped read always truncates: content past the 8 KB window never
  // made it into the patch — even when the window holds a single giant line
  // (or fewer than 200 lines), where `previewLines.length < lines.length`
  // alone would wrongly report a complete preview.
  const cut = sizeExceeded || previewLines.length < lines.length;
  const body = previewLines.map((l) => `+${l}`);
  const out = [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${body.length} @@`,
    ...body,
  ];
  if (cut) out.push(`... (preview truncated at ${GIT_DIFF_UNTRACKED_PREVIEW_BYTES} bytes)`);
  return { patch: out.join("\n"), truncated: cut, additions: body.length };
}

/**
 * Full working-tree diff for a project root: porcelain status + `numstat`
 * counts + `git diff HEAD` patches, with bounded untracked previews. Huge
 * diffs never blow up memory: once the 200 KB patch budget is exhausted the
 * remaining files keep their counts but drop their patch, and `truncated`
 * flips true. Non-git or missing paths return a clean `isGitRepo: false`.
 */
export async function getProjectGitDiff(rootPath: string): Promise<ProjectGitDiff> {
  if (!rootPath) return EMPTY_DIFF;
  const info = await getProjectGitInfo(rootPath);
  if (!info.isGitRepo) return EMPTY_DIFF;

  const statusRes = await runGit(["-C", rootPath, "status", "--porcelain"], rootPath, { leadingWhitespace: true });
  if (!statusRes.ok) return EMPTY_DIFF;

  // Combined (staged + unstaged vs HEAD) counts; binary/renames degrade to 0.
  const numstat = new Map<string, { additions: number; deletions: number }>();
  const numstatRes = await runGit(["-C", rootPath, "diff", "HEAD", "--numstat"], rootPath, { leadingWhitespace: true });
  if (numstatRes.ok) {
    for (const line of porcelainLines(numstatRes.stdout)) {
      const tab1 = line.indexOf("\t");
      if (tab1 < 0) continue;
      const tab2 = line.indexOf("\t", tab1 + 1);
      if (tab2 < 0) continue;
      const addRaw = line.slice(0, tab1);
      const delRaw = line.slice(tab1 + 1, tab2);
      const path = porcelainPath(line.slice(tab2 + 1));
      numstat.set(path, {
        additions: /^\d+$/.test(addRaw) ? Number(addRaw) : 0,
        deletions: /^\d+$/.test(delRaw) ? Number(delRaw) : 0,
      });
    }
  }

  const patches = new Map<string, ParsedDiffFile>();
  const patchRes = await runGit(["-C", rootPath, "diff", "HEAD"], rootPath, { leadingWhitespace: true });
  if (patchRes.ok) {
    for (const file of parseUnifiedDiff(patchRes.stdout)) {
      if (!patches.has(file.path)) patches.set(file.path, file);
    }
  }

  const files: GitDiffFile[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  let budget = GIT_DIFF_MAX_PATCH_BYTES;
  let truncated = false;

  for (const rawLine of porcelainLines(statusRes.stdout)) {
    // Porcelain is exactly `XY PATH`: two status chars, one space, then the
    // path. Trim the single leading space (never the path's own whitespace).
    if (rawLine.length < 4 || rawLine[2] !== " ") continue;
    const x = rawLine[0] as string;
    const y = rawLine[1] as string;
    const path = porcelainPath(rawLine.slice(3));
    if (path.length === 0) continue;
    const { status, staged } = classifyPorcelain(x, y);

    let patch = "";
    let previewCut = false;
    let previewAdditions = 0;
    if (status === "untracked") {
      const preview = untrackedPreview(path, resolve(rootPath, path));
      patch = preview.patch;
      previewCut = preview.truncated;
      previewAdditions = preview.additions;
    } else {
      patch = patches.get(path)?.patch ?? "";
    }

    // Untracked files have no numstat entry; the previewed line count is the
    // honest "+N" for a brand-new file.
    const counts = numstat.get(path) ?? { additions: previewAdditions, deletions: 0 };
    totalAdditions += counts.additions;
    totalDeletions += counts.deletions;

    if (patch.length > 0) {
      if (patch.length <= budget) {
        budget -= patch.length;
      } else {
        patch = "";
        truncated = true;
      }
    }
    if (previewCut) truncated = true;

    files.push({ path, status, staged, additions: counts.additions, deletions: counts.deletions, patch });
  }

  return { isGitRepo: true, branch: info.branch, files, totalAdditions, totalDeletions, truncated };
}

// ---- Git working-tree writes: stage / unstage / commit / push ----
// All commands go through `spawn("git", args, { cwd })` with argument arrays
// and `--` path separators. No shell interpolation, no `--force`, no hard reset.

export type GitWriteResult = { ok: true } | { ok: false; error: string };

/** Validate user-supplied repo-relative paths before passing them to git. */
export function validateGitRelPaths(paths: readonly string[] | undefined): string[] | string {
  if (!Array.isArray(paths) || paths.length === 0) return "no paths specified";
  if (paths.length > 500) return "too many paths (max 500)";
  const out: string[] = [];
  for (const raw of paths) {
    if (typeof raw !== "string") return "invalid path";
    const p = raw.trim();
    if (p.length === 0) return "invalid path";
    if (p.length > 4096) return "path too long";
    if (p.includes("\u0000")) return "invalid path";
    if (isAbsolute(p)) return "paths must be relative to the project root";
    if (p.startsWith("-")) return "paths must not start with \"-\"";
    if (p.split(/[\\/]/).includes("..")) return "paths must stay inside the project root";
    let normalized = p.replace(/\\/g, "/");
    while (normalized.startsWith("./")) normalized = normalized.slice(2);
    if (!normalized) return "invalid path";
    out.push(normalized);
  }
  return out;
}

/** Stage explicit paths or the whole working tree (`all: true`). */
export async function stagePaths(rootPath: string, opts: { paths?: string[]; all?: boolean }): Promise<GitWriteResult> {
  if (!rootPath) return { ok: false, error: "project root missing" };
  let args: string[];
  if (opts.all === true && (opts.paths === undefined || opts.paths.length === 0)) {
    args = ["-C", rootPath, "add", "-A", "--", "."];
  } else {
    const validated = validateGitRelPaths(opts.paths);
    if (typeof validated === "string") return { ok: false, error: validated };
    args = ["-C", rootPath, "add", "--", ...validated];
  }
  const res = await runGit(args, rootPath);
  if (!res.ok) return { ok: false, error: res.stderr.split(/\r?\n/)[0]?.trim() || "git add failed" };
  return { ok: true };
}

/** Unstage explicit paths or everything (`all: true`). Never touches working files. */
export async function unstagePaths(rootPath: string, opts: { paths?: string[]; all?: boolean }): Promise<GitWriteResult> {
  if (!rootPath) return { ok: false, error: "project root missing" };
  let pathArgs: string[];
  if (opts.all === true && (opts.paths === undefined || opts.paths.length === 0)) {
    pathArgs = ["--", "."];
  } else {
    const validated = validateGitRelPaths(opts.paths);
    if (typeof validated === "string") return { ok: false, error: validated };
    pathArgs = ["--", ...validated];
  }
  const headRes = await runGit(["-C", rootPath, "rev-parse", "--verify", "HEAD"], rootPath);
  const res = headRes.ok
    ? await runGit(["-C", rootPath, "reset", "-q", "HEAD", ...pathArgs], rootPath)
    : await runGit(["-C", rootPath, "rm", "--cached", "-r", "--quiet", ...pathArgs], rootPath);
  if (!res.ok) return { ok: false, error: res.stderr.split(/\r?\n/)[0]?.trim() || "git unstage failed" };
  return { ok: true };
}

/** Commit already-staged changes. Rejects an empty staged set with `code: "nothing_staged"`. */
export async function commitStaged(
  rootPath: string,
  message: string,
): Promise<{ ok: true; hash: string; message: string } | { ok: false; error: string; code?: "nothing_staged" | "git_failed" }> {
  const trimmed = typeof message === "string" ? message.trim() : "";
  if (!trimmed) return { ok: false, error: "commit message is required", code: "git_failed" };
  if (!rootPath) return { ok: false, error: "project root missing", code: "git_failed" };
  const stagedRes = await runGit(["-C", rootPath, "diff", "--cached", "--name-only"], rootPath, { leadingWhitespace: true });
  if (!stagedRes.ok) {
    return { ok: false, error: stagedRes.stderr.split(/\r?\n/)[0]?.trim() || "git diff --cached failed", code: "git_failed" };
  }
  if (stagedRes.stdout.trim().length === 0) {
    return { ok: false, error: "nothing staged to commit", code: "nothing_staged" };
  }
  const commitRes = await runGit(["-C", rootPath, "commit", "-m", trimmed], rootPath);
  if (!commitRes.ok) {
    return { ok: false, error: commitRes.stderr.split(/\r?\n/)[0]?.trim() || "git commit failed", code: "git_failed" };
  }
  const hashRes = await runGit(["-C", rootPath, "rev-parse", "HEAD"], rootPath);
  if (!hashRes.ok || !hashRes.stdout) return { ok: false, error: "git rev-parse HEAD failed", code: "git_failed" };
  return { ok: true, hash: hashRes.stdout, message: trimmed };
}

/**
 * Plain `git push <remote> <branch>` — never `--force` / `--force-with-lease`.
 * Missing remote/branch defaults to `origin` and the current branch (detached
 * HEAD is rejected with a clear error).
 */
export async function pushBranch(
  rootPath: string,
  opts: { remote?: string; branch?: string } = {},
): Promise<GitPushResult & { error?: string }> {
  const remote = (opts.remote ?? "origin").trim();
  let branch = (opts.branch ?? "").trim();
  const fail = (error: string, resolvedBranch = branch): GitPushResult & { error?: string } => ({
    ok: false, remote, branch: resolvedBranch, output: error, error,
  });
  if (!remote || remote.startsWith("-") || /[\s\u0000-\u001f\u007f]/.test(remote)) {
    return fail("invalid remote name");
  }
  if (!branch) {
    if (!rootPath) return fail("project root missing");
    const headRes = await runGit(["-C", rootPath, "rev-parse", "--abbrev-ref", "HEAD"], rootPath);
    if (!headRes.ok || !headRes.stdout) return fail("could not resolve current branch");
    if (headRes.stdout === "HEAD") return fail("cannot push from detached HEAD; specify a branch");
    branch = headRes.stdout;
  }
  const baseName = branch.startsWith("refs/heads/") ? branch.slice("refs/heads/".length) : branch;
  const invalid = validateBranchName(baseName);
  if (invalid) return fail(invalid);
  if (!rootPath) return fail("project root missing");
  const res = await runGit(["-C", rootPath, "push", remote, baseName], rootPath, { timeoutMs: 30_000 });
  const output = [res.stderr, res.stdout].filter((s) => s.trim().length > 0).join("\n").trim();
  if (!res.ok) {
    return { ok: false, remote, branch: baseName, output: output || "git push failed" };
  }
  return { ok: true, remote, branch: baseName, output };
}

/** Commit result enriched with the post-commit status for the API response. */
export async function commitStagedWithStatus(
  rootPath: string,
  message: string,
): Promise<{ ok: true; result: GitCommitResult } | { ok: false; error: string; code?: "nothing_staged" | "git_failed" }> {
  const res = await commitStaged(rootPath, message);
  if (!res.ok) return res;
  const status = await getGitStatus(rootPath);
  return { ok: true, result: { hash: res.hash, message: res.message, status } };
}
