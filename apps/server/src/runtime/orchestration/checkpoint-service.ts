import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { CheckpointRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { runGit } from "../git-info.js";
import { resolveOrchestrationConfig, type OrchestrationConfig } from "./config.js";

export class CheckpointError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
    this.name = "CheckpointError";
  }
}

export class CheckpointLockedError extends CheckpointError {
  constructor(message = "cannot restore checkpoint while file locks are active") {
    super(409, message);
    this.name = "CheckpointLockedError";
  }
}

function validateThreadToken(threadId: string): string {
  if (
    !threadId ||
    threadId.length > 128 ||
    threadId.includes("/") ||
    threadId.includes("\\") ||
    threadId.includes("..") ||
    /[\s~^:?*[\u0000-\u001f\u007f]/.test(threadId)
  ) {
    throw new CheckpointError(400, "invalid thread id for checkpoint");
  }
  return threadId;
}

function refPrefixFor(threadId: string): string {
  return `refs/noodlecup/checkpoints/${threadId}/turn/`;
}

function tempIndexPath(): string {
  return join(tmpdir(), `nc-checkpoint-index-${randomUUID()}`);
}

function gitEnv(indexPath: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_INDEX_FILE: indexPath,
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME ?? "noodlecup",
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL ?? "noodlecup@local",
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME ?? "noodlecup",
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL ?? "noodlecup@local",
  };
}

async function isGitWorkTree(rootPath: string): Promise<boolean> {
  if (!rootPath) return false;
  const res = await runGit(["-C", rootPath, "rev-parse", "--is-inside-work-tree"], rootPath);
  return res.ok && res.stdout.trim() === "true";
}

/**
 * Non-destructive turn snapshots (blueprint §5.6). Every capture stages the
 * working tree through a temporary `GIT_INDEX_FILE` so the user's real index
 * is never touched, writes a tree/commit, and pins it under
 * `refs/noodlecup/checkpoints/<threadId>/turn/<n>`. Never pushes.
 */
export class CheckpointService {
  private readonly config: OrchestrationConfig;

  constructor(
    private readonly repos: Repositories | null = null,
    config: Partial<OrchestrationConfig> | OrchestrationConfig = {},
  ) {
    this.config = resolveOrchestrationConfig(config);
  }

  getConfig(): OrchestrationConfig {
    return this.config;
  }

  async list(rootPath: string, threadId: string): Promise<CheckpointRecord[]> {
    if (!rootPath) return [];
    const safeThread = validateThreadToken(threadId);
    if (!(await isGitWorkTree(rootPath))) return [];
    const prefix = refPrefixFor(safeThread);
    const res = await runGit(
      ["-C", rootPath, "for-each-ref", "--format=%(refname)", prefix],
      rootPath,
    );
    if (!res.ok || !res.stdout) return [];
    const records: CheckpointRecord[] = [];
    for (const ref of res.stdout.split(/\r?\n/)) {
      const trimmed = ref.trim();
      if (!trimmed.startsWith(prefix)) continue;
      const suffix = trimmed.slice(prefix.length);
      if (!/^\d+$/.test(suffix)) continue;
      const turn = Number(suffix);
      if (!Number.isSafeInteger(turn) || turn < 1) continue;
      const treeRes = await runGit(["-C", rootPath, "rev-parse", `${trimmed}^{tree}`], rootPath);
      if (!treeRes.ok || !treeRes.stdout) continue;
      const timeRes = await runGit(["-C", rootPath, "show", "-s", "--format=%ct", trimmed], rootPath);
      const seconds = timeRes.ok ? Number(timeRes.stdout.trim()) : NaN;
      records.push({
        ref: trimmed,
        turn,
        treeHash: treeRes.stdout.trim(),
        createdAt: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0,
      });
    }
    records.sort((a, b) => a.turn - b.turn || a.ref.localeCompare(b.ref));
    return records;
  }

