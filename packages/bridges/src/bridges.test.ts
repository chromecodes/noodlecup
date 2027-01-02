import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { chmodSync, existsSync, lstatSync, writeFileSync, readFileSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { LoginStartSchema, type NormalizedEvent, type ProfileRecord } from "@noodlecup/domain";
import { createBridge, MockBridge, PiBridge, AntigravityBridge, OpencodeBridge, binaryExists, runCommand, seedPiCatalogIfEmpty, syncPiMcpConfig, probeProviderModelsEndpoint } from "./index.js";
import { opencodeEnv, opencodeDbPath, seedOpencodeWebSearchIfUnset } from "./opencode/index.js";
import { agyEnv, agySlotHome, antigravityDirs } from "./antigravity/index.js";
import { augmentPath, childEnv, expandEnvPlaceholders } from "./util.js";
import { AcpClient, loadMcpServers, mapContextUsage, mapUsage, openAcpSession } from "./acp/client.js";

function profile(dir: string, harnessId: ProfileRecord["harnessId"] = "mock"): ProfileRecord {
  return {
    id: `p-${Math.random()}`, actorId: "local-user", harnessId, name: "t", authMethod: "api_key",
    envVarName: "MOCK_API_KEY", secretRef: "profile:x:secret", credentialDir: dir,
    defaultModel: null, defaultEffort: null, accountLabel: null, planLabel: null, quotaSnapshotJson: null,
    status: "ready", createdAt: 0, updatedAt: 0,
  };
}
function collect(session: { onEvent(l: (e: NormalizedEvent) => void): () => void }) {
  const events: NormalizedEvent[] = [];
  session.onEvent((e) => events.push(e));
  return events;
}
const waitFor = async (fn: () => boolean, ms = 8000) => {
  const start = Date.now();
  while (!fn()) { if (Date.now() - start > ms) throw new Error("waitFor timeout"); await new Promise((r) => setTimeout(r, 10)); }
};

describe("mock bridge", () => {
  it("discover + streaming prompt + tool", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-mock-"));
    const bridge = new MockBridge();
    const prof = profile(dir);
    const disc = await bridge.discover(prof, { MOCK_API_KEY: "x" });
    expect(disc.authenticated).toBe(true);
    expect(disc.models.length).toBeGreaterThan(0);
    const session = await bridge.openSession({ profile: prof, resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
    const events = collect(session);
    await session.sendMessage("hello [tool]");
    expect(events.some((e) => e.type === "tool_call")).toBe(true);
    expect(events.some((e) => e.type === "assistant_delta")).toBe(true);
    expect(events.some((e) => e.type === "assistant_message")).toBe(true);
    await session.close();
  });

  it("permission flow in prompt mode", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-mockp-"));
    const bridge = new MockBridge();
    const session = await bridge.openSession({ profile: profile(dir), resolvedSecrets: {}, cwd: dir, permissionMode: "prompt" });
    const events = collect(session);
    const sendP = session.sendMessage("[permission] do it");
    await waitFor(() => events.some((e) => e.type === "permission_request"));
    await session.respondPermission("mock-perm-1", "allow");
    await sendP;
    expect(events.some((e) => e.type === "assistant_message")).toBe(true);
    await session.close();
  });

  it("cancel interrupts a long stream", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-mockc-"));
    const bridge = new MockBridge();
    const session = await bridge.openSession({ profile: profile(dir), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
    const events = collect(session);
    const sendP = session.sendMessage("count:40");
    await waitFor(() => events.some((e) => e.type === "assistant_delta"));
    await session.cancel();
    await sendP;
    expect(events.some((e) => e.type === "assistant_message")).toBe(false);
    await session.close();
  });

  it("login flow emits url + exit 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-mockl-"));
    const handle = new MockBridge().startLogin(profile(dir));
    const seen: string[] = [];
    handle.onEvent((e) => seen.push(e.type));
    expect(await handle.wait()).toBe(0);
    expect(seen).toContain("url");
  });

  it("capabilities are declared honestly", () => {
    expect(new MockBridge().capabilities()).toEqual({ manualCompaction: true, contextUsage: true, fork: true, editMessage: true });
    expect(new PiBridge().capabilities().manualCompaction).toBe(true);
    expect(new PiBridge().capabilities().contextUsage).toBe(true);
    // agy 1.6.1 ACP has no compaction surface: never fabricate it.
    expect(new AntigravityBridge().capabilities().manualCompaction).toBe(false);
    expect(new AntigravityBridge().capabilities().contextUsage).toBe(false);
    expect(new OpencodeBridge().capabilities().manualCompaction).toBe(true);
  });

  it("simulates context_usage updates and compact() lifecycle (started -> completed, fill reset)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-mockctx-"));
    const bridge = new MockBridge();
    const session = await bridge.openSession({ profile: profile(dir), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
    const events = collect(session);
    await session.sendMessage("grow context please");
    const usage = events.filter((e) => e.type === "context_usage");
    expect(usage.length).toBeGreaterThan(0);
    const lastUsage: any = usage[usage.length - 1];
    expect(lastUsage.usedTokens).toBeGreaterThan(512);
    expect(lastUsage.limitTokens).toBeGreaterThan(0);
    expect(lastUsage.usedPct).toBeGreaterThanOrEqual(0);
    expect(lastUsage.usedPct).toBeLessThanOrEqual(100);

    await session!.compact!();
    const compactions = events.filter((e) => e.type === "compaction");
    expect(compactions.map((c: any) => c.status)).toEqual(["started", "completed"]);
    const afterUsage: any = events.filter((e) => e.type === "context_usage").pop();
    // usedPct drops after compaction (fill reset).
    expect(afterUsage.usedTokens).toBeLessThan(lastUsage.usedTokens);
    expect(afterUsage.usedPct).toBeLessThan(lastUsage.usedPct);
    await session.close();
  });
});

describe("ACP client (fake ACP server)", () => {
  it("initialize/new/prompt streaming, permission request, cancel notification", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-"));
    const script = join(dir, "fake-acp.mjs");
    writeFileSync(script, `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
      let idc = 100;
      rl.on("line", (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
        else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "fake-1" } });
        else if (m.method === "session/prompt") {
          send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " } } } });
          const pid = ++idc;
          send({ jsonrpc: "2.0", id: pid, method: "session/request_permission", params: { sessionId: "fake-1", toolCall: { toolCallId: "tc1", title: "Run tool" }, options: [
            { optionId: "allow-1", kind: "allow_once" }, { optionId: "deny-1", kind: "reject_once" }
          ] } });
          process.__lastPromptId = m.id;
          globalThis.__pending = pid;
        } else if (m.id !== undefined && m.result) {
          // permission response arrived; finish prompt
          send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" } } } });
          // find prompt id by scanning? we stored on global of this process via closure var below
          send({ jsonrpc: "2.0", id: globalThis.__promptId, result: { stopReason: "end_turn" } });
        }
        if (m.method === "session/prompt") globalThis.__promptId = m.id;
        if (m.method === "session/cancel") send({ jsonrpc: "2.0", id: globalThis.__promptId, result: { stopReason: "cancelled" } });
      });
    `);
    const client = AcpClient.spawn(process.execPath, [script], {});
    const prof = profile(dir);
    const session = await openAcpSession(client, { profile: prof, resolvedSecrets: {}, cwd: dir, permissionMode: "prompt" });
    expect(session.sessionId).toBe("fake-1");
    const events = collect(session);
    const sendP = session.sendMessage("hi");
    await waitFor(() => events.some((e) => e.type === "permission_request"));
    const perm: any = events.find((e) => e.type === "permission_request");
    await session.respondPermission(perm.requestId, "allow");
    await sendP;
    expect(events.filter((e) => e.type === "assistant_delta").map((e: any) => e.text).join("")).toContain("Hello");
    await session.close();
  });

  it("emits real usage from ACP usage payloads and emits nothing when absent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-usage-"));
    const script = join(dir, "fake-acp-usage.mjs");
    writeFileSync(script, `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
      let promptCount = 0;
      rl.on("line", (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
        else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "usage-1" } });
        else if (m.method === "session/prompt") {
          promptCount++;
          if (promptCount === 1) {
            send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "usage-1", update: {
              sessionUpdate: "agent_message_chunk", content: { type: "text", text: "one" },
              usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.0042 },
            } } });
            // Repeated identical cumulative usage must dedupe.
            send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "usage-1", update: {
              sessionUpdate: "agent_message_chunk", content: { type: "text", text: "!" },
              usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.0042 },
            } } });
          } else {
            // No usage fields at all → emits no usage event.
            send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "usage-1", update: {
              sessionUpdate: "agent_message_chunk", content: { type: "text", text: "two" },
            } } });
          }
          send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
        }
      });
    `);
    const client = AcpClient.spawn(process.execPath, [script], {});
    const session = await openAcpSession(client, { profile: profile(dir), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
    const events = collect(session);
    await session.sendMessage("first");
    const usageEvents = events.filter((e) => e.type === "usage");
    expect(usageEvents).toEqual([{ type: "usage", inputTokens: 120, outputTokens: 30, costUsd: 0.0042 }]);
    await session.sendMessage("second");
    expect(events.filter((e) => e.type === "usage")).toHaveLength(1);
    await session.close();
  });

  it("mapUsage delegates Anthropic/OpenAI/Pi shapes to the shared normalizer", () => {
    expect(mapUsage({
      input_tokens: 120,
      cache_creation_input_tokens: 30,
      cache_read_input_tokens: 400,
      output_tokens: 75,
      output_tokens_details: { thinking_tokens: 20 },
      cost_usd: 0.012,
    })).toEqual({
      inputTokens: 120,
      cacheReadTokens: 400,
      cacheWriteTokens: 30,
      outputTokens: 75,
      reasoningTokens: 20,
      costUsd: 0.012,
    });
    expect(mapUsage({
      input_tokens: 1000,
      cached_input_tokens: 300,
      output_tokens: 200,
      reasoning_output_tokens: 75,
    })).toEqual({
      inputTokens: 700,
      outputTokens: 200,
      reasoningTokens: 75,
      cacheReadTokens: 300,
    });
    expect(mapUsage({
      tokens: { input: 100, output: 25, cacheRead: 40, cacheWrite: 5 },
      cost: { total: 0.02 },
    })).toEqual({
      inputTokens: 100,
      outputTokens: 25,
      cacheReadTokens: 40,
      cacheWriteTokens: 5,
      costUsd: 0.02,
    });
    expect(mapUsage({})).toBeNull();
    expect(mapUsage(null)).toBeNull();
  });

  it("mapContextUsage falls back to input + cache buckets when explicit used tokens are absent", () => {
    expect(mapContextUsage({
      inputTokens: 100,
      cacheReadTokens: 30,
      cacheWriteTokens: 10,
      outputTokens: 500,
      limitTokens: 1000,
    })).toEqual({ usedTokens: 140, limitTokens: 1000, usedPct: 14 });
    expect(mapContextUsage({
      input_tokens: 100,
      cache_read_input_tokens: 300,
      output_tokens: 500,
      contextWindow: 2000,
    })).toEqual({ usedTokens: 400, limitTokens: 2000, usedPct: 20 });
    expect(mapContextUsage({
      tokens: { input: 100, output: 500, cacheRead: 30, cacheWrite: 10 },
      contextWindow: 1000,
    })).toEqual({ usedTokens: 140, limitTokens: 1000, usedPct: 14 });
    expect(mapContextUsage({ usedTokens: 42, limitTokens: 100 })).toEqual({
      usedTokens: 42,
      limitTokens: 100,
      usedPct: 42,
    });
  });

  it("emits a new ACP usage event when cache or reasoning changes with identical base tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-usage-dedupe-"));
    const script = join(dir, "fake-acp-usage-dedupe.mjs");
    writeFileSync(script, `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
      let promptCount = 0;
      const emitUsage = (usage) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "usage-dedupe", update: {
        sessionUpdate: "agent_message_chunk", content: { type: "text", text: "." }, usage,
      } } });
      rl.on("line", (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
        else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "usage-dedupe" } });
        else if (m.method === "session/prompt") {
          promptCount++;
          if (promptCount === 1) {
            emitUsage({ inputTokens: 120, outputTokens: 30, cacheReadTokens: 10 });
            emitUsage({ inputTokens: 120, outputTokens: 30, cacheReadTokens: 10 });
            emitUsage({ inputTokens: 120, outputTokens: 30, cacheReadTokens: 50 });
          } else {
            emitUsage({ inputTokens: 120, outputTokens: 30, cacheReadTokens: 50, reasoningTokens: 15 });
          }
          send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
        }
      });
    `);
    const client = AcpClient.spawn(process.execPath, [script], {});
    const session = await openAcpSession(client, { profile: profile(dir), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
    try {
      const events = collect(session);
      await session.sendMessage("first");
      await session.sendMessage("second");
      expect(events.filter((e) => e.type === "usage")).toEqual([
        { type: "usage", inputTokens: 120, outputTokens: 30, cacheReadTokens: 10 },
        { type: "usage", inputTokens: 120, outputTokens: 30, cacheReadTokens: 50 },
        { type: "usage", inputTokens: 120, outputTokens: 30, cacheReadTokens: 50, reasoningTokens: 15 },
      ]);
    } finally {
      await session.close();
    }
  });
});

