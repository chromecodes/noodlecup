import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import type { ThreadEventRecord } from "@noodlecup/domain";
import {
  HTTP_MCP_TOOLS,
  coalesceThreadEvents,
  handleHttpMcpRequest,
  verifyBearerToken,
} from "./mcp-http.js";
import type { SessionManager } from "./session-manager.js";

const dirs: string[] = [];

function createTestEnv() {
  const dir = mkdtempSync(join(tmpdir(), "nc-http-mcp-"));
  dirs.push(dir);
  const db = openDb(join(dir, "app.db"));
  const repos = createRepositories(db);
  const profile = repos.profiles.create({
    harnessId: "mock",
    name: "Mock Test",
    authMethod: "api_key",
    credentialDir: join(dir, "creds"),
  });
  const sentMessages: Array<{ threadId: string; text: string }> = [];
  const sessionManager = {
    sendMessage: vi.fn(async (threadId: string, text: string) => {
      sentMessages.push({ threadId, text });
    }),
  } as unknown as SessionManager;
  return { db, repos, profile, sessionManager, sentMessages };
}

async function callMcp(
  ctx: { repos: ReturnType<typeof createRepositories>; sessionManager: SessionManager },
  name: string,
  args: Record<string, unknown>,
) {
  const res = await handleHttpMcpRequest(ctx, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const result = (res.body as any)?.result;
  return {
    status: res.status,
    isError: result?.isError === true,
    data: JSON.parse(result?.content?.[0]?.text ?? "{}"),
  };
}

function makeEvent(seq: number, payload: Record<string, unknown>): ThreadEventRecord {
  return {
    id: `ev-${seq}`,
    threadId: "t1",
    seq,
    actorId: "local-user",
    type: String(payload.type),
    payloadJson: JSON.stringify(payload),
    createdAt: 1000 + seq,
  };
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("mcp-http", () => {
  it("verifies bearer tokens in constant time", () => {
    expect(verifyBearerToken("Bearer secret-token-1234", "secret-token-1234")).toBe(true);
    expect(verifyBearerToken("bearer secret-token-1234", "secret-token-1234")).toBe(true);
    expect(verifyBearerToken("Bearer wrong-token-12345", "secret-token-1234")).toBe(false);
    expect(verifyBearerToken("Basic abc", "abc")).toBe(false);
    expect(verifyBearerToken(undefined, "secret-token-1234")).toBe(false);
  });

  it("exposes all 5 HTTP MCP tools including wait_thread", () => {
    expect(HTTP_MCP_TOOLS.map((t) => t.name)).toEqual([
      "list_threads",
      "launch_thread",
      "read_thread",
      "wait_thread",
      "send_message",
    ]);
  });

  it("coalesceThreadEvents merges deltas, omits thinking by default, and summarizes tools/usage", () => {
    const events: ThreadEventRecord[] = [
      makeEvent(1, { type: "user_message", text: "Check the build" }),
      makeEvent(2, { type: "thinking", text: "internal chain of thought" }),
      makeEvent(3, { type: "assistant_delta", text: "Running " }),
      makeEvent(4, { type: "assistant_delta", text: "checks now." }),
      makeEvent(5, {
        type: "tool_call",
        toolCallId: "tc-1",
        name: "run_checks",
        input: { check: "build", long: "x".repeat(400) },
      }),
      makeEvent(6, {
        type: "tool_result",
        toolCallId: "tc-1",
        name: "run_checks",
        isError: false,
        output: `ok ${"y".repeat(400)}`,
      }),
      makeEvent(7, { type: "assistant_delta", text: "All " }),
      makeEvent(8, { type: "assistant_delta", text: "green." }),
      makeEvent(9, { type: "assistant_message", text: "All green." }),
      makeEvent(10, { type: "usage", inputTokens: 120, outputTokens: 45, costUsd: null }),
      makeEvent(11, { type: "status", status: "idle" }),
    ];

    const compact = coalesceThreadEvents(events);
    expect(compact.lastSeq).toBe(11);
    expect(compact.eventCount).toBe(11);
    expect(compact.turns.some((t) => t.type === "thinking")).toBe(false);
    expect(compact.turns[0]).toMatchObject({ type: "user", seq: 1, text: "Check the build" });
    expect(compact.turns[1]).toMatchObject({
      type: "assistant",
      seq: 3,
      endSeq: 4,
      text: "Running checks now.",
    });
    expect(compact.turns[2]).toMatchObject({
      type: "tool_call",
      seq: 5,
      name: "run_checks",
    });
    expect(compact.turns[2]?.inputPreview?.length).toBeLessThanOrEqual(240);
    expect(compact.turns[3]).toMatchObject({
      type: "tool_result",
      seq: 6,
      name: "run_checks",
      isError: false,
    });
    expect(compact.turns[3]?.outputPreview?.length).toBeLessThanOrEqual(240);
    expect(compact.turns[4]).toMatchObject({
      type: "assistant",
      seq: 7,
      endSeq: 9,
      text: "All green.",
    });
    expect(compact.turns[5]).toMatchObject({
      type: "usage",
      seq: 10,
      inputTokens: 120,
      outputTokens: 45,
      costUsd: null,
    });
    expect(compact.turns[6]).toMatchObject({ type: "status", seq: 11, status: "idle" });

    const withThinking = coalesceThreadEvents(events, { includeThinking: true });
    expect(withThinking.turns.some((t) => t.type === "thinking" && t.text === "internal chain of thought")).toBe(
      true,
    );
  });

  it("read_thread preserves raw default and returns compact coalesced turns when requested", async () => {
    const env = createTestEnv();
    try {
      const thread = env.repos.threads.create({ profileId: env.profile.id, title: "Compact test" });
      env.repos.threadEvents.append(thread.id, "local-user", { type: "thinking", text: "secret thought" });
      env.repos.threadEvents.append(thread.id, "local-user", { type: "assistant_delta", text: "Hel" });
      env.repos.threadEvents.append(thread.id, "local-user", { type: "assistant_delta", text: "lo!" });

      const rawRes = await callMcp(env, "read_thread", { threadId: thread.id });
      expect(rawRes.isError).toBe(false);
      expect(rawRes.data.events).toHaveLength(3);
      expect(rawRes.data.turns).toBeUndefined();

      const compactRes = await callMcp(env, "read_thread", { threadId: thread.id, compact: true, limit: 2 });
      expect(compactRes.isError).toBe(false);
      expect(compactRes.data.hasMore).toBe(true);
      expect(compactRes.data.eventCount).toBe(2);
      expect(compactRes.data.turns.some((t: any) => t.type === "thinking")).toBe(false);

      const fullCompact = await callMcp(env, "read_thread", {
        threadId: thread.id,
        compact: true,
        includeThinking: true,
      });
      expect(fullCompact.isError).toBe(false);
      expect(fullCompact.data.hasMore).toBe(false);
      expect(fullCompact.data.turns).toEqual([
        expect.objectContaining({ type: "thinking", text: "secret thought" }),
        expect.objectContaining({ type: "assistant", text: "Hello!" }),
      ]);
    } finally {
      env.db.close();
    }
  });

  it("wait_thread resolves on terminal status, new events, or returns honest timedOut:true", async () => {
    const env = createTestEnv();
    try {
      const idleThread = env.repos.threads.create({ profileId: env.profile.id, title: "Idle" });
      const immediate = await callMcp(env, "wait_thread", { threadId: idleThread.id, timeoutMs: 500 });
      expect(immediate.isError).toBe(false);
      expect(immediate.data.timedOut).toBe(false);
      expect(immediate.data.reason).toBe("status");
      expect(immediate.data.thread.status).toBe("idle");

      const runningThread = env.repos.threads.create({ profileId: env.profile.id, title: "Running" });
      env.repos.threads.patch(runningThread.id, { status: "running" });

      const timedOut = await callMcp(env, "wait_thread", {
        threadId: runningThread.id,
        afterSeq: 0,
        timeoutMs: 120,
      });
      expect(timedOut.isError).toBe(false);
      expect(timedOut.data.timedOut).toBe(true);
      expect(timedOut.data.thread.status).toBe("running");

      const waitPromise = callMcp(env, "wait_thread", {
        threadId: runningThread.id,
        afterSeq: 0,
        timeoutMs: 2000,
      });
      setTimeout(() => {
        env.repos.threadEvents.append(runningThread.id, "local-user", { type: "assistant_message", text: "Chunk arrived" });
      }, 60);
      const onEvent = await waitPromise;
      expect(onEvent.isError).toBe(false);
      expect(onEvent.data.timedOut).toBe(false);
      expect(onEvent.data.reason).toBe("events");
      expect(onEvent.data.lastSeq).toBe(1);
      expect(onEvent.data.turns).toEqual([
        expect.objectContaining({ type: "assistant", text: "Chunk arrived" }),
      ]);
    } finally {
      env.db.close();
    }
  });

  it("keeps list_threads, launch_thread, and send_message working", async () => {
    const env = createTestEnv();
    try {
      const launched = await callMcp(env, "launch_thread", {
        profileId: env.profile.id,
        title: "Launched",
        prompt: "Say hi",
      });
      expect(launched.isError).toBe(false);
      expect(launched.data.dispatched).toBe(true);
      const threadId = launched.data.thread.id as string;

      const listed = await callMcp(env, "list_threads", {});
      expect(listed.data.threads.map((t: any) => t.id)).toContain(threadId);

      const sent = await callMcp(env, "send_message", { threadId, text: "Follow up" });
      expect(sent.isError).toBe(false);
      expect(sent.data).toEqual({ ok: true, threadId });
      expect(env.sentMessages).toEqual([
        { threadId, text: "Say hi" },
        { threadId, text: "Follow up" },
      ]);
    } finally {
      env.db.close();
    }
  });
});
