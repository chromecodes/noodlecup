import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { HandoverRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { runGit } from "../git-info.js";
import { resolveOrchestrationConfig, type OrchestrationConfig } from "./config.js";
import { normalizeRepoRelPath, SwitchEngine } from "./switch-engine.js";

const DEFAULT_ACTOR = "local-user";

async function isGitRepo(rootPath: string): Promise<boolean> {
  if (!rootPath) return false;
  const res = await runGit(["-C", rootPath, "rev-parse", "--is-inside-work-tree"], rootPath);
  return res.ok && res.stdout.trim() === "true";
}

async function catBlob(rootPath: string, hash: string): Promise<string | null> {
  const res = await runGit(["-C", rootPath, "cat-file", "blob", hash], rootPath, { raw: true });
  return res.ok ? res.stdout : null;
}

async function headBlobHash(rootPath: string, relPath: string): Promise<string | null> {
  const res = await runGit(["-C", rootPath, "ls-tree", "HEAD", "--", relPath], rootPath);
  if (!res.ok || !res.stdout) return null;
  const first = res.stdout.split(/\r?\n/)[0] ?? "";
  const m = /^[0-9]+\s+blob\s+([0-9a-f]{40,64})\t/.exec(first);
  return m ? m[1]! : null;
}

/**
 * 3-way handover engine. Contended temp copies are persisted in `handovers`,
 * base blobs are pinned at `refs/noodlecup/handovers/<id>` while unresolved,
 * and `git merge-file -p` decides between clean auto-apply and surfaced
 * conflict markers (never a silent overwrite).
 */
export class HandoverEngine {
  private readonly config: OrchestrationConfig;
  private readonly switches: SwitchEngine;

  constructor(
    private readonly repos: Repositories,
    config: Partial<OrchestrationConfig> | OrchestrationConfig = {},
    switches?: SwitchEngine,
  ) {
    this.config = resolveOrchestrationConfig(config);
    this.switches = switches ?? new SwitchEngine(repos, this.config);
  }

  getConfig(): OrchestrationConfig {
    return this.config;
  }

  private async resolveBase(
    rootPath: string,
    projectId: string,
    relPath: string,
    baseBlobHash: string | null | undefined,
  ): Promise<{ baseBlobHash: string | null; baseContent: string }> {
    let hash = baseBlobHash ?? null;
    if (!hash) {
      const lock = this.repos.fileLocks.getByPath(projectId, relPath);
      hash = lock?.baseBlobHash ?? null;
    }
    const git = await isGitRepo(rootPath);
    if (!hash && git) hash = await headBlobHash(rootPath, relPath);
    if (hash && git) {
      const content = await catBlob(rootPath, hash);
      if (content !== null) return { baseBlobHash: hash, baseContent: content };
    }
    if (git) {
      // New file in a git repo: pin the empty blob so 3-way merge has an
      // explicit base object.
      const empty = await runGit(
        ["-C", rootPath, "hash-object", "-w", "--stdin"],
        rootPath,
        { input: "" },
      );
      if (empty.ok && /^[0-9a-f]{40,64}$/i.test(empty.stdout.trim())) {
        return { baseBlobHash: empty.stdout.trim(), baseContent: "" };
      }
    }
    return { baseBlobHash: baseBlobHash ?? null, baseContent: "" };
  }

  private pinRef(rootPath: string, handoverId: string, baseBlobHash: string | null): Promise<string | null> {
    if (!baseBlobHash) return Promise.resolve(null);
    return this.switches.pinHandoverBase(rootPath, handoverId, baseBlobHash).then((res) =>
      res.ok ? res.ref : null,
    );
  }

  private cleanupRef(rootPath: string | null, handoverRef: string | null, handoverId: string): Promise<void> {
    if (!rootPath) return Promise.resolve();
    const target = handoverRef ?? `refs/noodlecup/handovers/${handoverId}`;
    return this.switches.deleteHandoverRef(rootPath, target).then(() => undefined).catch(() => undefined);
  }

  private safeTarget(rootPath: string, relPath: string): string {
    const target = resolve(rootPath, relPath);
    const root = resolve(rootPath);
    if (target !== root && !target.startsWith(root + sep)) {
      throw new Error("path escapes project root");
    }
    return target;
  }

  /**
   * Persist a pending quarantine without running merge-file (used by the
   * passive post-turn diff guard after restoring the locked file).
   */
  async createPendingHandover(input: {
    projectId: string;
    ticketId: string;
    rootPath: string;
    relPath: string;
    tempContent: string;
    baseBlobHash?: string | null;
    actorId?: string;
    stepSummary?: string;
    pinBaseRef?: boolean;
  }): Promise<HandoverRecord> {
    const relPath = normalizeRepoRelPath(input.relPath);
    if (!relPath) throw new Error("invalid relative path");
    const base = await this.resolveBase(input.rootPath, input.projectId, relPath, input.baseBlobHash);
    let handover = this.repos.handovers.create({
      projectId: input.projectId,
      ticketId: input.ticketId,
      relPath,
      baseBlobHash: base.baseBlobHash,
      tempContent: input.tempContent,
      mergedContent: null,
      status: "pending",
      actorId: input.actorId ?? DEFAULT_ACTOR,
    });
    let handoverRef: string | null = null;
    if (input.pinBaseRef !== false) {
      handoverRef = await this.pinRef(input.rootPath, handover.id, base.baseBlobHash);
      if (handoverRef) handover = this.repos.handovers.update(handover.id, { handoverRef }) ?? handover;
    }
    this.repos.ticketSteps.append({
      ticketId: input.ticketId,
      actorId: input.actorId ?? DEFAULT_ACTOR,
      role: "orchestrator",
      kind: "handover",
      summary: input.stepSummary ?? `Quarantined uncoordinated edit for ${relPath}`,
      payload: { handoverId: handover.id, relPath, status: handover.status, handoverRef: handover.handoverRef },
    });
    return handover;
  }

  /**
   * Contended edit flow: persist the contender's version as a temp copy,
   * pin the base blob, run `git merge-file -p <ours> <base> <theirs>`.
   * - exit 0  → merged result applied to the working file, status "applied"
   * - exit >0 → status "conflict" with conflict markers in mergedContent,
   *             working file untouched (never silent overwrite)
   */
  async handleContendedEdit(input: {
    projectId: string;
    ticketId: string;
    rootPath: string;
    relPath: string;
    tempContent: string;
    baseBlobHash?: string | null;
    actorId?: string;
  }): Promise<HandoverRecord> {
    const relPath = normalizeRepoRelPath(input.relPath);
    if (!relPath) throw new Error("invalid relative path");
    const rootPath = input.rootPath;
    const base = await this.resolveBase(rootPath, input.projectId, relPath, input.baseBlobHash);
    let handover = this.repos.handovers.create({
      projectId: input.projectId,
      ticketId: input.ticketId,
      relPath,
      baseBlobHash: base.baseBlobHash,
      tempContent: input.tempContent,
      mergedContent: null,
      status: "pending",
      actorId: input.actorId ?? DEFAULT_ACTOR,
    });
    const handoverRef = await this.pinRef(rootPath, handover.id, base.baseBlobHash);
    handover = this.repos.handovers.update(handover.id, {
      ...(handoverRef ? { handoverRef } : {}),
    }) ?? handover;

    const target = this.safeTarget(rootPath, relPath);
    let ours = "";
    try {
      if (existsSync(target)) ours = readFileSync(target, "utf8");
    } catch {
      ours = "";
    }

    const tmp = mkdtempSync(join(tmpdir(), "nc-handover-"));
    let mergeResult: { code: number | null; stdout: string; stderr: string } = { code: null, stdout: "", stderr: "" };
    try {
      const oursPath = join(tmp, "ours");
      const basePath = join(tmp, "base");
      const theirsPath = join(tmp, "theirs");
      writeFileSync(oursPath, ours, "utf8");
      writeFileSync(basePath, base.baseContent, "utf8");
      writeFileSync(theirsPath, input.tempContent, "utf8");
      const res = await runGit(
        ["merge-file", "-p", oursPath, basePath, theirsPath],
        rootPath,
        { raw: true },
      );
      mergeResult = { code: res.code, stdout: res.stdout, stderr: res.stderr };
    } finally {
      try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
    }

    if (mergeResult.code === 0) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, mergeResult.stdout, "utf8");
      const resolvedAt = Date.now();
      const applied = this.repos.handovers.update(handover.id, {
        status: "applied",
        mergedContent: mergeResult.stdout,
        conflictSummary: null,
        resolvedAt,
        handoverRef: null,
      })!;
      await this.cleanupRef(rootPath, handoverRef, handover.id);
      this.repos.ticketSteps.append({
        ticketId: input.ticketId,
        actorId: input.actorId ?? DEFAULT_ACTOR,
        role: "orchestrator",
        kind: "handover",
        summary: `Clean 3-way merge applied for ${relPath}`,
        payload: { handoverId: handover.id, relPath, status: "applied" },
      });
      return applied;
    }

    if (mergeResult.code !== null && mergeResult.code > 0) {
      const conflicts = mergeResult.code;
      const conflict = this.repos.handovers.update(handover.id, {
        status: "conflict",
        mergedContent: mergeResult.stdout,
        conflictSummary: `Merge conflict in ${relPath} (${conflicts} conflicting section${conflicts === 1 ? "" : "s"})`,
      })!;
      this.repos.ticketSteps.append({
        ticketId: input.ticketId,
        actorId: input.actorId ?? DEFAULT_ACTOR,
        role: "orchestrator",
        kind: "handover",
        summary: `3-way merge conflict surfaced for ${relPath}`,
        payload: { handoverId: handover.id, relPath, status: "conflict", conflicts, handoverRef: conflict.handoverRef },
      });
      return conflict;
    }

    // merge-file itself errored (e.g. binary / missing git): surface conflict, never overwrite.
    const failed = this.repos.handovers.update(handover.id, {
      status: "conflict",
      mergedContent: null,
      conflictSummary: mergeResult.stderr || "git merge-file failed",
    })!;
    this.repos.ticketSteps.append({
      ticketId: input.ticketId,
      actorId: input.actorId ?? DEFAULT_ACTOR,
      role: "orchestrator",
      kind: "handover",
      summary: `3-way merge could not complete for ${relPath}`,
      payload: { handoverId: failed.id, relPath, status: "conflict", error: mergeResult.stderr },
    });
    return failed;
  }

  /**
   * Resolve a pending/conflict handover: apply writes the chosen content (or
   * conflict markers if no resolution provided) and rejects leave the working
   * tree untouched. Both delete the pinned handover ref.
   */
  async resolve(
    handoverId: string,
    input: { decision: "apply" | "reject"; resolvedContent?: string | null },
  ): Promise<HandoverRecord | null> {
    const rec = this.repos.handovers.get(handoverId);
    if (!rec) return null;
    if (rec.status !== "pending" && rec.status !== "conflict") {
      throw new Error("handover already resolved");
    }
    const project = this.repos.projects.get(rec.projectId);
    const rootPath = project?.rootPath ?? null;
    const resolvedAt = Date.now();
    if (input.decision === "reject") {
      const rejected = this.repos.handovers.update(handoverId, {
        status: "rejected",
        resolvedAt,
        handoverRef: null,
      })!;
      await this.cleanupRef(rootPath, rec.handoverRef, rec.id);
      this.repos.ticketSteps.append({
        ticketId: rec.ticketId,
        actorId: DEFAULT_ACTOR,
        role: "orchestrator",
        kind: "handover",
        summary: `Rejected handover for ${rec.relPath}`,
        payload: { handoverId, relPath: rec.relPath, status: "rejected" },
      });
      return rejected;
    }
    if (!rootPath) throw new Error("handover project not found");
    const content = input.resolvedContent ?? rec.mergedContent ?? rec.tempContent;
    const target = this.safeTarget(rootPath, rec.relPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
    const applied = this.repos.handovers.update(handoverId, {
      status: "applied",
      mergedContent: content,
      conflictSummary: null,
      resolvedAt,
      handoverRef: null,
    })!;
    await this.cleanupRef(rootPath, rec.handoverRef, rec.id);
    this.repos.ticketSteps.append({
      ticketId: rec.ticketId,
      actorId: DEFAULT_ACTOR,
      role: "orchestrator",
      kind: "handover",
      summary: `Applied handover for ${rec.relPath}`,
      payload: { handoverId, relPath: rec.relPath, status: "applied" },
    });
    return applied;
  }

  /** Prune resolved handovers older than `handoverPruneAfterDays`. */
  async pruneResolved(opts: { now?: number } = {}): Promise<number> {
    const now = opts.now ?? Date.now();
    const cutoff = now - this.config.handoverPruneAfterDays * 86_400_000;
    const old = this.repos.handovers.listResolvedBefore(cutoff);
    let removed = 0;
    for (const h of old) {
      if (h.status !== "applied" && h.status !== "rejected") continue;
      const project = this.repos.projects.get(h.projectId);
      await this.cleanupRef(project?.rootPath ?? null, h.handoverRef, h.id);
      if (this.repos.handovers.delete(h.id)) removed++;
    }
    return removed;
  }
}
