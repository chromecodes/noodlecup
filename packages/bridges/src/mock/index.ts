import type { AuthMethodSpec, HarnessBridge, HarnessCapabilities, HarnessSession, LoginFlowHandle, NormalizedEvent, ProfileDiscovery, ProfileRecord, SessionLaunchOptions } from "@noodlecup/domain";
import { SpawnLoginHandle } from "../util.js";
import { spawn } from "node:child_process";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class MockSession implements HarnessSession {
  readonly sessionId = "mock-session";
  private listeners = new Set<(e: NormalizedEvent) => void>();
  private cancelled = false;
  private permResolvers = new Map<string, (d: "allow" | "deny") => void>();
  /** Deterministic simulated context fill; grows with each turn. */
  private usedTokens = 512;
  private readonly limitTokens = 32_768;
  constructor(private permissionMode: "prompt" | "auto") {}
  private emit(e: NormalizedEvent) { for (const l of this.listeners) { try { l(e); } catch { /* isolation */ } } }
  onEvent(l: (e: NormalizedEvent) => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l); }; }

  private emitContextUsage(): void {
    const usedPct = Math.min(100, Math.round((this.usedTokens / this.limitTokens) * 1000) / 10);
    this.emit({ type: "context_usage", usedTokens: this.usedTokens, limitTokens: this.limitTokens, usedPct });
  }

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
    // Simulated context fill grows deterministically per turn.
    this.usedTokens = Math.min(this.limitTokens, this.usedTokens + Math.max(64, Math.round(text.length / 4) + 64));
    this.emitContextUsage();
    this.emit({ type: "status", status: "idle" });
  }

  /** Deterministic compaction lifecycle: started -> completed with the fill reset. */
  async compact(): Promise<void> {
    const compactionId = "mock-compact-1";
    this.emit({ type: "compaction", compactionId, status: "started" });
    await sleep(20);
    this.emit({ type: "compaction", compactionId, status: "completed" });
    this.usedTokens = 512;
    this.emitContextUsage();
  }

  async respondPermission(requestId: string, decision: "allow" | "deny"): Promise<void> {
    const r = this.permResolvers.get(requestId);
    if (!r) throw new Error(`unknown permission request: ${requestId}`);
    this.permResolvers.delete(requestId);
    r(decision);
  }
  async respondAllPermissions(decision: "allow" | "deny"): Promise<number> {
    const entries = [...this.permResolvers];
    this.permResolvers.clear();
    for (const [, r] of entries) r(decision);
    return entries.length;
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
  capabilities(): HarnessCapabilities {
    // Test double: simulates every context-management surface deterministically.
    return { manualCompaction: true, contextUsage: true, fork: true, editMessage: true };
  }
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