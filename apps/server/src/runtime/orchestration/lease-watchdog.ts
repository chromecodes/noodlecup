import type { FileLockRecord, TicketRecord } from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import { resolveOrchestrationConfig, type OrchestrationConfig } from "./config.js";

export interface LeaseWatchdogOptions {
  config?: Partial<OrchestrationConfig> | OrchestrationConfig;
  /** Override sweep interval; defaults to `config.leaseHeartbeatMs` (15s). */
  intervalMs?: number;
  now?: () => number;
  onLockUpdate?: (projectId: string, locks: FileLockRecord[]) => void;
  onTicketUpdate?: (ticket: TicketRecord) => void;
}

export interface LeaseSweepResult {
  releasedLocks: FileLockRecord[];
  timedOutTickets: TicketRecord[];
  blockedTickets: TicketRecord[];
}

function appendBlockers(existing: string | null, addition: string): string {
  const base = (existing ?? "").trim();
  if (!base) return addition;
  if (base.includes(addition)) return base;
  return `${base}; ${addition}`;
}

/**
 * Periodic lease sweeper (blueprint §5.5): expired file locks and ticket
 * leases are force-released, a `lease_timeout` step is appended, and the
 * owning ticket is marked `blocked` — never silently reassigned.
 */
export class LeaseWatchdog {
  private readonly config: OrchestrationConfig;
  private readonly intervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly repos: Repositories,
    private readonly opts: LeaseWatchdogOptions = {},
  ) {
    this.config = resolveOrchestrationConfig(opts.config ?? {});
    this.intervalMs = Math.max(1, opts.intervalMs ?? this.config.leaseHeartbeatMs);
  }

  getConfig(): OrchestrationConfig {
    return this.config;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private markBlocked(ticketId: string, reason: string, out: Set<string>): TicketRecord | null {
    const ticket = this.repos.tickets.get(ticketId);
    if (!ticket) return null;
    if (ticket.status === "done" || ticket.status === "failed") return ticket;
    if (ticket.status === "blocked") {
      // Already escalated: append the new blocker text without re-adding a step.
      if (!(ticket.blockers ?? "").includes(reason)) {
        const patched = this.repos.tickets.update(ticketId, {
          blockers: appendBlockers(ticket.blockers, reason),
        });
        if (patched) this.opts.onTicketUpdate?.(patched);
        return patched ?? ticket;
      }
      return ticket;
    }
    const next = this.repos.tickets.update(ticketId, {
      status: "blocked",
      blockers: appendBlockers(ticket.blockers, reason),
    });
    if (next) {
      this.opts.onTicketUpdate?.(next);
      out.add(next.id);
    }
    return next;
  }

  /** One sweep over expired locks and ticket leases. Synchronous + deterministic. */
  sweep(now = this.now()): LeaseSweepResult {
    const releasedLocks: FileLockRecord[] = [];
    const timedOutTickets: TicketRecord[] = [];
    const blockedTickets: TicketRecord[] = [];
    const blockedIds = new Set<string>();
    const touchedProjects = new Set<string>();

    for (const lock of this.repos.fileLocks.listExpired(now)) {
      const released = this.repos.fileLocks.release(lock.id);
      if (!released) continue;
      releasedLocks.push(released);
      touchedProjects.add(released.projectId);
      this.repos.ticketSteps.append({
        ticketId: released.ticketId,
        actorId: "local-user",
        role: "orchestrator",
        kind: "lease_timeout",
        summary: `Lease expired for ${released.relPath}; lock force-released`,
        payload: {
          lockId: released.id,
          relPath: released.relPath,
          holderProfileId: released.holderProfileId,
          leaseExpiresAt: released.leaseExpiresAt,
        },
      });
      const blocked = this.markBlocked(
        released.ticketId,
        `Lease timeout: file lock on ${released.relPath} expired`,
        blockedIds,
      );
      if (blocked) blockedTickets.push(blocked);
    }

    for (const ticket of this.repos.tickets.listWithExpiredLeases(now)) {
      // Clearing the lease first guarantees this timeout is handled once.
      this.repos.tickets.setLease(ticket.id, null, null);
      const fresh = this.repos.tickets.get(ticket.id);
      if (fresh) timedOutTickets.push(fresh);
      this.repos.ticketSteps.append({
        ticketId: ticket.id,
        actorId: "local-user",
        role: "orchestrator",
        kind: "lease_timeout",
        summary: "Lease timeout: ticket lease expired",
        payload: { ticketId: ticket.id, previousHolder: ticket.leaseHolderId, leaseExpiresAt: ticket.leaseExpiresAt },
      });
      const blocked = this.markBlocked(
        ticket.id,
        "Lease timeout: ticket lease expired",
        blockedIds,
      );
      if (blocked) blockedTickets.push(blocked);
    }

    for (const projectId of touchedProjects) {
      this.opts.onLockUpdate?.(projectId, this.repos.fileLocks.listByProject(projectId));
    }
    const uniqueBlocked = [...new Map(blockedTickets.map((t) => [t.id, t])).values()];
    return { releasedLocks, timedOutTickets, blockedTickets: uniqueBlocked };
  }

  /** Human/API force-release of one lock; records `lock_force_released`. */
  forceReleaseLock(lockId: string, opts: { actorId?: string } = {}): FileLockRecord | null {
    const released = this.repos.fileLocks.release(lockId);
    if (!released) return null;
    const actorId = opts.actorId ?? "local-user";
    this.repos.ticketSteps.append({
      ticketId: released.ticketId,
      actorId,
      role: actorId === "local-user" ? "orchestrator" : "user",
      kind: "lock_force_released",
      summary: `Force-released lock on ${released.relPath}`,
      payload: {
        lockId: released.id,
        relPath: released.relPath,
        holderProfileId: released.holderProfileId,
        ticketId: released.ticketId,
      },
    });
    this.opts.onLockUpdate?.(released.projectId, this.repos.fileLocks.listByProject(released.projectId));
    return released;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.sweep();
      } catch {
        /* a transient sweep error must never crash the server */
      }
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
