import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { AuthMethodSpec, HarnessBridge, HarnessCapabilities, HarnessSession, LoginFlowHandle, NormalizedEvent, ProfileDiscovery, ProfileRecord, SessionLaunchOptions } from "@noodlecup/domain";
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

const num = (v: any): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

class PiSession implements HarnessSession {
  private listeners = new Set<(e: NormalizedEvent) => void>();
  private idListeners = new Set<(id: string) => void>();
  private buffer = "";
  private accumulated = "";
  private cancelled = false;
  private turnResolve: (() => void) | null = null;
  private seq = 0;
  private sessionIdValue: string | null;
  /** Resolvers for in-flight RPC requests keyed by id. */
  private rpcPending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  /** Set while a manual compact() is in flight so its compaction_* events map to lifecycle rows. */
  private compactionActive = false;

  constructor(private proc: ChildProcess, sessionId: string | null) {
    this.sessionIdValue = sessionId;
    proc.stdout?.on("data", (d: Buffer) => this.onData(d));
    proc.stderr?.on("data", () => { /* never surface child stderr secrets */ });
    proc.on("close", () => { this.turnResolve?.(); for (const [, p] of this.rpcPending) p.reject(new Error("pi process closed")); this.rpcPending.clear(); });
    // Capture the real session ID: pi assigns it lazily, so ask get_state right
    // away and again after the first turn starts.
    void this.refreshSessionId();
  }

  get sessionId(): string | null { return this.sessionIdValue; }

  private emit(e: NormalizedEvent) { for (const l of this.listeners) { try { l(e); } catch { /* isolation */ } } }

  private setSessionId(id: string) {
    if (!id || this.sessionIdValue === id) return;
    this.sessionIdValue = id;
    for (const l of this.idListeners) { try { l(id); } catch { /* isolation */ } }
  }

  onSessionIdChange(cb: (id: string) => void): () => void {
    this.idListeners.add(cb);
    return () => { this.idListeners.delete(cb); };
  }

  /** Sends an RPC command and resolves with the `data` payload of its response. */
  private rpc(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = `rpc-${++this.seq}`;
    return new Promise((resolve, reject) => {
      this.rpcPending.set(id, { resolve, reject });
      this.send({ id, type: method, ...params });
    }).catch(() => null);
  }

  private async refreshSessionId(): Promise<void> {
    const state = await this.rpc("get_state");
    if (state && typeof state.sessionId === "string") this.setSessionId(state.sessionId);
  }

  /** Maps pi's get_session_stats contextUsage ({tokens, contextWindow, percent}) to a context_usage event. */
  private async refreshContextUsage(): Promise<void> {
    const stats = await this.rpc("get_session_stats");
    const cu = stats?.contextUsage;
    const tokens = num(cu?.tokens);
    const window = num(cu?.contextWindow);
    // pi reports tokens:null when the projection has nothing measurable
    // (e.g. right after a compaction) — treat as "no usage data".
    if (tokens === null || window === null || window <= 0) return;
    const pctRaw = num(cu?.percent);
    const usedPct = pctRaw !== null ? Math.min(100, Math.max(0, pctRaw)) : Math.min(100, (tokens / window) * 100);
    this.emit({ type: "context_usage", usedTokens: tokens, limitTokens: window, usedPct: Math.round(usedPct * 10) / 10 });
  }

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
      if (msg.id && this.rpcPending.has(String(msg.id))) {
        const p = this.rpcPending.get(String(msg.id))!;
        this.rpcPending.delete(String(msg.id));
        if (msg.success === false) p.reject(new Error(String(msg.error ?? "pi rpc error")));
        else p.resolve(msg.data);
        return;
      }
      if (msg.success === false) this.emit({ type: "error", message: String(msg.error ?? "pi rpc error") });
      return;
    }
    if (t === "message_update") {
      const ev = msg.assistantMessageEvent ?? {};
      if (ev.type === "text_delta" && typeof ev.delta === "string") { this.accumulated += ev.delta; this.emit({ type: "assistant_delta", text: ev.delta }); }
      else if ((ev.type === "thinking_delta" || ev.type === "thinking") && typeof ev.delta === "string") this.emit({ type: "thinking", text: ev.delta });
      // message_update carries per-message usage; the context window fill is
      // only meaningful from get_session_stats, which agent_end triggers.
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
    if (t === "compaction_start") {
      this.compactionActive = true;
      this.emit({ type: "compaction", status: "started" });
      return;
    }
    if (t === "compaction_end") {
      this.compactionActive = false;
      if (msg.aborted === true) this.emit({ type: "compaction", status: "cancelled" });
      else if (msg.errorMessage) this.emit({ type: "compaction", status: "failed", error: String(msg.errorMessage) });
      else this.emit({ type: "compaction", status: "completed" });
      void this.refreshContextUsage();
      return;
    }
    if (t === "agent_end") {
      if (!this.cancelled && this.accumulated) this.emit({ type: "assistant_message", text: this.accumulated });
      if (!this.cancelled) this.emit({ type: "status", status: "idle" });
      this.turnResolve?.(); this.turnResolve = null;
      // Context fill and session id are cheap to refresh once per turn end.
      void this.refreshContextUsage();
      void this.refreshSessionId();
      return;
    }
    if (t === "agent_start") { this.emit({ type: "status", status: "running" }); void this.refreshSessionId(); }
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
  /** Native RPC compaction. Lifecycle events (compaction_start/end) arrive on the stream. */
  async compact(): Promise<void> {
    const result = await this.rpc("compact");
    if (result === null) {
      // RPC failed or the process is gone; if no lifecycle events surfaced,
      // record a calm failure row so the UI never waits on a dangling row.
      if (!this.compactionActive) this.emit({ type: "compaction", status: "failed", error: "compaction could not be started" });
    }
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
  capabilities(): HarnessCapabilities {
    return {
      manualCompaction: true, // pi RPC exposes a native `compact` command (verified live, pi 1.10.0)
      contextUsage: true,     // get_session_stats reports contextUsage {tokens, contextWindow, percent}
      fork: true,             // pi CLI supports --fork / RPC fork
      editMessage: true,      // pi session trees allow navigating/replaying from prior entries
    };
  }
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