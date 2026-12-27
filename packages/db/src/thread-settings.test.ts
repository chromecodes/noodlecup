import { describe, expect, it } from "vitest";
import { SNOOZE_INDEFINITELY, defaultThreadSettings } from "@noodlecup/domain";
import { createRepositories, migrate, openDb } from "./index.js";

describe("MIGRATION_011_SQL & ThreadSettingsRepository", () => {
  it("applies migration idempotently and persists singleton thread settings", () => {
    const db = openDb(":memory:");
    // Re-running migrate must be a safe no-op
    expect(() => migrate(db)).not.toThrow();

    const repos = createRepositories(db);
    expect(repos.threadSettings.get()).toEqual(defaultThreadSettings());

    const next = {
      ...defaultThreadSettings(),
      projectStartDir: "/tmp/repos",
      cloneIntoHostFolders: true,
      defaultPermissionMode: "auto" as const,
      defaultWorkspaceMode: "worktree" as const,
      autoSettleInactive: true,
      autoSettleInactiveDays: 14,
      suggestNextPrompt: true,
    };
    const saved = repos.threadSettings.put(next);
    expect(saved).toEqual(next);
    expect(repos.threadSettings.get()).toEqual(next);
  });

  it("does not bump updatedAt on snooze, settle, auto-resume, or workspaceMode patches", () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const profile = repos.profiles.create({
      harnessId: "mock",
      name: "Mock",
      authMethod: "api_key",
    });
    const created = repos.threads.create({ profileId: profile.id, title: "Lifecycle test" });
    const origUpdated = created.updatedAt;

    const snoozed = repos.threads.patch(created.id, { snoozedUntil: origUpdated + 60_000 });
    expect(snoozed?.snoozedUntil).toBe(origUpdated + 60_000);
    expect(snoozed?.updatedAt).toBe(origUpdated);

    const settled = repos.threads.patch(created.id, { settledAt: origUpdated + 1234 });
    expect(settled?.settledAt).toBe(origUpdated + 1234);
    expect(settled?.updatedAt).toBe(origUpdated);

    const autoRes = repos.threads.patch(created.id, {
      autoResumeAt: origUpdated + 9999,
      autoResumeCancelled: false,
      workspaceMode: "worktree",
    });
    expect(autoRes?.autoResumeAt).toBe(origUpdated + 9999);
    expect(autoRes?.autoResumeCancelled).toBe(false);
    expect(autoRes?.workspaceMode).toBe("worktree");
    expect(autoRes?.updatedAt).toBe(origUpdated);
  });

  it("auto-clears settledAt and snoozedUntil on new user message activity", () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const profile = repos.profiles.create({
      harnessId: "mock",
      name: "Mock",
      authMethod: "api_key",
    });
    const thread = repos.threads.create({ profileId: profile.id, title: "Auto-clear test" });
    repos.threads.patch(thread.id, {
      snoozedUntil: SNOOZE_INDEFINITELY,
      settledAt: Date.now(),
    });
    expect(repos.threads.get(thread.id)?.snoozedUntil).toBe(SNOOZE_INDEFINITELY);
    expect(repos.threads.get(thread.id)?.settledAt).not.toBeNull();

    repos.threadEvents.append(thread.id, "user", { type: "user_message", text: "hello again" });
    const after = repos.threads.get(thread.id)!;
    expect(after.snoozedUntil).toBeNull();
    expect(after.settledAt).toBeNull();
  });

  it("queries due snoozes, due auto-resumes, and inactive threads respecting keepThreadsWithPr", () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const profile = repos.profiles.create({
      harnessId: "mock",
      name: "Mock",
      authMethod: "api_key",
    });
    const nowMs = Date.now();

    const dueSnooze = repos.threads.create({ profileId: profile.id, title: "Due snooze" });
    const indefSnooze = repos.threads.create({ profileId: profile.id, title: "Indef snooze" });
    repos.threads.patch(dueSnooze.id, { snoozedUntil: nowMs - 1000 });
    repos.threads.patch(indefSnooze.id, { snoozedUntil: SNOOZE_INDEFINITELY });
    expect(repos.threads.listSnoozedDue(nowMs).map((t) => t.id)).toEqual([dueSnooze.id]);

    const dueResume = repos.threads.create({ profileId: profile.id, title: "Due resume" });
    const cancelledResume = repos.threads.create({ profileId: profile.id, title: "Cancelled resume" });
    repos.threads.patch(dueResume.id, { autoResumeAt: nowMs - 500, autoResumeCancelled: false });
    repos.threads.patch(cancelledResume.id, { autoResumeAt: nowMs - 500, autoResumeCancelled: true });
    expect(repos.threads.listAutoResumeDue(nowMs).map((t) => t.id)).toEqual([dueResume.id]);

    const withPr = repos.threads.create({ profileId: profile.id, title: "With PR" });
    const noPr = repos.threads.create({ profileId: profile.id, title: "No PR" });
    repos.prWatches.create("local-user", {
      threadId: withPr.id,
      repository: "acme/repo",
      prNumber: 42,
    });
    const futureCutoff = nowMs + 10_000;
    const exclIds = repos.threads.listInactiveForAutoSettle(futureCutoff, true).map((t) => t.id);
    expect(exclIds).toContain(noPr.id);
    expect(exclIds).not.toContain(withPr.id);

    const inclIds = repos.threads.listInactiveForAutoSettle(futureCutoff, false).map((t) => t.id);
    expect(inclIds).toContain(withPr.id);
    expect(inclIds).toContain(noPr.id);
  });
});