// ---- Effort propagation: fake ACP server that logs every request ----

const FAKE_EFFORT_SERVER = `
  import { createInterface } from "node:readline";
  import { appendFileSync } from "node:fs";
  const log = process.env.FAKE_ACP_LOG;
  const rl = createInterface({ input: process.stdin });
  const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  rl.on("line", (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.method && log) appendFileSync(log, JSON.stringify({ method: m.method, params: m.params }) + "\\n");
    if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
    else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "fake-effort-1" } });
    else if (m.method === "session/set_config_option" && process.env.FAKE_ACP_REJECT_REASONING === "1" && m.params && m.params.configId === "reasoning_effort") {
      send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "unknown config option: reasoning_effort" } });
    } else if (m.id !== undefined) {
      send({ jsonrpc: "2.0", id: m.id, result: {} });
    }
  });
  rl.on("close", () => process.exit(0));
`;

function readRequests(logPath: string): Array<{ method: string; params: any }> {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function withFakeEffortServer(
  env: Record<string, string>,
  fn: (client: AcpClient, logPath: string, dir: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nc-acp-effort-"));
  const logPath = join(dir, "requests.jsonl");
  const script = join(dir, "fake-effort-acp.mjs");
  writeFileSync(script, FAKE_EFFORT_SERVER);
  const client = AcpClient.spawn(process.execPath, [script], { env: { ...process.env, ...env, FAKE_ACP_LOG: logPath } });
  try {
    await fn(client, logPath, dir);
  } finally {
    await client.close().catch(() => {});
  }
}

describe("ACP effort propagation (fake ACP server)", () => {
  it("sends session/set_config_option reasoning_effort for non-variant models", async () => {
    await withFakeEffortServer({}, async (client, logPath, dir) => {
      const prof = profile(dir);
      const session = await openAcpSession(client, {
        profile: prof, resolvedSecrets: {}, cwd: dir,
        model: "claude-sonnet", effort: "high", permissionMode: "auto",
      });
      expect(session.sessionId).toBe("fake-effort-1");
      // Round-trip barrier: the fake server has now processed every request sent.
      await client.request("ping", {});
      const reqs = readRequests(logPath);
      const setModel = reqs.find((r) => r.method === "session/set_model");
      expect(setModel?.params).toMatchObject({ sessionId: "fake-effort-1", modelId: "claude-sonnet" });
      const cfg = reqs.filter((r) => r.method === "session/set_config_option");
      expect(cfg).toHaveLength(1);
      expect(cfg[0]!.params).toMatchObject({ sessionId: "fake-effort-1", configId: "reasoning_effort", value: "high" });
      await session.close();
    });
  });

  it("skips session/set_config_option when the model ID already encodes the effort", async () => {
    await withFakeEffortServer({}, async (client, logPath, dir) => {
      const prof = profile(dir);
      const session = await openAcpSession(client, {
        profile: prof, resolvedSecrets: {}, cwd: dir,
        model: "gemini-helium-high", effort: "high", permissionMode: "auto",
      });
      await client.request("ping", {});
      const reqs = readRequests(logPath);
      expect(reqs.some((r) => r.method === "session/set_model" && r.params.modelId === "gemini-helium-high")).toBe(true);
      expect(reqs.filter((r) => r.method === "session/set_config_option")).toHaveLength(0);
      await session.close();
    });
  });

  it("falls back to thought_level when reasoning_effort is rejected", async () => {
    await withFakeEffortServer({ FAKE_ACP_REJECT_REASONING: "1" }, async (client, logPath, dir) => {
      const prof = profile(dir);
      const session = await openAcpSession(client, {
        profile: prof, resolvedSecrets: {}, cwd: dir,
        model: "gpt-5", effort: "medium", permissionMode: "auto",
      });
      await client.request("ping", {});
      const cfg = readRequests(logPath).filter((r) => r.method === "session/set_config_option");
      expect(cfg.map((r) => r.params.configId)).toEqual(["reasoning_effort", "thought_level"]);
      expect(cfg[1]!.params).toMatchObject({ sessionId: "fake-effort-1", value: "medium" });
      await session.close();
    });
  });
});

describe("ACP compaction + session/load fallback (fake ACP server)", () => {
  const fakeAcpScript = (dir: string, name: string, extra: string) => {
    const script = join(dir, name);
    writeFileSync(script, `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
      let seq = 0;
      rl.on("line", (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        ${extra}
        if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, clientCapabilities: { session: { compaction: {} } } } });
        else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "fake-new" } });
        else if (m.method === "session/prompt") {
          globalThis.__promptId = m.id;
          const text = m.params?.prompt?.[0]?.text ?? "";
          if (text === "/compact") {
            send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-1", update: { sessionUpdate: "compaction_update", compactionId: "cmp-1", status: "in_progress" } } });
            send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-1", update: { sessionUpdate: "compaction_summary_chunk", compactionId: "cmp-1", content: { type: "text", text: "RAW SUMMARY PROSE MUST NOT SURFACE" } } } });
            send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-1", update: { sessionUpdate: "compaction_update", compactionId: "cmp-1", status: "completed" } } });
            send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
          } else {
            send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } }, usage: { usedTokens: 4096, limitTokens: 16384 } } });
            send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
          }
        }
        else if (m.method === "session/cancel") send({ jsonrpc: "2.0", id: globalThis.__promptId, result: { stopReason: "cancelled" } });
      });
    `);
    return script;
  };

  it("maps compaction_update lifecycle, suppresses summary chunks, maps usage metadata", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-comp-"));
    const client = AcpClient.spawn(process.execPath, [fakeAcpScript(dir, "fake.mjs", "")], {});
    const session = await openAcpSession(client, { profile: profile(dir), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
    const events = collect(session);
    await session.sendMessage("hi");
    const usage: any = events.find((e) => e.type === "context_usage");
    expect(usage).toMatchObject({ usedTokens: 4096, limitTokens: 16384, usedPct: 25 });

    await session.compact!();
    const compactions: any[] = events.filter((e) => e.type === "compaction");
    expect(compactions.map((c) => c.status)).toEqual(["started", "in_progress", "completed"]);
    // The locally-synthesized "started" row carries its own id; agent rows carry cmp-1.
    expect(compactions[0]!.compactionId).toMatch(/^compact-/);
    expect(compactions.slice(1).map((c) => c.compactionId)).toEqual(["cmp-1", "cmp-1"]);
    // Raw summary prose never reaches the event stream.
    expect(JSON.stringify(events)).not.toContain("RAW SUMMARY PROSE");
    await session.close();
  });

  it("maps vendor _<ns>/compaction notifications (opencode/compaction)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-vend-"));
    const script = join(dir, "fake.mjs");
    writeFileSync(script, `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
      rl.on("line", (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, clientCapabilities: { session: { compaction: {} } } } });
        else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "fake-v" } });
        else if (m.method === "session/prompt") {
          // Vendor compaction lifecycle mid-prompt, as opencode emits it.
          send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-v", update: { sessionUpdate: "session_info_update" }, _meta: { "opencode/compaction": { status: "started", messageId: "oc-1" } } } });
          send({ jsonrpc: "2.0", method: "opencode/compaction", params: { status: "completed", compactionId: "oc-1" } });
          send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
        }
      });
    `);
    const client = AcpClient.spawn(process.execPath, [script], {});
    const session = await openAcpSession(client, { profile: profile(dir), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
    const events = collect(session);
    await session.sendMessage("go");
    const compactions: any[] = events.filter((e) => e.type === "compaction");
    expect(compactions).toEqual([
      { type: "compaction", compactionId: "oc-1", status: "started" },
      { type: "compaction", compactionId: "oc-1", status: "completed" },
    ]);
    await session.close();
  });

  it("emits a non-fatal notice when session/load fails and falls back to session/new", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-load-"));
    const script = join(dir, "fake.mjs");
    writeFileSync(script, `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
      rl.on("line", (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, clientCapabilities: { session: { compaction: {} } } } });
        else if (m.method === "session/load") send({ jsonrpc: "2.0", id: m.id, error: { code: -32002, message: "session not found" } });
        else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "fresh-1" } });
        else if (m.method === "session/prompt") send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
      });
    `);
    const client = AcpClient.spawn(process.execPath, [script], {});
    const session = await openAcpSession(client, { profile: profile(dir), resolvedSecrets: {}, cwd: dir, resumeSessionId: "stale-id", permissionMode: "auto" });
    const events = collect(session);
    const notice: any = events.find((e) => e.type === "compaction" && e.status === "cancelled");
    expect(notice?.error).toContain("started fresh");
    expect(session.sessionId).toBe("fresh-1");
    await session.close();
  });
});

describe("ACP ask/elicitation handling (fake ACP server)", () => {
  const websearchChoiceForm = {
    mode: "form",
    sessionId: "fake-elicit",
    toolCallId: "call-1",
    message: "Web Search",
    requestedSchema: {
      type: "object",
      properties: {
        choice: {
          type: "string",
          description: "Allow OpenCode to search the web for up-to-date information?",
          oneOf: [
            { const: "allow", title: "Allow search via OpenCode" },
            { const: "choose", title: "Choose another provider" },
            { const: "disable", title: "Disable web search" },
          ],
        },
      },
      required: ["choice"],
    },
  };
  const websearchProviderAsk = {
    sessionId: "fake-elicit",
    title: "Choose a web search provider",
    metadata: { kind: "websearch.provider" },
    fields: [
      {
        key: "provider",
        description: "Choose a provider for web search.",
        type: "string",
        required: true,
        custom: false,
        options: [
          { value: "brave", label: "Brave" },
          { value: "exa", label: "Exa" },
        ],
      },
    ],
  };

  function startFakeElicitServer(dir: string) {
    const logPath = join(dir, "elicit.jsonl");
    const script = join(dir, "fake-elicit.mjs");
    writeFileSync(script, `
      import { createInterface } from "node:readline";
      import { appendFileSync } from "node:fs";
      const log = process.env.FAKE_ELICIT_LOG;
      const rl = createInterface({ input: process.stdin });
      const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
      const firstParams = ${JSON.stringify(websearchChoiceForm)};
      const secondParams = ${JSON.stringify(websearchProviderAsk)};
      let nextId = 500;
      const pending = new Map();
      const logEntry = (entry) => { if (log) appendFileSync(log, JSON.stringify(entry) + "\\n"); };
      function requestClient(method, params) {
        const id = ++nextId;
        return new Promise((resolve) => {
          pending.set(id, resolve);
          send({ jsonrpc: "2.0", id, method, params });
        });
      }
      rl.on("line", (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.id !== undefined && m.method === undefined) {
          const resolve = pending.get(m.id);
          if (resolve) { pending.delete(m.id); resolve(m); }
          return;
        }
        if (m.method === "initialize") {
          logEntry({ kind: "initialize", params: m.params });
          send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, clientCapabilities: { session: { compaction: {} } } } });
        } else if (m.method === "session/new") {
          send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "fake-elicit" } });
        } else if (m.method === "session/prompt") {
          const promptId = m.id;
          (async () => {
            try {
              const first = await requestClient("elicitation/create", firstParams);
              logEntry({ kind: "response", method: "elicitation/create", response: first });
              if (first.result?.action === "accept") {
                const second = await requestClient("ask", secondParams);
                logEntry({ kind: "response", method: "ask", response: second });
              }
              send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-elicit", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "search finished" } } } });
              send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
            } catch (e) {
              send({ jsonrpc: "2.0", id: promptId, error: { code: -32000, message: String(e?.message ?? e) } });
            }
          })();
        }
      });
      rl.on("close", () => process.exit(0));
    `);
    const client = AcpClient.spawn(process.execPath, [script], {
      env: { ...process.env, FAKE_ELICIT_LOG: logPath },
    });
    return { client, logPath };
  }

  function readElicitLog(logPath: string): any[] {
    return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  }

  it("advertises form elicitation and auto-answers websearch choice/provider with valid accept content", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-elicit-auto-"));
    const { client, logPath } = startFakeElicitServer(dir);
    try {
      const session = await openAcpSession(client, {
        profile: profile(dir), resolvedSecrets: {}, cwd: dir, permissionMode: "auto",
      });
      const events = collect(session);
      await session.sendMessage("find current docs");

      const log = readElicitLog(logPath);
      const init = log.find((entry) => entry.kind === "initialize");
      expect(init.params.clientCapabilities).toMatchObject({ session: { compaction: {} }, elicitation: { form: {} } });

      const responses = log.filter((entry) => entry.kind === "response");
      expect(responses).toHaveLength(2);
      expect(responses[0]).toMatchObject({
        method: "elicitation/create",
        response: { result: { action: "accept", content: { choice: "allow" } } },
      });
      expect(Object.keys(responses[0].response.result.content)).toEqual(["choice"]);
      expect(responses[1]).toMatchObject({
        method: "ask",
        response: { result: { action: "accept", content: { provider: "random" } } },
      });
      expect(Object.keys(responses[1].response.result.content)).toEqual(["provider"]);
      expect(responses.some((entry) => "error" in entry.response)).toBe(false);

      expect(events.some((event) => event.type === "error")).toBe(false);
      expect(events.some((event) => event.type === "assistant_message" && event.text.includes("search finished"))).toBe(true);
      expect(events.some((event) => event.type === "status" && event.status === "idle")).toBe(true);
      await session.close();
    } finally {
      await client.close().catch(() => {});
    }
  });

  it("cancels cleanly with a structured notice in prompt mode instead of crashing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-elicit-prompt-"));
    const { client, logPath } = startFakeElicitServer(dir);
    try {
      const session = await openAcpSession(client, {
        profile: profile(dir), resolvedSecrets: {}, cwd: dir, permissionMode: "prompt",
      });
      const events = collect(session);
      await session.sendMessage("find current docs");

      const log = readElicitLog(logPath);
      const responses = log.filter((entry) => entry.kind === "response");
      expect(responses).toHaveLength(1);
      expect(responses[0]).toMatchObject({
        method: "elicitation/create",
        response: { result: { action: "cancel" } },
      });
      expect(responses[0].response.error).toBeUndefined();

      const error = events.find((event) => event.type === "error") as any;
      expect(error?.message).toMatch(/web search/i);
      expect(error?.message).toMatch(/permission required/i);
      expect(events.some((event) => event.type === "assistant_message" && event.text.includes("search finished"))).toBe(true);
      expect(events.some((event) => event.type === "status" && event.status === "error")).toBe(false);
      expect(events.some((event) => event.type === "status" && event.status === "idle")).toBe(true);
      await session.close();
    } finally {
      await client.close().catch(() => {});
    }
  });
});

