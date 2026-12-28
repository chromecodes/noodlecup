import { describe, expect, it } from "vitest";
import { createRepositories, openDb } from "@noodlecup/db";
import type { HarnessBridge, HarnessSession, NormalizedEvent } from "@noodlecup/domain";
import { AUTO_RESTART_RESUME_PROMPT, SessionManager } from "./session-manager.js";

function createRecordingBridge(started: Array<{ prompt: string; title: string | undefined }>): HarnessBridge {
  return {
    harnessId: "mock",
    displayName: "Mock",
    capabilities: () => ({
      manualCompaction: false,
      contextUsage: false,
      fork: false,
      editMessage: false,
    }),
    authMethods: () => [],
    startLogin() {
      throw new Error("not used");
    },
    async discover() {
      return {
        installed: true,
        authenticated: true,
        models: [],
        efforts: [],
        quota: null,
        checkedAt: Date.now(),
      };
    },
    async openSession() {
      const listeners = new Set<(ev: NormalizedEvent) => void>();
      const session: HarnessSession = {
        sessionId: "sess_1",
        onEvent(cb) {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        async sendMessage(text) {
          started.push({ prompt: text, title: undefined });
          for (const cb of listeners) cb({ type: "assistant_message", text: "Resumed ok" });
        },
        async cancel() {},
        async respondPermission() {},
        async close() {},
      };
      return session;
    },
  };
}

describe("SessionManager.resumeRunningThreads", () => {
  it("resumes parents before subagents, skips archived/snoozed, and downgrades broken profiles", async () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const okProfile = repos.profiles.create({ name: "OK", harnessId: "mock", authMethod: "api_key" });
    repos.profiles.patch(okProfile.id, { status: "ready" });
    const badProfile = repos.profiles.create({ name: "AuthNeeded", harnessId: "mock", authMethod: "api_key" });
    repos.profiles.patch(badProfile.id, { status: "needs_auth" });

    const nowMs = 1_000_000;
    const parent = repos.threads.create({ profileId: okProfile.id, title: "Parent" });
    const sub = repos.threads.createImported({
      profileId: okProfile.id,
      title: "Sub",
      harnessSessionId: "test:sub:1",
      importKey: "test:sub:1",
      parentThreadId: parent.id,
      createdAt: nowMs - 1000,
      updatedAt: nowMs - 1000,
    });
    const archived = repos.threads.create({ profileId: okProfile.id, title: "Archived" });
    const snoozed = repos.threads.create({ profileId: okProfile.id, title: "Snoozed" });
    const broken = repos.threads.create({ profileId: badProfile.id, title: "Broken" });
    const idle = repos.threads.create({ profileId: okProfile.id, title: "Idle" });

    repos.threads.patch(parent.id, { status: "running" });
    repos.threads.patch(sub.id, { status: "running" });
    repos.threads.patch(archived.id, { status: "running", archivedAt: nowMs - 10 });
    repos.threads.patch(snoozed.id, { status: "running", snoozedUntil: nowMs + 60_000 });
    repos.threads.patch(broken.id, { status: "running" });

    const started: Array<{ prompt: string; title: string | undefined }> = [];
    const manager = new SessionManager(
      repos,
      () => createRecordingBridge(started),
      () => ({}),
      () => {},
    );

    const res = await manager.resumeRunningThreads({ forceInTest: true, now: () => nowMs });
    expect(res.resumed).toEqual([parent.id, sub.id]);
    expect(res.skipped).toContain(archived.id);
    expect(res.skipped).toContain(snoozed.id);
    expect(res.skipped).toContain(broken.id);
    expect(res.skipped).not.toContain(idle.id);
    expect(res.failed).toEqual([]);
    expect(started.map((s) => s.prompt)).toEqual([AUTO_RESTART_RESUME_PROMPT, AUTO_RESTART_RESUME_PROMPT]);
    expect(repos.threads.get(broken.id)?.status).toBe("idle");
    const brokenEvents = repos.threadEvents.listByThread(broken.id);
    expect(brokenEvents.some((e) => e.payloadJson.includes("requires attention"))).toBe(true);

    await manager.closeAll();
    db.close();
  });
});
