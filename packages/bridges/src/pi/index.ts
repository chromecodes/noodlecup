import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { AuthMethodSpec, HarnessBridge, HarnessSession, LoginFlowHandle, NormalizedEvent, ProfileDiscovery, ProfileRecord, SessionLaunchOptions } from "@noodlecup/domain";
import { childEnv, ensureDir, runCommand, spawnLogin } from "../util.js";

export function piDirs(profile: ProfileRecord) {
  return { agentDir: profile.credentialDir, sessionDir: join(profile.credentialDir, "sessions") };
}

const ENV_TO_PROVIDER: Record<string, string> = {
  ANTHROPIC_API_KEY: "anthropic",
  OPENAI_API_KEY: "openai",
  GEMINI_API_KEY: "google",
  GOOGLE_API_KEY: "google",
  GROQ_API_KEY: "groq",
  NVIDIA_API_KEY: "nvidia",
};

class PiSession implements HarnessSession {
  private listeners = new Set<(e: NormalizedEvent) => void>();
  private buffer = "";
  private accumulated = "";
  private cancelled = false;
  private turnResolve: (() => void) | null = null;
  private seq = 0;

  constructor(private proc: ChildProcess, readonly sessionId: string | null) {
    proc.stdout?.on("data", (d: Buffer) => this.onData(d));
    proc.stderr?.on("data", () => { /* never surface child stderr secrets */ });
    proc.on("close", () => { this.turnResolve?.(); });
  }
  private emit(e: NormalizedEvent) { for (const l of this.listeners) { try { l(e); } catch { /* isolation */ } } }
  private onData(d: Buffer) {
    this.buffer += d.toString();
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: any;
      try { msg = JSON.parse(line); } catch { continue; }
      this.handle(msg);
    }
  }
  private handle(msg: any) {
    const t = String(msg.type ?? "");
    if (t === "response") {
      if (msg.success === false) this.emit({ type: "error", message: String(msg.error ?? "pi rpc error") });
      return;
    }
    if (t === "message_update") {
      const ev = msg.assistantMessageEvent ?? {};
      if (ev.type === "text_delta" && typeof ev.delta === "string") { this.accumulated += ev.delta; this.emit({ type: "assistant_delta", text: ev.delta }); }
      else if ((ev.type === "thinking_delta" || ev.type === "thinking") && typeof ev.delta === "string") this.emit({ type: "thinking", text: ev.delta });
      return;
    }
    if (t === "tool_execution_start") {
      this.emit({ type: "tool_call", toolCallId: String(msg.toolCallId ?? `tool-${++this.seq}`), name: String(msg.toolName ?? "tool"), ...(msg.args !== undefined ? { input: msg.args } : {}) });
      return;
    }
    if (t === "tool_execution_end") {
      const out = typeof msg.result === "string" ? msg.result : msg.result !== undefined ? JSON.stringify(msg.result) : undefined;
      this.emit({ type: "tool_result", toolCallId: String(msg.toolCallId ?? "tool"), ...(msg.toolName ? { name: String(msg.toolName) } : {}), ...(out !== undefined ? { output: out } : {}), ...(msg.isError ? { isError: true, error: out ?? "tool failed" } : {}) });
      return;
    }
    if (t === "agent_end") {
      if (!this.cancelled && this.accumulated) this.emit({ type: "assistant_message", text: this.accumulated });
      if (!this.cancelled) this.emit({ type: "status", status: "idle" });
      this.turnResolve?.(); this.turnResolve = null;
      return;
    }
    if (t === "agent_start") this.emit({ type: "status", status: "running" });
  }
  private send(obj: any) { try { this.proc.stdin?.write(JSON.stringify(obj) + "\n"); } catch { /* closed */ } }
  onEvent(l: (e: NormalizedEvent) => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  async sendMessage(text: string): Promise<void> {
    this.accumulated = ""; this.cancelled = false;
    const done = new Promise<void>((resolve) => { this.turnResolve = resolve; });
    this.send({ id: `msg-${++this.seq}`, type: "prompt", message: text });
    await done;
  }
  async respondPermission(): Promise<void> {
    // Pi RPC has no permission-request channel; tool gating is not available in v1.0.
    // The server records the decision; see docs/architecture-decisions.md.
  }
  async cancel(): Promise<void> {
    this.cancelled = true;
    this.send({ id: `abort-${++this.seq}`, type: "abort" });
    this.turnResolve?.(); this.turnResolve = null;
  }
  async close(): Promise<void> {
    try { this.proc.stdin?.end(); } catch { /* noop */ }
    try { this.proc.kill("SIGTERM"); } catch { /* noop */ }
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => { try { this.proc.kill("SIGKILL"); } catch { /* noop */ } resolve(); }, 1500);
      this.proc.on("close", () => { clearTimeout(t); resolve(); });
      if (this.proc.exitCode !== null) { clearTimeout(t); resolve(); }
    });
  }
}

