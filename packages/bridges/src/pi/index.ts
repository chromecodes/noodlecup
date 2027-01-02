import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import type { AuthMethodSpec, HarnessBridge, HarnessCapabilities, HarnessSession, LoginFlowHandle, NormalizedEvent, ProfileDiscovery, ProfileRecord, SessionLaunchOptions } from "@noodlecup/domain";
import { CANONICAL_USAGE_FIELDS, normalizeUsagePayload, redactSecrets, type CanonicalUsage, type CanonicalUsageField } from "@noodlecup/domain";
import { childEnv, createLineEmitter, createStderrTail, ensureDir, PROVIDER_PROBES, probeProviderApiKey, probeProviderModelsEndpoint, runCommand, spawnLogin, type ProviderProbeDetail } from "../util.js";

export function piDirs(profile: ProfileRecord) {
  return { agentDir: profile.credentialDir, sessionDir: join(profile.credentialDir, "sessions") };
}

/** True when a JSON file is missing, blank, or an empty object (`"{}"`). */
function isMissingOrEmptyJson(p: string): boolean {
  if (!existsSync(p)) return true;
  try {
    const t = readFileSync(p, "utf8").trim();
    return t === "" || t === "{}";
  } catch { return true; }
}

/**
 * True when a parsed models.json carries a literal (non-env-var) provider
 * apiKey. Safe references look like `"$NVIDIA_API_KEY"`; anything else that
 * is a non-empty string is treated as a secret and makes the file unsafe to
 * copy into an isolated profile.
 */
function modelsJsonHasInlineSecret(parsed: unknown): boolean {
  const candidates: unknown[] = [];
  if (Array.isArray(parsed)) candidates.push(...parsed);
  else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    const providers = obj.providers;
    if (providers && typeof providers === "object") candidates.push(...Object.values(providers as Record<string, unknown>));
    else candidates.push(...Object.values(obj));
  }
  for (const p of candidates) {
    if (!p || typeof p !== "object") continue;
    const key = (p as Record<string, unknown>).apiKey;
    if (typeof key === "string" && key.length > 0 && !key.startsWith("$")) return true;
  }
  return false;
}

/**
 * Seeds a profile's isolated pi agent dir with the host's NON-SECRET model
 * catalogs so `pi --list-models` reports the full catalog (e.g. the complete
 * NVIDIA list incl. qwen/qwen4-35b-a3b) instead of pi's stale built-in list.
 *
 * Security rules (never violate):
 * - Copies ONLY `models-store.json` and `models.json`.
 * - `models-store.json`: only when the target is missing/blank/"{}" and the
 *   source parses as a non-empty JSON object.
 * - `models.json`: only when the target is missing and every provider apiKey
 *   in the source is an env-var reference (`$VAR`) — never a literal secret.
 * - NEVER copies `auth.json`, `mcp-auth.json`, `settings.json`, or any other
 *   credential/config file. Copied files get mode 0o600.
 */
export function seedPiCatalogIfEmpty(agentDir: string, hostAgentDir?: string): void {
  const srcDir = hostAgentDir ?? join(homedir(), ".pi", "agent");

  const storeTarget = join(agentDir, "models-store.json");
  if (isMissingOrEmptyJson(storeTarget)) {
    const storeSrc = join(srcDir, "models-store.json");
    if (existsSync(storeSrc)) {
      let parsed: unknown = null;
      try { parsed = JSON.parse(readFileSync(storeSrc, "utf8")); } catch { /* not JSON */ }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed as Record<string, unknown>).length > 0) {
        copyFileSync(storeSrc, storeTarget);
        chmodSync(storeTarget, 0o600);
      }
    }
  }

  const modelsTarget = join(agentDir, "models.json");
  if (!existsSync(modelsTarget)) {
    const modelsSrc = join(srcDir, "models.json");
    if (existsSync(modelsSrc)) {
      let parsed: unknown = null;
      try { parsed = JSON.parse(readFileSync(modelsSrc, "utf8")); } catch { /* not JSON */ }
      if (parsed && typeof parsed === "object" && !modelsJsonHasInlineSecret(parsed)) {
        copyFileSync(modelsSrc, modelsTarget);
        chmodSync(modelsTarget, 0o600);
      }
    }
  }
}

