import { spawn, type ChildProcess } from "node:child_process";
import type { HarnessSession, NormalizedEvent, SessionLaunchOptions } from "@noodlecup/domain";

type JsonRpcId = number;

interface Pending { resolve: (v: any) => void; reject: (e: Error) => void; method: string }

export class AcpClient {
  private proc: ChildProcess;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<JsonRpcId, Pending>();
  private notifListeners = new Set<(method: string, params: any) => void>();
  requestHandler: ((method: string, params: any) => Promise<any>) | null = null;
  readonly stderrChunks: string[] = [];

  constructor(proc: ChildProcess) {
    this.proc = proc;
    proc.stdout?.on("data", (d: Buffer) => this.onData(d));
    proc.stderr?.on("data", (d: Buffer) => { this.stderrChunks.push(d.toString()); });
    proc.on("error", (e) => this.failAll(e));
    proc.on("close", (code) => { if (code !== 0 && code !== null) this.failAll(new Error(`ACP process exited (${code})`)); });
  }
  static spawn(command: string, args: string[], opts: { env?: NodeJS.ProcessEnv; cwd?: string }): AcpClient {
    const proc = spawn(command, args, { env: opts.env ?? process.env, cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
    return new AcpClient(proc);
  }
  private failAll(e: Error) {
    for (const [, p] of this.pending) p.reject(e);
    this.pending.clear();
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
    if (msg.method && msg.id !== undefined) {
      // Agent -> client request.
      const respond = async () => {
        if (!this.requestHandler) { this.send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `unhandled method ${msg.method}` } }); return; }
        try {
          const result = await this.requestHandler(msg.method, msg.params ?? {});
          this.send({ jsonrpc: "2.0", id: msg.id, result: result ?? {} });
        } catch (e: any) {
          this.send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(e?.message ?? e) } });
        }
      };
      void respond();
      return;
    }
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${p.method} failed: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method) {
      for (const l of this.notifListeners) { try { l(msg.method, msg.params ?? {}); } catch { /* isolation */ } }
    }
  }
  send(obj: any) { try { this.proc.stdin?.write(JSON.stringify(obj) + "\n"); } catch { /* closed */ } }
  request(method: string, params: any): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  notify(method: string, params: any) { this.send({ jsonrpc: "2.0", method, params }); }
  onNotification(l: (method: string, params: any) => void): () => void { this.notifListeners.add(l); return () => { this.notifListeners.delete(l); }; }
  async close(): Promise<void> {
    try { this.proc.stdin?.end(); } catch { /* noop */ }
    try { this.proc.kill("SIGTERM"); } catch { /* noop */ }
    const proc = this.proc;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* noop */ } resolve(); }, 1500);
      proc.on("close", () => { clearTimeout(t); resolve(); });
      if (proc.exitCode !== null) { clearTimeout(t); resolve(); }
    });
  }
}

interface PendingPermission { jsonRpcId: any; options: any[] }

export class AcpSession implements HarnessSession {
  private listeners = new Set<(e: NormalizedEvent) => void>();
  private pendingPerms = new Map<string, PendingPermission>();
  private accumulated = "";
  private cancelled = false;
  private permCounter = 0;
  private unsub: () => void;

  constructor(
    private client: AcpClient,
    readonly sessionId: string | null,
    private permissionMode: "prompt" | "auto",
  ) {
    this.unsub = client.onNotification((method, params) => { if (method === "session/update") this.handleUpdate(params); });
    client.requestHandler = async (method, params) => {
      if (method === "session/request_permission") return this.handlePermission(params);
      // Tolerate common agent->client requests we cannot service.
      if (method === "fs/read_text_file" || method === "fs/write_text_file" || method === "terminal/create") {
        throw new Error(`unsupported client capability: ${method}`);
      }
      throw new Error(`unsupported method: ${method}`);
    };
  }

  private emit(e: NormalizedEvent) { for (const l of this.listeners) { try { l(e); } catch { /* isolation */ } } }

  private handleUpdate(params: any) {
    const u = params?.update ?? params ?? {};
    const kind: string = u.sessionUpdate ?? u.type ?? "";
    const textOf = (): string => {
      if (typeof u.content?.text === "string") return u.content.text;
      if (typeof u.text === "string") return u.text;
      if (Array.isArray(u.content)) return u.content.map((c: any) => c?.text ?? "").join("");
      return "";
    };
    if (kind === "agent_message_chunk") {
      const text = textOf();
      if (text) { this.accumulated += text; this.emit({ type: "assistant_delta", text }); }
    } else if (kind === "agent_thought_chunk" || kind === "thought_chunk" || kind === "agent_thinking") {
      const text = textOf();
      if (text) this.emit({ type: "thinking", text });
    } else if (kind === "tool_call") {
      this.emit({
        type: "tool_call",
        toolCallId: String(u.toolCallId ?? u.id ?? `tool-${Date.now()}`),
        name: String(u.title ?? u.name ?? "tool"),
        ...(u.rawInput !== undefined ? { input: u.rawInput } : {}),
      });
    } else if (kind === "tool_call_update") {
      const status = String(u.status ?? "");
      const done = status === "completed" || status === "failed" || u.rawOutput !== undefined || u.content !== undefined;
      if (done) {
        const output = typeof u.rawOutput === "string" ? u.rawOutput : u.content !== undefined ? JSON.stringify(u.content) : undefined;
        this.emit({
          type: "tool_result",
          toolCallId: String(u.toolCallId ?? u.id ?? "tool"),
          ...(u.title ? { name: String(u.title) } : {}),
          ...(output !== undefined ? { output } : {}),
          ...(status === "failed" ? { isError: true, error: output ?? "tool failed" } : {}),
        });
      }
    } else if (kind === "user_message_chunk") {
      // Echoes only; user events are recorded by the server itself.
    }
  }

