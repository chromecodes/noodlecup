import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { chmodSync, existsSync, lstatSync, writeFileSync, readFileSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { NormalizedEvent, ProfileRecord } from "@noodlecup/domain";
import { createBridge, MockBridge, PiBridge, AntigravityBridge, OpencodeBridge, binaryExists, runCommand, seedPiCatalogIfEmpty, probeProviderModelsEndpoint } from "./index.js";
import { opencodeEnv } from "./opencode/index.js";
import { agyEnv, agySlotHome, antigravityDirs } from "./antigravity/index.js";
import { childEnv } from "./util.js";
import { AcpClient, openAcpSession } from "./acp/client.js";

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
      expect(env.PATH).toBe(process.env.PATH);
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
    printf '{"command":{"data":{"groups":[{"buckets":[{"id":"gemini-weekly","remaining_fraction":0.8,"description":"ok","reset_time":"2026-12-22T00:00:00Z"}]}]}}}'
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
      expect(usable.quota?.usedPct).toBe(20);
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
    (async () => ({ ok: status >= 200 && status < 300, status }) as unknown as Response);
  const throwingFetch = (() => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;

  it("returns true on 2xx", async () => {
    expect(await probeProviderModelsEndpoint("ANTHROPIC_API_KEY", "sk-ant-test", fakeFetch(200))).toBe(true);
  });

  it("returns false on 401 and 403 (definite auth failure)", async () => {
    expect(await probeProviderModelsEndpoint("OPENAI_API_KEY", "sk-test", fakeFetch(401))).toBe(false);
    expect(await probeProviderModelsEndpoint("NVIDIA_API_KEY", "nv-test", fakeFetch(403))).toBe(false);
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
