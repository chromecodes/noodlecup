import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SNOOZE_INDEFINITELY, defaultThreadSettings } from "@noodlecup/domain";
import { createRepositories, openDb } from "@noodlecup/db";
import { buildApp } from "../app.js";
import { parseGitCloneUrl, resolveCloneDestination } from "./git-clone.js";
import {
  ThreadLifecycleWorker,
  extractFutureQuotaResetMs,
  isRateLimitError,
} from "./thread-lifecycle.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function makeTestApp(opts: { gitCloneRunner?: NonNullable<Parameters<typeof buildApp>[0]["gitCloneRunner"]> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nc-threads-rt-"));
  const db = openDb(":memory:");
  const repos = createRepositories(db);
  const built = await buildApp({
    repos,
    noodlecupHome: dir,
    ...(opts.gitCloneRunner ? { gitCloneRunner: opts.gitCloneRunner } : {}),
  });
  cleanups.push(async () => {
    await built.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { ...built, repos, dir };
}

describe("git-clone URL validation & path builder", () => {
  it("parses HTTPS, ssh://, and SCP-style git URLs", () => {
    expect(parseGitCloneUrl("https://github.com/acme/widget.git")).toMatchObject({
      host: "github.com",
      pathSegments: ["acme", "widget"],
      repoName: "widget",
    });
    expect(parseGitCloneUrl("ssh://git@gitlab.com/team/app.git")).toMatchObject({
      host: "gitlab.com",
      pathSegments: ["team", "app"],
      repoName: "app",
    });
    expect(parseGitCloneUrl("git@github.com:org/service.git")).toMatchObject({
      host: "github.com",
      pathSegments: ["org", "service"],
      repoName: "service",
    });
  });

  it("rejects traversal, file://, ext::, and malformed URLs", () => {
    expect(() => parseGitCloneUrl("file:///etc/passwd")).toThrow();
    expect(() => parseGitCloneUrl("ext::sh -c whoami")).toThrow();
    expect(() => parseGitCloneUrl("https://github.com/../escape/repo.git")).toThrow();
    expect(() => parseGitCloneUrl("git@github.com:org/../../escape")).toThrow();
    expect(() => parseGitCloneUrl("--upload-pack=evil")).toThrow();
  });

  it("computes ghq host folder paths when cloneIntoHostFolders is enabled", () => {
    const ghq = resolveCloneDestination({
      url: "https://github.com/acme/widget.git",
      baseDir: "/tmp/code",
      cloneIntoHostFolders: true,
    });
    expect(ghq.destPath).toBe("/tmp/code/github.com/acme/widget");

    const flat = resolveCloneDestination({
      url: "https://github.com/acme/widget.git",
      baseDir: "/tmp/code",
      cloneIntoHostFolders: false,
    });
    expect(flat.destPath).toBe("/tmp/code/widget");
  });
});

describe("rate-limit & quota reset helpers", () => {
  it("detects rate-limit errors accurately", () => {
    expect(isRateLimitError("HTTP 429 Too Many Requests")).toBe(true);
    expect(isRateLimitError("Usage limit reached for this window")).toBe(true);
    expect(isRateLimitError("quota_exceeded")).toBe(true);
    expect(isRateLimitError("SyntaxError: unexpected token")).toBe(false);
  });

  it("extracts earliest future quota reset timestamp or null", () => {
    const now = Date.parse("2026-12-27T12:00:00Z");
    const past = "2026-12-27T11:00:00Z";
    const later = "2026-12-27T15:00:00Z";
    const sooner = "2026-12-27T13:30:00Z";
    const snap = JSON.stringify({
      usedPct: 100,
      resetsAt: later,
      windows: [
        { id: "w1", usedPct: 100, resetsAt: past },
        { id: "w2", usedPct: 100, resetsAt: sooner },
      ],
    });
    expect(extractFutureQuotaResetMs(snap, now)).toBe(Date.parse(sooner));
    expect(extractFutureQuotaResetMs(JSON.stringify({ usedPct: 50, resetsAt: past }), now)).toBeNull();
    expect(extractFutureQuotaResetMs(null, now)).toBeNull();
  });
});

describe("ThreadLifecycleWorker", () => {
  it("unsnoozes due threads, triggers auto-resume, settles inactive respecting keepThreadsWithPr, and settles on PR merge", async () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const profile = repos.profiles.create({
      harnessId: "mock",
      name: "Mock",
      authMethod: "api_key",
    });
    repos.profiles.patch(profile.id, { status: "ready" });

    const nowMs = Date.now();
    repos.threadSettings.put({
      ...defaultThreadSettings(),
      resumeAfterUsageLimits: true,
      autoSettleInactive: true,
      autoSettleInactiveDays: 1,
      keepThreadsWithPr: true,
      autoSettleMerged: true,
    });

    const tSnooze = repos.threads.create({ profileId: profile.id, title: "Snoozed" });
    repos.threads.patch(tSnooze.id, { snoozedUntil: nowMs - 100 });

    const tIndef = repos.threads.create({ profileId: profile.id, title: "Indef" });
    repos.threads.patch(tIndef.id, { snoozedUntil: SNOOZE_INDEFINITELY });

    const tResume = repos.threads.create({ profileId: profile.id, title: "Resume" });
    repos.threads.patch(tResume.id, { autoResumeAt: nowMs - 100, autoResumeCancelled: false });

    const tCancel = repos.threads.create({ profileId: profile.id, title: "Cancelled" });
    repos.threads.patch(tCancel.id, { autoResumeAt: nowMs - 100, autoResumeCancelled: true });

    const tPr = repos.threads.create({ profileId: profile.id, title: "Open PR" });
    repos.prWatches.create("local-user", {
      threadId: tPr.id,
      repository: "acme/repo",
      prNumber: 7,
    });

    const sent: Array<{ threadId: string; text: string }> = [];
    const worker = new ThreadLifecycleWorker({
      repos,
      sendMessage: async (threadId, text) => {
        sent.push({ threadId, text });
      },
      now: () => nowMs + 2 * 86_400_000,
    });

    const res = await worker.tick();
    expect(res.unsnoozed).toEqual([tSnooze.id]);
    expect(repos.threads.get(tIndef.id)?.snoozedUntil).toBe(SNOOZE_INDEFINITELY);
    expect(res.autoResumed).toEqual([tResume.id]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.threadId).toBe(tResume.id);
    expect(res.autoSettled).not.toContain(tPr.id);
    expect(res.autoSettled).toContain(tSnooze.id);

    // PR merge settles the PR thread
    const settled = worker.handlePrStateChange(tPr.id, "MERGED");
    expect(settled?.settledAt).not.toBeNull();
  });
});

