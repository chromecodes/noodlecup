import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRepositories, openDb } from "@noodlecup/db";
import { OrchestratorLoop } from "./orchestrator-loop.js";
import { McpHandler } from "./mcp-server.js";
import { SubagentService, type SubagentSessionDriver } from "../subagent-service.js";

const dirs: string[] = [];

function tempDir(prefix = "nc-orch-mcp-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("orchestration MCP handler (thread-native subagents + ticket fallback)", () => {
  it("routes spawn_subagent and default delegate_task through SubagentService, and supports status/list/cancel", async () => {
    const home = tempDir();
    const db = openDb(join(home, "app.db"));
    try {
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: "Demo", rootPath: home });
      const profile = repos.profiles.create({ harnessId: "mock", name: "P", authMethod: "api_key", credentialDir: home });
      repos.profiles.patch(profile.id, { status: "ready" });
      const parent = repos.threads.create({ projectId: proj.id, profileId: profile.id, title: "Parent" });

      const running = new Set<string>();
      const driver: SubagentSessionDriver = {
        sendMessage: async (threadId, text) => {
          repos.threadEvents.append(threadId, "user", { type: "user_message", text });
          repos.threads.patch(threadId, { status: "running" });
          running.add(threadId);
        },
        cancel: async (threadId) => {
          running.delete(threadId);
          repos.threads.patch(threadId, { status: "idle" });
        },
        isRunning: (threadId) => running.has(threadId),
      };
      const subagentService = new SubagentService(repos, driver);
      const orchestrator = new OrchestratorLoop(repos, { dispatch: async () => ({ ok: true }) });
      const handler = new McpHandler({
        repos,
        home,
        orchestrator,
        subagentService,
        threadId: parent.id,
        projectId: proj.id,
      });

      const call = async (name: string, args: Record<string, unknown>) => {
        const res = (await handler.handleMessage({
          jsonrpc: "2.0",
          id: Math.floor(Math.random() * 10000),
          method: "tools/call",
          params: { name, arguments: args },
        })) as any;
        return { isError: res.result.isError, data: JSON.parse(res.result.content[0].text) };
      };

      const delegated = await call("delegate_task", { task: "Check routes", visibility: "hidden" });
      expect(delegated.isError).toBe(false);
      expect(delegated.data.thread.parentThreadId).toBe(parent.id);
      expect(delegated.data.thread.originKind).toBe("spawn");
      expect(delegated.data.thread.visibility).toBe("hidden");
      expect(delegated.data.thread.notifyParent).toBe("auto");
      expect(repos.tickets.list()).toHaveLength(0); // thread-native default!

      const status = await call("subagent_status", { threadId: delegated.data.thread.id });
      expect(status.isError).toBe(false);
      expect(status.data.status).toBe("running");

      const listed = await call("subagent_list", {});
      expect(listed.isError).toBe(false);
      expect(listed.data.subagents.map((s: any) => s.id)).toEqual([delegated.data.thread.id]);

      const cancelled = await call("subagent_cancel", { threadId: delegated.data.thread.id });
      expect(cancelled.isError).toBe(false);
      expect(cancelled.data.thread.status).toBe("idle");

      // Explicit useTicket:true creates a ticket and triggers orchestrator.start().
      const ticketRes = await call("delegate_task", {
        task: "Legacy ticket task",
        useTicket: true,
        projectId: proj.id,
        profileId: profile.id,
      });
      expect(ticketRes.isError).toBe(false);
      expect(ticketRes.data.ticket.id).toBeTruthy();
      expect(ticketRes.data.thread.parentThreadId).toBe(parent.id);
      expect(repos.tickets.list()).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("keeps standalone ticket fallback when subagentService is absent", async () => {
    const home = tempDir();
    const db = openDb(join(home, "standalone.db"));
    try {
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: "Demo", rootPath: home });
      const handler = new McpHandler({ repos, home });
      const res = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "delegate_task", arguments: { task: "Standalone ticket", projectId: proj.id } },
      })) as any;
      expect(res.result.isError).toBe(false);
      const data = JSON.parse(res.result.content[0].text);
      expect(data.ticket.task).toBe("Standalone ticket");

      const spawnRes = (await handler.handleMessage({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "spawn_subagent", arguments: { task: "Needs server" } },
      })) as any;
      expect(spawnRes.result.isError).toBe(true);
    } finally {
      db.close();
    }
  });
});
