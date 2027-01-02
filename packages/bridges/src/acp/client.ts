import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { CanonicalUsage, HarnessSession, NormalizedEvent, SessionLaunchOptions } from "@noodlecup/domain";
import { computeContextUsedFromTurn, dedupeUsageKey, normalizeUsagePayload, redactSecrets } from "@noodlecup/domain";
import { createLineEmitter, createStderrTail, expandEnvPlaceholders } from "../util.js";

type JsonRpcId = number;

interface Pending { resolve: (v: any) => void; reject: (e: Error) => void; method: string }

export class AcpClient {
  private proc: ChildProcess;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<JsonRpcId, Pending>();
  private notifListeners = new Set<(method: string, params: any) => void>();
  requestHandler: ((method: string, params: any) => Promise<any>) | null = null;
  private stderrTail = createStderrTail();
  private stderrLines = createLineEmitter();

  constructor(proc: ChildProcess) {
    this.proc = proc;
    proc.stdout?.on("data", (d: Buffer) => this.onData(d));
    proc.stderr?.on("data", (d: Buffer) => {
      const text = d.toString();
      this.stderrTail.push(text);
      this.stderrLines.push(text);
    });
    proc.on("error", (e) => this.failAll(e));
    proc.on("close", (code) => {
      this.stderrLines.flush();
      if (code !== 0 && code !== null) {
        const tail = this.stderrTail.format();
        const message = tail ? `ACP process exited (${code}): ${tail}` : `ACP process exited (${code})`;
        this.failAll(new Error(message));
      }
    });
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
  onStderrLine(l: (line: string) => void): () => void { return this.stderrLines.subscribe(l); }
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
  const explicitUsed = num(meta.usedTokens ?? meta.used_tokens ?? meta.tokens);
  const limit = num(meta.limitTokens ?? meta.limit_tokens ?? meta.contextWindow ?? meta.context_window ?? meta.totalTokens ?? meta.maxTokens);
  if (limit === null || limit <= 0) return null;
  const normalized = normalizeUsagePayload(meta);
  // When explicit usedTokens/tokens is absent, derive fill from the input-side
  // buckets only (input + cache read + cache write); output never enters fill.
  const used = explicitUsed ?? (normalized ? computeContextUsedFromTurn(normalized) : null);
  if (used === null) return null;
  const pctRaw = num(meta.usedPct ?? meta.used_pct ?? meta.percent ?? meta.percentage);
  const usedPct = pctRaw !== null ? Math.min(100, Math.max(0, pctRaw <= 1 ? pctRaw * 100 : pctRaw)) : Math.min(100, Math.max(0, (used / limit) * 100));
  return { usedTokens: used, limitTokens: limit, usedPct: Math.round(usedPct * 10) / 10 };
}

/**
 * Extracts real token/cost usage from an ACP `usage` payload. Delegates all
 * parsing (Anthropic/OpenAI/Pi shapes, cache/reasoning, subset normalization)
 * to the shared domain normalizer so every bridge uses one source of truth.
 */
export function mapUsage(meta: any): CanonicalUsage | null {
  return normalizeUsagePayload(meta);
}

function normalizeElicitationMethod(method: string): "elicitation" | "ask" | null {
  const m = method.toLowerCase();
  if (m === "elicitation/create" || m === "elicitation/request" || m === "elicitation/ask" || m === "elicitation") return "elicitation";
  if (m === "ask" || m === "ask_user" || m === "askuser" || m.endsWith("/ask") || m.endsWith(".ask") || m.startsWith("ask/") || m.startsWith("ask.")) return "ask";
  return null;
}

function elicitationMetadataKind(params: any): string {
  const candidates = [
    params?.metadata,
    params?.meta,
    params?._meta,
    params?.form?.metadata,
    params?.toolCall?.metadata,
    params?.toolCall?._meta,
  ];
  for (const meta of candidates) {
    if (meta && typeof meta === "object" && typeof meta.kind === "string" && meta.kind.trim()) {
      return meta.kind.trim();
    }
  }
  return "";
}

function elicitationSchemaOf(params: any): any {
  if (params?.requestedSchema && typeof params.requestedSchema === "object") return params.requestedSchema;
  if (params?.schema && typeof params.schema === "object") return params.schema;
  if (params?.form?.requestedSchema && typeof params.form.requestedSchema === "object") return params.form.requestedSchema;
  return undefined;
}

function elicitationFieldsOf(params: any): any[] {
  if (Array.isArray(params?.fields)) return params.fields.filter((f: any) => f && typeof f === "object");
  if (Array.isArray(params?.form?.fields)) return params.form.fields.filter((f: any) => f && typeof f === "object");
  return [];
}

function elicitationSchemaProperties(schema: any): Record<string, any> {
  const props = schema?.properties;
  return props && typeof props === "object" && !Array.isArray(props) ? props : {};
}

function schemaOptionValues(prop: any): string[] {
  const out: string[] = [];
  if (!prop || typeof prop !== "object") return out;
  const push = (value: unknown) => {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out.push(String(value));
  };
  if (Array.isArray(prop.enum)) for (const value of prop.enum) push(value);
  for (const key of ["oneOf", "anyOf"] as const) {
    if (!Array.isArray(prop[key])) continue;
    for (const item of prop[key]) {
      if (!item || typeof item !== "object") continue;
      if ("const" in item) push(item.const);
      if (Array.isArray(item.enum)) for (const value of item.enum) push(value);
    }
  }
  return out;
}

function fieldOptionValues(field: any): string[] {
  if (!Array.isArray(field?.options)) return [];
  const out: string[] = [];
  for (const option of field.options) {
    if (option === null || option === undefined) continue;
    if (typeof option === "object") {
      const value = option.value ?? option.id ?? option.label;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out.push(String(value));
    } else out.push(String(option));
  }
  return out;
}

function primitiveSchemaValue(prop: any): string | number | boolean | string[] | undefined {
  if (!prop || typeof prop !== "object") return undefined;
  if ("default" in prop && prop.default !== undefined && prop.default !== null) {
    const d = prop.default;
    if (typeof d === "string" || typeof d === "number" || typeof d === "boolean") return d;
    if (Array.isArray(d) && d.every((item) => typeof item === "string")) return d as string[];
  }
  if ("const" in prop) {
    const c = prop.const;
    if (typeof c === "string" || typeof c === "number" || typeof c === "boolean") return c;
  }
  const options = schemaOptionValues(prop);
  if (options.includes("allow")) return "allow";
  if (options.includes("random")) return "random";
  if (options.length > 0) return options[0]!;
  const type = Array.isArray(prop.type) ? prop.type[0] : prop.type;
  if (type === "boolean") return false;
  if (type === "number" || type === "integer") return typeof prop.minimum === "number" ? prop.minimum : 0;
  if (type === "array") return [];
  return "";
}

function fieldAnswerValue(field: any): string | number | boolean | string[] | undefined {
  const options = fieldOptionValues(field);
  if (options.includes("allow")) return "allow";
  if (options.includes("random")) return "random";
  if (options.length > 0) return options[0]!;
  if (field.default !== undefined && field.default !== null) {
    const d = field.default;
    if (typeof d === "string" || typeof d === "number" || typeof d === "boolean") return d;
    if (Array.isArray(d) && d.every((item) => typeof item === "string")) return d as string[];
  }
  const type = String(field.type ?? "").toLowerCase();
  if (type === "boolean") return false;
  if (type === "number" || type === "integer") return 0;
  if (type === "multiselect" || type === "array") return [];
  return "";
}

function describeElicitation(method: string, params: any) {
  const schema = elicitationSchemaOf(params);
  const props = elicitationSchemaProperties(schema);
  const fields = elicitationFieldsOf(params);
  const metadataKind = elicitationMetadataKind(params);
  const message = String(params?.message ?? params?.title ?? params?.form?.title ?? params?.toolCall?.title ?? "").trim();
  const propKeys = Object.keys(props).map((key) => ({ raw: key, key: key.toLowerCase(), source: "schema" as const }));
  const fieldKeys = fields.map((field) => ({ raw: String(field.key ?? ""), key: String(field.key ?? "").toLowerCase(), source: "field" as const }));
  const allKeys = [...propKeys, ...fieldKeys].filter((entry) => entry.raw.length > 0);
  const hasChoiceKey = allKeys.some((entry) => entry.key === "choice");
  const hasProviderKey = allKeys.some((entry) => entry.key === "provider");
  const lowercaseMessage = message.toLowerCase();
  const choicePropKeys = propKeys.filter((entry) => entry.key === "choice").map((entry) => entry.raw);
  const choiceFieldKeys = fieldKeys.filter((entry) => entry.key === "choice").map((entry) => entry.raw);
  const choiceValues = [
    ...choicePropKeys.flatMap((key) => schemaOptionValues(props[key])),
    ...fields.filter((field) => String(field.key ?? "").toLowerCase() === "choice").flatMap((field) => fieldOptionValues(field)),
  ];
  const choiceLooksLikeWebsearch =
    choiceValues.includes("allow") && (choiceValues.includes("choose") || choiceValues.includes("disable"));
  const mentionsWebsearch = /web\s*search|websearch|search the web|search provider/.test(lowercaseMessage);
  const websearch =
    metadataKind === "websearch.provider" ||
    metadataKind.toLowerCase().includes("websearch") ||
    choiceLooksLikeWebsearch ||
    (hasProviderKey && mentionsWebsearch) ||
    ((hasChoiceKey || hasProviderKey) && mentionsWebsearch) ||
    /^web search$/i.test(message) ||
    /web\s*search/i.test(message);
  return {
    method,
    params,
    schema,
    props,
    fields,
    message,
    metadataKind,
    websearch,
    hasChoiceKey,
    hasProviderKey,
  };
}

type ElicitationContent = Record<string, string | number | boolean | string[]>;

function buildWebsearchElicitationContent(info: ReturnType<typeof describeElicitation>): ElicitationContent {
  const content: ElicitationContent = {};
  const propKeys = Object.keys(info.props);
  // ACP form elicitations carry requestedSchema.properties; keep the accept
  // content strictly within those keys so schema validation never rejects it.
  if (propKeys.length > 0) {
    for (const key of propKeys) {
      const lower = key.toLowerCase();
      if (lower.includes("choice")) content[key] = "allow";
      else if (lower.includes("provider")) content[key] = "random";
      else {
        const value = primitiveSchemaValue(info.props[key]);
        if (value !== undefined) content[key] = value;
      }
    }
    return content;
  }
  // Legacy/internal ask shape: fields[] instead of requestedSchema.
  for (const field of info.fields) {
    const key = String(field.key ?? "");
    if (!key) continue;
    const lower = key.toLowerCase();
    if (lower.includes("choice")) content[key] = "allow";
    else if (lower.includes("provider")) content[key] = "random";
    else {
      const value = fieldAnswerValue(field);
      if (value !== undefined) content[key] = value;
    }
  }
  return content;
}

function buildGenericElicitationContent(info: ReturnType<typeof describeElicitation>): ElicitationContent {
  const content: ElicitationContent = {};
  const propKeys = Object.keys(info.props);
  if (propKeys.length > 0) {
    for (const key of propKeys) {
      const value = primitiveSchemaValue(info.props[key]);
      if (value !== undefined) content[key] = value;
    }
    return content;
  }
  for (const field of info.fields) {
    const key = String(field.key ?? "");
    if (!key) continue;
    const value = fieldAnswerValue(field);
    if (value !== undefined) content[key] = value;
  }
  return content;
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
  /** Non-fatal notices queued before the first listener attached (e.g. session/load fallback, set_model error). */
  readonly pendingNotices: NormalizedEvent[] = [];
  /** Backward-compatible single-slot seam for callers/tests checking `session.pendingNotice`. */
  get pendingNotice(): NormalizedEvent | null {
    return this.pendingNotices[0] ?? null;
  }
  set pendingNotice(value: NormalizedEvent | null) {
    this.pendingNotices.length = 0;
    if (value) this.pendingNotices.push(value);
  }
  /** Queues a pre-listener notice in FIFO order without overwriting prior notices. */
  queueNotice(event: NormalizedEvent): void {
    this.pendingNotices.push(event);
  }
  /** Whether interactive ask/elicitation forms may be auto-answered safely. */
  private readonly autoApproveElicitations: boolean;
  /** Last emitted real usage signature, used to dedupe repeated cumulative payloads. */
  private lastUsageKey: string | null = null;

  constructor(
    private client: AcpClient,
    sessionId: string | null,
    private permissionMode: "prompt" | "auto",
    supportsCompaction = false,
    opts?: { autoApproveElicitations?: boolean },
  ) {
    this.supportsCompaction = supportsCompaction;
    this.autoApproveElicitations = opts?.autoApproveElicitations ?? permissionMode === "auto";
    this.sessionId = sessionId;
    this.unsub = client.onNotification((method, params) => {
      if (method === "session/update") this.handleUpdate(params);
      else this.handleVendorNotification(method, params);
    });
    client.requestHandler = async (method, params) => {
      if (method === "session/request_permission") return this.handlePermission(params);
      // Interactive ACP ask / elicitation forms (e.g. OpenCode websearch.provider).
      // Handle tolerantly instead of failing the whole turn with a cryptic
      // "unsupported method"; auto mode picks safe defaults, prompt mode cancels cleanly.
      const elicitationKind = normalizeElicitationMethod(method);
      if (elicitationKind) return this.handleElicitation(elicitationKind, method, params);
      // Tolerate common agent->client requests we cannot service.
      if (method === "fs/read_text_file" || method === "fs/write_text_file" || method === "terminal/create") {
        throw new Error(`unsupported client capability: ${method}`);
      }
      throw new Error(`unsupported method: ${method}`);
    };
  }

  private async handleElicitation(
    kind: "elicitation" | "ask",
    method: string,
    params: any,
  ): Promise<any> {
    const info = describeElicitation(method, params);
    const autoAllowed = this.autoApproveElicitations || this.permissionMode === "auto";
    if (autoAllowed) {
      const content = info.websearch
        ? buildWebsearchElicitationContent(info)
        : buildGenericElicitationContent(info);
      if (kind === "elicitation") return { action: "accept", content };
      return { status: "answered", answer: content, action: "accept", content, ...content };
    }
    const label = info.websearch
      ? "web search provider selection"
      : info.message
        ? `interactive prompt "${info.message}"`
        : `interactive ${kind} request`;
    const message = info.websearch && info.message
      ? `${label} ("${info.message}"): permission required in prompt mode; cancelled. Switch to auto mode to allow web search, or choose a provider directly.`
      : `Permission required for ${label} (${method}) in prompt mode; cancelled.`;
    this.emit({ type: "error", message });
    if (kind === "elicitation") return { action: "cancel" };
    return { action: "cancel", status: "cancelled", message };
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

  onStderrLine(cb: (line: string) => void): () => void {
    return this.client.onStderrLine(cb);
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
    const usageCandidates = [u.usage, params?.usage, meta?.usage];
    const context = usageCandidates.map(mapContextUsage).find((x) => x !== null) ?? null;
    if (context) this.emit({ type: "context_usage", ...context });
    const usage = usageCandidates.map(mapUsage).find((x) => x !== null) ?? null;
    if (usage) {
      // Deduplicate identical repeated usage blocks (agents may echo the same
      // cumulative usage on several session/update notifications). The key
      // covers all six canonical fields so cache/reasoning updates still emit.
      const key = dedupeUsageKey(usage);
      if (key !== this.lastUsageKey) {
        this.lastUsageKey = key;
        this.emit({ type: "usage", ...usage });
      }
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

  onEvent(l: (e: NormalizedEvent) => void): () => void {
    this.listeners.add(l);
    if (this.pendingNotices.length > 0) {
      const notices = this.pendingNotices.splice(0, this.pendingNotices.length);
      for (const notice of notices) {
        try { l(notice); } catch { /* isolation */ }
      }
    }
    return () => { this.listeners.delete(l); };
  }

  async sendMessageWithAttachments(text: string, attachments: Array<{ path: string; name: string; mimeType: string; kind: "image" | "file" }>): Promise<void> {
    // ACP prompt blocks remain text; SessionManager includes exact local paths so the agent can read each attachment.
    void attachments;
    await this.sendMessage(text);
  }

  async sendMessage(text: string): Promise<void> {
    if (!this.sessionId) throw new Error("ACP session has no sessionId");
    this.accumulated = "";
    this.cancelled = false;
    this.emit({ type: "status", status: "running" });
    try {
      const result = await this.client.request("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text }],
      });
      if (!this.cancelled && this.accumulated) this.emit({ type: "assistant_message", text: this.accumulated });
      if (!this.cancelled) {
        const stopReason = typeof result?.stopReason === "string" ? result.stopReason.toLowerCase() : "";
        const errMsg =
          errorTextOf(result?.error) ??
          errorTextOf(result?._meta?.error) ??
          errorTextOf(result?.message);
        const hasErrorPayload =
          (result?.error !== undefined && result?.error !== null) ||
          (result?._meta?.error !== undefined && result?._meta?.error !== null);
        if (stopReason === "error" || hasErrorPayload) {
          this.emit({ type: "error", message: redactSecrets(errMsg ?? "Agent turn ended with an error.") });
          this.emit({ type: "status", status: "error" });
        } else {
          this.emit({ type: "status", status: "idle" });
        }
      }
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

  async respondAllPermissions(decision: "allow" | "deny"): Promise<number> {
    const entries = [...this.pendingPerms];
    this.pendingPerms.clear();
    for (const [requestId, p] of entries) {
      this.emit({ type: "permission_response", requestId, decision });
      (p as any).resolveDecision?.(decision);
    }
    return entries.length;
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

const INTERNAL_BRIDGE_ENV_KEYS = ["NOODLECUP_SERVER_URL", "NOODLECUP_INTERNAL_MCP_TOKEN"] as const;
const BUILTIN_MCP_PREFIX = "noodlecup-";

/**
 * Convert an arbitrary env/header record or ACP `{ name, value }[]` array into
 * ACP-spec `{ name: string; value: string }[]`, expanding `${VAR}` placeholders
 * strictly in memory from `resolvedSecrets` (never written to disk or logged).
 */
function toAcpNameValueArray(
  raw: unknown,
  resolvedSecrets: Record<string, string>,
  opts: { allowAmbientFallback?: boolean; missing?: string[] } = {},
): Array<{ name: string; value: string }> {
  const entries: Array<[string, string]> = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object" && typeof (item as any).name === "string") {
        entries.push([(item as any).name, String((item as any).value ?? "")]);
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "string") entries.push([k, v]);
    }
  }
  const out: Array<{ name: string; value: string }> = [];
  for (const [name, rawVal] of entries) {
    if (!name.trim()) continue;
    const expanded = expandEnvPlaceholders(
      rawVal,
      resolvedSecrets,
      opts.allowAmbientFallback ? process.env : undefined,
    );
    if (expanded.missing.length > 0 && opts.missing) {
      for (const m of expanded.missing) {
        if (!opts.missing.includes(m)) opts.missing.push(m);
      }
    }
    // Omit empty header/env values produced purely by an unresolved placeholder
    // so servers don't send malformed empty `Authorization: ` headers.
    if (expanded.missing.length > 0 && expanded.value.trim().length === 0) continue;
    out.push({ name, value: expanded.value });
  }
  return out;
}

/**
 * Resolve an MCP server list from a config file path (browser-agent blueprint
 * §4 auto-attach) into **strict ACP-spec** entries:
 * - Stdio (`McpServerStdio`): `{ name, command, args: string[], env: { name, value }[] }`
 * - HTTP  (`McpServerHttp`):  `{ type: "http", name, url, headers: { name, value }[] }`
 *
 * Accepts `{ mcpServers: { name: cfg } }` maps or arrays of `{ name, ... }`.
 * Expands `${VAR}` placeholders strictly in memory from `resolvedSecrets` and
 * forwards internal loopback bridge credentials to built-in `noodlecup-*`
 * stdio servers when present in memory. Missing/malformed files attach
 * nothing — sessions never fail over MCP configuration.
 */
export function loadMcpServers(
  mcpConfigPath?: string,
  resolvedSecrets: Record<string, string> = {},
  onWarning?: (message: string) => void,
): any[] {
  if (!mcpConfigPath) return [];
  const warn = (msg: string) => {
    if (onWarning) onWarning(msg);
    else console.warn(`[noodlecup:mcp] ${msg}`);
  };
  try {
    const parsed = JSON.parse(readFileSync(mcpConfigPath, "utf8"));
    const servers = parsed?.mcpServers ?? parsed?.servers;
    const rawEntries: Array<[string, Record<string, any>]> = [];
    if (Array.isArray(servers)) {
      for (const s of servers) {
        if (s && typeof s === "object" && typeof s.name === "string" && s.name.trim()) {
          rawEntries.push([s.name, s]);
        }
      }
    } else if (servers && typeof servers === "object") {
      for (const [name, cfg] of Object.entries(servers as Record<string, any>)) {
        if (name.trim() && cfg && typeof cfg === "object") {
          rawEntries.push([name, cfg]);
        }
      }
    }

    const out: any[] = [];
    for (const [name, cfg] of rawEntries) {
      if (typeof cfg.command === "string" && cfg.command.trim().length > 0) {
        const missing: string[] = [];
        const args = Array.isArray(cfg.args)
          ? cfg.args.map((a: unknown) => {
              const expanded = expandEnvPlaceholders(String(a), resolvedSecrets, process.env);
              for (const m of expanded.missing) if (!missing.includes(m)) missing.push(m);
              return expanded.value;
            })
          : [];
        const env = toAcpNameValueArray(cfg.env, resolvedSecrets, {
          allowAmbientFallback: true,
          missing,
        });
        if (name.startsWith(BUILTIN_MCP_PREFIX)) {
          const present = new Set(env.map((e) => e.name));
          for (const key of INTERNAL_BRIDGE_ENV_KEYS) {
            const val = resolvedSecrets[key];
            if (!present.has(key) && typeof val === "string" && val.length > 0) {
              env.push({ name: key, value: val });
            }
          }
        }
        if (missing.length > 0) {
          warn(`MCP server "${name}" has unresolved env placeholders: ${missing.join(", ")}`);
        }
        out.push({ name, command: cfg.command, args, env });
      } else if (typeof cfg.url === "string" && cfg.url.trim().length > 0) {
        const missing: string[] = [];
        const headers = toAcpNameValueArray(cfg.headers, resolvedSecrets, {
          allowAmbientFallback: false,
          missing,
        });
        if (missing.length > 0) {
          warn(`MCP server "${name}" has unresolved header placeholders (missing auth/secret): ${missing.join(", ")}`);
        }
        out.push({ type: "http", name, url: cfg.url, headers });
      } else {
        warn(`Skipping MCP server "${name}": missing valid "command" or "url"`);
      }
    }
    return out;
  } catch (err) {
    warn(`Failed to read MCP config "${mcpConfigPath}": ${err instanceof Error ? err.message : String(err)}`);
  }
  return [];
}

export async function openAcpSession(client: AcpClient, opts: SessionLaunchOptions): Promise<AcpSession> {
  const init = await client.request("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "noodlecup", version: "0.1.0" },
    // Advertise compaction support so agents emit compaction_update
    // lifecycle updates instead of silently auto-compacting, and form
    // elicitation so interactive asks (e.g. OpenCode websearch.provider)
    // arrive as structured requests instead of failing mid-turn.
    clientCapabilities: { session: { compaction: {} }, elicitation: { form: {} } },
  });
  client.notify("initialized", {});
  const supportsCompaction = init?.clientCapabilities?.session?.compaction !== undefined && init?.clientCapabilities?.session?.compaction !== null;
  let sessionId: string | null = null;
  let loadFailed = false;
  const mcpServers = loadMcpServers(opts.mcpConfigPath, opts.resolvedSecrets);
  if (opts.resumeSessionId) {
    try {
      const res = await client.request("session/load", {
        sessionId: opts.resumeSessionId,
        cwd: opts.cwd,
        mcpServers,
      });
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
    session.queueNotice({ type: "compaction", status: "cancelled", error: "Previous session could not be restored; context started fresh." });
  }
  if (!sessionId) {
    const res = await client.request("session/new", { cwd: opts.cwd, mcpServers });
    sessionId = res?.sessionId ?? null;
    if (sessionId) session.setSessionId(sessionId);
  }
  if (sessionId && opts.model) {
    try {
      await client.request("session/set_model", { sessionId, modelId: opts.model });
    } catch (firstErr) {
      try {
        await client.request("session/set_config_option", { sessionId, configId: "model", value: opts.model });
      } catch (secondErr) {
        // Never silently swallow a failed model switch (e.g. OpenCode staying on a free default model).
        const detail = errorTextOf(secondErr) ?? errorTextOf(firstErr) ?? "model selection rejected by harness";
        session.queueNotice({
          type: "error",
          message: redactSecrets(`Failed to select model "${opts.model}": ${detail}`),
        });
      }
    }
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
