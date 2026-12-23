import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { SwitchEngine } from "./switch-engine.js";
import { WorktreeHandoff } from "./worktree-handoff.js";

const dirs: string[] = [];
function tempDir(prefix = "nc-wth-"): string {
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
  writeFileSync(join(dir, "src.ts"), "export const v = 1;\n");
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "init");
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("WorktreeHandoff", () => {
  it("promotes a dirty shared-checkout ticket to a worktree and releases its file locks", async () => {
    const root = makeRepo();
    const home = tempDir("nc-wth-home-");
    const db = openDb(":memory:");
    try {
      const repos = createRepositories(db);
      const project = repos.projects.create({ name: "P", rootPath: root });
      const ticket = repos.tickets.create({
        projectId: project.id,
        task: "Big feature",
        type: "feature",
        scope: "src.ts",
      });
      const switches = new SwitchEngine(repos);
      const lock = await switches.acquire({
        projectId: project.id,
        ticketId: ticket.id,
        holderProfileId: "prof-1",
        relPath: "src.ts",
        rootPath: root,
      });
      expect(lock.ok).toBe(true);
      writeFileSync(join(root, "src.ts"), "export const v = 2;\n");

      const handoff = new WorktreeHandoff(repos, { home });
      const res = await handoff.promote(ticket.id, { branchName: "feat/big" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.branchName).toBe("feat/big");
      expect(res.releasedLocks).toBe(1);
      expect(res.copiedFiles).toEqual(["src.ts"]);
      expect(existsSync(res.worktreePath)).toBe(true);
      expect(readFileSync(join(res.worktreePath, "src.ts"), "utf8")).toBe("export const v = 2;\n");
      expect(repos.fileLocks.listByTicket(ticket.id)).toHaveLength(0);
      expect(repos.tickets.get(ticket.id)?.workspaceMode).toBe("worktree");
      expect(repos.tickets.get(ticket.id)?.branchName).toBe("feat/big");
      expect(repos.ticketSteps.listByTicket(ticket.id).some((s) => s.kind === "worktree_handoff")).toBe(true);

      // Re-promoting an already-promoted ticket returns 409.
      const dup = await handoff.promote(ticket.id);
      expect(dup.ok).toBe(false);
      if (!dup.ok) expect(dup.statusCode).toBe(409);
    } finally {
      db.close();
    }
  });

  it("rejects docs, research, and non-git projects cleanly", async () => {
    const root = makeRepo();
    const nonGit = tempDir("nc-wth-nongit-");
    const home = tempDir("nc-wth-home2-");
    const db = openDb(":memory:");
    try {
      const repos = createRepositories(db);
      const gitProj = repos.projects.create({ name: "G", rootPath: root });
      const plainProj = repos.projects.create({ name: "N", rootPath: nonGit });
      const docTicket = repos.tickets.create({ projectId: gitProj.id, task: "Docs", type: "docs" });
      const resTicket = repos.tickets.create({ projectId: gitProj.id, task: "Research", type: "research" });
      const plainTicket = repos.tickets.create({ projectId: plainProj.id, task: "Code", type: "feature" });
      const handoff = new WorktreeHandoff(repos, { home });

      const r1 = await handoff.promote(docTicket.id);
      expect(r1.ok).toBe(false);
      if (!r1.ok) expect(r1.statusCode).toBe(400);

      const r2 = await handoff.promote(resTicket.id);
      expect(r2.ok).toBe(false);
      if (!r2.ok) expect(r2.statusCode).toBe(400);

      const r3 = await handoff.promote(plainTicket.id);
      expect(r3.ok).toBe(false);
      if (!r3.ok) expect(r3.statusCode).toBe(400);
    } finally {
      db.close();
    }
  });
});