  private pickOption(options: any[], decision: "allow" | "deny"): string | null {
    if (!options.length) return null;
    if (decision === "allow") {
      const preferred = options.find((o) => o.kind === "allow_always") ?? options.find((o) => String(o.kind).startsWith("allow")) ?? options[0];
      return String(preferred.optionId ?? preferred.id ?? options[0].optionId ?? "");
    }
    const preferred = options.find((o) => String(o.kind).includes("reject") || String(o.kind).includes("deny") || String(o.kind).includes("cancel"));
    return preferred ? String(preferred.optionId ?? preferred.id) : null;
  }

  private async handlePermission(params: any): Promise<any> {
    const toolCall = params.toolCall ?? {};
    const options: any[] = Array.isArray(params.options) ? params.options : [{ optionId: "allow", kind: "allow" }, { optionId: "deny", kind: "reject" }];
    if (this.permissionMode === "auto") {
      const optionId = this.pickOption(options, "allow");
      return optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } };
    }
    const requestId = `perm-${++this.permCounter}-${String(toolCall.toolCallId ?? "tool")}`;
    this.emit({
      type: "permission_request",
      requestId,
      title: String(toolCall.title ?? "Permission requested"),
      ...(toolCall.toolCallId ? { toolCallId: String(toolCall.toolCallId) } : {}),
    });
    // Wait for respondPermission() to resolve this handler's return value.
    return new Promise<any>((resolve) => {
      this.pendingPerms.set(requestId, { jsonRpcId: null, options });
      (this.pendingPerms.get(requestId) as any).resolveDecision = (decision: "allow" | "deny") => {
        const optionId = this.pickOption(options, decision);
        resolve(optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } });
      };
    }).then((v) => v);
    // requestId mapping is read by respondPermission via pendingPerms.
    void toolCall;
  }

  onEvent(l: (e: NormalizedEvent) => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l); }; }

  async sendMessage(text: string): Promise<void> {
    if (!this.sessionId) throw new Error("ACP session has no sessionId");
    this.accumulated = "";
    this.cancelled = false;
    this.emit({ type: "status", status: "running" });
    try {
      await this.client.request("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text }],
      });
      if (!this.cancelled && this.accumulated) this.emit({ type: "assistant_message", text: this.accumulated });
      if (!this.cancelled) this.emit({ type: "status", status: "idle" });
    } catch (e: any) {
      if (!this.cancelled) { this.emit({ type: "error", message: String(e?.message ?? e) }); this.emit({ type: "status", status: "error" }); }
    }
  }

  async respondPermission(requestId: string, decision: "allow" | "deny"): Promise<void> {
    const p: any = this.pendingPerms.get(requestId);
    if (!p) throw new Error(`unknown permission request: ${requestId}`);
    this.pendingPerms.delete(requestId);
    this.emit({ type: "permission_response", requestId, decision });
    p.resolveDecision?.(decision);
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    if (this.sessionId) this.client.notify("session/cancel", { sessionId: this.sessionId });
    // Resolve any pending permissions as deny so the agent unblocks.
    for (const [requestId, p] of [...this.pendingPerms]) {
      this.pendingPerms.delete(requestId);
      (p as any).resolveDecision?.("deny");
      void requestId;
    }
  }

  async close(): Promise<void> {
    this.unsub();
    await this.client.close();
  }
}

export async function openAcpSession(client: AcpClient, opts: SessionLaunchOptions): Promise<AcpSession> {
  await client.request("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "noodlecup", version: "0.1.0" },
    clientCapabilities: {},
  });
  client.notify("initialized", {});
  let sessionId: string | null = null;
  if (opts.resumeSessionId) {
    try {
      const res = await client.request("session/load", { sessionId: opts.resumeSessionId, cwd: opts.cwd, mcpServers: [] });
      sessionId = res?.sessionId ?? opts.resumeSessionId;
    } catch { sessionId = null; }
  }
  if (!sessionId) {
    const res = await client.request("session/new", { cwd: opts.cwd, mcpServers: [] });
    sessionId = res?.sessionId ?? null;
  }
  if (sessionId && opts.model) {
    try { await client.request("session/set_model", { sessionId, modelId: opts.model }); } catch { /* best-effort */ }
  }
  if (sessionId && opts.effort) {
    // Variant-encoded models (e.g. agy's `gemini-helium-high`) already carry the
    // effort in the wire model ID; only ask for an explicit config option when
    // the model ID does not encode it. Agents differ in option naming
    // (`reasoning_effort` vs `thought_level`), and a missing option must never
    // prevent the session from opening.
    const wireModel = opts.model ?? "";
    const effortEncodedInModel = wireModel.length > 0 && wireModel.endsWith(`-${opts.effort}`);
    if (!effortEncodedInModel) {
      try {
        await client.request("session/set_config_option", { sessionId, configId: "reasoning_effort", value: opts.effort });
      } catch {
        try {
          await client.request("session/set_config_option", { sessionId, configId: "thought_level", value: opts.effort });
        } catch { /* agent does not expose an effort option */ }
      }
    }
  }
  return new AcpSession(client, sessionId, opts.permissionMode);
}
