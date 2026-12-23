import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { CheckpointLockedError, CheckpointService } from "./checkpoint-service.js";
import { SwitchEngine } from "./switch-engine.js";

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "nc-ckpt-"));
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
  writeFileSync(join(dir, "a.txt"), "v1\n");
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "init");
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("CheckpointService", () => {
  it("captures hidden refs without touching refs/heads or the user's index", async () => {
    const root = makeRepo();
    const service = new CheckpointService();
    const headBefore = git(root, "rev-parse", "HEAD");
    const refsBefore = git(root, "for-each-ref", "--format=%(refname)", "refs/heads");

    // Stage one edit in the user's real index and leave another unstaged.
    writeFileSync(join(root, "a.txt"), "staged\n");
    git(root, "add", "a.txt");
    writeFileSync(join(root, "b.txt"), "untracked\n");
    const indexBefore = git(root, "diff", "--cached", "--name-only");

    const ckpt = await service.capture(root, "thr_1");
    expect(ckpt.ref).toBe("refs/noodlecup/checkpoints/thr_1/turn/1");
    expect(ckpt.turn).toBe(1);
    expect(ckpt.treeHash).toMatch(/^[0-9a-f]{40,64}$/);

    // Real branch HEAD, refs/heads, and staged index must be untouched.
    expect(git(root, "rev-parse", "HEAD")).toBe(headBefore);
    expect(git(root, "for-each-ref", "--format=%(refname)", "refs/heads")).toBe(refsBefore);
    expect(git(root, "diff", "--cached", "--name-only")).toBe(indexBefore);
    expect(await service.list(root, "thr_1")).toHaveLength(1);
  });

  it("restores working-tree files, removes files absent from snapshot, and blocks when locked", async () => {
    const root = makeRepo();
    const db = openDb(":memory:");
    try {
      const repos = createRepositories(db);
      const project = repos.projects.create({ name: "P", rootPath: root });
      const ticket = repos.tickets.create({ projectId: project.id, task: "T", type: "feature" });
      const switches = new SwitchEngine(repos);
      const service = new CheckpointService(repos);

      await service.capture(root, "thr_2");
      writeFileSync(join(root, "a.txt"), "changed\n");
      writeFileSync(join(root, "extra.txt"), "new file\n");

      const lockRes = await switches.acquire({
        projectId: project.id,
        ticketId: ticket.id,
        holderProfileId: "prof-1",
        relPath: "a.txt",
        rootPath: root,
      });
      expect(lockRes.ok).toBe(true);
      if (!lockRes.ok) return;

      await expect(
        service.restore(root, "thr_2", 1, { projectId: project.id }),
      ).rejects.toBeInstanceOf(CheckpointLockedError);

      switches.release(lockRes.lock.id);
      await service.restore(root, "thr_2", 1, { projectId: project.id });
      expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("v1\n");
      expect(existsSync(join(root, "extra.txt"))).toBe(false);
    } finally {
      db.close();
    }
  });

  it("prunes oldest refs beyond keepPerThread without touching refs/heads", async () => {
    const root = makeRepo();
    const service = new CheckpointService(null, { checkpointsKeepPerThread: 2 });
    await service.captureAndPrune(root, "thr_3");
    writeFileSync(join(root, "a.txt"), "v2\n");
    await service.captureAndPrune(root, "thr_3");
    writeFileSync(join(root, "a.txt"), "v3\n");
    const res = await service.captureAndPrune(root, "thr_3");

    expect(res.deleted).toEqual(["refs/noodlecup/checkpoints/thr_3/turn/1"]);
    expect(res.kept.map((c) => c.turn)).toEqual([2, 3]);
    expect(git(root, "for-each-ref", "--format=%(refname)", "refs/heads")).toBe("refs/heads/main");
  });
});