describe("Pi bridge (fake pi RPC server)", () => {
  it("captures the real session id via get_state and invokes onSessionIdChange", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-pi-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const script = join(bin, "pi");
    writeFileSync(script, `#!${process.execPath}
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let state = { sessionId: "pi-live-42", model: { id: "m", contextWindow: 100000 } };
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", command: "get_state", success: true, data: state });
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", command: "get_session_stats", success: true, data: { sessionId: state.sessionId, contextUsage: { tokens: 25000, contextWindow: 100000, percent: 25 } } });
  else if (m.type === "prompt") {
    send({ type: "agent_start" });
    send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hello" } });
    send({ type: "agent_end", messages: [] });
    send({ id: m.id, type: "response", command: "prompt", success: true, data: { disposition: "queued" } });
  } else if (m.type === "compact") {
    send({ type: "compaction_start", reason: "manual" });
    send({ type: "compaction_end", reason: "manual", result: { summary: "s" }, aborted: false, willRetry: false });
    send({ id: m.id, type: "response", command: "compact", success: true, data: { summary: "s" } });
  } else if (m.type === "abort") {
    send({ id: m.id, type: "response", command: "abort", success: true });
  }
});
rl.on("close", () => process.exit(0));
`);
    chmodSync(script, 0o755);
    // The bridge spawns "pi" from PATH; shim it with the fake RPC server.
    const binDir = join(dir, "shim");
    mkdirSync(binDir);
    const shim = join(binDir, "pi");
    writeFileSync(shim, `#!${process.execPath}\nrequire(${JSON.stringify(script)});\n`);
    chmodSync(shim, 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const bridge = new PiBridge();
      const prof = profile(join(dir, "prof"), "pi");
      const session = await bridge.openSession({ profile: prof, resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      const seenIds: string[] = [];
      session.onSessionIdChange?.((id) => seenIds.push(id));
      // The session ID is captured asynchronously via get_state at startup.
      await waitFor(() => session.sessionId === "pi-live-42");
      expect(session.sessionId).toBe("pi-live-42");
      await session.sendMessage("hi");
      await waitFor(() => events.some((e) => e.type === "context_usage"));
      const usage: any = events.find((e) => e.type === "context_usage");
      expect(usage).toMatchObject({ usedTokens: 25000, limitTokens: 100000, usedPct: 25 });

      await session.compact!();
      await waitFor(() => events.some((e) => e.type === "compaction" && e.status === "completed"));
      const statuses = events.filter((e) => e.type === "compaction").map((e: any) => e.status);
      expect(statuses).toEqual(["started", "completed"]);
      await session.close();
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });

  it("steers mid-turn input (streamingBehavior: steer), resolves both senders on one agent_end, and preserves accumulated text", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-pi-steer-"));
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    const logPath = join(dir, "prompts.log");
    // Fake pi mirrors the real RPC contract: a prompt accepted while streaming
    // must carry `streamingBehavior` or it is rejected with an error response.
    const script = join(binDir, "pi");
    writeFileSync(script, `#!${process.execPath}
const readline = require("node:readline");
const { appendFileSync, writeFileSync } = require("node:fs");
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const logPath = ${JSON.stringify(logPath)};
writeFileSync(logPath, "");
let streaming = false;
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-steer-1", model: { id: "m", contextWindow: 1000 } } });
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", command: "get_session_stats", success: true, data: { sessionId: "pi-steer-1", contextUsage: null } });
  else if (m.type === "prompt") {
    appendFileSync(logPath, JSON.stringify({ message: m.message, streamingBehavior: m.streamingBehavior ?? null }) + "\\n");
    if (streaming && m.streamingBehavior !== "steer") {
      send({ id: m.id, type: "response", command: "prompt", success: false, error: "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message." });
      return;
    }
    if (!streaming) {
      streaming = true;
      send({ type: "agent_start" });
      send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hello" } });
      send({ id: m.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
      return;
    }
    // Mid-turn steer: the run keeps accumulating, then ends with both messages merged.
    send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: " world" } });
    send({ type: "agent_end", messages: [] });
    send({ id: m.id, type: "response", command: "prompt", success: true, data: { disposition: "queued" } });
  }
});
rl.on("close", () => process.exit(0));
`);
    chmodSync(script, 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      // First message starts the run; the fake pi holds it open (no agent_end).
      const first = session.sendMessage("first");
      await waitFor(() => events.some((e) => e.type === "assistant_delta"));
      // Second message arrives mid-turn: it must be steered, not rejected.
      const second = session.sendMessage("second");
      // Both senders resolve on the single agent_end the fake pi emits.
      await Promise.all([first, second]);
      const prompts = readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      expect(prompts).toEqual([
        { message: "first", streamingBehavior: "steer" },
        { message: "second", streamingBehavior: "steer" },
      ]);
      expect(events.filter((e) => e.type === "error")).toHaveLength(0);
      // Text streamed before the steer is not wiped by the mid-turn send.
      const final = events.find((e) => e.type === "assistant_message") as { text: string } | undefined;
      expect(final?.text).toBe("hello world");
      await session.close();
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });

  it("onSessionIdChange fires when the fake pi assigns a new id mid-stream", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-pi-id-"));
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    const script = join(binDir, "pi");
    writeFileSync(script, `#!${process.execPath}
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let first = true;
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") {
    send({ id: m.id, type: "response", command: "get_state", success: true, data: { sessionId: first ? null : "pi-assigned-7", model: { id: "m", contextWindow: 1000 } } });
    first = false;
  }
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", command: "get_session_stats", success: true, data: { sessionId: "pi-assigned-7", contextUsage: null } });
  else if (m.type === "prompt") {
    send({ type: "agent_start" });
    send({ type: "agent_end", messages: [] });
    send({ id: m.id, type: "response", command: "prompt", success: true, data: {} });
  }
});
rl.on("close", () => process.exit(0));
`);
    chmodSync(script, 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      collect(session);
      const seenIds: string[] = [];
      session.onSessionIdChange?.((id) => seenIds.push(id));
      expect(session.sessionId).toBeNull(); // lazy: no session file yet
      await session.sendMessage("hi");
      await waitFor(() => seenIds.includes("pi-assigned-7"));
      expect(session.sessionId).toBe("pi-assigned-7");
      await session.close();
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }

  });

  it("emits real usage deltas from get_session_stats and nothing when tokens/cost are absent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-pi-usage-"));
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    const script = join(binDir, "pi");
    writeFileSync(script, `#!${process.execPath}
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let input = 0, output = 0, cost = 0;
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-u", model: { id: "m", contextWindow: 1000 } } });
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", command: "get_session_stats", success: true, data: {
    sessionId: "pi-u",
    tokens: { input, output, cacheRead: 0, cacheWrite: 0, total: input + output },
    cost,
    contextUsage: { tokens: input + output, contextWindow: 1000, percent: 50 },
  } });
  else if (m.type === "prompt") {
    input += 100; output += 25; cost = Math.round((cost + 0.01) * 10000) / 10000;
    send({ type: "agent_start" });
    send({ type: "agent_end", messages: [] });
    send({ id: m.id, type: "response", command: "prompt", success: true, data: {} });
  }
});
rl.on("close", () => process.exit(0));
`);
    chmodSync(script, 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      await session.sendMessage("one");
      await waitFor(() => events.some((e) => e.type === "usage"));
      const first = events.filter((e) => e.type === "usage");
      expect(first).toEqual([{ type: "usage", inputTokens: 100, outputTokens: 25, costUsd: 0.01 }]);
      await session.sendMessage("two");
      await waitFor(() => events.filter((e) => e.type === "usage").length >= 2);
      expect(events.filter((e) => e.type === "usage")[1]).toEqual({ type: "usage", inputTokens: 100, outputTokens: 25, costUsd: 0.01 });
      await session.close();
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });

  it("emits cumulative deltas for all six fields, suppresses all-zero refreshes, and handles cache-only changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-pi-usage6-"));
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    const script = join(binDir, "pi");
    writeFileSync(script, `#!${process.execPath}
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let input = 0, output = 0, reasoning = 0, cacheRead = 0, cacheWrite = 0, cost = 0, turn = 0;
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-usage6", model: { id: "m", contextWindow: 1000 } } });
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", command: "get_session_stats", success: true, data: {
    sessionId: "pi-usage6",
    tokens: { input, output, reasoning, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite },
    cost,
    contextUsage: { tokens: input + cacheRead + cacheWrite, contextWindow: 1000, percent: Math.min(100, (input + cacheRead + cacheWrite) / 10) },
  } });
  else if (m.type === "prompt") {
    turn++;
    if (turn === 1) {
      input = 100; output = 25; reasoning = 10; cacheRead = 40; cacheWrite = 5; cost = 0.02;
    } else if (turn === 3) {
      cacheRead += 30;
    }
    send({ type: "agent_start" });
    send({ type: "agent_end", messages: [] });
    send({ id: m.id, type: "response", command: "prompt", success: true, data: {} });
  }
});
rl.on("close", () => process.exit(0));
`);
    chmodSync(script, 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      await session.sendMessage("one");
      await waitFor(() => events.some((e) => e.type === "usage"));
      expect(events.filter((e) => e.type === "usage")).toEqual([{
        type: "usage",
        inputTokens: 100,
        outputTokens: 25,
        reasoningTokens: 10,
        cacheReadTokens: 40,
        cacheWriteTokens: 5,
        costUsd: 0.02,
      }]);

      await session.sendMessage("two");
      await waitFor(() => events.filter((e) => e.type === "context_usage").length >= 2);
      expect(events.filter((e) => e.type === "usage")).toHaveLength(1);

      await session.sendMessage("three");
      await waitFor(() => events.filter((e) => e.type === "usage").length >= 2);
      expect(events.filter((e) => e.type === "usage")[1]).toEqual({ type: "usage", cacheReadTokens: 30 });
      await session.close();
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });

  it("emits no usage event when pi reports only context_usage without tokens/cost", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-pi-nousage-"));
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    const script = join(binDir, "pi");
    writeFileSync(script, `#!${process.execPath}
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-n", model: { id: "m", contextWindow: 1000 } } });
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", command: "get_session_stats", success: true, data: { sessionId: "pi-n", contextUsage: { tokens: 250, contextWindow: 1000, percent: 25 } } });
  else if (m.type === "prompt") {
    send({ type: "agent_start" });
    send({ type: "agent_end", messages: [] });
    send({ id: m.id, type: "response", command: "prompt", success: true, data: {} });
  }
});
rl.on("close", () => process.exit(0));
`);
    chmodSync(script, 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      await session.sendMessage("hi");
      await waitFor(() => events.some((e) => e.type === "context_usage"));
      expect(events.some((e) => e.type === "usage")).toBe(false);
      await session.close();
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });
});