export class PiBridge implements HarnessBridge {
  readonly harnessId = "pi" as const;
  readonly displayName = "Pi";
  authMethods(): AuthMethodSpec[] {
    return [
      { id: "api_key", label: "API Key (env)", kind: "api_key", envVarOptions: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "NVIDIA_API_KEY"] },
      { id: "oauth_cli", label: "Provider Sign-in", kind: "oauth_cli", supportsNoBrowser: true },
    ];
  }
  startLogin(profile: ProfileRecord, opts?: { noBrowser?: boolean }): LoginFlowHandle {
    const provider = (profile.envVarName && ENV_TO_PROVIDER[profile.envVarName]) || "anthropic";
    const args = ["--agent-dir", piDirs(profile).agentDir, "auth", "login", provider, ...(opts?.noBrowser ? ["--no-browser"] : [])];
    return spawnLogin("pi", args, { env: childEnv(profile, {}), cwd: profile.credentialDir });
  }
  async discover(profile: ProfileRecord, resolvedSecrets: Record<string, string>): Promise<ProfileDiscovery> {
    const { agentDir, sessionDir } = piDirs(profile);
    const env = childEnv(profile, resolvedSecrets);
    const res = await runCommand("pi", ["--agent-dir", agentDir, "--session-dir", sessionDir, "--list-models"], { env, timeoutMs: 60_000 });
    const models: Array<{ id: string; label: string }> = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("provider") || t.startsWith("-")) continue;
      const parts = t.split(/\s+/);
      const model = parts[1];
      if (model) models.push({ id: model, label: model });
    }
    let authenticated = Object.values(resolvedSecrets).some((v) => v.length > 0);
    if (!authenticated && profile.envVarName && process.env[profile.envVarName]) authenticated = true;
    const authFile = join(agentDir, "auth.json");
    if (!authenticated && existsSync(authFile)) {
      try { const raw = readFileSync(authFile, "utf8").trim(); if (raw && raw !== "{}") authenticated = true; } catch { /* ignore */ }
    }
    let accountLabel: string | undefined;
    // Do not leak credential contents; account label only if auth.json has harmless metadata keys.
    return { authenticated, ...(accountLabel ? { accountLabel } : {}), models, quota: null };
  }
  async openSession(opts: SessionLaunchOptions): Promise<HarnessSession> {
    const { agentDir, sessionDir } = piDirs(opts.profile);
    await ensureDir(agentDir); await ensureDir(sessionDir);
    const args = ["--mode", "rpc", "--agent-dir", agentDir, "--session-dir", sessionDir];
    if (opts.model) args.push("--model", opts.model);
    if (opts.effort) args.push("--thinking", opts.effort);
    if (opts.resumeSessionId) args.push("--session", opts.resumeSessionId);
    const proc = spawn("pi", args, { env: childEnv(opts.profile, opts.resolvedSecrets), cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
    return new PiSession(proc, opts.resumeSessionId ?? null);
  }
}
