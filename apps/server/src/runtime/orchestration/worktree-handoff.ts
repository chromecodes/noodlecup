import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { TicketRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { getProjectGitInfo, runGit, validateBranchName } from "../git-info.js";
import { resolveOrchestrationConfig, type OrchestrationConfig } from "./config.js";
import { normalizeRepoRelPath } from "./switch-engine.js";

export type WorktreeHandoffResult =
  | {
      ok: true;
      ticket: TicketRecord;
      branchName: string;
      worktreePath: string;
      copiedFiles: string[];
      releasedLocks: number;
    }
  | { ok: false; statusCode: number; error: string };

const DOCS_OR_RESEARCH = /(^|[^a-z])(docs?|documentation|research)([^a-z]|$)/i;

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128) || "unknown";
}

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

export type CreateGitWorktreeResult =
  | { ok: true; branchName: string; worktreePath: string }
  | { ok: false; statusCode: number; error: string };

/** Compute the deterministic isolated worktree path for `(projectId, key)`. */
export function resolveWorktreePath(worktreesRoot: string, projectId: string, key: string): string {
  return resolve(worktreesRoot, safeSegment(projectId), safeSegment(key));
}

/**
 * Create a clean git worktree on a new branch using safe `spawn("git", ...)`
 * (no force, no shell interpolation). Shared by `WorktreeHandoff.promote` and
 * `SubagentService.spawnSubagent`.
 */
export async function createGitWorktree(input: {
  projectRootPath: string;
  projectId: string;
  worktreesRoot: string;
  key: string;
  branchName: string;
}): Promise<CreateGitWorktreeResult> {
  const gitInfo = await getProjectGitInfo(input.projectRootPath);
  if (!gitInfo.isGitRepo) {
    return { ok: false, statusCode: 400, error: "project root is not a git repository" };
  }

  let branchName = input.branchName.trim();
  if (branchName.startsWith("refs/heads/")) branchName = branchName.slice("refs/heads/".length);
  const invalid = validateBranchName(branchName);
  if (invalid) return { ok: false, statusCode: 400, error: invalid };

  const worktreePath = resolveWorktreePath(input.worktreesRoot, input.projectId, input.key);
  if (existsSync(worktreePath)) {
    let nonEmpty = true;
    try {
      nonEmpty = readdirSync(worktreePath).length > 0;
    } catch {
      nonEmpty = true;
    }
    if (nonEmpty) {
      return { ok: false, statusCode: 409, error: `worktree path already exists: ${worktreePath}` };
    }
  }
  mkdirSync(dirname(worktreePath), { recursive: true });

  const addRes = await runGit(
    ["-C", input.projectRootPath, "worktree", "add", "-b", branchName, worktreePath, "HEAD"],
    input.projectRootPath,
    { timeoutMs: 30_000 },
  );
  if (!addRes.ok) {
    const detail = addRes.stderr.split(/\r?\n/)[0]?.trim() || "git worktree add failed";
    return { ok: false, statusCode: 409, error: detail };
  }
  return { ok: true, branchName, worktreePath };
}

/**
 * Atomic `shared → worktree` promotion (blueprint §5.7):
 * - rejects non-git projects plus docs/research tickets,
 * - runs plain `git worktree add -b <branch> <path> HEAD` (no force),
 * - copies the ticket's scoped working-tree changes,
 * - releases its `file_locks` and updates the ticket record.
 */
export class WorktreeHandoff {
  private readonly config: OrchestrationConfig;
  private readonly worktreesRoot: string;

  constructor(
    private readonly repos: Repositories,
    opts: {
      config?: Partial<OrchestrationConfig> | OrchestrationConfig;
      home?: string;
      worktreesRoot?: string;
    } = {},
  ) {
    this.config = resolveOrchestrationConfig(opts.config ?? {});
    const home = opts.home ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
    this.worktreesRoot = opts.worktreesRoot ?? join(home, "worktrees");
  }