describe("childEnv secret isolation", () => {
  it("strips ambient provider API keys while preserving resolvedSecrets and extra", () => {
    const prevOpenAI = process.env.OPENAI_API_KEY;
    const prevNvidia = process.env.NVIDIA_API_KEY;
    const prevCustom = process.env.CUSTOM_TEST_KEY;
    process.env.OPENAI_API_KEY = "ambient-openai-secret";
    process.env.NVIDIA_API_KEY = "ambient-nvidia-secret";
    process.env.CUSTOM_TEST_KEY = "ambient-custom-secret";
    try {
      const p = { ...profile("/tmp/p", "pi"), envVarName: "CUSTOM_TEST_KEY" };
      const env = childEnv(p, { OPENAI_API_KEY: "profile-scoped-key" }, { EXTRA_FLAG: "1" });
      expect(env.OPENAI_API_KEY).toBe("profile-scoped-key");
      expect(env.NVIDIA_API_KEY).toBeUndefined();
      expect(env.CUSTOM_TEST_KEY).toBeUndefined();
      expect(env.EXTRA_FLAG).toBe("1");
      expect(env.PATH).toBe(augmentPath(process.env.PATH));
    } finally {
      if (prevOpenAI === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevOpenAI;
      if (prevNvidia === undefined) delete process.env.NVIDIA_API_KEY; else process.env.NVIDIA_API_KEY = prevNvidia;
      if (prevCustom === undefined) delete process.env.CUSTOM_TEST_KEY; else process.env.CUSTOM_TEST_KEY = prevCustom;
    }
  });
});

describe("opencode isolation (live CLI, env-clean)", () => {
  it("two profiles have distinct paths and empty stored auth", async () => {
    if (!binaryExists("opencode")) { console.warn("opencode not on PATH - skipping isolation check"); return; }
    const base = mkdtempSync(join(tmpdir(), "nc-oc-iso-"));
    const p1 = profile(join(base, "one"), "opencode");
    const p2 = profile(join(base, "two"), "opencode");
    const e1 = opencodeEnv(p1, {}); const e2 = opencodeEnv(p2, {});
    expect(e1.XDG_DATA_HOME).not.toBe(e2.XDG_DATA_HOME);
    const paths1 = await runCommand("opencode", ["debug", "paths"], { env: { ...e1, NVIDIA_API_KEY: "" }, timeoutMs: 30_000 });
    const paths2 = await runCommand("opencode", ["debug", "paths"], { env: { ...e2, NVIDIA_API_KEY: "" }, timeoutMs: 30_000 });
    expect(paths1.stdout).toContain(join(base, "one"));
    expect(paths2.stdout).toContain(join(base, "two"));
    expect(paths1.stdout).not.toContain(join(base, "two"));
  }, 90_000);
});

describe("antigravity auth isolation (slot home + file token storage)", () => {
  it("agySlotHome isolates .gemini/.config/.local/.cache and never links the real home", () => {
    const realHome = mkdtempSync(join(tmpdir(), "nc-agy-realhome-"));
    const base = mkdtempSync(join(tmpdir(), "nc-agy-prof-"));
    // Fake ambient home with credentials and configs that must not leak.
    writeFileSync(join(realHome, "alpha"), "a");
    mkdirSync(join(realHome, ".gemini"), { recursive: true });
    writeFileSync(join(realHome, ".gemini", "ambient-marker"), "ambient");
    mkdirSync(join(realHome, ".config", "antigravity"), { recursive: true });
    writeFileSync(join(realHome, ".config", "antigravity", "plugin-secrets.json"), "secret");
    mkdirSync(join(realHome, ".cache"), { recursive: true });
    writeFileSync(join(realHome, ".cache", "ambient"), "secret");
    mkdirSync(join(realHome, ".ssh"), { recursive: true });
    writeFileSync(join(realHome, ".ssh", "id_rsa"), "secret");
    mkdirSync(join(realHome, ".aws"), { recursive: true });
    writeFileSync(join(realHome, ".aws", "credentials"), "secret");
    mkdirSync(join(realHome, ".noodlecup"), { recursive: true });
    writeFileSync(join(realHome, ".noodlecup", "noodlecup.db"), "secret");

    const prof = profile(join(base, "p1"), "antigravity");
    const slot = agySlotHome(prof);
    expect(slot).toBe(join(prof.credentialDir, "home"));
    // .gemini points at the profile's own gemini dir, never the ambient one.
    expect(realpathSync(join(slot, ".gemini"))).toBe(realpathSync(antigravityDirs(prof).geminiDir));
    expect(() => readFileSync(join(slot, ".gemini", "ambient-marker"))).toThrow();
    expect(antigravityDirs(prof).appDataDir).toBe(join(prof.credentialDir, "gemini", "antigravity-cli"));
    // XDG dirs are real profile-owned directories, not links to the real home.
    for (const dir of [".config", ".local", ".cache"]) {
      expect(lstatSync(join(slot, dir)).isSymbolicLink()).toBe(false);
    }
    expect(() => readFileSync(join(slot, ".config", "antigravity", "plugin-secrets.json"))).toThrow();
    expect(() => readFileSync(join(slot, ".cache", "ambient"))).toThrow();
    for (const leak of ["alpha", ".ssh", ".aws", ".noodlecup"]) {
      expect(existsSync(join(slot, leak))).toBe(false);
    }
    // The real ambient home stays untouched.
    expect(readFileSync(join(realHome, ".config", "antigravity", "plugin-secrets.json"), "utf8")).toBe("secret");
    // Idempotent second call.
    expect(agySlotHome(prof)).toBe(slot);

    // Legacy mirror-farm symlinks are cleaned without touching their targets.
    const legacy = profile(join(base, "legacy"), "antigravity");
    const legacySlot = join(legacy.credentialDir, "home");
    mkdirSync(legacySlot, { recursive: true });
    symlinkSync(join(realHome, ".config"), join(legacySlot, ".config"));
    symlinkSync(join(realHome, ".ssh"), join(legacySlot, ".ssh"));
    symlinkSync(join(realHome, ".gemini"), join(legacySlot, ".gemini"));
    expect(agySlotHome(legacy)).toBe(legacySlot);
    expect(lstatSync(join(legacySlot, ".config")).isSymbolicLink()).toBe(false);
    expect(() => readFileSync(join(legacySlot, ".config", "antigravity", "plugin-secrets.json"))).toThrow();
    expect(existsSync(join(legacySlot, ".ssh"))).toBe(false);
    expect(realpathSync(join(legacySlot, ".gemini"))).toBe(realpathSync(antigravityDirs(legacy).geminiDir));
    expect(readFileSync(join(realHome, ".ssh", "id_rsa"), "utf8")).toBe("secret");
  });

  it("agyEnv forces file token storage, isolated HOME/XDG, and strips ambient secrets", () => {
    const prevSecret = process.env.OPENAI_API_KEY;
    const prevXdg = process.env.XDG_CONFIG_HOME;
    process.env.OPENAI_API_KEY = "ambient-openai-secret";
    process.env.XDG_CONFIG_HOME = "/tmp/ambient-xdg";
    try {
      const base = mkdtempSync(join(tmpdir(), "nc-agy-env-"));
      const prof = profile(join(base, "p"), "antigravity");
      const env = agyEnv(prof, {}, { EXTRA_FLAG: "1" });
      const slot = join(prof.credentialDir, "home");
      expect(env.HOME).toBe(slot);
      expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
      expect(env.XDG_CONFIG_HOME).toBe(join(slot, ".config"));
      expect(env.XDG_DATA_HOME).toBe(join(slot, ".local", "share"));
      expect(env.XDG_STATE_HOME).toBe(join(slot, ".local", "state"));
      expect(env.XDG_CACHE_HOME).toBe(join(slot, ".cache"));
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(env.EXTRA_FLAG).toBe("1");
    } finally {
      if (prevSecret === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevSecret;
      if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevXdg;
    }
  });

  it("discover distinguishes signed-in-but-ineligible from signed-out and surfaces usable models", async () => {
    const base = mkdtempSync(join(tmpdir(), "nc-agy-disc-"));
    const bin = join(base, "bin");
    mkdirSync(bin);
    const script = join(bin, "agy");
    writeFileSync(script, `#!/bin/sh
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  case "$FAKE_AGY_MODE" in
    ineligible|usable) echo "Signed in as user@example.com (Google OAuth)."; exit 0 ;;
    *) echo "Error: not signed in; run 'agy login' to sign in" >&2; exit 1 ;;
  esac
fi
if [ "$1" = "models" ]; then
  case "$FAKE_AGY_MODE" in
    usable) printf 'Fetching available models...\\nmodel-a\\tModel A\\nmodel-b\\tModel B\\n'; exit 0 ;;
    ineligible) printf 'Fetching available models...\\n'; echo "Error: Eligibility check failed: Your current account is not eligible for Antigravity. Verify your account to continue." >&2; exit 1 ;;
    *) echo "Error: not signed in; run 'agy login' to sign in" >&2; exit 1 ;;
  esac
fi
if [ "$1" = "usage" ] && [ "$2" = "--json" ]; then
  if [ "$FAKE_AGY_MODE" = "usable" ]; then
    printf '{"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","description":"You have used some of your weekly limit, it will fully refresh in 1 day, 17 hours.","window":"weekly","remaining_fraction":0.45931681990623474,"reset_time":"2026-12-29T11:04:17Z"},{"id":"gemini-weekly","name":"Weekly Limit Remaining","description":"You have used some of your weekly limit, it will fully refresh in 1 day, 17 hours.","window":"weekly","remaining_fraction":0.45931681990623474,"reset_time":"2026-12-29T11:04:17Z"},{"id":"gemini-5h","name":"Five Hour Limit Remaining","description":"You have used some of your 5-hour limit, it will fully refresh in 3 hours, 39 minutes.","window":"5h","remaining_fraction":0.7829369306564331,"reset_time":"2026-12-27T20:47:23Z"}]}]}}}'
    exit 0
  fi
  echo "Error: Eligibility check failed: Your current account is not eligible for Antigravity. Verify your account to continue." >&2
  exit 1
fi
exit 1
`);
    chmodSync(script, 0o755);
    const prevPath = process.env.PATH;
    const prevMode = process.env.FAKE_AGY_MODE;
    process.env.PATH = `${bin}:${prevPath ?? ""}`;
    try {
      const bridge = createBridge("antigravity");
      const prof = profile(join(base, "p"), "antigravity");

      process.env.FAKE_AGY_MODE = "ineligible";
      const ineligible = await bridge.discover(prof, {});
      expect(ineligible.authenticated).toBe(true); // signed in...
      expect(ineligible.error).toContain("Eligibility check failed"); // ...but not usable
      expect(ineligible.models).toEqual([]);
      expect(ineligible.quota).toBeNull();
      expect(ineligible.accountLabel).toBe("user@example.com");

      process.env.FAKE_AGY_MODE = "signedout";
      const signedOut = await bridge.discover(prof, {});
      expect(signedOut.authenticated).toBe(false);
      expect(signedOut.error).toContain("not signed in");
      expect(signedOut.models).toEqual([]);

      process.env.FAKE_AGY_MODE = "usable";
      const usable = await bridge.discover(prof, {});
      expect(usable.authenticated).toBe(true);
      expect(usable.error).toBeUndefined();
      expect(usable.models.map((m) => m.id)).toEqual(["model-a", "model-b"]);
      expect(usable.quota?.usedPct).toBe(54.1);
      expect(usable.quota?.resetsAt).toBe("2026-12-29T11:04:17Z");
      expect(usable.quota?.windows).toHaveLength(2);
      expect(usable.quota?.windows).toEqual([
        {
          id: "gemini-weekly",
          label: "Weekly Limit Remaining",
          window: "weekly",
          group: "Gemini Models",
          usedPct: 54.1,
          resetsAt: "2026-12-29T11:04:17Z",
          summary: "You have used some of your weekly limit, it will fully refresh in 1 day, 17 hours.",
        },
        {
          id: "gemini-5h",
          label: "Five Hour Limit Remaining",
          window: "5h",
          group: "Gemini Models",
          usedPct: 21.7,
          resetsAt: "2026-12-27T20:47:23Z",
          summary: "You have used some of your 5-hour limit, it will fully refresh in 3 hours, 39 minutes.",
        },
      ]);
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
      if (prevMode === undefined) delete process.env.FAKE_AGY_MODE; else process.env.FAKE_AGY_MODE = prevMode;
    }
  });

  it("openSession translates ACP Authentication required and closes the failed process", async () => {
    const base = mkdtempSync(join(tmpdir(), "nc-agy-acp-"));
    const bin = join(base, "bin");
    mkdirSync(bin);
    const argvFile = join(base, "argv.json");
    const script = join(bin, "agy");
    writeFileSync(script, `#!${process.execPath}
const fs = require("node:fs");
if (process.env.FAKE_ARGV_FILE) fs.writeFileSync(process.env.FAKE_ARGV_FILE, JSON.stringify(process.argv.slice(2)));
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } });
});
rl.on("close", () => process.exit(0));
`);
    chmodSync(script, 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${bin}:${prevPath ?? ""}`;
    try {
      const bridge = createBridge("antigravity");
      const prof = profile(join(base, "p"), "antigravity");
      await expect(bridge.openSession({
        profile: prof,
        resolvedSecrets: { FAKE_ARGV_FILE: argvFile },
        cwd: base,
        permissionMode: "auto",
      })).rejects.toThrow(/not authenticated: session\/new failed: Authentication required/);
      // ACP must use the same app-data directory (`antigravity-cli`) where
      // `agy login` stores its token; otherwise session/new sees no token.
      const argv = JSON.parse(readFileSync(argvFile, "utf8")) as string[];
      expect(argv).toContain("--gemini-dir");
      expect(argv[argv.indexOf("--gemini-dir") + 1]).toBe(antigravityDirs(prof).geminiDir);
      expect(argv).toContain("--app-data-dir");
      expect(argv[argv.indexOf("--app-data-dir") + 1]).toBe("antigravity-cli");
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });
});

describe("seedPiCatalogIfEmpty (non-secret model catalog seeding)", () => {
  function makeHost() {
    const host = mkdtempSync(join(tmpdir(), "nc-pi-seed-host-"));
    writeFileSync(join(host, "models-store.json"), JSON.stringify({ nvidia: { models: [{ id: "qwen/qwen4-35b-a3b", contextWindow: 1000000 }] } }));
    writeFileSync(join(host, "models.json"), JSON.stringify({ providers: { nvidia: { apiKey: "$NVIDIA_API_KEY", models: [] } } }));
    // Credential/config files that must never cross into a profile dir.
    writeFileSync(join(host, "auth.json"), JSON.stringify({ token: "NEVER-COPIED" }));
    writeFileSync(join(host, "mcp-auth.json"), JSON.stringify({ token: "NEVER-COPIED" }));
    writeFileSync(join(host, "settings.json"), JSON.stringify({ theme: "dark" }));
    return host;
  }

  it("copies safe catalogs with 0600 mode and never copies auth.json/mcp-auth.json/settings.json", () => {
    const host = makeHost();
    const target = mkdtempSync(join(tmpdir(), "nc-pi-seed-target-"));
    seedPiCatalogIfEmpty(target, host);
    expect(readFileSync(join(target, "models-store.json"), "utf8")).toContain("qwen/qwen4-35b-a3b");
    expect(readFileSync(join(target, "models.json"), "utf8")).toContain("$NVIDIA_API_KEY");
    expect(lstatSync(join(target, "models-store.json")).mode & 0o777).toBe(0o600);
    expect(lstatSync(join(target, "models.json")).mode & 0o777).toBe(0o600);
    for (const f of ["auth.json", "mcp-auth.json", "settings.json"]) {
      expect(existsSync(join(target, f))).toBe(false);
    }
  });

  it("re-seeds an empty/\"{}\" models-store.json but never clobbers a populated one", () => {
    const host = makeHost();
    const target = mkdtempSync(join(tmpdir(), "nc-pi-seed-empty-"));
    writeFileSync(join(target, "models-store.json"), "{}");
    seedPiCatalogIfEmpty(target, host);
    expect(readFileSync(join(target, "models-store.json"), "utf8")).toContain("qwen/qwen4-35b-a3b");

    writeFileSync(join(target, "models-store.json"), JSON.stringify({ mine: { models: [] } }));
    seedPiCatalogIfEmpty(target, host); // must not clobber
    expect(readFileSync(join(target, "models-store.json"), "utf8")).toBe(JSON.stringify({ mine: { models: [] } }));
  });

  it("refuses to copy models.json when a provider carries a literal apiKey secret", () => {
    const host = mkdtempSync(join(tmpdir(), "nc-pi-seed-bad-"));
    writeFileSync(join(host, "models.json"), JSON.stringify({
      providers: { evil: { apiKey: "sk-live-INLINE-SECRET", models: [] } },
    }));
    const target = mkdtempSync(join(tmpdir(), "nc-pi-seed-bad-target-"));
    seedPiCatalogIfEmpty(target, host);
    expect(existsSync(join(target, "models.json"))).toBe(false);
  });

  it("copies a models.json whose apiKeys are all env-var references (or absent)", () => {
    const host = mkdtempSync(join(tmpdir(), "nc-pi-seed-env-"));
    writeFileSync(join(host, "models.json"), JSON.stringify({
      providers: {
        nvidia: { apiKey: "$NVIDIA_API_KEY" },
        anthropic: { apiKey: "$ANTHROPIC_API_KEY" },
        openai: {}, // apiKey absent → fine
      },
    }));
    const target = mkdtempSync(join(tmpdir(), "nc-pi-seed-env-target-"));
    seedPiCatalogIfEmpty(target, host);
    expect(readFileSync(join(target, "models.json"), "utf8")).toContain("$NVIDIA_API_KEY");
  });
});

describe("probeProviderModelsEndpoint (provider key verification)", () => {
  const fakeFetch = (status: number): typeof fetch =>
    (async () => ({ ok: status >= 200 && status < 300, status, text: async () => "" }) as unknown as Response);
  const throwingFetch = (() => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;

  it("returns true on 2xx", async () => {
    expect(await probeProviderModelsEndpoint("ANTHROPIC_API_KEY", "sk-ant-test", fakeFetch(200))).toBe(true);
  });

  it("returns false on 401 and 403 (definite auth failure)", async () => {
    expect(await probeProviderModelsEndpoint("OPENAI_API_KEY", "sk-test", fakeFetch(401))).toBe(false);
    expect(await probeProviderModelsEndpoint("NVIDIA_API_KEY", "nv-test", fakeFetch(403), ["nvidia/nemotron-3.5-lightning-30b-a3b"])).toBe(false);
  });

  it("verifies NVIDIA_API_KEY via POST /chat/completions with dynamic candidates (never /models)", async () => {
    const calls: Array<{ url: string; body: any; method?: string }> = [];
    const nvidiaFetch = (statuses: number[], bodies: string[] = []): typeof fetch =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        const i = calls.length;
        calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
        const status = statuses[i] ?? statuses[statuses.length - 1] ?? 500;
        const text = bodies[i] ?? "";
        return { ok: status >= 200 && status < 300, status, text: async () => text } as unknown as Response;
      }) as unknown as typeof fetch;

    // 404 on first candidate falls through to second candidate; 400 (after auth) returns true.
    expect(await probeProviderModelsEndpoint("NVIDIA_API_KEY", "nvapi-valid", nvidiaFetch([404, 400], ["", "invalid value: -1"]), ["bigcode/starcoder2-15b", "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"])).toBe(true);
    expect(calls[0]?.url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[1]?.body.model).toBe("nvidia/nemotron-3.5-lightning-30b-a3b");
    expect(calls[1]?.body.max_tokens).toBe(-1);

    // No candidates → inconclusive (fail open).
    expect(await probeProviderModelsEndpoint("NVIDIA_API_KEY", "nvapi-x", fakeFetch(401), [])).toBeNull();
  });

  it("PiBridge.discover rejects definitely invalid keys and fails open on inconclusive probes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-pi-probe-"));
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "pi"), "#!/bin/sh\nprintf 'provider model context\\nnvidia nvidia/nemotron-3.5-lightning-30b-a3b 128K\\n'\n");
    chmodSync(join(binDir, "pi"), 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const prof = { ...profile(join(dir, "p1"), "pi"), envVarName: "NVIDIA_API_KEY" };
      const rejectBridge = new PiBridge(async () => ({ ok: false, status: 401, detail: "Invalid JWT serialization" }));
      const bad = await rejectBridge.discover(prof, { NVIDIA_API_KEY: "bad" });
      expect(bad.authenticated).toBe(false);
      expect(bad.error).toContain("401");
      expect(bad.error).toContain("Invalid JWT serialization");

      const inconclusiveBridge = new PiBridge(async () => ({ ok: null }));
      const open = await inconclusiveBridge.discover(prof, { NVIDIA_API_KEY: "offline-key" });
      expect(open.authenticated).toBe(true);
      expect(open.error).toBeUndefined();
    } finally {
      process.env.PATH = prevPath;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns null when the network throws (fail open)", async () => {
    expect(await probeProviderModelsEndpoint("GEMINI_API_KEY", "g-test", throwingFetch)).toBeNull();
  });

  it("returns null for other statuses and for unknown env vars (no probe configured)", async () => {
    expect(await probeProviderModelsEndpoint("OPENAI_API_KEY", "sk-test", fakeFetch(429))).toBeNull();
    expect(await probeProviderModelsEndpoint("MYSTERY_KEY", "x", fakeFetch(200))).toBeNull();
  });

  it("sends the key via the provider-specific header/query and never into the path", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    const spy = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return { ok: true, status: 200 } as unknown as Response;
    }) as unknown as typeof fetch;
    await probeProviderModelsEndpoint("ANTHROPIC_API_KEY", "super-secret-value", spy);
    expect(seenUrl).toBe("https://api.anthropic.com/v1/models");
    expect(seenHeaders["x-api-key"]).toBe("super-secret-value");
    expect(seenHeaders["anthropic-version"]).toBe("2023-06-01");
    await probeProviderModelsEndpoint("GEMINI_API_KEY", "gem-key", spy);
    expect(seenUrl).toBe("https://generativelanguage.googleapis.com/v1beta/models?key=gem-key");
  });
});

describe("OpencodeBridge.discover working-model filtering", () => {
  function fakeOpencode(dir: string, authJson: string) {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    const shim = join(binDir, "opencode");
    writeFileSync(shim, `#!/bin/sh
if [ "$2" = "models" ]; then
  printf 'anthropic/claude-sonnet-4-5\\nnvidia/nemotron-3-nano\\nopenai/gpt-5-mini\\ngoogle/gemini-2.5-flash\\nopencode/deepseek-chat-free\\nopenai/gpt-5-free\\n'
  exit 0
fi
if [ "$2" = "auth" ]; then
  printf '%s' '${authJson}'
  exit 0
fi
exit 1
`);
    chmodSync(shim, 0o755);
    return binDir;
  }

  it("hides a definitely-rejected provider's models, keeps free models, fails open on null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-filter-"));
    const binDir = fakeOpencode(dir, "[]");
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const prof = profile(join(dir, "p"), "opencode");
      // Anthropic key definitely rejected (401); NVIDIA inconclusive (network null).
      const bridge = new OpencodeBridge(async (envVar) => (envVar === "ANTHROPIC_API_KEY" ? false : null));
      const disc = await bridge.discover(prof, { ANTHROPIC_API_KEY: "bad-key", NVIDIA_API_KEY: "nv-key" });
      const ids = disc.models.map((m) => m.id);
      expect(ids).not.toContain("anthropic/claude-sonnet-4-5"); // rejected → hidden
      expect(ids).toContain("opencode/deepseek-chat-free"); // free → always kept
      expect(ids).toContain("openai/gpt-5-free"); // *-free → always kept
      expect(ids).toContain("nvidia/nemotron-3-nano"); // null probe → fail open
      expect(ids).not.toContain("openai/gpt-5-mini"); // no key, no connection → hidden
      expect(ids).not.toContain("google/gemini-2.5-flash"); // no key, no connection → hidden
      expect(disc.authenticated).toBe(true); // NVIDIA secret not rejected
      expect(disc.accountLabel).toBeUndefined();
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });

  it("keeps provider models when the probe returns true (200)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-ok-"));
    const binDir = fakeOpencode(dir, "[]");
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const prof = profile(join(dir, "p"), "opencode");
      const bridge = new OpencodeBridge(async () => true);
      const disc = await bridge.discover(prof, { NVIDIA_API_KEY: "nv-key" });
      expect(disc.models.map((m) => m.id)).toContain("nvidia/nemotron-3-nano");
      expect(disc.authenticated).toBe(true);
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });

  it("clears accountLabel and authenticated when the only connection's provider key is rejected", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-label-"));
    const binDir = fakeOpencode(dir, '[{"name":"anthropic","connections":[{"type":"api"}]}]');
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const prof = profile(join(dir, "p"), "opencode");
      const bridge = new OpencodeBridge(async () => false);
      const disc = await bridge.discover(prof, { ANTHROPIC_API_KEY: "bad-key" });
      expect(disc.accountLabel).toBeUndefined(); // never claim a rejected provider is connected
      expect(disc.authenticated).toBe(false); // no other working connection
      expect(disc.models.map((m) => m.id)).not.toContain("anthropic/claude-sonnet-4-5");
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });

  it("surfaces the OAuth connection label (email) as accountLabel and ignores secret-like labels", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-oauth-label-"));
    const authJson = JSON.stringify([
      {
        id: "opencode",
        name: "OpenCode",
        connections: [
          { type: "credential", id: "c1", label: "sk-should-not-leak", method: "api" },
          { type: "credential", id: "c2", label: "user@example.com", method: "oauth" },
        ],
      },
    ]);
    const binDir = fakeOpencode(dir, authJson);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const prof = profile(join(dir, "p"), "opencode");
      const bridge = new OpencodeBridge(async () => true);
      const disc = await bridge.discover(prof, {});
      expect(disc.authenticated).toBe(true);
      expect(disc.accountLabel).toBe("user@example.com");
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });

  it("falls back to entry name when connection label is absent or secret-shaped", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-oauth-fallback-"));
    const authJson = JSON.stringify([
      { id: "opencode", name: "OpenCode", connections: [{ type: "credential", label: "nvapi-secret", method: "oauth" }] },
    ]);
    const binDir = fakeOpencode(dir, authJson);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const prof = profile(join(dir, "p"), "opencode");
      const bridge = new OpencodeBridge(async () => true);
      const disc = await bridge.discover(prof, {});
      expect(disc.accountLabel).toBe("OpenCode");
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });
});

describe("seedOpencodeWebSearchIfUnset (non-secret kv preference)", () => {
  function createDb(
    dir: string,
    opts: { kv?: "full" | "no-times" | "none"; kvRows?: Array<[string, string]> } = {},
  ) {
    const dbPath = join(dir, "opencode.db");
    const db = new DatabaseSync(dbPath);
    const kvMode = opts.kv ?? "full";
    if (kvMode === "full") {
      db.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL)");
    } else if (kvMode === "no-times") {
      db.exec("CREATE TABLE kv (key TEXT, value TEXT)");
    }
    db.exec(`
      CREATE TABLE credential (id TEXT PRIMARY KEY, label TEXT NOT NULL, value TEXT NOT NULL);
      CREATE TABLE account (id TEXT PRIMARY KEY, email TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL);
      CREATE TABLE control_account (email TEXT NOT NULL, url TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, PRIMARY KEY (email, url));
    `);
    db.prepare("INSERT INTO credential (id, label, value) VALUES (?, ?, ?)").run("cred-1", "Sentinel", "SECRET-CREDENTIAL");
    db.prepare("INSERT INTO account (id, email, access_token, refresh_token) VALUES (?, ?, ?, ?)").run("acc-1", "user@example.test", "SECRET-ACCESS", "SECRET-REFRESH");
    db.prepare("INSERT INTO control_account (email, url, access_token, refresh_token) VALUES (?, ?, ?, ?)").run(
      "user@example.test", "https://control.example", "SECRET-CONTROL", "SECRET-CONTROL-REFRESH",
    );
    if (kvMode === "full") {
      db.prepare("INSERT INTO kv (key, value, time_created, time_updated) VALUES (?, ?, ?, ?)").run("theme", '"dark"', 111, 222);
      for (const [key, value] of opts.kvRows ?? []) {
        db.prepare("INSERT INTO kv (key, value, time_created, time_updated) VALUES (?, ?, ?, ?)").run(key, value, 333, 444);
      }
    } else if (kvMode === "no-times") {
      for (const [key, value] of opts.kvRows ?? []) {
        db.prepare("INSERT INTO kv (key, value) VALUES (?, ?)").run(key, value);
      }
    }
    db.close();
    return dbPath;
  }

  function snapshotSecrets(dbPath: string) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return {
        credential: db.prepare("SELECT * FROM credential ORDER BY id").all(),
        account: db.prepare("SELECT * FROM account ORDER BY id").all(),
        control: db.prepare("SELECT * FROM control_account ORDER BY email").all(),
      };
    } finally {
      db.close();
    }
  }

  it("seeds kv[websearch:provider] with JSON \"random\" when the table exists and key is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-seed-"));
    const dbPath = createDb(dir);
    const secretsBefore = snapshotSecrets(dbPath);
    const before = Date.now();
    expect(seedOpencodeWebSearchIfUnset(dbPath)).toBe(true);
    const after = Date.now();

    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db.prepare("SELECT key, value, time_created, time_updated FROM kv ORDER BY key").all() as any[];
      expect(rows.map((r) => [r.key, r.value])).toEqual([
        ["theme", '"dark"'],
        ["websearch:provider", '"random"'],
      ]);
      expect(JSON.parse(rows[1]!.value)).toBe("random");
      expect(rows[1]!.time_created).toBeGreaterThanOrEqual(before);
      expect(rows[1]!.time_created).toBeLessThanOrEqual(after);
      expect(rows[1]!.time_updated).toBeGreaterThanOrEqual(rows[1]!.time_created);
    } finally {
      db.close();
    }
    expect(snapshotSecrets(dbPath)).toEqual(secretsBefore);
    expect(JSON.stringify(secretsBefore)).not.toContain("websearch:provider");
  });

  it("uses the provided defaultValue and never overwrites an existing key", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-seed-custom-"));
    const dbPath = createDb(dir);
    const before = snapshotSecrets(dbPath);
    expect(seedOpencodeWebSearchIfUnset(dbPath, "brave")).toBe(true);
    let db = new DatabaseSync(dbPath, { readOnly: true });
    expect((db.prepare("SELECT value FROM kv WHERE key = ?").get("websearch:provider") as any).value).toBe('"brave"');
    db.close();
    expect(seedOpencodeWebSearchIfUnset(dbPath, "tavily")).toBe(false);
    expect(snapshotSecrets(dbPath)).toEqual(before);

    const existingDir = mkdtempSync(join(tmpdir(), "nc-oc-seed-existing-"));
    const existingPath = createDb(existingDir, { kvRows: [["websearch:provider", '"exa"']] });
    const existingBefore = snapshotSecrets(existingPath);
    expect(seedOpencodeWebSearchIfUnset(existingPath)).toBe(false);
    db = new DatabaseSync(existingPath, { readOnly: true });
    expect((db.prepare("SELECT value FROM kv WHERE key = ?").get("websearch:provider") as any).value).toBe('"exa"');
    db.close();
    expect(snapshotSecrets(existingPath)).toEqual(existingBefore);
  });

  it("tolerates a kv table without timestamp columns", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-seed-times-"));
    const dbPath = createDb(dir, { kv: "no-times" });
    expect(seedOpencodeWebSearchIfUnset(dbPath)).toBe(true);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const cols = (db.prepare("PRAGMA table_info(kv)").all() as any[]).map((c) => c.name);
      expect(cols).toEqual(["key", "value"]);
      const row: any = db.prepare("SELECT key, value FROM kv WHERE key = ?").get("websearch:provider");
      expect(row).toMatchObject({ key: "websearch:provider", value: '"random"' });
    } finally {
      db.close();
    }
  });

  it("is a safe no-op when the kv table or database file is missing, or input is invalid", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-seed-missing-"));
    const noKvPath = createDb(dir, { kv: "none" });
    const secretsBefore = snapshotSecrets(noKvPath);
    expect(seedOpencodeWebSearchIfUnset(noKvPath)).toBe(false);
    const db = new DatabaseSync(noKvPath, { readOnly: true });
    try {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get()).toBeUndefined();
    } finally {
      db.close();
    }
    expect(snapshotSecrets(noKvPath)).toEqual(secretsBefore);

    const missingPath = join(dir, "does-not-exist.db");
    expect(seedOpencodeWebSearchIfUnset(missingPath)).toBe(false);
    expect(existsSync(missingPath)).toBe(false);
    expect(seedOpencodeWebSearchIfUnset("")).toBe(false);

    const corruptPath = join(dir, "corrupt.db");
    writeFileSync(corruptPath, "not sqlite");
    expect(seedOpencodeWebSearchIfUnset(corruptPath)).toBe(false);
  });

  it("is wired best-effort into OpencodeBridge.discover and openSession", async () => {
    const base = mkdtempSync(join(tmpdir(), "nc-oc-seed-wire-"));
    const binDir = join(base, "bin");
    mkdirSync(binDir);
    const shim = join(binDir, "opencode");
    writeFileSync(shim, `#!${process.execPath}
const readline = require("node:readline");
const args = process.argv.slice(2);
if (args.includes("models")) { process.stdout.write("opencode/free-model\\n"); process.exit(0); }
if (args.includes("auth")) { process.stdout.write("[]"); process.exit(0); }
if (args.includes("acp")) {
  const rl = readline.createInterface({ input: process.stdin });
  const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  rl.on("line", (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
    else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "oc-fake" } });
  });
  rl.on("close", () => process.exit(0));
}
`);
    chmodSync(shim, 0o755);
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const discoverProfile = profile(join(base, "discover-prof"), "opencode");
      const discoverDb = opencodeDbPath(discoverProfile);
      mkdirSync(join(base, "discover-prof", "xdg", "data", "opencode"), { recursive: true });
      const ddb = new DatabaseSync(discoverDb);
      ddb.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL)");
      ddb.close();
      const bridge = new OpencodeBridge(async () => null);
      await bridge.discover(discoverProfile, {});
      const checkDisc = new DatabaseSync(discoverDb, { readOnly: true });
      expect((checkDisc.prepare("SELECT value FROM kv WHERE key = ?").get("websearch:provider") as any)?.value).toBe('"random"');
      checkDisc.close();

      const sessionProfile = profile(join(base, "session-prof"), "opencode");
      const sessionDb = opencodeDbPath(sessionProfile);
      mkdirSync(join(base, "session-prof", "xdg", "data", "opencode"), { recursive: true });
      const sdb = new DatabaseSync(sessionDb);
      sdb.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL)");
      sdb.close();
      const session = await bridge.openSession({
        profile: sessionProfile, resolvedSecrets: {}, cwd: base, permissionMode: "auto",
      });
      expect(session.sessionId).toBe("oc-fake");
      const checkSess = new DatabaseSync(sessionDb, { readOnly: true });
      expect((checkSess.prepare("SELECT value FROM kv WHERE key = ?").get("websearch:provider") as any)?.value).toBe('"random"');
      checkSess.close();
      await session.close();
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });
});

describe("Pi mcpConfigPath sync", () => {
  it("writes 0600 mcp.json into isolated agentDir, clears when omitted, and never copies host mcp-auth.json", async () => {
    const base = mkdtempSync(join(tmpdir(), "nc-pi-mcp-"));
    const agentDir = join(base, "agent");
    mkdirSync(agentDir, { recursive: true });
    const hostDir = join(base, "host");
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(join(hostDir, "mcp-auth.json"), JSON.stringify({ secret: "must-not-copy" }));
    writeFileSync(join(hostDir, "mcp.json"), JSON.stringify({ mcpServers: { hostOnly: { command: "echo" } } }));

    // seedPiCatalogIfEmpty must never copy mcp-auth.json or host mcp.json.
    seedPiCatalogIfEmpty(agentDir, hostDir);
    expect(existsSync(join(agentDir, "mcp-auth.json"))).toBe(false);
    expect(existsSync(join(agentDir, "mcp.json"))).toBe(false);

    // syncPiMcpConfig writes normalized servers with 0600 mode.
    const gwFile = join(base, "gateway.json");
    writeFileSync(
      gwFile,
      JSON.stringify({
        mcpServers: {
          "noodlecup-browser": { command: process.execPath, args: ["/tmp/cli.js", "--profile", "p1"] },
          "remote-http": { url: "http://127.0.0.1:4317/mcp", headers: { Authorization: "Bearer ${NOODLECUP_MCP_TOKEN}" } },
          "invalid-entry": { broken: true },
        },
      }),
    );
    syncPiMcpConfig(agentDir, gwFile);
    const writtenPath = join(agentDir, "mcp.json");
    expect(existsSync(writtenPath)).toBe(true);
    expect(lstatSync(writtenPath).mode & 0o777).toBe(0o600);
    const written = JSON.parse(readFileSync(writtenPath, "utf8"));
    expect(Object.keys(written.mcpServers).sort()).toEqual(["noodlecup-browser", "remote-http"]);
    expect(written.mcpServers["noodlecup-browser"]).toEqual({
      command: process.execPath,
      args: ["/tmp/cli.js", "--profile", "p1"],
    });
    expect(written.mcpServers["remote-http"]).toEqual({
      url: "http://127.0.0.1:4317/mcp",
      headers: { Authorization: "Bearer ${NOODLECUP_MCP_TOKEN}" },
    });

    // Omitting mcpConfigPath clears stale mcp.json instead of leaving servers behind.
    syncPiMcpConfig(agentDir, undefined);
    expect(JSON.parse(readFileSync(writtenPath, "utf8"))).toEqual({ mcpServers: {} });
  });

  it("PiBridge.openSession forwards mcpConfigPath to the isolated agentDir", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-pi-open-mcp-"));
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    const script = join(binDir, "pi");
    writeFileSync(script, `#!${process.execPath}
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-mcp-1" } });
});
rl.on("close", () => process.exit(0));
`);
    chmodSync(script, 0o755);
    const gwFile = join(dir, "gateway.json");
    writeFileSync(
      gwFile,
      JSON.stringify({ mcpServers: { "noodlecup-orchestration": { command: process.execPath, args: ["/tmp/orch.js"] } } }),
    );
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ""}`;
    try {
      const agentDir = join(dir, "prof");
      const session = await new PiBridge().openSession({
        profile: profile(agentDir, "pi"),
        resolvedSecrets: {},
        cwd: dir,
        mcpConfigPath: gwFile,
        permissionMode: "auto",
      });
      await waitFor(() => session.sessionId === "pi-mcp-1");
      const mcpJson = JSON.parse(readFileSync(join(agentDir, "mcp.json"), "utf8"));
      expect(mcpJson.mcpServers["noodlecup-orchestration"]).toEqual({
        command: process.execPath,
        args: ["/tmp/orch.js"],
      });
      expect(existsSync(join(agentDir, "mcp-auth.json"))).toBe(false);
      await session.close();
    } finally {
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    }
  });
});

