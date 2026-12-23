import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb, type Repositories } from "@noodlecup/db";
import { LeaseWatchdog } from "./lease-watchdog.js";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "nc-watchdog-"));
  dirs.push(dir);
  const repos: Repositories = createRepositories(openDb(":memory:"));
  const project = repos.projects.create({ name: "P", rootPath: dir });
  const ticket = repos.tickets.create({ projectId: project.id, task: "Work", type: "feature" });
  return { dir, repos, project, ticket };
}

describe("LeaseWatchdog", () => {
  it("force-releases expired locks, appends lease_timeout, blocks ticket, emits lock updates", () => {
    const { repos, project, ticket } = setup();
    const lockRes = repos.fileLocks.tryAcquire({
      projectId: project.id,
      ticketId: ticket.id,
      relPath: "file.txt",
      holderProfileId: "p",
      leaseExpiresAt: 1000,
      at: 0,
    });
    expect(lockRes.acquired).toBe(true);

    const updates: Array<{ projectId: string; count: number }> = [];
    const ticketUpdates: string[] = [];
    const watchdog = new LeaseWatchdog(repos, {
      onLockUpdate: (pid, locks) => updates.push({ projectId: pid, count: locks.length }),
      onTicketUpdate: (t) => ticketUpdates.push(t.id),
    });
    const result = watchdog.sweep(500);
    expect(result.releasedLocks).toEqual([]);
    expect(result.blockedTickets).toEqual([]);

    const swept = watchdog.sweep(2000);
    expect(swept.releasedLocks).toHaveLength(1);
    expect(swept.releasedLocks[0]).toMatchObject({ id: lockRes.acquired ? lockRes.lock.id : "", relPath: "file.txt" });
    expect(repos.fileLocks.getByPath(project.id, "file.txt")).toBeNull();
    expect(swept.blockedTickets).toHaveLength(1);
    const blocked = repos.tickets.get(ticket.id)!;
    expect(blocked.status).toBe("blocked");
    expect(blocked.blockers).toContain("Lease timeout");
    expect(blocked.blockers).toContain("file.txt");
    expect(ticketUpdates).toEqual([ticket.id]);
    expect(updates).toEqual([{ projectId: project.id, count: 0 }]);

    const steps = repos.ticketSteps.listByTicket(ticket.id);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      actorId: "local-user",
      role: "orchestrator",
      kind: "lease_timeout",
      summary: expect.stringContaining("Lease expired for file.txt"),
    });
    expect(steps[0]!.payload).toMatchObject({ relPath: "file.txt", lockId: lockRes.acquired ? lockRes.lock.id : "" });

    // Idempotent after lock is gone: no duplicate blocked ticket output.
    expect(watchdog.sweep(3000)).toEqual({ releasedLocks: [], timedOutTickets: [], blockedTickets: [] });
  });

  it("expires ticket leases: clears lease, records timeout, blocks, and dedupes blocked tickets", () => {
    const { repos, project, ticket } = setup();
    repos.tickets.setLease(ticket.id, "worker-1", 1000);
    const lock = repos.fileLocks.tryAcquire({
      projectId: project.id,
      ticketId: ticket.id,
      relPath: "other.txt",
      holderProfileId: "p",
      leaseExpiresAt: 1000,
      at: 0,
    });
    const watchdog = new LeaseWatchdog(repos, { config: { leaseHeartbeatMs: 100, leaseMissedBeatsLimit: 2 } });
    expect(watchdog.getConfig().leaseHeartbeatMs).toBe(100);
    const result = watchdog.sweep(1000);
    expect(result.releasedLocks).toHaveLength(1);
    expect(result.timedOutTickets).toHaveLength(1);
    expect(result.timedOutTickets[0]!.leaseHolderId).toBeNull();
    expect(result.timedOutTickets[0]!.leaseExpiresAt).toBeNull();
    expect(result.blockedTickets).toHaveLength(1);
    expect(result.blockedTickets[0]!.id).toBe(ticket.id);
    expect(lock.acquired).toBe(true);
    expect(repos.tickets.get(ticket.id)!.status).toBe("blocked");
    const steps = repos.ticketSteps.listByTicket(ticket.id);
    expect(steps.filter((s) => s.kind === "lease_timeout")).toHaveLength(2);
    expect(steps.some((s) => s.summary.includes("ticket lease expired"))).toBe(true);
    expect(steps.some((s) => s.summary.includes("expired for other.txt"))).toBe(true);
  });

  it("forceReleaseLock records lock_force_released and notifies listeners", () => {
    const { repos, project, ticket } = setup();
    const updates: number[] = [];
    const watchdog = new LeaseWatchdog(repos, {
      onLockUpdate: (_pid, locks) => updates.push(locks.length),
    });
    const acquired = repos.fileLocks.tryAcquire({
      projectId: project.id,
      ticketId: ticket.id,
      relPath: "a.txt",
      holderProfileId: "p",
      leaseExpiresAt: 10_000,
      at: 0,
    });
    const lockId = acquired.acquired ? acquired.lock.id : "";
    expect(watchdog.forceReleaseLock("missing")).toBeNull();
    const released = watchdog.forceReleaseLock(lockId, { actorId: "human-1" });
    expect(released?.id).toBe(lockId);
    expect(repos.fileLocks.get(lockId)).toBeNull();
    expect(updates).toEqual([0]);
    const steps = repos.ticketSteps.listByTicket(ticket.id);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      actorId: "human-1",
      role: "user",
      kind: "lock_force_released",
      summary: expect.stringContaining("a.txt"),
    });
  });

  it("start/stop sweeps on interval and stops cleanly", () => {
    vi.useFakeTimers();
    const { repos, project, ticket } = setup();
    const acquired = repos.fileLocks.tryAcquire({
      projectId: project.id,
      ticketId: ticket.id,
      relPath: "timer.txt",
      holderProfileId: "p",
      leaseExpiresAt: 5000,
      at: 0,
    });
    expect(acquired.acquired).toBe(true);
    const watchdog = new LeaseWatchdog(repos, { intervalMs: 100, now: () => 10_000 });
    watchdog.start();
    watchdog.start(); // idempotent
    vi.advanceTimersByTime(100);
    expect(repos.fileLocks.getByPath(project.id, "timer.txt")).toBeNull();
    expect(repos.tickets.get(ticket.id)!.status).toBe("blocked");
    watchdog.stop();

    // After stop, an expired lock is no longer swept.
    const t2 = repos.tickets.create({ projectId: project.id, task: "Two", type: "feature" });
    repos.fileLocks.tryAcquire({
      projectId: project.id,
      ticketId: t2.id,
      relPath: "after-stop.txt",
      holderProfileId: "p",
      leaseExpiresAt: 5000,
      at: 0,
    });
    vi.advanceTimersByTime(500);
    expect(repos.fileLocks.getByPath(project.id, "after-stop.txt")).not.toBeNull();
  });
});
