import { describe, expect, it } from "vitest";
import { createRepositories, openDb } from "@noodlecup/db";
import type { HarnessBridge, HarnessSession, NormalizedEvent } from "@noodlecup/domain";
import { AUTO_RESTART_RESUME_PROMPT, SessionManager, buildNoodlecupEnvironmentContext } from "./session-manager.js";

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
    // Resume prompt must be recorded as a system status notice, NEVER a user message.
    const parentEvents = repos.threadEvents.listByThread(parent.id);
    expect(parentEvents.some((e) => e.type === "user_message")).toBe(false);
    expect(parentEvents.some((e) => e.type === "status" && e.payloadJson.includes(AUTO_RESTART_RESUME_PROMPT))).toBe(true);
    expect(repos.threads.get(broken.id)?.status).toBe("idle");
    const brokenEvents = repos.threadEvents.listByThread(broken.id);
    expect(brokenEvents.some((e) => e.payloadJson.includes("requires attention"))).toBe(true);

    await manager.closeAll();
    db.close();
  });

  it("preserves status=running across closeAll() shutdown so the next boot can resume", async () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const profile = repos.profiles.create({ name: "OK", harnessId: "mock", authMethod: "api_key" });
    repos.profiles.patch(profile.id, { status: "ready" });
    const thread = repos.threads.create({ profileId: profile.id, title: "Long Turn" });

    let releaseTurn!: () => void;
    const bridge: HarnessBridge = {
      harnessId: "mock",
      displayName: "Mock",
      capabilities: () => ({ manualCompaction: false, contextUsage: false, fork: false, editMessage: false }),
      authMethods: () => [],
      startLogin() { throw new Error("not used"); },
      async discover() { return { installed: true, authenticated: true, models: [], efforts: [], quota: null, checkedAt: Date.now() }; },
      async openSession() {
        const listeners = new Set<(ev: NormalizedEvent) => void>();
        return {
          sessionId: "sess_shutdown",
          onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); },
          async sendMessage() {
            await new Promise<void>((resolve) => { releaseTurn = resolve; });
          },
          async cancel() {},
          async respondPermission() {},
          async close() {
            // Simulate harness emitting idle/error while being torn down.
            for (const cb of listeners) cb({ type: "status", status: "idle" });
            releaseTurn?.();
          },
        };
      },
    };

    const manager = new SessionManager(repos, () => bridge, () => ({}), () => {});
    await manager.sendMessage(thread.id, "working...");
    expect(repos.threads.get(thread.id)?.status).toBe("running");

    await manager.closeAll();
    // Wait a microtask so sendMessage's finally block completes.
    await new Promise((r) => setTimeout(r, 10));
    expect(repos.threads.get(thread.id)?.status).toBe("running");
    db.close();
  });

  it("records a visible error event when resumeRunningThreads fails to launch a session", async () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const profile = repos.profiles.create({ name: "Flaky", harnessId: "mock", authMethod: "api_key" });
    repos.profiles.patch(profile.id, { status: "ready" });
    const thread = repos.threads.create({ profileId: profile.id, title: "Fail Resume" });
    repos.threads.patch(thread.id, { status: "running" });

    const failingBridge: HarnessBridge = {
      harnessId: "mock",
      displayName: "Mock",
      capabilities: () => ({ manualCompaction: false, contextUsage: false, fork: false, editMessage: false }),
      authMethods: () => [],
      startLogin() { throw new Error("not used"); },
      async discover() { return { installed: true, authenticated: true, models: [], efforts: [], quota: null, checkedAt: Date.now() }; },
      async openSession() { throw new Error("boom on reopen"); },
    };

    const manager = new SessionManager(repos, () => failingBridge, () => ({}), () => {});
    const res = await manager.resumeRunningThreads({ forceInTest: true });
    expect(res.failed).toEqual([thread.id]);
    expect(repos.threads.get(thread.id)?.status).toBe("error");
    expect(repos.threads.get(thread.id)?.lastError).toContain("boom on reopen");
    const events = repos.threadEvents.listByThread(thread.id);
    expect(events.some((e) => e.type === "error" && e.payloadJson.includes("boom on reopen"))).toBe(true);
    await manager.closeAll();
    db.close();
  });

  it("awaits resolveSecretsAsync on cold-start resume so SecretStore keys reach the bridge", async () => {
    const db = openDb(":memory:");
    const repos = createRepositories(db);
    const profile = repos.profiles.create({ name: "PI", harnessId: "mock", authMethod: "api_key", envVarName: "NVIDIA_API_KEY" });
    repos.profiles.patch(profile.id, { status: "ready" });
    const thread = repos.threads.create({ profileId: profile.id, title: "Secret Test" });
    repos.threads.patch(thread.id, { status: "running" });

    let receivedKeys: string[] = [];
    const bridge: HarnessBridge = {
      harnessId: "mock",
      displayName: "Mock",
      capabilities: () => ({ manualCompaction: false, contextUsage: false, fork: false, editMessage: false }),
      authMethods: () => [],
      startLogin() { throw new Error("not used"); },
      async discover() { return { installed: true, authenticated: true, models: [], efforts: [], quota: null, checkedAt: Date.now() }; },
      async openSession(opts) {
        receivedKeys = Object.keys(opts.resolvedSecrets);
        return {
          sessionId: "sess_secret",
          onEvent() { return () => {}; },
          async sendMessage() {},
          async cancel() {},
          async respondPermission() {},
          async close() {},
        };
      },
    };

    const manager = new SessionManager(
      repos,
      () => bridge,
      () => ({}), // simulates cold empty in-memory cache
      () => {},
      { resolveSecretsAsync: async () => ({ NVIDIA_API_KEY: "test-placeholder-not-real" }) },
    );

    const res = await manager.resumeRunningThreads({ forceInTest: true });
    expect(res.resumed).toEqual([thread.id]);
    expect(receivedKeys).toEqual(["NVIDIA_API_KEY"]);
    await manager.closeAll();
    db.close();
  });

  it("buildNoodlecupEnvironmentContext reports only actually attached MCP servers and gates project hints", () => {
    const withProject = buildNoodlecupEnvironmentContext({
      projectName: "MyApp",
      projectId: "proj_1",
      rootPath: "/repo/myapp",
      attachedMcpServers: ["noodlecup-devtools", "noodlecup-browser"],
    });
    expect(withProject).toContain("Noodlecup");
    expect(withProject).toContain("MyApp (proj_1)");
    expect(withProject).toContain("graph_overview");
    expect(withProject).toContain("graph_context");
    expect(withProject).toContain("memory_search/get/save");
    expect(withProject).toContain("db_schema");
    expect(withProject).toContain("git_pr");
    expect(withProject).toContain("apps_list");
    expect(withProject).toContain("app_launch_detached");
    expect(withProject).toContain("noodlecup-browser");

    const withoutProject = buildNoodlecupEnvironmentContext({
      projectName: null,
      projectId: null,
      rootPath: null,
      attachedMcpServers: ["noodlecup-devtools"],
    });
    expect(withoutProject).toContain("Noodlecup");
    expect(withoutProject).toContain("Attached MCP servers: noodlecup-devtools.");
    expect(withoutProject).toContain("http_request (with pick)");
    expect(withoutProject).toContain("apps_list");
    expect(withoutProject).toContain("app_launch_detached");
    expect(withoutProject).toContain("time_now");
    expect(withoutProject).toContain("html_preview/html_render");
    expect(withoutProject).not.toContain("graph_overview");
    expect(withoutProject).not.toContain("graph_context");
    expect(withoutProject).not.toContain("memory_search");
    expect(withoutProject).not.toContain("db_schema");
    expect(withoutProject).not.toContain("db_query_readonly");
    expect(withoutProject).not.toContain("git_pr");
    expect(withoutProject).not.toContain("noodlecup-browser");

    const withoutMcp = buildNoodlecupEnvironmentContext({
      projectName: null,
      projectId: null,
      rootPath: null,
      attachedMcpServers: [],
    });
    expect(withoutMcp).toContain("Noodlecup");
    expect(withoutMcp).not.toContain("graph_overview");
    expect(withoutMcp).not.toContain("Attached MCP servers");
  });
});