describe("Settings → Threads & lifecycle HTTP API", () => {
  it("persists thread settings and applies defaults on POST /api/threads", async () => {
    const { app, repos } = await makeTestApp();
    const profile = repos.profiles.create({ harnessId: "mock", name: "Mock", authMethod: "api_key" });

    const putRes = await app.inject({
      method: "PUT",
      url: "/api/settings/threads",
      payload: {
        ...defaultThreadSettings(),
        defaultModel: `${profile.id}::mock-pro`,
        defaultPermissionMode: "auto",
        defaultWorkspaceMode: "worktree",
        cloneIntoHostFolders: true,
      },
    });
    expect(putRes.statusCode).toBe(200);

    const getRes = await app.inject({ method: "GET", url: "/api/settings/threads" });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().defaultPermissionMode).toBe("auto");

    const createRes = await app.inject({
      method: "POST",
      url: "/api/threads",
      payload: { profileId: profile.id, title: "Defaults test" },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.model).toBe("mock-pro");
    expect(created.permissionMode).toBe("auto");
    expect(created.workspaceMode).toBe("worktree");
  });

  it("handles snooze, settle, auto-resume/cancel, suggest-next-prompt, and clone endpoints", async () => {
    const cloneSpy = vi.fn(async () => ({ ok: true as const }));
    const { app, repos, dir } = await makeTestApp({ gitCloneRunner: cloneSpy });
    const profile = repos.profiles.create({ harnessId: "mock", name: "Mock", authMethod: "api_key" });
    const thread = repos.threads.create({ profileId: profile.id, title: "API test" });

    const s1 = await app.inject({
      method: "POST",
      url: `/api/threads/${thread.id}/snooze`,
      payload: { until: "indefinitely" },
    });
    expect(s1.statusCode).toBe(200);
    expect(s1.json().snoozedUntil).toBe(SNOOZE_INDEFINITELY);

    const s2 = await app.inject({
      method: "POST",
      url: `/api/threads/${thread.id}/snooze`,
      payload: { until: null },
    });
    expect(s2.json().snoozedUntil).toBeNull();

    const settleRes = await app.inject({
      method: "POST",
      url: `/api/threads/${thread.id}/settle`,
      payload: { settled: true },
    });
    expect(settleRes.json().settledAt).toBeTypeOf("number");

    repos.threads.patch(thread.id, { autoResumeAt: Date.now() + 60_000, autoResumeCancelled: false });
    const cancelRes = await app.inject({
      method: "POST",
      url: `/api/threads/${thread.id}/auto-resume/cancel`,
      payload: {},
    });
    expect(cancelRes.json().autoResumeAt).toBeNull();
    expect(cancelRes.json().autoResumeCancelled).toBe(true);

    const suggestRes = await app.inject({
      method: "POST",
      url: `/api/threads/${thread.id}/suggest-next-prompt`,
      payload: {},
    });
    expect(suggestRes.statusCode).toBe(200);
    expect(suggestRes.json()).toEqual({ suggestion: null });

    await app.inject({
      method: "PUT",
      url: "/api/settings/threads",
      payload: { ...defaultThreadSettings(), cloneIntoHostFolders: true },
    });
    const cloneRes = await app.inject({
      method: "POST",
      url: "/api/projects/clone",
      payload: { url: "https://github.com/acme/demo.git", baseDir: dir },
    });
    expect(cloneRes.statusCode).toBe(201);
    expect(cloneSpy).toHaveBeenCalledTimes(1);
    expect(cloneRes.json().rootPath).toBe(join(dir, "github.com", "acme", "demo"));

    const badClone = await app.inject({
      method: "POST",
      url: "/api/projects/clone",
      payload: { url: "file:///etc/passwd", baseDir: dir },
    });
    expect(badClone.statusCode).toBe(400);
  });
});
