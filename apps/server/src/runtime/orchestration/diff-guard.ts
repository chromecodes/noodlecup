import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { HandoverRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { runGit } from "../git-info.js";
import { PROJECT_FILES_SKIP_DIRS } from "../project-files.js";
import { resolveOrchestrationConfig, type OrchestrationConfig } from "./config.js";
import { HandoverEngine } from "./handover-engine.js";
import { normalizeRepoRelPath } from "./switch-engine.js";

export interface DiffBaseline {
  rootPath: string;
  capturedAt: number;
  /** Repo-relative path -> SHA-256 hex digest of file bytes at baseline. */
  hashes: Map<string, string>;
  /** Baseline bytes for files locked at capture time (restore source). */
  lockedContents: Map<string, Buffer | null>;
}

export interface DiffGuardCheckInput {
  threadId: string;
  projectId: string;
  rootPath?: string | null;
  /** Ticket performing the turn (if known). Its own locks are coordinated. */
  ticketId?: string | null;
  actorId?: string;
  at?: number;
}

export interface DiffGuardResult {
  changed: string[];
  quarantined: HandoverRecord[];
  restored: string[];
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function walkFileHashes(
  rootPath: string,
  maxFiles = 5000,
): { hashes: Map<string, string>; truncated: boolean } {
  const hashes = new Map<string, string>();
  let truncated = false;
  const visit = (dir: string, relPrefix: string): void => {
    if (truncated) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (PROJECT_FILES_SKIP_DIRS.has(entry.name)) continue;
        const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        visit(join(dir, entry.name), nextRel);
      } else if (entry.isFile()) {
        if (hashes.size >= maxFiles) {
          truncated = true;
          return;
        }
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        try {
          hashes.set(rel, sha256(readFileSync(join(dir, entry.name))));
        } catch {
          /* unreadable file is ignored, not fatal */
        }
      }
    }
  };
  visit(rootPath, "");
  return { hashes, truncated };
}

/**
 * Passive post-turn diff guard (blueprint §5.4). Captures SHA-256 hashes of
 * workspace files before a turn; after the turn any changed file that is
 * currently locked by a DIFFERENT ticket (or by any ticket when the turn is
 * unattributed) is uncoordinated: its content is quarantined into a pending
 * `handovers` row and the locked file is restored to its pre-turn bytes.
 */
export class DiffGuard {
  private readonly baselines = new Map<string, DiffBaseline>();
  private readonly handovers: HandoverEngine;
  private readonly maxFiles: number;

  constructor(
    private readonly repos: Repositories,
    opts: {
      config?: Partial<OrchestrationConfig> | OrchestrationConfig;
      handoverEngine?: HandoverEngine;
      maxFiles?: number;
    } = {},
  ) {
    const config = resolveOrchestrationConfig(opts.config ?? {});
    this.handovers = opts.handoverEngine ?? new HandoverEngine(repos, config);
    this.maxFiles = opts.maxFiles ?? 5000;
  }

  /** Capture pre-turn baseline for a thread's workspace. */
  captureBaseline(
    threadId: string,
    rootPath: string,
    opts: { projectId?: string } = {},
  ): DiffBaseline {
    const { hashes } = walkFileHashes(rootPath, this.maxFiles);
    const lockedContents = new Map<string, Buffer | null>();
    if (opts.projectId) {
      for (const lock of this.repos.fileLocks.listByProject(opts.projectId)) {
        const rel = normalizeRepoRelPath(lock.relPath);
        if (!rel) continue;
        const target = resolve(rootPath, rel);
        const root = resolve(rootPath);
        if (target !== root && !target.startsWith(root + sep)) continue;
        try {
          lockedContents.set(rel, existsSync(target) && statSync(target).isFile() ? readFileSync(target) : null);
        } catch {
          lockedContents.set(rel, null);
        }
      }
    }
    const baseline: DiffBaseline = {
      rootPath,
      capturedAt: Date.now(),
      hashes,
      lockedContents,
    };
    this.baselines.set(threadId, baseline);
    return baseline;
  }