  /** Capture the current working tree as a new hidden checkpoint ref. */
  async capture(
    rootPath: string,
    threadId: string,
    opts: { turn?: number } = {},
  ): Promise<CheckpointRecord> {
    const safeThread = validateThreadToken(threadId);
    if (!(await isGitWorkTree(rootPath))) {
      throw new CheckpointError(400, "not a git repository");
    }
    const existing = await this.list(rootPath, safeThread);
    const maxTurn = existing.reduce((m, r) => Math.max(m, r.turn), 0);
    const turn = opts.turn ?? maxTurn + 1;
    if (!Number.isInteger(turn) || turn < 1) {
      throw new CheckpointError(400, "turn must be a positive integer");
    }
    const ref = `${refPrefixFor(safeThread)}${turn}`;
    if (existing.some((r) => r.turn === turn)) {
      throw new CheckpointError(409, `checkpoint already exists for turn ${turn}`);
    }

    const indexPath = tempIndexPath();
    const env = gitEnv(indexPath);
    try {
      // Stage the full working tree into the throwaway index.
      const addRes = await runGit(["-C", rootPath, "add", "-A", "--", "."], rootPath, {
        env,
        timeoutMs: 30_000,
      });
      if (!addRes.ok) {
        throw new CheckpointError(500, addRes.stderr.split(/\r?\n/)[0]?.trim() || "git add failed");
      }
      const treeRes = await runGit(["-C", rootPath, "write-tree"], rootPath, { env });
      if (!treeRes.ok || !/^[0-9a-f]{40,64}$/i.test(treeRes.stdout.trim())) {
        throw new CheckpointError(500, treeRes.stderr.split(/\r?\n/)[0]?.trim() || "git write-tree failed");
      }
      const treeHash = treeRes.stdout.trim();

      const parentRes = await runGit(["-C", rootPath, "rev-parse", "--verify", "HEAD"], rootPath);
      const commitArgs = ["-C", rootPath, "commit-tree", treeHash];
      if (parentRes.ok && parentRes.stdout) commitArgs.push("-p", parentRes.stdout.trim());
      commitArgs.push("-m", `noodlecup checkpoint turn ${turn}`);
      const commitRes = await runGit(commitArgs, rootPath, { env });
      if (!commitRes.ok || !/^[0-9a-f]{40,64}$/i.test(commitRes.stdout.trim())) {
        throw new CheckpointError(500, commitRes.stderr.split(/\r?\n/)[0]?.trim() || "git commit-tree failed");
      }
      const commitHash = commitRes.stdout.trim();
      const updateRes = await runGit(["-C", rootPath, "update-ref", ref, commitHash], rootPath);
      if (!updateRes.ok) {
        throw new CheckpointError(500, updateRes.stderr.split(/\r?\n/)[0]?.trim() || "git update-ref failed");
      }
      const timeRes = await runGit(["-C", rootPath, "show", "-s", "--format=%ct", ref], rootPath);
      const seconds = timeRes.ok ? Number(timeRes.stdout.trim()) : NaN;
      return {
        ref,
        turn,
        treeHash,
        createdAt: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Date.now(),
      };
    } finally {
      try { rmSync(indexPath, { force: true }); } catch { /* best-effort */ }
      try { rmSync(`${indexPath}.lock`, { force: true }); } catch { /* best-effort */ }
    }
  }

  /** Capture and prune in one call (keeps hidden refs bounded). */
  async captureAndPrune(
    rootPath: string,
    threadId: string,
    opts: { turn?: number; now?: number } = {},
  ): Promise<{ checkpoint: CheckpointRecord; deleted: string[]; kept: CheckpointRecord[] }> {
    const checkpoint = await this.capture(rootPath, threadId, opts.turn !== undefined ? { turn: opts.turn } : {});
    const pruned = await this.prune(rootPath, threadId, opts.now !== undefined ? { now: opts.now } : {});
    return { checkpoint, deleted: pruned.deleted, kept: pruned.kept };
  }