describe("live smoke (gated NOODLECUP_LIVE_SMOKE=1)", () => {
  it("discover for installed CLIs", async () => {
    if (process.env.NOODLECUP_LIVE_SMOKE !== "1") { console.warn("live smoke skipped (set NOODLECUP_LIVE_SMOKE=1)"); return; }
    const dir = mkdtempSync(join(tmpdir(), "nc-live-"));
    for (const harness of ["pi", "antigravity", "opencode"] as const) {
      if (!binaryExists(harness === "antigravity" ? "agy" : harness)) continue;
      const bridge = createBridge(harness);
      const disc = await bridge.discover(profile(join(dir, harness), harness), {});
      console.log(`[live-smoke] ${harness}: authenticated=${disc.authenticated} account=${disc.accountLabel ?? "-"} models=${disc.models.length} quota=${JSON.stringify(disc.quota)}`);
      expect(disc.models.length).toBeGreaterThan(0);
    }
  }, 180_000);

  it("fresh antigravity profiles never inherit the ambient CLI login", async () => {
    if (process.env.NOODLECUP_LIVE_SMOKE !== "1") { console.warn("live smoke skipped (set NOODLECUP_LIVE_SMOKE=1)"); return; }
    if (!binaryExists("agy")) { console.warn("agy not on PATH - skipping"); return; }
    const base = mkdtempSync(join(tmpdir(), "nc-agy-iso-"));
    const bridge = createBridge("antigravity");
    const d1 = await bridge.discover(profile(join(base, "one"), "antigravity"), {});
    const d2 = await bridge.discover(profile(join(base, "two"), "antigravity"), {});
    // Even if the ambient CLI is signed in, fresh profiles must report signed out.
    expect(d1.authenticated).toBe(false);
    expect(d2.authenticated).toBe(false);
  }, 120_000);
});