/**
 * Syncs Noodlecup's per-session MCP gateway config into Pi's isolated
 * `--agent-dir/mcp.json` (mode 0o600). Pi reads `<agent-dir>/mcp.json`
 * natively with standard `{ mcpServers: { ... } }` format.
 *
 * Security rules:
 * - Writes ONLY `<agentDir>/mcp.json`; NEVER copies host `mcp-auth.json`,
 *   `mcp.json`, `auth.json`, or `settings.json`.
 * - Missing/malformed `mcpConfigPath` clears any stale `<agentDir>/mcp.json`
 *   to `{ mcpServers: {} }` so disabled servers never linger across turns.
 */
export function syncPiMcpConfig(agentDir: string, mcpConfigPath?: string): void {
  const target = join(agentDir, "mcp.json");
  const normalized: Record<string, Record<string, unknown>> = {};
  if (mcpConfigPath && existsSync(mcpConfigPath)) {
    try {
      const parsed = JSON.parse(readFileSync(mcpConfigPath, "utf8")) as Record<string, unknown>;
      const raw = (parsed?.mcpServers ?? parsed?.servers) as unknown;
      const entries: Array<[string, unknown]> = Array.isArray(raw)
        ? raw
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && typeof (item as Record<string, unknown>).name === "string"))
            .map((item) => [String(item.name), item])
        : raw && typeof raw === "object"
          ? Object.entries(raw as Record<string, unknown>)
          : [];
      for (const [name, cfg] of entries) {
        if (!name.trim() || !cfg || typeof cfg !== "object") continue;
        const obj = cfg as Record<string, unknown>;
        if (typeof obj.command === "string" && obj.command.trim().length > 0) {
          const entry: Record<string, unknown> = { command: obj.command };
          if (Array.isArray(obj.args)) entry.args = obj.args.map((a) => String(a));
          if (obj.env && typeof obj.env === "object" && !Array.isArray(obj.env)) {
            const env: Record<string, string> = {};
            for (const [k, v] of Object.entries(obj.env as Record<string, unknown>)) {
              if (typeof v === "string") env[k] = v;
            }
            if (Object.keys(env).length > 0) entry.env = env;
          }
          normalized[name] = entry;
        } else if (typeof obj.url === "string" && obj.url.trim().length > 0) {
          const entry: Record<string, unknown> = { url: obj.url };
          if (obj.headers && typeof obj.headers === "object" && !Array.isArray(obj.headers)) {
            const headers: Record<string, string> = {};
            for (const [k, v] of Object.entries(obj.headers as Record<string, unknown>)) {
              if (typeof v === "string") headers[k] = v;
            }
            if (Object.keys(headers).length > 0) entry.headers = headers;
          }
          normalized[name] = entry;
        }
      }
    } catch {
      /* malformed config: write empty mcpServers so stale entries are cleared */
    }
  }
  if (!mcpConfigPath && !existsSync(target)) return;
  writeFileSync(target, JSON.stringify({ mcpServers: normalized }, null, 2) + "\n", { mode: 0o600 });
  try { chmodSync(target, 0o600); } catch { /* noop on platforms without POSIX modes */ }
}