  /**
   * Restore working-tree files from a checkpoint tree via a temporary index
   * (the user's real index is left untouched). Refuses with 409 when any
   * file lock in the project is still active.
   */
  async restore(
    rootPath: string,
    threadId: string,
    turn: number,
    opts: { projectId?: string; now?: number } = {},
  ): Promise<CheckpointRecord> {
    const safeThread = validateThreadToken(threadId);
    if (!Number.isInteger(turn) || turn < 1) {
      throw new CheckpointError(400, "turn must be a positive integer");
    }
    if (!(await isGitWorkTree(rootPath))) {
      throw new CheckpointError(400, "not a git repository");
    }
    const records = await this.list(rootPath, safeThread);
    const record = records.find((r) => r.turn === turn);
    if (!record) throw new CheckpointError(404, "checkpoint not found");

    if (opts.projectId && this.repos) {
      const now = opts.now ?? Date.now();
      const active = this.repos.fileLocks
        .listByProject(opts.projectId)
        .filter((l) => l.leaseExpiresAt > now);
      if (active.length > 0) {
        throw new CheckpointLockedError(
          `cannot restore checkpoint while ${active.length} file lock(s) are active`,
        );
      }
    }

    const indexPath = tempIndexPath();
    const env = gitEnv(indexPath);
    try {
      const readTree = await runGit(["-C", rootPath, "read-tree", record.treeHash], rootPath, { env });
      if (!readTree.ok) {
        throw new CheckpointError(500, readTree.stderr.split(/\r?\n/)[0]?.trim() || "git read-tree failed");
      }
      const checkout = await runGit(["-C", rootPath, "checkout-index", "-a", "-f"], rootPath, { env });
      if (!checkout.ok) {
        throw new CheckpointError(500, checkout.stderr.split(/\r?\n/)[0]?.trim() || "git checkout-index failed");
      }

      // Remove non-ignored working files that are absent from the snapshot.
      const treeFilesRes = await runGit(
        ["-C", rootPath, "ls-tree", "-r", "--name-only", "-z", record.treeHash],
        rootPath,
        { raw: true },
      );
      const treeFiles = new Set(
        treeFilesRes.ok ? treeFilesRes.stdout.split("\u0000").filter((s) => s.length > 0) : [],
      );
      const currentRes = await runGit(
        ["-C", rootPath, "ls-files", "-c", "-o", "--exclude-standard", "-z"],
        rootPath,
        { raw: true },
      );
      if (currentRes.ok) {
        const root = resolve(rootPath);
        for (const rel of currentRes.stdout.split("\u0000")) {
          if (!rel || treeFiles.has(rel)) continue;
          const target = resolve(root, rel);
          if (target !== root && !target.startsWith(root + sep)) continue;
          try {
            if (existsSync(target)) rmSync(target, { force: true });
          } catch {
            /* best-effort */
          }
        }
      }
      return record;
    } finally {
      try { rmSync(indexPath, { force: true }); } catch { /* best-effort */ }
      try { rmSync(`${indexPath}.lock`, { force: true }); } catch { /* best-effort */ }
    }
  }

  /** Prune checkpoints past `keepPerThread` or `maxAgeDays`. Never touches refs/heads. */
  async prune(
    rootPath: string,
    threadId: string,
    opts: { now?: number; keepPerThread?: number; maxAgeDays?: number } = {},
  ): Promise<{ deleted: string[]; kept: CheckpointRecord[] }> {
    const safeThread = validateThreadToken(threadId);
    const records = await this.list(rootPath, safeThread);
    if (records.length === 0) return { deleted: [], kept: [] };
    const now = opts.now ?? Date.now();
    const keep = Math.max(
      1,
      Math.floor(opts.keepPerThread ?? this.config.checkpointsKeepPerThread),
    );
    const maxAgeDays = opts.maxAgeDays ?? this.config.checkpointsMaxAgeDays;
    const cutoff = now - maxAgeDays * 86_400_000;
    // Records are sorted ascending by turn: the newest `keep` are retained.
    const newestStart = Math.max(0, records.length - keep);
    const deleted: string[] = [];
    const kept: CheckpointRecord[] = [];
    for (let i = 0; i < records.length; i++) {
      const rec = records[i]!;
      const tooOldByCount = i < newestStart;
      const tooOldByAge = rec.createdAt > 0 && rec.createdAt < cutoff;
      if (tooOldByCount || tooOldByAge) {
        const res = await runGit(["-C", rootPath, "update-ref", "-d", rec.ref], rootPath);
        if (res.ok) deleted.push(rec.ref);
      } else {
        kept.push(rec);
      }
    }
    return { deleted, kept };
  }
}