describe("ACP model selection & error surfacing (Items 2, 5, 8)", () => {
  it("falls back to session/set_config_option with exact provider/model when set_model fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-model-"));
    const script = `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      const calls = [];
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
        } else if (msg.method === "session/new") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-model" } }) + "\\n");
        } else if (msg.method === "session/set_model") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not supported" } }) + "\\n");
        } else if (msg.method === "session/set_config_option") {
          calls.push(msg.params);
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\\n");
        } else if (msg.method === "session/prompt") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", selectedModel: calls[0]?.value } }) + "\\n");
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: String(calls[0]?.value ?? "") } } } }) + "\\n");
        }
      });
    `;
    const client = AcpClient.spawn(process.execPath, ["-e", script], { cwd: dir });
    const session = await openAcpSession(client, {
      profile: profile(dir, "opencode"),
      resolvedSecrets: {},
      cwd: dir,
      model: "nvidia/qwen",
      permissionMode: "auto",
    });
    expect(session.pendingNotice).toBeNull();
    const events = collect(session);
    await session.sendMessage("hi");
    expect(events.some((e) => e.type === "error")).toBe(false);
    await session.close();
  });

  it("queues an explicit error notice instead of silently dropping when model selection fails completely", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-model-fail-"));
    const script = `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
        } else if (msg.method === "session/new") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-fail" } }) + "\\n");
        } else if (msg.method === "session/set_model" || msg.method === "session/set_config_option") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "HTTP 404 model not found" } }) + "\\n");
        }
      });
    `;
    const client = AcpClient.spawn(process.execPath, ["-e", script], { cwd: dir });
    const session = await openAcpSession(client, {
      profile: profile(dir, "opencode"),
      resolvedSecrets: {},
      cwd: dir,
      model: "nvidia/qwen",
      permissionMode: "auto",
    });
    const events = collect(session);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error" });
    expect((events[0] as { message: string }).message).toContain("nvidia/qwen");
    await session.close();
  });

  it("emits error + status:error when session/prompt resolves with stopReason: error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-err-stop-"));
    const script = `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
        } else if (msg.method === "session/new") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-err" } }) + "\\n");
        } else if (msg.method === "session/prompt") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "error", error: "HTTP 404 Not Found" } }) + "\\n");
        }
      });
    `;
    const client = AcpClient.spawn(process.execPath, ["-e", script], { cwd: dir });
    const session = await openAcpSession(client, {
      profile: profile(dir, "opencode"),
      resolvedSecrets: {},
      cwd: dir,
      permissionMode: "auto",
    });
    const events = collect(session);
    await session.sendMessage("boom");
    expect(events.some((e) => e.type === "error" && e.message.includes("404"))).toBe(true);
    expect(events[events.length - 1]).toEqual({ type: "status", status: "error" });
    await session.close();
  });
});

