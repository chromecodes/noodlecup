import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRepositories, openDb } from "@noodlecup/db";
import type { ThreadRecord } from "@noodlecup/domain";
import { WorktreeHandoff } from "./orchestration/worktree-handoff.js";
import { SubagentService, type SubagentSessionDriver } from "./subagent-service.js";

const dirs: string[] = [];

function tempDir(prefix = "nc-subagent-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function initGitRepo(root: string): void {
  mkdirSync(root, { recursive: true });
  spawnSync("git", ["init", "-b", "main"], { cwd: root });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
  spawnSync("git", ["config", "user.name", "Test"], { cwd: root });
  writeFileSync(join(root, "README.md"), "# demo\n");
  spawnSync("git", ["add", "README.md"], { cwd: root });
  spawnSync("git", ["commit", "-m", "init"], { cwd: root });
}

function makeFakeDriver(repos: ReturnType<typeof createRepositories>) {
  const calls: Array<{ threadId: string; text: string; skipUserMessage?: boolean }> = [];
  const cancelled: string[] = [];
  const runningSet = new Set<string>();
  const driver: SubagentSessionDriver = {
    sendMessage: async (threadId, text, opts) => {
      calls.push({ threadId, text, ...(opts?.skipUserMessage ? { skipUserMessage: true } : {}) });
      if (!opts?.skipUserMessage) {
        repos.threadEvents.append(threadId, "user", { type: "user_message", text });
      }
      repos.threads.patch(threadId, { status: "running" });
      runningSet.add(threadId);
    },
    cancel: async (threadId) => {
      cancelled.push(threadId);
      runningSet.delete(threadId);
      repos.threads.patch(threadId, { status: "idle" });
    },
    isRunning: (threadId) => runningSet.has(threadId) || repos.threads.get(threadId)?.status === "running",
  };
  return { driver, calls, cancelled, runningSet };
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("SubagentService", () => {
  it("inherits live parent defaults, enforces immutable provenance, and handles projectless parents", async () => {
    const home = tempDir();
    const db = openDb(join(home, "app.db"));
    try {
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: "Demo", rootPath: home });
      const p1 = repos.profiles.create({ harnessId: "mock", name: "P1", authMethod: "api_key", defaultModel: "model-a", credentialDir: home });
      const p2 = repos.profiles.create({ harnessId: "mock", name: "P2", authMethod: "api_key", defaultModel: "model-b", credentialDir: home });
      repos.profiles.patch(p1.id, { status: "ready" });
      repos.profiles.patch(p2.id, { status: "ready" });
      const badProfile = repos.profiles.create({ harnessId: "mock", name: "Bad", authMethod: "api_key", credentialDir: home });

      const parent = repos.threads.create({
        projectId: proj.id,
        profileId: p1.id,
        title: "Parent",
        model: "model-parent",
        effort: "high",
        permissionMode: "auto",
      });
      const { driver, calls } = makeFakeDriver(repos);
      const svc = new SubagentService(repos, driver);

      const spawned = await svc.spawnSubagent({
        task: "Inspect auth flow",
        parentThreadId: parent.id,
      });
      expect(spawned.ok).toBe(true);
      expect(spawned.thread.parentThreadId).toBe(parent.id);
      expect(spawned.thread.projectId).toBe(proj.id);
      expect(spawned.thread.profileId).toBe(p1.id);
      expect(spawned.thread.model).toBe("model-parent");
      expect(spawned.thread.effort).toBe("high");
      expect(spawned.thread.permissionMode).toBe("auto");
      expect(spawned.thread.originKind).toBe("spawn");
      expect(spawned.thread.notifyParent).toBe("auto");
      expect(spawned.thread.visibility).toBe("visible");
      expect(spawned.thread.importKey).toBeNull();
      expect(spawned.thread.forkSourceJson).toBeNull();
      expect(calls).toHaveLength(1);

      // Cross-profile override uses the target profile's defaultModel instead of incompatible parent model.
      const cross = await svc.spawnSubagent({
        task: "Cross profile check",
        parentThreadId: parent.id,
        profileId: p2.id,
        visibility: "hidden",
      });
      expect(cross.thread.profileId).toBe(p2.id);
      expect(cross.thread.model).toBe("model-b");
      expect(cross.thread.visibility).toBe("hidden");

      // Unusable profile rejected honestly.
      await expect(
        svc.spawnSubagent({ task: "Fail", parentThreadId: parent.id, profileId: badProfile.id }),
      ).rejects.toThrow(/not usable/i);

      // Projectless parent spawns projectless child cleanly.
      const projectlessParent = repos.threads.create({ projectId: null, profileId: p1.id, title: "General" });
      const projectlessChild = await svc.spawnSubagent({
        task: "Draft notes",
        parentThreadId: projectlessParent.id,
      });
      expect(projectlessChild.thread.projectId).toBeNull();
      expect(projectlessChild.thread.parentThreadId).toBe(projectlessParent.id);
    } finally {
      db.close();
    }
  });

  it("enforces cycle detection and maxDepth=4", async () => {
    const home = tempDir();
    const db = openDb(join(home, "depth.db"));
    try {
      const repos = createRepositories(db);
      const profile = repos.profiles.create({ harnessId: "mock", name: "P", authMethod: "api_key", credentialDir: home });
      repos.profiles.patch(profile.id, { status: "ready" });
      const { driver } = makeFakeDriver(repos);
      const svc = new SubagentService(repos, driver, { maxDepth: 4 });

      let parent: ThreadRecord = repos.threads.create({ projectId: null, profileId: profile.id, title: "d0" });
      for (let d = 1; d <= 4; d++) {
        const res = await svc.spawnSubagent({ task: `depth ${d}`, parentThreadId: parent.id });
        parent = res.thread;
      }
      await expect(
        svc.spawnSubagent({ task: "depth 5", parentThreadId: parent.id }),
      ).rejects.toThrow(/depth limit/i);

      // Self-referencing cycle in DB is rejected.
      const cyc = repos.threads.create({ projectId: null, profileId: profile.id, title: "cyc" });
      db.prepare(`UPDATE threads SET parent_thread_id = ? WHERE id = ?`).run(cyc.id, cyc.id);
      await expect(
        svc.spawnSubagent({ task: "under cycle", parentThreadId: cyc.id }),
      ).rejects.toThrow(/self-referencing|cycle/i);
    } finally {
      db.close();
    }
  });

  it("supports wait:true completion, non-destructive timeout, and worktree provisioning", async () => {
    const home = tempDir();
    const repoRoot = join(home, "repo");
    initGitRepo(repoRoot);
    const db = openDb(join(home, "wait.db"));
    try {
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: "Repo", rootPath: repoRoot });
      const profile = repos.profiles.create({ harnessId: "mock", name: "P", authMethod: "api_key", credentialDir: home });
      repos.profiles.patch(profile.id, { status: "ready" });
      const parent = repos.threads.create({ projectId: proj.id, profileId: profile.id, title: "Parent" });
      const worktreeHandoff = new WorktreeHandoff(repos, { home, worktreesRoot: join(home, "wts") });
      const { driver, cancelled } = makeFakeDriver(repos);
      const svc = new SubagentService(repos, driver, { worktreeHandoff });

      // Wait completion via handleTurnSettled.
      const waitPromise = svc.spawnSubagent({
        task: "Work in worktree",
        parentThreadId: parent.id,
        workspaceMode: "worktree",
        wait: true,
        timeoutMs: 5_000,
      });
      await new Promise((r) => setTimeout(r, 20));
      const child = repos.threads.listChildren(parent.id)[0]!;
      expect(child.workspaceMode).toBe("worktree");
      const resolvedCwd = svc.resolveThreadCwd(child);
      expect(resolvedCwd).toBeTruthy();
      expect(existsSync(resolvedCwd!)).toBe(true);

      repos.threads.patch(child.id, { status: "idle" });
      await svc.handleTurnSettled(repos.threads.get(child.id)!, {
        status: "idle",
        lastAssistantText: "All tests passed.",
      });
      const done = await waitPromise;
      expect(done.ok).toBe(true);
      expect(done.timedOut).toBe(false);
      expect(done.lastAssistantText).toBe("All tests passed.");
      expect(done.worktreePath).toBe(resolvedCwd);

      // Timeout returns timedOut:true without killing the child.
      const slow = await svc.spawnSubagent({
        task: "Slow job",
        parentThreadId: parent.id,
        wait: true,
        timeoutMs: 1_000,
      });
      expect(slow.ok).toBe(true);
      expect(slow.timedOut).toBe(true);
      expect(cancelled).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("wakes idle parent via skipUserMessage, queues when parent busy, and never wakes on off/import/cancelled", async () => {
    const home = tempDir();
    const db = openDb(join(home, "wake.db"));
    try {
      const repos = createRepositories(db);
      const profile = repos.profiles.create({ harnessId: "mock", name: "P", authMethod: "api_key", credentialDir: home });
      repos.profiles.patch(profile.id, { status: "ready" });
      const parent = repos.threads.create({ projectId: null, profileId: profile.id, title: "Parent" });
      const broadcasts: unknown[] = [];
      const { driver, calls, runningSet } = makeFakeDriver(repos);
      const svc = new SubagentService(repos, driver, {
        broadcast: (payload) => broadcasts.push(payload),
      });

      // Idle parent wake-up.
      const c1 = await svc.spawnSubagent({ task: "Task 1", parentThreadId: parent.id });
      runningSet.delete(c1.thread.id);
      repos.threads.patch(c1.thread.id, { status: "idle" });
      await svc.handleTurnSettled(repos.threads.get(c1.thread.id)!, {
        status: "idle",
        lastAssistantText: "Finished cleanly.",
      });
      const wakeCall = calls.find((c) => c.threadId === parent.id);
      expect(wakeCall?.skipUserMessage).toBe(true);
      expect(wakeCall?.text).toContain(`noodlecup-thread://${c1.thread.id}`);

      // Busy parent gets queued instead of interrupted.
      repos.threads.patch(parent.id, { status: "running" });
      runningSet.add(parent.id);
      const c2 = await svc.spawnSubagent({ task: "Task 2", parentThreadId: parent.id });
      await svc.handleTurnSettled(repos.threads.get(c2.thread.id)!, {
        status: "error",
        error: "Boom",
      });
      const queued = repos.threadQueue.listByThread(parent.id);
      expect(queued).toHaveLength(1);
      expect(queued[0]!.actorId).toBe("system");
      expect(queued[0]!.text).toContain(`noodlecup-thread://${c2.thread.id}`);
      expect(broadcasts.some((b: any) => b.type === "queue_updated" && b.threadId === parent.id)).toBe(true);

      // notifyParent: "off", originKind !== "spawn", and cancelled produce ZERO wake-ups.
      const beforeCalls = calls.length;
      const beforeQueue = queued.length;
      const silent = await svc.spawnSubagent({
        task: "Silent",
        parentThreadId: parent.id,
        notifyParent: "off",
      });
      await svc.handleTurnSettled(repos.threads.get(silent.thread.id)!, { status: "idle", lastAssistantText: "shh" });

      const importedChild = repos.threads.createImported({
        title: "Imported child",
        harnessSessionId: null,
        importKey: "import:bb:child_1",
        parentThreadId: parent.id,
        profileId: profile.id,
        createdAt: 1000,
        updatedAt: 2000,
      });
      await svc.handleTurnSettled(importedChild, { status: "idle", lastAssistantText: "old" });

      const cancelledChild = await svc.spawnSubagent({ task: "Cancel me", parentThreadId: parent.id });
      await svc.handleTurnSettled(repos.threads.get(cancelledChild.thread.id)!, {
        status: "idle",
        cancelled: true,
      });

      // Only the 2 spawn calls were added; zero wake-ups fired.
      expect(calls.length).toBe(beforeCalls + 2);
      expect(repos.threadQueue.listByThread(parent.id)).toHaveLength(beforeQueue);
    } finally {
      db.close();
    }
  });
});