  getConfig(): OrchestrationConfig {
    return this.config;
  }

  getWorktreesRoot(): string {
    return this.worktreesRoot;
  }

  /** Create an isolated git worktree for a subagent or ticket without copying locks. */
  createWorktree(input: {
    projectRootPath: string;
    projectId: string;
    key: string;
    branchName: string;
  }): Promise<CreateGitWorktreeResult> {
    return createGitWorktree({ ...input, worktreesRoot: this.worktreesRoot });
  }

  private scopedPaths(ticket: TicketRecord): string[] {
    const paths = new Set<string>();
    for (const lock of this.repos.fileLocks.listByTicket(ticket.id)) {
      const rel = normalizeRepoRelPath(lock.relPath);
      if (rel) paths.add(rel);
    }
    for (const handover of this.repos.handovers.list({ ticketId: ticket.id })) {
      const rel = normalizeRepoRelPath(handover.relPath);
      if (rel) paths.add(rel);
    }
    if (ticket.scope) {
      for (const raw of ticket.scope.split(/[\r\n,;]+/)) {
        const rel = normalizeRepoRelPath(raw);
        if (rel) paths.add(rel);
      }
    }
    return [...paths].sort((a, b) => a.localeCompare(b));
  }

  async promote(
    ticketId: string,
    input: { branchName?: string } = {},
  ): Promise<WorktreeHandoffResult> {
    const ticket = this.repos.tickets.get(ticketId);
    if (!ticket) return { ok: false, statusCode: 404, error: "ticket not found" };
    const project = this.repos.projects.get(ticket.projectId);
    if (!project) return { ok: false, statusCode: 404, error: "project not found" };
    if (ticket.workspaceMode === "worktree") {
      return { ok: false, statusCode: 409, error: "ticket is already in worktree mode" };
    }
    if (DOCS_OR_RESEARCH.test(ticket.type.trim())) {
      return {
        ok: false,
        statusCode: 400,
        error: `tickets of type "${ticket.type}" cannot be promoted to a worktree`,
      };
    }
    const wtRes = await this.createWorktree({
      projectRootPath: project.rootPath,
      projectId: ticket.projectId,
      key: ticket.id,
      branchName: input.branchName ?? `noodlecup/ticket/${ticket.id.slice(0, 8)}`,
    });
    if (!wtRes.ok) return wtRes;
    const { branchName, worktreePath } = wtRes;

    const sharedRoot = resolve(project.rootPath);
    const wtRoot = resolve(worktreePath);
    const copiedFiles: string[] = [];
    for (const rel of this.scopedPaths(ticket)) {
      const source = resolve(sharedRoot, rel);
      const target = resolve(wtRoot, rel);
      if (!isInside(sharedRoot, source) || !isInside(wtRoot, target)) continue;
      try {
        const st = statSync(source);
        if (!st.isFile()) continue;
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, readFileSync(source));
        copiedFiles.push(rel);
      } catch {
        /* missing/locked/removed path is skipped */
      }
    }

    const released = this.repos.fileLocks.deleteByTicket(ticketId);
    const updated = this.repos.tickets.update(ticketId, {
      workspaceMode: "worktree",
      branchName,
      worktreePath,
    });
    if (!updated) {
      return { ok: false, statusCode: 500, error: "failed to update ticket" };
    }
    this.repos.ticketSteps.append({
      ticketId,
      actorId: "local-user",
      role: "orchestrator",
      kind: "worktree_handoff",
      summary: `Promoted ticket to worktree branch ${branchName}`,
      payload: {
        from: "shared",
        to: "worktree",
        branchName,
        worktreePath,
        copiedFiles,
        releasedLocks: released.length,
      },
    });
    return {
      ok: true,
      ticket: updated,
      branchName,
      worktreePath,
      copiedFiles,
      releasedLocks: released.length,
    };
  }
}
