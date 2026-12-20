import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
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

/**
 * Compaction lifecycle mapping (blueprint §5.1). Agents signal compaction in
 * three shapes:
 *   - standard ACP `compaction_update` session updates (and the
 *     `compaction_summary_chunk` companion, which is ignored),
 *   - vendor notifications `_<ns>/compaction` with `{ status, compactionId? }`
 *     payloads (opencode sends `opencode/compaction` inside `session_info_update._meta`),
 *   - usage metadata on updates mapped to `context_usage` when present.
 * Raw summary prose is dropped: only the calm lifecycle row reaches the
 * timeline.
 */
const COMPACTION_STATUS_MAP: Record<string, "started" | "in_progress" | "completed" | "failed" | "cancelled"> = {
  started: "started", in_progress: "in_progress", inprogress: "in_progress", running: "in_progress",
  completed: "completed", complete: "completed", done: "completed",
  failed: "failed", error: "failed",
  cancelled: "cancelled", canceled: "cancelled", aborted: "cancelled", interrupted: "cancelled",
};

function compactionStatusOf(raw: unknown): "started" | "in_progress" | "completed" | "failed" | "cancelled" | null {
  const mapped = COMPACTION_STATUS_MAP[String(raw ?? "").toLowerCase()];
  return mapped ?? null;
}

function errorTextOf(err: any): string | undefined {
  if (typeof err === "string" && err.trim()) return err.trim();
  if (err && typeof err === "object") {
    const msg = typeof err.message === "string" ? err.message : undefined;
    if (msg && msg.trim()) return msg.trim();
  }
  return undefined;
}

function num(v: any): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/** Maps usage-shaped metadata ({usedTokens,limitTokens} / {tokens,contextWindow} / percentages) when present. */
export function mapContextUsage(meta: any): { usedTokens: number; limitTokens: number; usedPct: number } | null {
  if (!meta || typeof meta !== "object") return null;
  const used = num(meta.usedTokens ?? meta.used_tokens ?? meta.tokens ?? meta.inputTokens);
  const limit = num(meta.limitTokens ?? meta.limit_tokens ?? meta.contextWindow ?? meta.context_window ?? meta.totalTokens ?? meta.maxTokens);
  if (used === null || limit === null || limit <= 0) return null;
  const pctRaw = num(meta.usedPct ?? meta.used_pct ?? meta.percent ?? meta.percentage);
  const usedPct = pctRaw !== null ? Math.min(100, Math.max(0, pctRaw <= 1 ? pctRaw * 100 : pctRaw)) : Math.min(100, Math.max(0, (used / limit) * 100));
  return { usedTokens: used, limitTokens: limit, usedPct: Math.round(usedPct * 10) / 10 };
}

export class AcpSession implements HarnessSession {
  private listeners = new Set<(e: NormalizedEvent) => void>();
  private pendingPerms = new Map<string, PendingPermission>();
  private accumulated = "";
  private cancelled = false;
  private permCounter = 0;
  private unsub: () => void;
  /** True once the agent echoed clientCapabilities.session.compaction at initialize. */
  readonly supportsCompaction: boolean;
  /** Mutable: session/new assigns the id; late ids arrive via onSessionIdChange. */
  sessionId: string | null;
  private idListeners = new Set<(id: string) => void>();
  /** Non-fatal notice queued before the first listener attached (session/load fallback). Internal seam for openAcpSession. */
  pendingNotice: NormalizedEvent | null = null;

