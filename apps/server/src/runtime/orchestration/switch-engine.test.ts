import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb, type Repositories } from "@noodlecup/db";
import { normalizeRepoRelPath, SwitchEngine } from "./switch-engine.js";

const dirs: string[] = [];
function tempDir(prefix = "nc-switch-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}
function makeRepo(): string {
  const dir = tempDir();
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "config", "user.email", "test@test.local");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "a.txt"), "base a\n");
  writeFileSync(join(dir, "b.txt"), "base b\n");
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "init");
  return dir;
}
function setup() {
  const root = makeRepo();
  const db = openDb(":memory:");
  const repos = createRepositories(db);
  const project = repos.projects.create({ name: "P", rootPath: root });
  const ticketA = repos.tickets.create({ projectId: project.id, task: "A", type: "feature" });
  const ticketB = repos.tickets.create({ projectId: project.id, task: "B", type: "feature" });
  const engine = new SwitchEngine(repos, { leaseHeartbeatMs: 1000, leaseMissedBeatsLimit: 2 });
  return { root, db, repos, project, ticketA, ticketB, engine };
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("normalizeRepoRelPath", () => {
  it("normalizes safe relative paths and rejects traversal/absolute/empty", () => {
    expect(normalizeRepoRelPath("src//a.ts")).toBe("src/a.ts");
    expect(normalizeRepoRelPath("./src\\a.ts")).toBe("src/a.ts");
    expect(normalizeRepoRelPath("docs/guide.md")).toBe("docs/guide.md");
    for (const bad of ["", "   ", "/etc/passwd", "C:/x", "../x", "a/../../b", "../a/../b", ".", "..", "a\u0000b"]) {
      expect(normalizeRepoRelPath(bad), bad).toBeNull();
    }
  });
});

describe("SwitchEngine", () => {
  it("captures base blob via git hash-object -w and pins a durable handover ref", async () => {
    const { repos, project, ticketA, root, engine } = setup();
    const blob = await engine.captureBaseBlob(root, "a.txt");
    expect(blob).toMatch(/^[0-9a-f]{40,64}$/);
    expect(git(root, "cat-file", "blob", blob!)).toBe("base a");
    expect(await engine.captureBaseBlob(root, "missing.txt")).toBeNull();
    expect(await engine.captureBaseBlob(null, "a.txt")).toBeNull();

    const pinned = await engine.pinHandoverBase(root, "handover-1", blob!);
    expect(pinned).toEqual({ ok: true, ref: "refs/noodlecup/handovers/handover-1" });
    expect(git(root, "rev-parse", "refs/noodlecup/handovers/handover-1")).toBe(blob);
    // Survives git gc (ref keeps the blob reachable).
    git(root, "gc", "--prune=now", "--quiet");
    expect(git(root, "cat-file", "blob", blob!)).toBe("base a");
    // Invalid ids/hashes rejected.
    expect((await engine.pinHandoverBase(root, "../evil", blob!)).ok).toBe(false);
    expect((await engine.pinHandoverBase(root, "ok", "nope")).ok).toBe(false);
    // Delete only handover refs; invalid targets refused.
    expect(await engine.deleteHandoverRef(root, "refs/noodlecup/handovers/handover-1")).toEqual({ ok: true });
    expect((await engine.deleteHandoverRef(root, "refs/heads/main")).ok).toBe(false);
    expect(await engine.deleteHandoverRef(root, "handover-1")).toEqual({ ok: true });
    void repos; void project; void ticketA;
  });

  it("acquires atomically, conflicts with other tickets, reclaims expired locks", async () => {
    const { repos, project, ticketA, ticketB, root, engine } = setup();
    const at = 1_000_000;
    const first = await engine.acquire({
      projectId: project.id,
      ticketId: ticketA.id,
      relPath: "a.txt",
      holderProfileId: "profile-a",
      rootPath: root,
      at,
      leaseMs: 5000,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.lock.baseBlobHash).toMatch(/^[0-9a-f]{40,64}$/);
    expect(first.lock.leaseExpiresAt).toBe(at + 5000);

    const conflict = await engine.acquire({
      projectId: project.id,
      ticketId: ticketB.id,
      relPath: "a.txt",
      holderProfileId: "profile-b",
      rootPath: root,
      at: at + 1000,
      leaseMs: 5000,
    });
    expect(conflict).toMatchObject({ ok: false, reason: "lock_conflict" });
    if (!conflict.ok) expect(conflict.lock?.id).toBe(first.lock.id);

    // Re-acquiring by same ticket refreshes instead of conflicting.
    const refreshed = await engine.acquire({
      projectId: project.id,
      ticketId: ticketA.id,
      relPath: "a.txt",
      holderProfileId: "profile-a",
      rootPath: root,
      at: at + 2000,
      leaseMs: 5000,
    });
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) expect(refreshed.lock.id).toBe(first.lock.id);

    // Expired lock can be reclaimed by another ticket.
    const reclaimed = await engine.acquire({
      projectId: project.id,
      ticketId: ticketB.id,
      relPath: "a.txt",
      holderProfileId: "profile-b",
      rootPath: root,
      at: at + 10_000,
      leaseMs: 5000,
    });
    expect(reclaimed.ok).toBe(true);
    if (reclaimed.ok) {
      expect(reclaimed.lock.ticketId).toBe(ticketB.id);
      expect(reclaimed.lock.id).toBe(first.lock.id);
    }
    expect(repos.fileLocks.listByProject(project.id)).toHaveLength(1);
  });

  it("enforces single-lock-per-ticket and reclaims expired sibling locks", async () => {
    const { repos, project, ticketA, ticketB, root, engine } = setup();
    const at = 2_000_000;
    const a = await engine.acquire({
      projectId: project.id,
      ticketId: ticketA.id,
      relPath: "a.txt",
      holderProfileId: "p",
      rootPath: root,
      at,
      leaseMs: 1000,
    });
    expect(a.ok).toBe(true);
    const second = await engine.acquire({
      projectId: project.id,
      ticketId: ticketA.id,
      relPath: "b.txt",
      holderProfileId: "p",
      rootPath: root,
      at: at + 100,
      leaseMs: 1000,
    });
    expect(second).toMatchObject({ ok: false, reason: "single_lock_per_ticket" });
    if (!second.ok) expect(second.error).toContain("a.txt");

    // Once the first lock expires, the ticket can acquire a different path.
    const afterExpiry = await engine.acquire({
      projectId: project.id,
      ticketId: ticketA.id,
      relPath: "b.txt",
      holderProfileId: "p",
      rootPath: root,
      at: at + 5000,
      leaseMs: 1000,
    });
    expect(afterExpiry.ok).toBe(true);
    expect(repos.fileLocks.listByTicket(ticketA.id).map((l) => l.relPath)).toEqual(["b.txt"]);
    expect(ticketB.id).toBeTruthy();
  });

  it("validates inputs, checks ownership, renews, releases, and releases by ticket", async () => {
    const { repos, project, ticketA, root, engine } = setup();
    expect(await engine.acquire({
      projectId: project.id, ticketId: ticketA.id, relPath: "/abs", holderProfileId: "p", rootPath: root,
    })).toMatchObject({ ok: false, reason: "invalid_path" });
    expect(await engine.acquire({
      projectId: project.id, ticketId: "missing", relPath: "a.txt", holderProfileId: "p", rootPath: root,
    })).toMatchObject({ ok: false, reason: "missing_ticket" });
    const otherProject = repos.projects.create({ name: "Other", rootPath: tempDir() });
    expect(await engine.acquire({
      projectId: otherProject.id, ticketId: ticketA.id, relPath: "a.txt", holderProfileId: "p", rootPath: root,
    })).toMatchObject({ ok: false, reason: "project_mismatch" });

    const acquired = await engine.acquire({
      projectId: project.id, ticketId: ticketA.id, relPath: "a.txt", holderProfileId: "p", rootPath: root,
    });
    expect(acquired.ok).toBe(true);
    if (!acquired.ok) return;
    expect(engine.check(project.id, "a.txt", ticketA.id)).toMatchObject({
      locked: true,
      ownedByRequester: true,
      lock: { id: acquired.lock.id },
    });
    expect(engine.check(project.id, "a.txt", "another-ticket")).toMatchObject({
      locked: true,
      ownedByRequester: false,
    });
    expect(engine.check(project.id, "/abs", ticketA.id)).toEqual({ locked: false, lock: null, ownedByRequester: false });

    const renewed = engine.renew(acquired.lock.id, { leaseMs: 9999, at: 123 });
    expect(renewed?.leaseExpiresAt).toBe(10_122);
    expect(engine.release("missing")).toBeNull();
    expect(engine.release(acquired.lock.id)?.id).toBe(acquired.lock.id);
    expect(engine.releaseByTicket(ticketA.id)).toEqual([]);

    await engine.acquire({
      projectId: project.id, ticketId: ticketA.id, relPath: "b.txt", holderProfileId: "p", rootPath: root,
    });
    expect(engine.releaseByTicket(ticketA.id)).toHaveLength(1);
    expect(repos.fileLocks.listByTicket(ticketA.id)).toEqual([]);
  });
});
