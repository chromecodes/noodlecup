import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb, type Repositories } from "@noodlecup/db";
import { DiffGuard } from "./diff-guard.js";
import { SwitchEngine } from "./switch-engine.js";

const dirs: string[] = [];
function tempDir(prefix = "nc-diffguard-"): string {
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
  writeFileSync(join(dir, "file.txt"), "base\n");
  writeFileSync(join(dir, "free.txt"), "free\n");
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "init");
  return dir;
}
function setup() {
  const root = makeRepo();
  const repos: Repositories = createRepositories(openDb(":memory:"));
  const project = repos.projects.create({ name: "P", rootPath: root });
  const ticketA = repos.tickets.create({ projectId: project.id, task: "A", type: "feature" });
  const ticketB = repos.tickets.create({ projectId: project.id, task: "B", type: "feature" });
  const switches = new SwitchEngine(repos);
  const guard = new DiffGuard(repos);
  return { root, repos, project, ticketA, ticketB, switches, guard };
}
async function lock(root: string, switches: SwitchEngine, projectId: string, ticketId: string, relPath: string) {
  const res = await switches.acquire({
    projectId,
    ticketId,
    relPath,
    holderProfileId: "profile-holder",
    rootPath: root,
  });
  if (!res.ok) throw new Error(res.error);
  return res.lock;
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("DiffGuard", () => {
  it("quarantines uncoordinated edits to another ticket's locked file and restores baseline", async () => {
    const { root, repos, project, ticketB, switches, guard } = setup();
    const lockB = await lock(root, switches, project.id, ticketB.id, "file.txt");
    guard.captureBaseline("thread-1", root, { projectId: project.id });
    expect(guard.hasBaseline("thread-1")).toBe(true);

    writeFileSync(join(root, "file.txt"), "rogue edit\n");
    writeFileSync(join(root, "free.txt"), "free changed\n");
    writeFileSync(join(root, "new-locked.txt"), "unexpected\n");

    const result = await guard.checkAfterTurn({
      threadId: "thread-1",
      projectId: project.id,
      rootPath: root,
      ticketId: null,
      actorId: "actor-1",
    });
    expect(result.changed).toEqual(["file.txt", "free.txt", "new-locked.txt"]);
    expect(result.restored).toEqual(["file.txt"]);
    expect(result.quarantined).toHaveLength(1);
    expect(result.quarantined[0]).toMatchObject({
      projectId: project.id,
      ticketId: ticketB.id,
      relPath: "file.txt",
      tempContent: "rogue edit\n",
      status: "pending",
      baseBlobHash: lockB.baseBlobHash,
      actorId: "actor-1",
    });
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("base\n");
    expect(readFileSync(join(root, "free.txt"), "utf8")).toBe("free changed\n");
    // Baseline is consumed once.
    expect(guard.hasBaseline("thread-1")).toBe(false);
    const steps = repos.ticketSteps.listByTicket(ticketB.id);
    expect(steps.some((s) => s.kind === "handover" && s.summary.includes("Quarantined"))).toBe(true);
    // Quarantine handover is pending with pinned base ref.
    expect(result.quarantined[0]!.handoverRef).toMatch(/^refs\/noodlecup\/handovers\//);
  });

  it("allows the lock holder's own edits and ignores unlocked changes", async () => {
    const { root, project, ticketA, switches, guard } = setup();
    await lock(root, switches, project.id, ticketA.id, "file.txt");
    guard.captureBaseline("thread-owned", root, { projectId: project.id });
    writeFileSync(join(root, "file.txt"), "coordinated\n");
    writeFileSync(join(root, "free.txt"), "free changed\n");
    const result = await guard.checkAfterTurn({
      threadId: "thread-owned",
      projectId: project.id,
      rootPath: root,
      ticketId: ticketA.id,
    });
    expect(result.changed).toEqual(["file.txt", "free.txt"]);
    expect(result.quarantined).toEqual([]);
    expect(result.restored).toEqual([]);
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("coordinated\n");
  });

  it("restores from HEAD/base when no locked baseline bytes exist and removes rogue new files", async () => {
    const { root, project, ticketA, ticketB, switches, guard } = setup();
    guard.captureBaseline("thread-2", root, { projectId: project.id });
    // Locks acquired AFTER baseline: no lockedContents entry is captured.
    await lock(root, switches, project.id, ticketB.id, "file.txt");
    const lockNew = await lock(root, switches, project.id, ticketA.id, "unlocked-dir/new.txt");
    expect(lockNew.baseBlobHash).toBeNull(); // file did not exist at lock time
    writeFileSync(join(root, "file.txt"), "rogue\n");
    mkdirSync(join(root, "unlocked-dir"), { recursive: true });
    writeFileSync(join(root, "unlocked-dir/new.txt"), "rogue new\n");

    const result = await guard.checkAfterTurn({
      threadId: "thread-2",
      projectId: project.id,
      rootPath: root,
    });
    expect(result.changed).toEqual(["file.txt", "unlocked-dir/new.txt"]);
    expect(result.restored).toEqual(["file.txt", "unlocked-dir/new.txt"]);
    expect(result.quarantined).toHaveLength(2);
    // Pre-existing file restored from pinned base blob.
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("base\n");
    // New file not in baseline was removed by restore.
    expect(existsSync(join(root, "unlocked-dir/new.txt"))).toBe(false);
    const rogueNew = result.quarantined.find((h) => h.relPath === "unlocked-dir/new.txt");
    expect(rogueNew?.tempContent).toBe("rogue new\n");
  });

  it("no-ops without a baseline or root path and discards baselines explicitly", async () => {
    const { guard, project } = setup();
    expect(await guard.checkAfterTurn({ threadId: "missing", projectId: project.id })).toEqual({
      changed: [],
      quarantined: [],
      restored: [],
    });
    guard.captureBaseline("t-discard", tempDir(), { projectId: project.id });
    guard.discardBaseline("t-discard");
    expect(guard.hasBaseline("t-discard")).toBe(false);
  });
});
