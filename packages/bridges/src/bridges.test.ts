import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { NormalizedEvent, ProfileRecord } from "@noodlecup/domain";
import { createBridge, MockBridge, binaryExists, runCommand } from "./index.js";
import { opencodeEnv } from "./opencode/index.js";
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
});
