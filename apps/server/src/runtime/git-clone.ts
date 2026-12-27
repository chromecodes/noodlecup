import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export interface ParsedGitUrl {
  url: string;
  host: string;
  pathSegments: string[];
  repoName: string;
}

const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+$/;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

function validateSegment(seg: string): boolean {
  if (!seg || seg === "." || seg === "..") return false;
  if (seg.includes("\0") || seg.includes("\\") || seg.includes("/")) return false;
  return SAFE_SEGMENT_RE.test(seg);
}

/** Expand leading `~` or `~/` to the user's home directory. */
export function expandHomeDir(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return resolve(homedir(), trimmed.slice(2));
  return resolve(trimmed);
}

/**
 * Strictly parse an HTTPS, SSH (`ssh://`), or SCP-style (`git@host:owner/repo.git`)
 * git clone URL. Rejects file://, ext::, control characters, invalid hosts, and
 * path traversal segments (`..`, `.`).
 */
export function parseGitCloneUrl(rawUrl: string): ParsedGitUrl {
  const url = rawUrl.trim();
  if (!url) throw new Error("Repository URL is required");
  if (/[\0-\x1f\x7f\s]/.test(url)) throw new Error("Repository URL contains invalid characters");
  if (url.startsWith("-")) throw new Error("Repository URL cannot start with '-'");
  // Reject traversal markers BEFORE URL normalization collapses `..` segments.
  if (/(?:^|\/|\\)\.\.(?:\/|\\|$)|%2e%2e/i.test(url)) {
    throw new Error("Repository URL cannot contain path traversal segments");
  }

  let host = "";
  let rawPath = "";

  // SCP-style SSH URL: [user@]host:owner/repo(.git)
  const scpMatch = /^([a-zA-Z0-9._-]+@)?([a-zA-Z0-9.-]+):([^\s:]+)$/.exec(url);
  if (scpMatch && !url.includes("://")) {
    host = scpMatch[2]!;
    rawPath = scpMatch[3]!;
  } else {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("Invalid git repository URL (use https://, ssh://, or git@host:owner/repo.git)");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "ssh:") {
      throw new Error(`Unsupported git protocol "${parsed.protocol}" (only https:// and ssh:// are allowed)`);
    }
    host = parsed.hostname;
    rawPath = parsed.pathname;
  }

  host = host.toLowerCase();
  if (!host || host === "." || host === ".." || !SAFE_HOST_RE.test(host) || host.startsWith("-")) {
    throw new Error("Invalid repository host");
  }

  const trimmedPath = rawPath.replace(/^\/+/, "").replace(/\/+$/, "");
  const parts = trimmedPath.split("/");
  if (parts.length < 1 || !trimmedPath) {
    throw new Error("Repository URL is missing a repository path");
  }

  const lastRaw = parts[parts.length - 1]!;
  const lastNoGit = lastRaw.endsWith(".git") ? lastRaw.slice(0, -4) : lastRaw;
  const pathSegments = [...parts.slice(0, -1), lastNoGit];

  for (const seg of pathSegments) {
    if (!validateSegment(seg)) {
      throw new Error(`Invalid path segment "${seg}" in repository URL`);
    }
  }

  const repoName = pathSegments[pathSegments.length - 1]!;
  return { url, host, pathSegments, repoName };
}

/**
 * Compute the safe target directory for cloning a repo.
 * - When `cloneIntoHostFolders` is true: `<baseDir>/<host>/<owner>/<repo>` (ghq-style).
 * - Otherwise: `<baseDir>/<repo>`.
 * Verifies containment strictly inside `baseDir`.
 */
export function resolveCloneDestination(opts: {
  url: string;
  baseDir?: string;
  cloneIntoHostFolders: boolean;
}): { parsed: ParsedGitUrl; baseDir: string; destPath: string } {
  const parsed = parseGitCloneUrl(opts.url);
  const baseDir = expandHomeDir(opts.baseDir && opts.baseDir.trim() ? opts.baseDir : "~");
  const subParts = opts.cloneIntoHostFolders
    ? [parsed.host, ...parsed.pathSegments]
    : [parsed.repoName];
  const destPath = resolve(baseDir, ...subParts);
  const rel = relative(baseDir, destPath);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("..")) {
    throw new Error("Computed clone destination escapes base directory");
  }
  return { parsed, baseDir, destPath };
}

export type GitCloneRunner = (
  args: string[],
  cwd: string,
) => Promise<{ ok: true } | { ok: false; error: string }>;

function defaultGitCloneRunner(args: string[], cwd: string): ReturnType<GitCloneRunner> {
  return new Promise((resolveDone) => {
    let stderr = "";
    let settled = false;
    const child = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* already exited */ }
    }, 120_000);
    timer.unref?.();
    const finish = (res: { ok: true } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveDone(res);
    };
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 16_384) stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      finish({ ok: false, error: err.message });
    });
    child.on("close", (code) => {
      if (code === 0) finish({ ok: true });
      else finish({ ok: false, error: stderr.trim().slice(0, 600) || `git clone exited with code ${code ?? -1}` });
    });
  });
}

/**
 * Clone a validated repository URL into its computed destination directory
 * using `spawn("git", ["clone", "--", url, destPath])`.
 */
export async function cloneRepository(opts: {
  url: string;
  baseDir?: string;
  cloneIntoHostFolders: boolean;
  runGit?: GitCloneRunner;
}): Promise<{ ok: true; destPath: string; repoName: string; host: string } | { ok: false; error: string; status: number }> {
  let resolved: ReturnType<typeof resolveCloneDestination>;
  try {
    resolved = resolveCloneDestination(opts);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), status: 400 };
  }

  if (existsSync(resolved.destPath)) {
    return {
      ok: false,
      error: `Destination already exists: ${resolved.destPath}`,
      status: 409,
    };
  }

  const parentDir = dirname(resolved.destPath);
  mkdirSync(parentDir, { recursive: true });

  const runGit = opts.runGit ?? defaultGitCloneRunner;
  const result = await runGit(["clone", "--", resolved.parsed.url, resolved.destPath], parentDir);
  if (!result.ok) {
    return { ok: false, error: result.error, status: 500 };
  }
  return {
    ok: true,
    destPath: resolved.destPath,
    repoName: resolved.parsed.repoName,
    host: resolved.parsed.host,
  };
}
