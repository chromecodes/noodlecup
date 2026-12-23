import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb, type Repositories } from "@noodlecup/db";
import { HandoverEngine } from "./handover-engine.js";

const dirs: string[] = [];
function tempDir(prefix = "nc-handover-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}
function makeRepoWith(files: Record<string, string>): string {
  const dir = tempDir();
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "config", "user.email", "test@test.local");
  git(dir, "config", "user.name", "Test");
  for (const [rel, content] of Object.entries(files)) writeFileSync(join(dir, rel), content);
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "init");
  return dir;
}
function setup(files: Record<string, string> = { "file.txt": "line1\nline2\nline3\n" }) {
  const root = makeRepoWith(files);
  const db = openDb(":memory:");
  const repos: Repositories = createRepositories(db);
  const project = repos.projects.create({ name: "P", rootPath: root });
  const ticket = repos.tickets.create({ projectId: project.id, task: "Edit", type: "feature" });
  const engine = new HandoverEngine(repos, { handoverPruneAfterDays: 7 });
  return { root, repos, project, ticket, engine };
}
function refExists(root: string, ref: string): boolean {
  const out = git(root, "for-each-ref", "--format=%(refname)", ref);
  return out.split(/\r?\n/).includes(ref);
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("HandoverEngine", () => {
  it("applies a clean 3-way merge, pins base ref while in-flight, and cleans up on apply", async () => {
    const { root, repos, project, ticket, engine } = setup();
    // Ours changes line 1; theirs changes line 3: non-overlapping => clean merge.
    writeFileSync(join(root, "file.txt"), "LINE1\nline2\nline3\n");
    const handover = await engine.handleContendedEdit({
      projectId: project.id,
      ticketId: ticket.id,
      rootPath: root,
      relPath: "file.txt",
      tempContent: "line1\nline2\nLINE3\n",
    });
    expect(handover).toMatchObject({
      status: "applied",
      relPath: "file.txt",
      tempContent: "line1\nline2\nLINE3\n",
      mergedContent: "LINE1\nline2\nLINE3\n",
      conflictSummary: null,
      handoverRef: null,
      actorId: "local-user",
    });
    expect(handover.baseBlobHash).toMatch(/^[0-9a-f]{40,64}$/);
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("LINE1\nline2\nLINE3\n");
    expect(refExists(root, `refs/noodlecup/handovers/${handover.id}`)).toBe(false);
    const steps = repos.ticketSteps.listByTicket(ticket.id);
    expect(steps.some((s) => s.kind === "handover" && s.summary.includes("Clean 3-way merge"))).toBe(true);
    void repos;
  });

  it("surfaces conflict markers on overlapping edits without overwriting the working file", async () => {
    const { root, repos, project, ticket, engine } = setup({ "file.txt": "a\nb\nc\n" });
    writeFileSync(join(root, "file.txt"), "a\nOURS\nc\n");
    const conflict = await engine.handleContendedEdit({
      projectId: project.id,
      ticketId: ticket.id,
      rootPath: root,
      relPath: "file.txt",
      tempContent: "a\nTHEIRS\nc\n",
    });
    expect(conflict.status).toBe("conflict");
    expect(conflict.conflictSummary).toMatch(/Merge conflict in file\.txt/);
    expect(conflict.mergedContent).toContain("<<<<<<<");
    expect(conflict.mergedContent).toContain("=======");
    expect(conflict.mergedContent).toContain(">>>>>>>");
    expect(conflict.mergedContent).toContain("OURS");
    expect(conflict.mergedContent).toContain("THEIRS");
    // Never silent overwrite: working tree still holds ours.
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("a\nOURS\nc\n");
    expect(refExists(root, `refs/noodlecup/handovers/${conflict.id}`)).toBe(true);

    const resolved = await engine.resolve(conflict.id, {
      decision: "apply",
      resolvedContent: "a\nRESOLVED\nc\n",
    });
    expect(resolved).toMatchObject({
      status: "applied",
      mergedContent: "a\nRESOLVED\nc\n",
      conflictSummary: null,
      handoverRef: null,
    });
    expect(resolved?.resolvedAt).toBeGreaterThan(0);
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("a\nRESOLVED\nc\n");
    expect(refExists(root, `refs/noodlecup/handovers/${conflict.id}`)).toBe(false);
    await expect(engine.resolve(conflict.id, { decision: "apply" })).rejects.toThrow("handover already resolved");
  });

  it("reject leaves working tree untouched and missing handover resolves null", async () => {
    const { root, project, ticket, engine } = setup({ "file.txt": "a\nb\nc\n" });
    writeFileSync(join(root, "file.txt"), "OURS\nb\nc\n");
    const conflict = await engine.handleContendedEdit({
      projectId: project.id,
      ticketId: ticket.id,
      rootPath: root,
      relPath: "file.txt",
      tempContent: "THEIRS\nb\nc\n",
    });
    expect(conflict.status).toBe("conflict");
    const rejected = await engine.resolve(conflict.id, { decision: "reject" });
    expect(rejected).toMatchObject({ status: "rejected", handoverRef: null });
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("OURS\nb\nc\n");
    expect(await engine.resolve("missing-id", { decision: "reject" })).toBeNull();
  });

  it("creates pending quarantines without touching disk and prunes resolved handovers by age", async () => {
    const { root, repos, project, ticket, engine } = setup({ "file.txt": "base\n" });
    const pending = await engine.createPendingHandover({
      projectId: project.id,
      ticketId: ticket.id,
      rootPath: root,
      relPath: "file.txt",
      tempContent: "rogue\n",
      stepSummary: "Quarantined",
    });
    expect(pending).toMatchObject({ status: "pending", handoverRef: `refs/noodlecup/handovers/${pending.id}` });
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("base\n");
    expect(refExists(root, pending.handoverRef!)).toBe(true);
    expect(await engine.pruneResolved()).toBe(0);

    const rejected = await engine.resolve(pending.id, { decision: "reject" });
    expect(rejected?.status).toBe("rejected");
    expect(await engine.pruneResolved()).toBe(0); // fresh resolved rows stay
    expect(await engine.pruneResolved({ now: Date.now() + 8 * 86_400_000 })).toBe(1);
    expect(repos.handovers.get(pending.id)).toBeNull();
    expect(existsSync(join(root, "file.txt"))).toBe(true);
  });

  it("handles new files and validates paths", async () => {
    const { root, project, ticket, engine } = setup();
    const created = await engine.handleContendedEdit({
      projectId: project.id,
      ticketId: ticket.id,
      rootPath: root,
      relPath: "sub/new.txt",
      tempContent: "new content\n",
    });
    expect(created.status).toBe("applied");
    expect(created.mergedContent).toBe("new content\n");
    expect(readFileSync(join(root, "sub/new.txt"), "utf8")).toBe("new content\n");
    await expect(engine.handleContendedEdit({
      projectId: project.id,
      ticketId: ticket.id,
      rootPath: root,
      relPath: "../escape.txt",
      tempContent: "x",
    })).rejects.toThrow("invalid relative path");
    await expect(engine.createPendingHandover({
      projectId: project.id,
      ticketId: ticket.id,
      rootPath: root,
      relPath: "/abs.txt",
      tempContent: "x",
    })).rejects.toThrow("invalid relative path");
  });
});