  hasBaseline(threadId: string): boolean {
    return this.baselines.has(threadId);
  }

  discardBaseline(threadId: string): void {
    this.baselines.delete(threadId);
  }

  private async restoreLockedFile(
    rootPath: string,
    relPath: string,
    baseline: DiffBaseline,
    baseBlobHash: string | null,
  ): Promise<void> {
    const target = resolve(rootPath, relPath);
    const root = resolve(rootPath);
    if (target !== root && !target.startsWith(root + sep)) return;
    const mkdirAndWrite = (data: Buffer | string) => {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
    };

    // Prefer the baseline bytes captured right before the turn.
    if (baseline.lockedContents.has(relPath)) {
      const content = baseline.lockedContents.get(relPath) ?? null;
      if (content === null) {
        rmSync(target, { force: true });
      } else {
        mkdirAndWrite(content);
      }
      return;
    }
    // Fall back to the pinned base blob (`git hash-object -w` at lock time).
    if (baseBlobHash) {
      const cat = await runGit(["-C", rootPath, "cat-file", "blob", baseBlobHash], rootPath, { raw: true });
      if (cat.ok) {
        mkdirAndWrite(cat.stdout);
        return;
      }
    }
    // Last resort: HEAD's copy of the file.
    const show = await runGit(["-C", rootPath, "show", `HEAD:${relPath}`], rootPath, { raw: true });
    if (show.ok) {
      mkdirAndWrite(show.stdout);
      return;
    }
    // A rogue file that did not exist at baseline is removed.
    if (!baseline.hashes.has(relPath)) {
      rmSync(target, { force: true });
    }
  }

  /**
   * Compare disk against the captured baseline. Quarantines uncoordinated
   * edits to actively locked files and restores those files cleanly.
   */
  async checkAfterTurn(input: DiffGuardCheckInput): Promise<DiffGuardResult> {
    const baseline = this.baselines.get(input.threadId);
    this.baselines.delete(input.threadId);
    const rootPath = input.rootPath ?? baseline?.rootPath ?? null;
    if (!baseline || !rootPath) {
      return { changed: [], quarantined: [], restored: [] };
    }

    const current = walkFileHashes(rootPath, this.maxFiles).hashes;
    const changedSet = new Set<string>();
    for (const [rel, hash] of current) {
      if (baseline.hashes.get(rel) !== hash) changedSet.add(rel);
    }
    for (const rel of baseline.hashes.keys()) {
      if (!current.has(rel)) changedSet.add(rel);
    }
    const changed = [...changedSet].sort((a, b) => a.localeCompare(b));

    const now = input.at ?? Date.now();
    const activeLocks = new Map(
      this.repos.fileLocks
        .listByProject(input.projectId)
        .filter((l) => l.leaseExpiresAt > now)
        .map((l) => [l.relPath, l]),
    );

    const quarantined: HandoverRecord[] = [];
    const restored: string[] = [];
    for (const rel of changed) {
      const lock = activeLocks.get(rel);
      if (!lock) continue;
      // The lock holder editing its own locked file is coordinated.
      if (input.ticketId && lock.ticketId === input.ticketId) continue;

      const target = resolve(rootPath, rel);
      const root = resolve(rootPath);
      if (target !== root && !target.startsWith(root + sep)) continue;
      let rogueContent = "";
      try {
        if (existsSync(target) && statSync(target).isFile()) rogueContent = readFileSync(target, "utf8");
      } catch {
        rogueContent = "";
      }

      const handover = await this.handovers.createPendingHandover({
        projectId: input.projectId,
        ticketId: lock.ticketId,
        rootPath,
        relPath: rel,
        tempContent: rogueContent,
        baseBlobHash: lock.baseBlobHash,
        actorId: input.actorId,
        stepSummary: `Quarantined uncoordinated edit to locked file ${rel}`,
      });
      quarantined.push(handover);

      await this.restoreLockedFile(rootPath, rel, baseline, lock.baseBlobHash);
      restored.push(rel);
    }

    return { changed, quarantined, restored };
  }
}