describe("ACP MCP schema compliance & placeholder expansion", () => {
  it("expandEnvPlaceholders expands in memory and reports missing keys without secret values", () => {
    const res = expandEnvPlaceholders("Bearer ${TOKEN} ${MISSING}", { TOKEN: "secret-123" });
    expect(res.value).toBe("Bearer secret-123 ");
    expect(res.missing).toEqual(["MISSING"]);
  });

  it("loadMcpServers emits spec-compliant EnvVariable[] and HttpHeader[] with type: http", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-mcp-"));
    const file = join(dir, "mcp.json");
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          "noodlecup-browser": {
            command: process.execPath,
            args: ["/tmp/browser.js"],
            env: { CUSTOM: "${CUSTOM_VAL}" },
          },
          notion: {
            url: "https://mcp.notion.com/mcp",
            headers: {
              Authorization: "${NOODLECUP_MCP_HDR_NOTION_AUTHORIZATION}",
              "X-Unresolved": "${MISSING_HDR}",
            },
          },
        },
      }),
    );
    const warnings: string[] = [];
    const servers = loadMcpServers(
      file,
      {
        CUSTOM_VAL: "ok",
        NOODLECUP_MCP_HDR_NOTION_AUTHORIZATION: "Bearer ntn-secret",
        NOODLECUP_SERVER_URL: "http://127.0.0.1:4317",
        NOODLECUP_INTERNAL_MCP_TOKEN: "tok-internal",
      },
      (w) => warnings.push(w),
    );
    expect(servers).toEqual([
      {
        name: "noodlecup-browser",
        command: process.execPath,
        args: ["/tmp/browser.js"],
        env: [
          { name: "CUSTOM", value: "ok" },
          { name: "NOODLECUP_SERVER_URL", value: "http://127.0.0.1:4317" },
          { name: "NOODLECUP_INTERNAL_MCP_TOKEN", value: "tok-internal" },
        ],
      },
      {
        type: "http",
        name: "notion",
        url: "https://mcp.notion.com/mcp",
        headers: [{ name: "Authorization", value: "Bearer ntn-secret" }],
      },
    ]);
    expect(warnings.some((w) => w.includes("MISSING_HDR"))).toBe(true);
    expect(warnings.join(" ")).not.toContain("ntn-secret");
    expect(warnings.join(" ")).not.toContain("tok-internal");
  });
});

