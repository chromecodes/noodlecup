import type { AuthMethodSpec, HarnessBridge, HarnessSession, LoginFlowHandle, NormalizedEvent, ProfileDiscovery, ProfileRecord, SessionLaunchOptions } from "@noodlecup/domain";
import { SpawnLoginHandle } from "../util.js";
import { spawn } from "node:child_process";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class MockSession implements HarnessSession {
  readonly sessionId = "mock-session";
  private listeners = new Set<(e: NormalizedEvent) => void>();
  private cancelled = false;
  private permResolvers = new Map<string, (d: "allow" | "deny") => void>();
  constructor(private permissionMode: "prompt" | "auto") {}
  private emit(e: NormalizedEvent) { for (const l of this.listeners) { try { l(e); } catch { /* isolation */ } } }
  onEvent(l: (e: NormalizedEvent) => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  async sendMessage(text: string): Promise<void> {
    this.cancelled = false;
    this.emit({ type: "status", status: "running" });
    this.emit({ type: "user_message", text });
    const countMatch = text.match(/count:(\d+)/);
    const reply = countMatch
      ? Array.from({ length: Number(countMatch[1]) }, (_, i) => `token-${i}`).join(" ")
      : `Mock response to: ${text}`;
    if (text.includes("[permission]") && this.permissionMode === "prompt") {
      const requestId = "mock-perm-1";
      this.emit({ type: "permission_request", requestId, title: "Mock tool permission", description: "Allow mock tool?" });
      const decision = await new Promise<"allow" | "deny">((resolve) => { this.permResolvers.set(requestId, resolve); });
      if (this.cancelled) return;
      this.emit({ type: "permission_response", requestId, decision });
      if (decision === "deny") { this.emit({ type: "error", message: "Permission denied by user" }); this.emit({ type: "status", status: "idle" }); return; }
    }
    if (text.includes("[tool]")) {
      this.emit({ type: "tool_call", toolCallId: "mock-tool-1", name: "mock_echo", input: { text } });
      await sleep(10);
      if (this.cancelled) return;
      this.emit({ type: "tool_result", toolCallId: "mock-tool-1", name: "mock_echo", output: `echo: ${text}` });
    }
    this.emit({ type: "thinking", text: "Considering the mock prompt…" });
    let accumulated = "";
    for (const chunk of reply.match(/.{1,12}(\s|$)/g) ?? [reply]) {
      if (this.cancelled) return;
      await sleep(countMatch ? 25 : 5);
      if (this.cancelled) return;
      accumulated += chunk;
      this.emit({ type: "assistant_delta", text: chunk });
    }
    if (this.cancelled) return;
    this.emit({ type: "assistant_message", text: accumulated });
    this.emit({ type: "status", status: "idle" });
  }
  async respondPermission(requestId: string, decision: "allow" | "deny"): Promise<void> {
    const r = this.permResolvers.get(requestId);
    if (!r) throw new Error(`unknown permission request: ${requestId}`);
    this.permResolvers.delete(requestId);
    r(decision);
  }
  async cancel(): Promise<void> {
    this.cancelled = true;
    for (const [, r] of this.permResolvers) r("deny");
    this.permResolvers.clear();
  }
  async close(): Promise<void> { await this.cancel(); }
}

export class MockBridge implements HarnessBridge {
  readonly harnessId = "mock" as const;
  readonly displayName = "Mock";
  authMethods(): AuthMethodSpec[] {
    return [
      { id: "api_key", label: "Mock API Key", kind: "api_key", envVarOptions: ["MOCK_API_KEY"] },
      { id: "oauth_cli", label: "Mock Sign-in", kind: "oauth_cli", supportsNoBrowser: true },
    ];
  }
  startLogin(profile: ProfileRecord): LoginFlowHandle {
    void profile;
    // Deterministic fake login: emits a URL then exits 0 (echo-based process).
    const child = spawn(process.execPath, ["-e", "console.log('https://mock.local/auth?state=1'); console.log('Mock sign-in complete');"], { stdio: ["pipe", "pipe", "pipe"] });
    return new SpawnLoginHandle(child);
  }
  async discover(profile: ProfileRecord, resolvedSecrets: Record<string, string>): Promise<ProfileDiscovery> {
    void profile;
    const authenticated = Object.keys(resolvedSecrets).length > 0 || profile.authMethod === "oauth_cli";
    return {
      authenticated,
      accountLabel: "mock@example.com",
      planLabel: "Mock",
      models: [
        { id: "mock-1", label: "Mock 1" },
        { id: "mock-2", label: "Mock 2" },
      ],
      quota: { usedPct: 0, summary: "mock quota" },
    };
  }
  async openSession(opts: SessionLaunchOptions): Promise<HarnessSession> {
    return new MockSession(opts.permissionMode);
  }
}
