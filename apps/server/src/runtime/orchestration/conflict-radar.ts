import type { ConflictPair } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { getProjectGitInfo, listProjectGitBranches, runGit } from "../git-info.js";
import { resolveOrchestrationConfig, type OrchestrationConfig } from "./config.js";

/**
 * Parse `git merge-tree --write-tree --name-only <a> <b>` output.
 * Exit 0 = clean; exit 1 = conflicts (first line is tree OID, following
 * non-empty lines up to a blank line are conflicted paths).
 */
export function parseMergeTreeConflicts(stdout: string, code: number | null): string[] {
  if (code === 0 || code === null) return [];
  if (code !== 1) return [];
  const lines = stdout.split(/\r?\n/);
  if (lines.length === 0) return [];
  // First line is the written tree OID; skip it.
  const files = new Set<string>();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") break;
    const cleaned = line.trim();
    if (cleaned.length > 0) files.add(cleaned);
  }
  return [...files].sort((a, b) => a.localeCompare(b));
}

interface BranchInfo {
  branch: string;
  threadId?: string;
}

function normalizeBranch(raw: string): string | null {
  let b = raw.trim();
  if (!b) return null;
  if (b.startsWith("refs/heads/")) b = b.slice("refs/heads/".length);
  if (!b || b.startsWith("-") || b.includes("\u0000")) return null;
  return b;
}

async function existingLocalBranches(rootPath: string): Promise<Set<string>> {
  const res = await runGit(
    ["-C", rootPath, "for-each-ref", "--format=%(refname:short)", "refs/heads"],
    rootPath,
  );
  if (!res.ok || !res.stdout) return new Set();
  return new Set(
    res.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}

async function worktreeBranches(rootPath: string): Promise<string[]> {
  const res = await runGit(["-C", rootPath, "worktree", "list", "--porcelain"], rootPath, {
    leadingWhitespace: true,
  });
  if (!res.ok || !res.stdout) return [];
  const branches: string[] = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("branch ")) continue;
    const normalized = normalizeBranch(trimmed.slice("branch ".length));
    if (normalized) branches.push(normalized);
  }
  return branches;
}

/**
 * Read-only conflict radar (blueprint §5.8): compares active worktree/ticket
 * branches with `git merge-tree --write-tree` (never touches disk or index)
 * and emits `conflicts_updated` behind a debounce window.
 */
export class ConflictRadar {
  private readonly config: OrchestrationConfig;
  private readonly debounceMs: number;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly repos: Repositories,
    private readonly opts: {
      config?: Partial<OrchestrationConfig> | OrchestrationConfig;
      debounceMs?: number;
      onConflicts?: (projectId: string, pairs: ConflictPair[]) => void | Promise<void>;
    } = {},
  ) {
    this.config = resolveOrchestrationConfig(opts.config ?? {});
    this.debounceMs = Math.max(0, opts.debounceMs ?? this.config.conflictRadarDebounceMs);
  }

  getConfig(): OrchestrationConfig {
    return this.config;
  }

  private async candidates(rootPath: string, projectId: string): Promise<BranchInfo[]> {
    const localBranches = await existingLocalBranches(rootPath);
    if (localBranches.size === 0) return [];
    const byBranch = new Map<string, BranchInfo>();

    const add = (branch: string, threadId?: string) => {
      const normalized = normalizeBranch(branch);
      if (!normalized || !localBranches.has(normalized)) return;
      const existing = byBranch.get(normalized);
      if (!existing) {
        byBranch.set(normalized, threadId ? { branch: normalized, threadId } : { branch: normalized });
      } else if (!existing.threadId && threadId) {
        existing.threadId = threadId;
      }
    };

    const branchesInfo = await listProjectGitBranches(rootPath);
    if (branchesInfo.currentBranch) add(branchesInfo.currentBranch);
    for (const b of branchesInfo.branches) add(b);

    for (const t of this.repos.threads.list(projectId)) {
      if (t.branchName) add(t.branchName, t.id);
    }
    for (const ticket of this.repos.tickets.list({ projectId })) {
      if (ticket.status === "done" || ticket.status === "failed") continue;
      if (!ticket.branchName) continue;
      add(ticket.branchName, ticket.threadId ?? undefined);
    }
    for (const branch of await worktreeBranches(rootPath)) add(branch);

    return [...byBranch.values()].sort((a, b) => a.branch.localeCompare(b.branch));
  }

  /** Immediate read-only scan of one project. */
  async scan(projectId: string): Promise<{ pairs: ConflictPair[] }> {
    const project = this.repos.projects.get(projectId);
    if (!project) return { pairs: [] };
    const info = await getProjectGitInfo(project.rootPath);
    if (!info.isGitRepo) return { pairs: [] };
    const candidates = await this.candidates(project.rootPath, projectId);
    if (candidates.length < 2) return { pairs: [] };

    const pairs: ConflictPair[] = [];
    for (let i = 0; i < candidates.length; i++) {
      for (let j = i + 1; j < candidates.length; j++) {
        const a = candidates[i]!;
        const b = candidates[j]!;
        const res = await runGit(
          [
            "-C",
            project.rootPath,
            "merge-tree",
            "--write-tree",
            "--name-only",
            `refs/heads/${a.branch}`,
            `refs/heads/${b.branch}`,
          ],
          project.rootPath,
        );
        const files = parseMergeTreeConflicts(res.stdout, res.code);
        if (files.length === 0) continue;
        pairs.push({
          ...(a.threadId ? { threadA: a.threadId } : {}),
          branchA: a.branch,
          ...(b.threadId ? { threadB: b.threadId } : {}),
          branchB: b.branch,
          files,
        });
      }
    }
    return { pairs };
  }

  /** Coalesce scan+emit calls per project behind the debounce window. */
  schedule(projectId: string): void {
    if (!this.config.conflictRadarEnabled) return;
    if (this.timers.has(projectId)) return;
    const timer = setTimeout(() => {
      this.timers.delete(projectId);
      void this.scan(projectId)
        .then((res) => this.opts.onConflicts?.(projectId, res.pairs))
        .catch(() => undefined);
    }, this.debounceMs);
    timer.unref?.();
    this.timers.set(projectId, timer);
  }

  /** Execute all pending debounced scans immediately (tests/shutdown). */
  async flush(): Promise<void> {
    const pending = [...this.timers.keys()];
    for (const projectId of pending) {
      const timer = this.timers.get(projectId);
      if (timer) clearTimeout(timer);
      this.timers.delete(projectId);
    }
    for (const projectId of pending) {
      const res = await this.scan(projectId);
      await this.opts.onConflicts?.(projectId, res.pairs);
    }
  }

  cancelAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