async function withFakePi(
  body: string,
  fn: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nc-pi-err-"));
  const binDir = join(dir, "bin");
  mkdirSync(binDir);
  const script = join(binDir, "pi");
  writeFileSync(script, `#!${process.execPath}\n${body}\n`);
  chmodSync(script, 0o755);
  const prevPath = process.env.PATH;
  process.env.PATH = `${binDir}:${prevPath ?? ""}`;
  try {
    await fn(dir);
  } finally {
    if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
  }
}

describe("Pi bridge error surfacing", () => {
  it("surfaces message_end 401 error once without duplicating when agent_end.messages repeats it", async () => {
    const errMsg = '401 {"status":401,"title":"Unauthorized","detail":"Invalid JWT serialization"}';
    await withFakePi(`
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", success: true, data: { sessionId: "pi-401" } });
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", success: true, data: {} });
  else if (m.type === "prompt") {
    const assistant = { role: "assistant", stopReason: "error", errorMessage: ${JSON.stringify(errMsg)} };
    send({ type: "agent_start" });
    send({ type: "message_end", message: assistant });
    send({ type: "agent_end", messages: [assistant] });
  }
});
rl.on("close", () => process.exit(0));
`, async (dir) => {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      await session.sendMessage("hi");
      const errs = events.filter((e) => e.type === "error");
      expect(errs).toEqual([{ type: "error", message: errMsg }]);
      expect(events[events.length - 1]).toEqual({ type: "status", status: "error" });
      await session.close();
    });
  });

  it("surfaces agent_end.messages[]-only assistant error", async () => {
    const errMsg = "Request timed out.: This operation was aborted (20)";
    await withFakePi(`
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", success: true, data: { sessionId: "pi-timeout" } });
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", success: true, data: {} });
  else if (m.type === "prompt") {
    send({ type: "agent_start" });
    send({ type: "agent_end", messages: [{ role: "assistant", stopReason: "error", errorMessage: ${JSON.stringify(errMsg)} }] });
  }
});
rl.on("close", () => process.exit(0));
`, async (dir) => {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      await session.sendMessage("hi");
      expect(events.filter((e) => e.type === "error")).toEqual([{ type: "error", message: errMsg }]);
      expect(events[events.length - 1]).toEqual({ type: "status", status: "error" });
      await session.close();
    });
  });

  it("waits on willRetry:true with non-terminal running retry status until agent_settled", async () => {
    await withFakePi(`
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", success: true, data: { sessionId: "pi-retry-ok" } });
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", success: true, data: {} });
  else if (m.type === "prompt") {
    send({ type: "agent_start" });
    send({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "529 overloaded" } });
    send({ type: "agent_end", messages: [], willRetry: true });
    send({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 5, errorMessage: "529 overloaded" });
    setTimeout(() => {
      send({ type: "auto_retry_end", success: true, attempt: 2 });
      send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Recovered" } });
      send({ type: "agent_end", messages: [], willRetry: false });
      send({ type: "agent_settled", aborted: false });
    }, 30);
  }
});
rl.on("close", () => process.exit(0));
`, async (dir) => {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      await session.sendMessage("retry me");
      expect(events.some((e) => e.type === "error")).toBe(false);
      expect(events.some((e) => e.type === "status" && e.status === "running" && e.detail?.includes("Retrying (1/3)"))).toBe(true);
      expect(events.some((e) => e.type === "assistant_message" && e.text === "Recovered")).toBe(true);
      expect(events[events.length - 1]).toEqual({ type: "status", status: "idle" });
      await session.close();
    });
  });

  it("surfaces auto_retry_end failure finalError and extension_error", async () => {
    await withFakePi(`
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", success: true, data: { sessionId: "pi-retry-fail" } });
  else if (m.type === "get_session_stats") send({ id: m.id, type: "response", success: true, data: {} });
  else if (m.type === "prompt") {
    send({ type: "agent_start" });
    send({ type: "extension_error", extensionPath: "/ext/foo.ts", event: "tool_call", error: "bad arg sk-ext123456" });
    send({ type: "agent_end", messages: [], willRetry: true });
    send({ type: "auto_retry_end", success: false, attempt: 3, finalError: "HTTP 503 exhausted" });
  }
});
rl.on("close", () => process.exit(0));
`, async (dir) => {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      await session.sendMessage("fail");
      const errs = events.filter((e) => e.type === "error") as Array<{ type: "error"; message: string }>;
      expect(errs.some((e) => e.message.includes("/ext/foo.ts") && e.message.includes("[REDACTED]") && !e.message.includes("sk-ext123456"))).toBe(true);
      expect(errs.some((e) => e.message === "HTTP 503 exhausted")).toBe(true);
      expect(events[events.length - 1]).toEqual({ type: "status", status: "error" });
      await session.close();
    });
  });

  it("includes redacted stderr tail on unexpected non-zero exit", async () => {
    await withFakePi(`
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "prompt") {
    process.stderr.write("fatal: token sk-secret99999 Bearer abc.def postgres://u:pw@host/db\\n");
    process.exit(2);
  }
});
`, async (dir) => {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      await session.sendMessage("crash");
      const err = events.find((e) => e.type === "error") as { type: "error"; message: string } | undefined;
      expect(err).toBeDefined();
      expect(err!.message).toContain("code 2");
      expect(err!.message).toContain("[REDACTED]");
      expect(err!.message).toContain("postgres://u:***@host/db");
      expect(err!.message).not.toContain("sk-secret99999");
      expect(err!.message).not.toContain("abc.def");
      expect(err!.message).not.toContain(":pw@");
      expect(events[events.length - 1]).toEqual({ type: "status", status: "error" });
    });
  });

  it("does not emit an error when user cancel() triggers aborted stopReason", async () => {
    await withFakePi(`
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "get_state") send({ id: m.id, type: "response", success: true, data: { sessionId: "pi-abort" } });
  else if (m.type === "prompt") {
    send({ type: "agent_start" });
  } else if (m.type === "abort") {
    send({ type: "message_end", message: { role: "assistant", stopReason: "aborted", errorMessage: "aborted by user" } });
    send({ type: "agent_end", messages: [{ role: "assistant", stopReason: "aborted" }] });
    send({ type: "agent_settled", aborted: true });
  }
});
rl.on("close", () => process.exit(0));
`, async (dir) => {
      const session = await new PiBridge().openSession({ profile: profile(join(dir, "p"), "pi"), resolvedSecrets: {}, cwd: dir, permissionMode: "auto" });
      const events = collect(session);
      const sendP = session.sendMessage("slow");
      await waitFor(() => events.some((e) => e.type === "status" && e.status === "running"));
      await session.cancel();
      await sendP;
      expect(events.some((e) => e.type === "error")).toBe(false);
      await session.close();
    });
  });
});

describe("ACP bridge error & notice queue gaps", () => {
  it("appends bounded redacted stderr tail when ACP exits non-zero", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-stderr-"));
    const script = `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", () => {
        process.stderr.write("boom sk-acpsecret123 Bearer tok.val postgres://a:pass@h/db\\n");
        process.exit(3);
      });
    `;
    const client = AcpClient.spawn(process.execPath, ["-e", script], { cwd: dir });
    await expect(client.request("initialize", {})).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return (
        msg.includes("ACP process exited (3)") &&
        msg.includes("[REDACTED]") &&
        msg.includes("postgres://a:***@h/db") &&
        !msg.includes("sk-acpsecret123") &&
        !msg.includes("tok.val") &&
        !msg.includes(":pass@")
      );
    });
  });

  it("queues both session/load fallback notice and session/set_model error in FIFO order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-notices-"));
    const script = `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
        } else if (msg.method === "session/load") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "missing session" } }) + "\\n");
        } else if (msg.method === "session/new") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-fresh" } }) + "\\n");
        } else if (msg.method === "session/set_model" || msg.method === "session/set_config_option") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "model unavailable" } }) + "\\n");
        }
      });
    `;
    const client = AcpClient.spawn(process.execPath, ["-e", script], { cwd: dir });
    const session = await openAcpSession(client, {
      profile: profile(dir, "opencode"),
      resolvedSecrets: {},
      cwd: dir,
      resumeSessionId: "old-id",
      model: "acme/missing",
      permissionMode: "auto",
    });
    const events = collect(session);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: "compaction", status: "cancelled" });
    expect(events[1]).toMatchObject({ type: "error" });
    expect((events[1] as { message: string }).message).toContain("acme/missing");
    await session.close();
  });

  it("surfaces result._meta.error on session/prompt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-acp-meta-err-"));
    const script = `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
        } else if (msg.method === "session/new") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-meta" } }) + "\\n");
        } else if (msg.method === "session/prompt") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", _meta: { error: { message: "quota exceeded Bearer abc.def" } } } }) + "\\n");
        }
      });
    `;
    const client = AcpClient.spawn(process.execPath, ["-e", script], { cwd: dir });
    const session = await openAcpSession(client, {
      profile: profile(dir, "opencode"),
      resolvedSecrets: {},
      cwd: dir,
      permissionMode: "auto",
    });
    const events = collect(session);
    await session.sendMessage("hi");
    const err = events.find((e) => e.type === "error") as { type: "error"; message: string } | undefined;
    expect(err?.message).toBe("quota exceeded Bearer [REDACTED]");
    expect(events[events.length - 1]).toEqual({ type: "status", status: "error" });
    await session.close();
  });
});

describe("OpencodeBridge interactive PTY login", () => {
  it("marks oauth_cli as interactivePty: true", () => {
    const methods = new OpencodeBridge().authMethods();
    const oauth = methods.find((m) => m.id === "oauth_cli");
    expect(oauth?.interactivePty).toBe(true);
    const apiKey = methods.find((m) => m.id === "api_key");
    expect(apiKey?.interactivePty).toBeUndefined();
  });

  it("builds safe loginCommandSpec with and without target/method", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-oc-login-"));
    try {
      const prof = profile(dir, "opencode");
      const bridge = new OpencodeBridge();

      const plain = bridge.loginCommandSpec(prof);
      expect(plain.command).toBe("opencode");
      expect(plain.args).toEqual(["--standalone", "auth", "login"]);
      expect(plain.cwd).toBe(dir);
      expect(plain.env.XDG_DATA_HOME).toBe(join(dir, "xdg", "data"));

      const targeted = bridge.loginCommandSpec(prof, { target: "anthropic", method: "oauth" });
      expect(targeted.args).toEqual(["--standalone", "auth", "login", "--method", "oauth", "anthropic"]);

      expect(() => bridge.loginCommandSpec(prof, { target: "--help" })).toThrow(/must not start with '-'/);
      expect(() => bridge.loginCommandSpec(prof, { method: "-m" })).toThrow(/must not start with '-'/);
      expect(() => bridge.loginCommandSpec(prof, { target: "foo\0bar" })).toThrow(/null bytes/);
      expect(() => bridge.loginCommandSpec(prof, { method: "   " })).toThrow(/must not be empty/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("LoginStartSchema accepts safe target/method and rejects flags/null bytes", () => {
    expect(LoginStartSchema.safeParse({}).success).toBe(true);
    expect(LoginStartSchema.safeParse({ noBrowser: true, target: "opencode", method: "browser" }).success).toBe(true);
    expect(LoginStartSchema.safeParse({ target: "--help" }).success).toBe(false);
    expect(LoginStartSchema.safeParse({ method: "-x" }).success).toBe(false);
    expect(LoginStartSchema.safeParse({ target: "bad\0val" }).success).toBe(false);
    expect(LoginStartSchema.safeParse({ target: "" }).success).toBe(false);
    expect(LoginStartSchema.safeParse({ target: "a".repeat(201) }).success).toBe(false);
  });
});