/** Parses pi's human context column ("1.0M", "262.1K", "128K") into a token count. */
function parseContextWindow(v: string | undefined): number | null {
  if (!v) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([KMB]?)$/i.exec(v);
  if (!m) return null;
  const mult = m[2] ? { k: 1_000, m: 1_000_000, b: 1_000_000_000 }[m[2].toLowerCase() as "k" | "m" | "b"]! : 1;
  return Math.round(parseFloat(m[1]!) * mult);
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

function nonEmptyString(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

/**
 * Pure helper to extract an error message from a Pi RPC event or message
 * payload. Checks top-level `error`/`errorMessage`, assistant `message_end`
 * payloads, and trailing assistant messages in `agent_end.messages[]`.
 * Never treats `stopReason === "aborted"` as an error.
 */
export function extractPiErrorMessage(obj: any): string | null {
  if (!obj || typeof obj !== "object") return null;
  if (obj.stopReason === "aborted") return null;
  const direct =
    nonEmptyString(obj.error) ??
    nonEmptyString(obj.error?.message) ??
    nonEmptyString(obj.errorMessage);
  if (direct) return direct;
  if (obj.stopReason === "error") return "Pi turn ended with an error.";
  if (obj.message && typeof obj.message === "object") {
    const msg = obj.message;
    if (msg.role === "assistant" && msg.stopReason !== "aborted") {
      const fromMsg = extractPiErrorMessage(msg);
      if (fromMsg) return fromMsg;
    }
  }
  if (Array.isArray(obj.messages)) {
    for (let i = obj.messages.length - 1; i >= 0; i--) {
      const m = obj.messages[i];
      if (!m || typeof m !== "object" || m.role !== "assistant") continue;
      if (m.stopReason === "aborted") return null;
      const fromArr = extractPiErrorMessage(m);
      if (fromArr) return fromArr;
    }
  }
  return null;
}

class PiSession implements HarnessSession {
  private listeners = new Set<(e: NormalizedEvent) => void>();
  private idListeners = new Set<(id: string) => void>();
  private stderrLines = createLineEmitter();
  private stderrTail = createStderrTail();
  private buffer = "";
  private accumulated = "";
  private cancelled = false;
  /** True while a pi run is in flight (agent_start → agent_end). */
  private streaming = false;
  /** True after an `agent_end` with `willRetry: true` until retry settles. */
  private awaitingRetry = false;
  /** Error captured from `message_end` / `message_update` for the active run. */
  private pendingTurnError: string | null = null;
  /** Last error emitted for the current turn, to dedupe repeated reports. */
  private emittedTurnError: string | null = null;
  /**
   * Resolvers for the in-flight turn. A message steered into a running turn
   * shares the run's completion, so concurrent senders all wait here and are
   * resolved together on agent_end (a single resolver would orphan earlier
   * senders and leave the thread stuck in "running").
   */
  private turnResolvers = new Set<() => void>();
  private seq = 0;
  private sessionIdValue: string | null;
  /** Resolvers for in-flight RPC requests keyed by id. */
  private rpcPending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  /** Set while a manual compact() is in flight so its compaction_* events map to lifecycle rows. */
  private compactionActive = false;

  constructor(private proc: ChildProcess, sessionId: string | null) {
    this.sessionIdValue = sessionId;
    proc.stdout?.on("data", (d: Buffer) => this.onData(d));
    // Line-buffered for server-side update-notice detection; bounded redacted tail for abnormal exits only.
    proc.stderr?.on("data", (d: Buffer) => {
      this.stderrLines.push(d);
      this.stderrTail.push(d);
    });
    proc.on("close", (code) => {
      this.stderrLines.flush();
      this.streaming = false;
      this.awaitingRetry = false;
      const tail = !this.cancelled && code !== 0 && code !== null ? this.stderrTail.format() : null;
      if (this.turnResolvers.size > 0) {
        if (!this.cancelled && code !== 0 && code !== null) {
          const base = `Pi process exited unexpectedly (code ${code}).`;
          this.emitTurnError(tail ? `${base}\n${tail}` : base, true);
        }
        this.resolveTurn();
      }
      const closeErrMsg = tail
        ? `pi process closed (code ${code}): ${tail}`
        : code !== 0 && code !== null
          ? `pi process closed (code ${code})`
          : "pi process closed";
      for (const [, p] of this.rpcPending) p.reject(new Error(closeErrMsg));
      this.rpcPending.clear();
    });
    // Capture the real session ID: pi assigns it lazily, so ask get_state right
    // away and again after the first turn starts.
    void this.refreshSessionId();
  }

  get sessionId(): string | null { return this.sessionIdValue; }

  private emit(e: NormalizedEvent) { for (const l of this.listeners) { try { l(e); } catch { /* isolation */ } } }

  /** Emits a redacted error (deduped within the current turn) and optional terminal error status. */
  private emitTurnError(rawMessage: string, terminal: boolean): void {
    const message = redactSecrets(rawMessage);
    if (this.emittedTurnError !== message) {
      this.emittedTurnError = message;
      this.emit({ type: "error", message });
    }
    if (terminal) {
      this.emit({ type: "status", status: "error" });
    }
  }

  /** Resolves and clears every in-flight turn waiter (steer callers share the run). */
  private resolveTurn(): void {
    const resolvers = [...this.turnResolvers];
    this.turnResolvers.clear();
    for (const resolve of resolvers) resolve();
  }

  private setSessionId(id: string) {
    if (!id || this.sessionIdValue === id) return;
    this.sessionIdValue = id;
    for (const l of this.idListeners) { try { l(id); } catch { /* isolation */ } }
  }

  onSessionIdChange(cb: (id: string) => void): () => void {
    this.idListeners.add(cb);
    return () => { this.idListeners.delete(cb); };
  }

  onStderrLine(cb: (line: string) => void): () => void {
    return this.stderrLines.subscribe(cb);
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

  /** Last cumulative real usage totals reported by get_session_stats (all 6 fields). */
  private lastUsageTotals: Record<CanonicalUsageField, number | null> | null = null;

  /**
   * Emits a `usage` event only when pi's get_session_stats actually reports
   * finite token/cost totals. Stats are cumulative per session, so we emit the
   * positive delta since the previous report for all six canonical fields;
   * absent/unchanged fields stay omitted (never fabricated as 0), and a refresh
   * with only zero deltas is suppressed once a prior baseline exists.
   */
  private emitUsageDelta(stats: any): void {
    const normalized = normalizeUsagePayload(stats);
    if (!normalized) return;
    const prev = this.lastUsageTotals;
    const next: Record<CanonicalUsageField, number | null> = {
      inputTokens: prev?.inputTokens ?? null,
      outputTokens: prev?.outputTokens ?? null,
      reasoningTokens: prev?.reasoningTokens ?? null,
      cacheReadTokens: prev?.cacheReadTokens ?? null,
      cacheWriteTokens: prev?.cacheWriteTokens ?? null,
      costUsd: prev?.costUsd ?? null,
    };
    const deltas: CanonicalUsage = {};
    let hasPositiveDelta = false;
    for (const field of CANONICAL_USAGE_FIELDS) {
      const raw = normalized[field];
      if (typeof raw !== "number") continue;
      const prior = prev?.[field] ?? null;
      const delta = prior === null ? raw : Math.max(0, raw - prior);
      next[field] = raw;
      if (delta > 0) {
        deltas[field] = delta;
        hasPositiveDelta = true;
      }
    }
    this.lastUsageTotals = next;
    if (!hasPositiveDelta) {
      // First report with only reported zero values: record them honestly.
      // Any later all-zero refresh is a no-op.
      if (prev) return;
      for (const field of CANONICAL_USAGE_FIELDS) {
        const raw = normalized[field];
        if (typeof raw === "number") deltas[field] = raw;
      }
    }
    this.emit({ type: "usage", ...deltas });
  }

  /** Maps pi's get_session_stats contextUsage ({tokens, contextWindow, percent}) to a context_usage event. */
  private async refreshContextUsage(): Promise<void> {
    const stats = await this.rpc("get_session_stats");
    this.emitUsageDelta(stats);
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
      if (msg.success === false) {
        this.emit({ type: "error", message: redactSecrets(String(msg.error ?? "pi rpc error")) });
        this.emit({ type: "status", status: "error" });
        this.resolveTurn();
      }
      return;
    }
    if (t === "message_update") {
      const ev = msg.assistantMessageEvent ?? {};
      if (ev.type === "text_delta" && typeof ev.delta === "string") { this.accumulated += ev.delta; this.emit({ type: "assistant_delta", text: ev.delta }); }
      else if ((ev.type === "thinking_delta" || ev.type === "thinking") && typeof ev.delta === "string") this.emit({ type: "thinking", text: ev.delta });
      else if (ev.type === "error" && !this.cancelled) {
        const errText = extractPiErrorMessage(ev) ?? nonEmptyString(ev.reason);
        if (errText) this.pendingTurnError = errText;
      }
      // message_update carries per-message usage; the context window fill is
      // only meaningful from get_session_stats, which agent_end triggers.
      return;
    }
    if (t === "message_end") {
      if (!this.cancelled && msg.message?.role === "assistant" && msg.message.stopReason !== "aborted") {
        const errText = extractPiErrorMessage(msg.message);
        if (errText) this.pendingTurnError = errText;
      }
      return;
    }
    if (t === "auto_retry_start") {
      if (this.cancelled) return;
      this.pendingTurnError = null;
      this.awaitingRetry = true;
      const attempt = typeof msg.attempt === "number" ? msg.attempt : null;
      const maxAttempts = typeof msg.maxAttempts === "number" ? msg.maxAttempts : null;
      const errText = nonEmptyString(msg.errorMessage) ?? nonEmptyString(msg.error);
      const label = attempt !== null && maxAttempts !== null ? `Retrying (${attempt}/${maxAttempts})` : "Retrying";
      const detail = errText ? `${label}: ${redactSecrets(errText)}` : label;
      this.emit({ type: "status", status: "running", detail });
      return;
    }
    if (t === "auto_retry_end") {
      if (this.cancelled) return;
      if (msg.success === true) {
        this.pendingTurnError = null;
        return;
      }
      const errText =
        nonEmptyString(msg.finalError) ??
        nonEmptyString(msg.errorMessage) ??
        this.pendingTurnError ??
        "Pi auto-retry failed.";
      this.pendingTurnError = null;
      this.awaitingRetry = false;
      this.streaming = false;
      this.emitTurnError(errText, true);
      this.resolveTurn();
      return;
    }
    if (t === "extension_error") {
      const extPath = nonEmptyString(msg.extensionPath);
      const eventName = nonEmptyString(msg.event);
      const errText = nonEmptyString(msg.error) ?? nonEmptyString(msg.error?.message) ?? "extension handler failed";
      const prefix = extPath
        ? eventName
          ? `Extension error (${extPath} on ${eventName}): `
          : `Extension error (${extPath}): `
        : eventName
          ? `Extension error (${eventName}): `
          : "Extension error: ";
      this.emit({ type: "error", message: redactSecrets(`${prefix}${errText}`) });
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
      if (this.cancelled) {
        this.pendingTurnError = null;
        this.awaitingRetry = false;
        this.streaming = false;
        this.resolveTurn();
        return;
      }
      if (msg.willRetry === true) {
        // Low-level run ended, but Pi will continue via auto-retry / recovery.
        // Keep turnResolvers open and wait for the retry's final agent_end or agent_settled.
        this.awaitingRetry = true;
        return;
      }
      if (this.accumulated) this.emit({ type: "assistant_message", text: this.accumulated });
      const errText = extractPiErrorMessage(msg) ?? this.pendingTurnError;
      this.pendingTurnError = null;
      this.awaitingRetry = false;
      this.streaming = false;
      if (errText) {
        this.emitTurnError(errText, true);
      } else {
        this.emit({ type: "status", status: "idle" });
      }
      this.resolveTurn();
      // Context fill and session id are cheap to refresh once per turn end.
      void this.refreshContextUsage();
      void this.refreshSessionId();
      return;
    }
    if (t === "agent_settled") {
      if (this.turnResolvers.size > 0 || this.awaitingRetry) {
        const aborted = this.cancelled || msg.aborted === true;
        const errText = !aborted ? this.pendingTurnError : null;
        this.pendingTurnError = null;
        this.awaitingRetry = false;
        this.streaming = false;
        if (!aborted) {
          if (errText) this.emitTurnError(errText, true);
          else if (!this.emittedTurnError) this.emit({ type: "status", status: "idle" });
        }
        this.resolveTurn();
        void this.refreshContextUsage();
        void this.refreshSessionId();
      }
      return;
    }
    if (t === "agent_start") {
      this.pendingTurnError = null;
      this.awaitingRetry = false;
      this.streaming = true;
      this.emit({ type: "status", status: "running" });
      void this.refreshSessionId();
    }
  }
  private send(obj: any) { try { this.proc.stdin?.write(JSON.stringify(obj) + "\n"); } catch { /* closed */ } }
  onEvent(l: (e: NormalizedEvent) => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  async sendMessage(text: string): Promise<void> {
    // Only a brand-new run resets the assistant accumulator — a message that
    // arrives mid-turn is steered into the running turn and must not wipe text
    // already streamed (the final assistant_message is emitted once per
    // agent_end). Pi rejects a prompt without `streamingBehavior` while
    // streaming, so always send "steer": pi ignores it when idle (starts a
    // normal run) and queues it as steering when a run is in flight. The
    // follow-up mode is intentionally never used (blueprint: steer-only).
    if (!this.streaming && !this.awaitingRetry) {
      this.accumulated = "";
      this.pendingTurnError = null;
      this.emittedTurnError = null;
    }
    this.cancelled = false;
    const done = new Promise<void>((resolve) => { this.turnResolvers.add(resolve); });
    this.send({ id: `msg-${++this.seq}`, type: "prompt", message: text, streamingBehavior: "steer" });
    await done;
  }
  async sendMessageWithAttachments(text: string, attachments: Array<{ path: string; name: string; mimeType: string; kind: "image" | "file" }>): Promise<void> {
    // Pi RPC prompt is text; the SessionManager already appends exact local
    // paths + metadata to `text` so pi can read uploaded files directly.
    void attachments;
    await this.sendMessage(text);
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
    this.streaming = false;
    this.awaitingRetry = false;
    this.pendingTurnError = null;
    this.send({ id: `abort-${++this.seq}`, type: "abort" });
    this.resolveTurn();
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
  /** Injectable key probe (tests/offline runs); defaults to the shared provider probe. */
  constructor(
    private readonly probeImpl: (
      envVarName: string,
      apiKey: string,
      opts?: { modelCandidates?: readonly string[] },
    ) => Promise<ProviderProbeDetail> = (envVarName, apiKey, opts) =>
      probeProviderApiKey(envVarName, apiKey, opts),
  ) {}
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
    // Best-effort: seed the non-secret model catalog so an isolated agent dir
    // sees the host's full catalog. Never let seeding failures block discovery.
    try { seedPiCatalogIfEmpty(agentDir); } catch { /* harmless */ }
    const env = childEnv(profile, resolvedSecrets);
    const res = await runCommand("pi", ["--agent-dir", agentDir, "--session-dir", sessionDir, "--list-models"], { env, timeoutMs: 60_000 });
    const models: Array<{ id: string; label: string; contextWindow?: number }> = [];
    const nvidiaCandidates: string[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("provider") || t.startsWith("-")) continue;
      const parts = t.split(/\s+/);
      const providerCol = parts[0]?.toLowerCase() ?? "";
      const model = parts[1];
      if (!model) continue;
      // Optional context column (parts[2], e.g. "1.0M"); { id, label } stays backward compatible.
      const contextWindow = parseContextWindow(parts[2]);
      models.push({ id: model, label: model, ...(contextWindow !== null ? { contextWindow } : {}) });
      if ((providerCol === "nvidia" || model.toLowerCase().startsWith("nvidia/")) && nvidiaCandidates.length < 5) {
        nvidiaCandidates.push(model);
      }
    }
    const candidateModels = (envVar: string): string[] => {
      if (envVar !== "NVIDIA_API_KEY") return [];
      const out: string[] = [];
      if (profile.defaultModel) out.push(profile.defaultModel);
      for (const m of nvidiaCandidates) if (!out.includes(m)) out.push(m);
      return out;
    };

    const nonEmptySecrets = Object.entries(resolvedSecrets).filter(([, v]) => v.length > 0);
    const probeResults = await Promise.all(
      nonEmptySecrets
        .filter(([k]) => Boolean(PROVIDER_PROBES[k]))
        .map(async ([k, v]) => [k, await this.probeImpl(k, v, { modelCandidates: candidateModels(k) })] as const),
    );
    const probeMap = new Map<string, ProviderProbeDetail>(probeResults);
    const rejectedMessages: string[] = [];
    for (const [k, detail] of probeResults) {
      if (detail.ok === false) {
        const statusPart = detail.status ? ` (HTTP ${detail.status})` : "";
        rejectedMessages.push(`${k} rejected${statusPart}${detail.detail ? `: ${detail.detail}` : ""}`);
      }
    }

    let authenticated = nonEmptySecrets.some(([k]) => probeMap.get(k)?.ok !== false);
    if (!authenticated && rejectedMessages.length === 0 && profile.envVarName && process.env[profile.envVarName]) authenticated = true;
    const authFile = join(agentDir, "auth.json");
    if (!authenticated && existsSync(authFile)) {
      try { const raw = readFileSync(authFile, "utf8").trim(); if (raw && raw !== "{}") authenticated = true; } catch { /* ignore */ }
    }
    let accountLabel: string | undefined;
    // Do not leak credential contents; account label only if auth.json has harmless metadata keys.
    const error =
      res.code !== 0 && models.length === 0
        ? (res.stderr.trim() || `pi --list-models failed (exit ${res.code})`)
        : !authenticated && rejectedMessages.length > 0
          ? rejectedMessages.join("; ")
          : undefined;
    return { authenticated, ...(accountLabel ? { accountLabel } : {}), models, quota: null, ...(error ? { error } : {}) };
  }
  async openSession(opts: SessionLaunchOptions): Promise<HarnessSession> {
    const { agentDir, sessionDir } = piDirs(opts.profile);
    await ensureDir(agentDir); await ensureDir(sessionDir);
    // Seed non-secret catalogs before the RPC server starts resolving models.
    try { seedPiCatalogIfEmpty(agentDir); } catch { /* harmless */ }
    // Sync per-session MCP gateway config into the isolated agent dir (never copies host mcp-auth.json).
    try { syncPiMcpConfig(agentDir, opts.mcpConfigPath); } catch { /* never fail session launch on MCP config */ }
    const args = ["--mode", "rpc", "--agent-dir", agentDir, "--session-dir", sessionDir];
    if (opts.model) args.push("--model", opts.model);
    if (opts.effort) args.push("--thinking", opts.effort);
    if (opts.resumeSessionId) args.push("--session", opts.resumeSessionId);
    const proc = spawn("pi", args, { env: childEnv(opts.profile, opts.resolvedSecrets), cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
    return new PiSession(proc, opts.resumeSessionId ?? null);
  }
}