  constructor(
    private client: AcpClient,
    sessionId: string | null,
    private permissionMode: "prompt" | "auto",
    supportsCompaction = false,
  ) {
    this.supportsCompaction = supportsCompaction;
    this.sessionId = sessionId;
    this.unsub = client.onNotification((method, params) => {
      if (method === "session/update") this.handleUpdate(params);
      else this.handleVendorNotification(method, params);
    });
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

  /** Internal seam for openAcpSession (session/new assigns the id post-construction). */
  setSessionId(id: string): void {
    if (this.sessionId === id) return;
    this.sessionId = id;
    for (const l of this.idListeners) { try { l(id); } catch { /* isolation */ } }
  }

  onSessionIdChange(cb: (id: string) => void): () => void {
    this.idListeners.add(cb);
    return () => { this.idListeners.delete(cb); };
  }

  /** Vendor `_<ns>/compaction` notifications (e.g. opencode/compaction). */
  private handleVendorNotification(method: string, params: any) {
    if (!/^[\w-]+\/compaction$/.test(method) || method === "session/compaction") return;
    const payload = params?.compaction ?? params ?? {};
    const status = compactionStatusOf(payload.status);
    if (!status) return; // unknown shapes (e.g. summary payloads) never reach the timeline
    const compactionId = payload.compactionId ?? payload.messageId ?? payload.id;
    this.emit({
      type: "compaction",
      ...(compactionId !== undefined && compactionId !== null ? { compactionId: String(compactionId) } : {}),
      status,
      ...(status === "failed" ? { error: errorTextOf(payload.error) ?? "compaction failed" } : {}),
    });
  }

  private handleUpdate(params: any) {
    const u = params?.update ?? params ?? {};
    const kind: string = u.sessionUpdate ?? u.type ?? "";
    const meta = params?._meta ?? u._meta;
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
    } else if (kind === "compaction_update") {
      // Calm lifecycle row only: compaction_summary_chunk bodies (summary
      // prose) are deliberately ignored so the timeline stays clean.
      const status = compactionStatusOf(u.status);
      if (status) {
        const compactionId = u.compactionId ?? u.compaction_id;
        this.emit({
          type: "compaction",
          ...(compactionId !== undefined && compactionId !== null ? { compactionId: String(compactionId) } : {}),
          status,
          ...(status === "failed" ? { error: errorTextOf(u.error) ?? "compaction failed" } : {}),
        });
      }
    } else if (kind === "compaction_summary_chunk" || kind === "session_info_update") {
      // Summary prose is never surfaced; session_info_update may still carry
      // a vendor compaction payload in _meta (handled below).
    } else if (kind === "user_message_chunk") {
      // Echoes only; user events are recorded by the server itself.
    }
    if (meta && typeof meta === "object") {
      for (const [key, value] of Object.entries(meta)) {
        if (key.endsWith("/compaction") && value && typeof value === "object") {
          const status = compactionStatusOf((value as any).status);
          if (status) {
            const compactionId = (value as any).compactionId ?? (value as any).messageId ?? (value as any).id;
            this.emit({
              type: "compaction",
              ...(compactionId !== undefined && compactionId !== null ? { compactionId: String(compactionId) } : {}),
              status,
              ...(status === "failed" ? { error: errorTextOf((value as any).error) ?? "compaction failed" } : {}),
            });
          }
        }
      }
    }
    const usage = mapContextUsage(u.usage) ?? mapContextUsage(params?.usage) ?? mapContextUsage(meta?.usage);
    if (usage) this.emit({ type: "context_usage", ...usage });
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

  onEvent(l: (e: NormalizedEvent) => void): () => void {
    this.listeners.add(l);
    if (this.pendingNotice) {
      const notice = this.pendingNotice;
      this.pendingNotice = null;
      try { l(notice); } catch { /* isolation */ }
    }
    return () => { this.listeners.delete(l); };
  }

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

  /**
   * Native compaction via a "/compact" prompt (blueprint §5.1). Lifecycle
   * events normally arrive as compaction_update notifications while the
   * prompt runs; if the agent finishes without emitting any, synthesize a
   * completed/failed row so the UI never waits on a dangling "Compacting…".
   */
  async compact(): Promise<void> {
    if (!this.supportsCompaction) throw new Error("harness does not support manual compaction");
    if (!this.sessionId) throw new Error("ACP session has no sessionId");
    const compactionId = `compact-${randomUUID()}`;
    let sawLifecycle = false;
    const off = this.onEvent((e) => { if (e.type === "compaction") sawLifecycle = true; });
    this.emit({ type: "compaction", compactionId, status: "started" });
    try {
      await this.client.request("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text: "/compact" }],
      });
      if (!sawLifecycle) this.emit({ type: "compaction", compactionId, status: "completed" });
    } catch (e: any) {
      if (!sawLifecycle) this.emit({ type: "compaction", compactionId, status: "failed", error: String(e?.message ?? e) });
      else throw e;
    } finally {
      off();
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
  const init = await client.request("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "noodlecup", version: "0.1.0" },
    // Advertise compaction support so agents emit compaction_update
    // lifecycle updates instead of silently auto-compacting.
    clientCapabilities: { session: { compaction: {} } },
  });
  client.notify("initialized", {});
  const supportsCompaction = init?.clientCapabilities?.session?.compaction !== undefined && init?.clientCapabilities?.session?.compaction !== null;
  let sessionId: string | null = null;
  let loadFailed = false;
  if (opts.resumeSessionId) {
    try {
      const res = await client.request("session/load", { sessionId: opts.resumeSessionId, cwd: opts.cwd, mcpServers: [] });
      sessionId = res?.sessionId ?? opts.resumeSessionId;
    } catch {
      // session/load failed: context started fresh. Queue a calm notice so the
      // UI can tell the user (never a silent drop, blueprint §5.1); it is
      // delivered as soon as the first listener attaches.
      loadFailed = true;
      sessionId = null;
    }
  }
  const session = new AcpSession(client, sessionId, opts.permissionMode, supportsCompaction);
  if (loadFailed) {
    session.pendingNotice = { type: "compaction", status: "cancelled", error: "Previous session could not be restored; context started fresh." };
  }
  if (!sessionId) {
    const res = await client.request("session/new", { cwd: opts.cwd, mcpServers: [] });
    sessionId = res?.sessionId ?? null;
    if (sessionId) session.setSessionId(sessionId);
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
  return session;
}
