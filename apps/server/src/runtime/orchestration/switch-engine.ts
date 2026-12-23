import { existsSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";
import type { FileLockRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { runGit } from "../git-info.js";
import { leaseTtlMs, resolveOrchestrationConfig, type OrchestrationConfig } from "./config.js";

/** Normalize a repo-relative path; null when empty, absolute, or escaping the repo. */
export function normalizeRepoRelPath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let p = raw.trim().replace(/\\/g, "/");
  if (!p || p.includes("\u0000")) return null;
  if (p.startsWith("/") || /^[A-Za-z]:\//.test(p)) return null;
  if (p.startsWith("./")) p = p.slice(2);
  p = posix.normalize(p);
  if (!p || p === "." || p === ".." || p.startsWith("../") || p.includes("/../")) return null;
  return p;
}

export type AcquireLockResult =
  | { ok: true; lock: FileLockRecord }
  | {
      ok: false;
      reason: "lock_conflict" | "single_lock_per_ticket" | "invalid_path" | "missing_ticket" | "project_mismatch";
      lock?: FileLockRecord;
      error: string;
    };

export interface SwitchEngineConfig {
  leaseTtl?: number;
  leaseMs?: number;
}

/**
 * Atomic row-lock engine over `file_locks`:
 * - one active lock per ticket (eliminates circular-wait deadlocks),
 * - base blob captured with `git hash-object -w`,
 * - pinned `refs/noodlecup/handovers/<id>` refs survive `git gc`.
 */
export class SwitchEngine {
  private readonly config: OrchestrationConfig;
  private readonly defaultLeaseTtl: number;

  constructor(
    private readonly repos: Repositories,
    config: Partial<OrchestrationConfig> | OrchestrationConfig = {},
    opts: SwitchEngineConfig = {},
  ) {
    this.config = resolveOrchestrationConfig(config);
    this.defaultLeaseTtl = opts.leaseTtl ?? leaseTtlMs(this.config);
  }

  getConfig(): OrchestrationConfig {
    return this.config;
  }

  async captureBaseBlob(rootPath: string | undefined | null, relPath: string): Promise<string | null> {
    if (!rootPath) return null;
    const normalized = normalizeRepoRelPath(relPath);
    if (!normalized) return null;
    try {
      const abs = resolve(rootPath, normalized);
      if (!existsSync(abs) || !statSync(abs).isFile()) return null;
      const res = await runGit(["-C", rootPath, "hash-object", "-w", "--", normalized], rootPath);
      if (!res.ok) return null;
      const hash = res.stdout.trim();
      return /^[0-9a-f]{40,64}$/i.test(hash) ? hash : null;
    } catch {
      return null;
    }
  }

  async acquire(input: {
    projectId: string;
    ticketId: string;
    relPath: string;
    holderProfileId: string;
    rootPath?: string | null;
    leaseMs?: number;
    baseBlobHash?: string | null;
    handoverRef?: string | null;
    at?: number;
  }): Promise<AcquireLockResult> {
    const relPath = normalizeRepoRelPath(input.relPath);
    if (!relPath) return { ok: false, reason: "invalid_path", error: "invalid relative path" };
    const ticket = this.repos.tickets.get(input.ticketId);
    if (!ticket) return { ok: false, reason: "missing_ticket", error: "ticket not found" };
    if (ticket.projectId !== input.projectId) {
      return { ok: false, reason: "project_mismatch", error: "ticket does not belong to project" };
    }
    const at = input.at ?? Date.now();

    // Single-lock-per-ticket rule: any other path held by this ticket blocks a
    // second lock until released (expired rows are reclaimed first).
    const ticketLocks = this.repos.fileLocks.listByTicket(input.ticketId);
    for (const existing of ticketLocks) {
      if (existing.relPath === relPath) continue;
      if (existing.leaseExpiresAt > at) {
        return {
          ok: false,
          reason: "single_lock_per_ticket",
          lock: existing,
          error: `ticket already holds lock on ${existing.relPath}; release it before locking ${relPath}`,
        };
      }
      this.repos.fileLocks.release(existing.id);
    }

    let baseBlobHash = input.baseBlobHash ?? null;
    if (baseBlobHash === null) {
      baseBlobHash = await this.captureBaseBlob(input.rootPath, relPath);
    }
    const ttl = input.leaseMs ?? this.defaultLeaseTtl;
    const result = this.repos.fileLocks.tryAcquire({
      projectId: input.projectId,
      ticketId: input.ticketId,
      relPath,
      holderProfileId: input.holderProfileId,
      leaseExpiresAt: at + ttl,
      baseBlobHash,
      handoverRef: input.handoverRef ?? null,
      at,
    });
    if (!result.acquired) {
      return {
        ok: false,
        reason: "lock_conflict",
        lock: result.lock,
        error: `path ${relPath} is locked by ticket ${result.lock.ticketId}`,
      };
    }
    return { ok: true, lock: result.lock };
  }

  check(projectId: string, relPath: string, requesterTicketId?: string): {
    locked: boolean;
    lock: FileLockRecord | null;
    ownedByRequester: boolean;
  } {
    const normalized = normalizeRepoRelPath(relPath);
    if (!normalized) return { locked: false, lock: null, ownedByRequester: false };
    const lock = this.repos.fileLocks.getByPath(projectId, normalized);
    const active = lock !== null && lock.leaseExpiresAt > Date.now() ? lock : null;
    return {
      locked: active !== null,
      lock: active,
      ownedByRequester: active !== null && active.ticketId === requesterTicketId,
    };
  }

  release(lockId: string): FileLockRecord | null {
    return this.repos.fileLocks.release(lockId);
  }

  releaseByTicket(ticketId: string): FileLockRecord[] {
    return this.repos.fileLocks.deleteByTicket(ticketId);
  }

  renew(lockId: string, input: { leaseMs?: number; at?: number } = {}): FileLockRecord | null {
    const at = input.at ?? Date.now();
    const leaseMs = input.leaseMs ?? this.defaultLeaseTtl;
    return this.repos.fileLocks.renew(lockId, at + leaseMs);
  }

  /** Update-ref a pinned blob ref under `refs/noodlecup/handovers/<handoverId>`. */
  async pinHandoverBase(
    rootPath: string,
    handoverId: string,
    blobHash: string,
  ): Promise<{ ok: true; ref: string } | { ok: false; error: string }> {
    const safe = String(handoverId ?? "");
    if (!safe || safe.includes("/") || safe.includes("..") || /[\s~^:?*[\\\u0000-\u001f\u007f]/.test(safe)) {
      return { ok: false, error: "invalid handover id" };
    }
    if (!/^[0-9a-f]{40,64}$/i.test(blobHash)) return { ok: false, error: "invalid blob hash" };
    if (!rootPath) return { ok: false, error: "missing project root" };
    const ref = `refs/noodlecup/handovers/${safe}`;
    const res = await runGit(["-C", rootPath, "update-ref", ref, blobHash], rootPath);
    if (!res.ok) return { ok: false, error: res.stderr || "git update-ref failed" };
    return { ok: true, ref };
  }

  /** Delete a pinned handover ref. Missing refs are treated as already clean. */
  async deleteHandoverRef(rootPath: string, refOrId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!rootPath) return { ok: false, error: "missing project root" };
    const raw = String(refOrId ?? "");
    if (!raw) return { ok: false, error: "invalid handover ref" };
    const ref = raw.startsWith("refs/") ? raw : `refs/noodlecup/handovers/${raw}`;
    if (!ref.startsWith("refs/noodlecup/handovers/") || ref.includes("..") || /[\s~^:?*[\\\u0000-\u001f\u007f]/.test(ref)) {
      return { ok: false, error: "refusing to delete non-handover ref" };
    }
    const res = await runGit(["-C", rootPath, "update-ref", "-d", ref], rootPath);
    if (!res.ok && !/not a valid ref|unable to resolve|no such ref/i.test(res.stderr)) {
      return { ok: false, error: res.stderr || "git update-ref -d failed" };
    }
    return { ok: true };
  }
}
