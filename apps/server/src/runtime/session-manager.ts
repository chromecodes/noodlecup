import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  HarnessBridge,
  HarnessSession,
  MessageAttachment,
  NormalizedEvent,
  ProfileRecord,
  ThreadEventRecord,
  ThreadRecord,
} from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";
import {
  computeHandoffBudget,
  estimateTokensFromEvents,
  knownContextWindow,
} from "./context-estimate.js";
import { buildHandoffPrompt, type HandoffOptions } from "./handoff.js";
import type { McpGateway } from "./mcp-gateway.js";
import { extractFutureQuotaResetMs, isRateLimitError, parseModelPreference } from "./thread-lifecycle.js";

export type PersistedListener = (record: ThreadEventRecord) => void;

/** Thrown when an operation conflicts with the thread's current state (HTTP 409). */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}
/** Thrown when the active harness cannot service an operation (HTTP 400). */
export class UnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedError";
  }
}

interface LiveSession {
  session: HarnessSession;
  profileId: string;
  /** Model snapshot this session was opened with (for sized model-switch handoffs). */
  model: string | null;
  /** `${profile.id}|${model}|${effort}|${permissionMode}` snapshot this session was opened with. */
  configKey: string;
  lastActivityAt: number;
  running: boolean;
  cancelled: boolean;
  errored: boolean;
  deltaBuffer: string;
  deltaTimer: ReturnType<typeof setTimeout> | null;
  thinkingBuffer: string;
  thinkingTimer: ReturnType<typeof setTimeout> | null;
  turnHadDelta: boolean;
  unsubscribe: () => void;
  unsubSessionId: (() => void) | null;
  unsubStderr: (() => void) | null;
  /** Bounded handoff summary queued for the next sendMessage (cross-harness switch). */
  pendingHandoff: string | null;
  /** Last context_usage snapshot persisted, to throttle identical writes. */
  lastPersistedUsage: string | null;
  /** In-flight turn promise (used by orchestrator dispatch / retry guards). */
  currentTurn: Promise<void> | null;
  /** Real MCP server names attached to this session (data-driven product awareness). */
  attachedMcpServers: readonly string[];
  /** True after the one-shot environment preamble has been sent on this session. */
  sentEnvironmentContext: boolean;
}

/**
 * Build a concise, strictly data-driven product-awareness line telling the
 * agent what Noodlecup environment & MCP servers are actually attached.
 * Never claims a tool is present when its server is absent.
 */
export function buildNoodlecupEnvironmentContext(params: {
  projectName?: string | null;
  projectId?: string | null;
  rootPath?: string | null;
  attachedMcpServers: readonly string[];
}): string {
  const hasProject = Boolean(params.projectName || params.projectId || params.rootPath);
  const parts: string[] = ["You are running inside Noodlecup."];
  if (params.projectName || params.projectId) {
    const label = params.projectName
      ? `${params.projectName}${params.projectId ? ` (${params.projectId})` : ""}`
      : String(params.projectId);
    parts.push(`Active project: ${label}${params.rootPath ? ` at ${params.rootPath}` : ""}.`);
  }
  if (params.attachedMcpServers.length > 0) {
    parts.push(`Attached MCP servers: ${params.attachedMcpServers.join(", ")}.`);
    if (params.attachedMcpServers.includes("noodlecup-devtools")) {
      if (hasProject) {
        parts.push(
          "Use noodlecup-devtools MCP tools for project GraphRAG (graph_overview, graph_context), memory (memory_search/get/save), time/calendar (time_now, calendar_*), read-only DB (db_schema, db_query_readonly), services, docker, k8s, http_request (with pick), apps_list, app_launch_detached, git_pr, and html_preview/html_render.",
        );
      } else {
        parts.push(
          "Optional noodlecup-devtools helpers: http_request (with pick), apps_list, app_launch_detached, time_now, calendar_*, html_preview/html_render. Prefer direct shell tools when simpler.",
        );
      }
    }
    if (params.attachedMcpServers.includes("noodlecup-browser")) {
      parts.push("Use noodlecup-browser MCP tools for live browser inspection and automation.");
    }
  }
  return `[Noodlecup context] ${parts.join(" ")}`;
}

/**
 * Lazy per-thread harness sessions. Streamed deltas are broadcast
 * immediately (via onPersisted-flush + ephemeral listener below) and
 * persisted coalesced (250ms) so reload never loses a completed message
 * while SQLite writes stay bounded.
 *
 * Native session IDs are keyed by (thread, profile) in `thread_sessions`
 * (blueprint §6): a thread switching profiles NEVER resumes another
 * harness's session ID, and Pi's lazily assigned IDs are persisted the
 * moment they arrive via onSessionIdChange.
 */
export class SessionManager {
  private sessions = new Map<string, LiveSession>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  /** True once `closeAll()` begins so teardown never overwrites `running` status in SQLite. */
  private shuttingDown = false;

  constructor(
    private repos: Repositories,
    private resolveBridge: (harnessId: string) => HarnessBridge,
    private resolveSecrets: (profileId: string) => Record<string, string>,
    private onPersisted: PersistedListener,
    private opts: {
      idleMs?: number;
      coalesceMs?: number;
      /** Noodlecup home; projectless threads get `<home>/scratch/<threadId>` as cwd. */
      noodlecupHome?: string;
      cwdForThread?: (projectId: string) => string;
      /** Per-thread cwd override (e.g. isolated git worktree for spawned subagents). */
      resolveThreadCwd?: (thread: ThreadRecord) => string | null;
      handoff?: HandoffOptions;
      /** Unified MCP Gateway (built-ins + custom servers). */
      mcpGateway?: McpGateway;
      /** Fired when a turn event suggests workspace edits (debounced by caller). */
      onWorkspaceChanged?: (threadId: string) => void;
      /** Pre-turn hook (e.g. diff-guard baseline capture). */
      beforeTurn?: (threadId: string, cwd: string) => void | Promise<void>;
      /** Post-turn hook (e.g. diff-guard check, checkpoints, queue drain). */
      afterTurn?: (threadId: string, cwd: string) => void | Promise<void>;
      /** Fired when a turn transitions out of `running` to `idle` or `error` (never during shutdown). */
      onTurnSettled?: (
        thread: ThreadRecord,
        outcome: { status: "idle" | "error"; error?: string | null; lastAssistantText?: string | null; cancelled?: boolean },
      ) => void | Promise<void>;
      /** Fired when session manager mutates thread lifecycle fields (snooze/autoResume/fallback). */
      onThreadUpdated?: (thread: ThreadRecord) => void;
      /** Async SecretStore lookup so cold-start launches never run with an empty secret cache. */
      resolveSecretsAsync?: (profile: ProfileRecord) => Promise<Record<string, string>>;
      /** Server-side-only stderr line hook (e.g. honest harness update-notice capture). */
      onHarnessOutputLine?: (harnessId: string, line: string) => void;
      /**
       * Optional transport-only time-context resolver (time-date-calendar
       * blueprint §5): when it returns a non-null line, that line is prepended
       * to the OUTGOING harness payload only — the persisted `user_message`
       * event shown in the timeline always keeps the clean user text.
       */
      formatTimeContext?: () => string | null;
      /**
       * Optional transport-only Noodlecup environment/product-awareness line
       * sent once per live session (never persisted to timeline).
       */
      formatEnvironmentContext?: (thread: ThreadRecord, attachedMcpServers: readonly string[]) => string | null;
    } = {},
  ) {
    const idleMs = opts.idleMs ?? 10 * 60_000;
    if (idleMs > 0) {
      this.sweepTimer = setInterval(() => { void this.sweepIdle(idleMs); }, Math.min(idleMs, 60_000));
      this.sweepTimer.unref?.();
    }
  }

  private async sweepIdle(idleMs: number): Promise<void> {
    const now = Date.now();
    for (const [threadId, live] of [...this.sessions]) {
      if (!live.running && now - live.lastActivityAt > idleMs) await this.close(threadId);
    }
  }

  /** Configuration fingerprint: any change here forces a clean session reopen. */
  private configKeyFor(thread: ThreadRecord, profile: ProfileRecord): string {
    return `${profile.id}|${thread.model ?? ""}|${thread.effort ?? ""}|${thread.permissionMode}`;
  }

  /**
   * Builds the merged per-thread MCP gateway config (built-in browser &
   * orchestration servers + enabled user servers) and returns its file path.
   */
  private buildMcpConfig(thread: ThreadRecord): { mcpConfigPath: string | null; serverNames: string[] } {
    if (!this.opts.mcpGateway) return { mcpConfigPath: null, serverNames: [] };
    try {
      const built = this.opts.mcpGateway.buildSessionConfig(thread);
      for (const warning of built.warnings ?? []) {
        console.warn(`[noodlecup:mcp] thread=${thread.id} ${warning}`);
      }
      return { mcpConfigPath: built.mcpConfigPath, serverNames: built.serverNames };
    } catch (err) {
      console.warn(
        `[noodlecup:mcp] thread=${thread.id} failed to build session config: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { mcpConfigPath: null, serverNames: [] };
    }
  }

  /**
   * Working directory for a thread: the project root for attached threads, or
   * a dedicated isolated `<noodlecupHome>/scratch/<threadId>` directory for
   * projectless threads so agents never touch an unintended repository.
   */
  private cwdFor(thread: ThreadRecord): string {
    const customCwd = this.opts.resolveThreadCwd?.(thread);
    if (customCwd) return customCwd;
    if (thread.projectId === null) {
      const home = this.opts.noodlecupHome ?? process.env.NOODLECUP_HOME ?? join(homedir(), ".noodlecup");
      const scratch = join(home, "scratch", thread.id);
      mkdirSync(scratch, { recursive: true });
      return scratch;
    }
    const project = this.repos.projects.get(thread.projectId);
    return this.opts.cwdForThread?.(thread.projectId) ?? project?.rootPath ?? process.cwd();
  }

  private actorFor(event: NormalizedEvent, profileId: string): string {
    switch (event.type) {
      case "user_message": return "user";
      case "permission_response": return "user";
      default: return profileId;
    }
  }

  private flushDelta(threadId: string, live: LiveSession): void {
    if (live.deltaTimer) { clearTimeout(live.deltaTimer); live.deltaTimer = null; }
    if (!live.deltaBuffer) return;
    const text = live.deltaBuffer;
    live.deltaBuffer = "";
    live.turnHadDelta = true;
    const rec = this.repos.threadEvents.append(threadId, live.profileId, { type: "assistant_delta", text });
    this.onPersisted(rec);
  }

  private flushThinking(threadId: string, live: LiveSession): void {
    if (live.thinkingTimer) { clearTimeout(live.thinkingTimer); live.thinkingTimer = null; }
    if (!live.thinkingBuffer) return;
    const text = live.thinkingBuffer;
    live.thinkingBuffer = "";
    const rec = this.repos.threadEvents.append(threadId, live.profileId, { type: "thinking", text });
    this.onPersisted(rec);
  }

  private flushBuffers(threadId: string, live: LiveSession): void {
    this.flushThinking(threadId, live);
    this.flushDelta(threadId, live);
  }

  private handleEvent(threadId: string, live: LiveSession, event: NormalizedEvent): void {
    live.lastActivityAt = Date.now();
    if (event.type === "user_message") return; // server records user turns itself
    if (event.type === "tool_call" || event.type === "tool_result") {
      try { this.opts.onWorkspaceChanged?.(threadId); } catch { /* listener must not break events */ }
    }
    if (event.type === "thinking") {
      this.flushDelta(threadId, live);
      live.thinkingBuffer += event.text;
      if (!live.thinkingTimer) {
        live.thinkingTimer = setTimeout(() => this.flushThinking(threadId, live), this.opts.coalesceMs ?? 250);
        live.thinkingTimer.unref?.();
      }
      return;
    }
    if (event.type === "assistant_delta") {
      this.flushThinking(threadId, live);
      live.deltaBuffer += event.text;
      if (!live.deltaTimer) {
        live.deltaTimer = setTimeout(() => this.flushDelta(threadId, live), this.opts.coalesceMs ?? 250);
        live.deltaTimer.unref?.();
      }
      return;
    }
    if (event.type === "context_usage") {
      // Snapshots go onto thread_sessions only — never spam thread_events.
      this.persistUsage(threadId, live, event);
      return;
    }
    this.flushBuffers(threadId, live);
    if (event.type === "assistant_message" && live.turnHadDelta) {
      // Deltas already persisted coalesced; the final full text would duplicate.
      live.turnHadDelta = false;
      return;
    }
    if (event.type === "status") {
      if (this.shuttingDown && event.status !== "running") return;
      if (event.status === "running") {
        live.errored = false;
        live.cancelled = false;
      }
      const thread = this.repos.threads.get(threadId);
      if (thread) {
        this.repos.threads.patch(threadId, {
          status: event.status,
          ...(event.status === "running" ? { lastError: null } : {}),
        });
      }
      live.running = event.status === "running";
    }
    if (event.type === "error") {
      if (this.shuttingDown) return;
      live.errored = true;
      this.repos.threads.patch(threadId, { status: "error", lastError: event.message });
    }
    if (event.type === "compaction" && event.status === "completed") {
      this.repos.threadSessions.markCompacted(threadId, live.profileId);
    }
    const rec = this.repos.threadEvents.append(threadId, this.actorFor(event, live.profileId), event);
    this.onPersisted(rec);
  }

  private persistUsage(threadId: string, live: LiveSession, event: Extract<NormalizedEvent, { type: "context_usage" }>): void {
    const fingerprint = `${event.usedTokens}:${event.limitTokens}:${event.usedPct}`;
    if (fingerprint === live.lastPersistedUsage) return; // throttle identical snapshots
    live.lastPersistedUsage = fingerprint;
    this.repos.threadSessions.updateUsage(threadId, live.profileId, {
      usedTokens: event.usedTokens,
      limitTokens: event.limitTokens,
      usedPct: event.usedPct,
    });
  }

  /**
   * Resumes the (thread, profile) native session, if any. The legacy
   * `threads.harness_session_id` is only honored as a read fallback when the
   * thread's profile has not since changed — never across profiles.
   */
  private resumeSessionIdFor(thread: { id: string; profileId: string }): string | undefined {
    const row = this.repos.threadSessions.get(thread.id, thread.profileId);
    if (row) return row.harnessSessionId;
    return undefined; // no cross-profile fallback: a stale column must never leak into another harness
  }

  /**
   * Cross-harness handoff: when this (thread, profile) has no session row yet
   * but the thread already has history, synthesize a bounded summary once and
   * prepend it to the first message on this profile. A subtle note in the
   * timeline tells the user the handoff will ride along.
   */
  private maybeQueueHandoff(threadId: string, profile: ProfileRecord, live: LiveSession): void {
    if (this.repos.threadSessions.get(threadId, profile.id)) return; // profile already has a native session
    const history = this.repos.threadEvents.listByThread(threadId, 1000);
    // Handoff applies when the thread switched to this profile mid-conversation:
    // there must be prior turns recorded under a DIFFERENT profile. Assistant
    // turns carry the acting profile's id as actorId; a brand-new thread (or
    // one only ever touched by this profile) has none, so no summary is queued.
    // Any assistant-side activity (final message, streamed delta, or thinking)
    // counts, because the mock bridge only persists assistant_message when
    // deltas were skipped.
    const ASSISTANT_TYPES = new Set(["assistant_message", "assistant_delta", "thinking"]);
    const priorTurnsFromOtherProfile = history.some((r) => ASSISTANT_TYPES.has(r.type) && r.actorId !== profile.id);
    if (!priorTurnsFromOtherProfile) return;
    const summary = buildHandoffPrompt(history, this.opts.handoff);
    if (!summary.trim()) return;
    live.pendingHandoff = summary;
    const rec = this.repos.threadEvents.append(threadId, "system", {
      type: "handoff",
      profileName: profile.name,
    });
    this.onPersisted(rec);
  }

  async getOrCreate(threadId: string): Promise<LiveSession> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`thread not found: ${threadId}`);
    const profile = this.repos.profiles.get(thread.profileId);
    if (!profile) throw new Error(`profile not found: ${thread.profileId}`);
    const configKey = this.configKeyFor(thread, profile);
    const existing = this.sessions.get(threadId);
    let modelSwitchHandoff: string | null = null;
    if (existing) {
      if (existing.running || existing.configKey === configKey) return existing;
      // When switching models on the same profile with existing history, compute
      // a bounded handoff sized to the target model's known context window.
      const prevModel = existing.model ?? profile.defaultModel ?? null;
      const nextModel = thread.model ?? profile.defaultModel ?? null;
      if (existing.profileId === profile.id && prevModel !== nextModel) {
        const history = this.repos.threadEvents.listByThread(threadId, 1000);
        const estimatedTokens = estimateTokensFromEvents(history);
        const budget = computeHandoffBudget({
          fromModel: prevModel,
          toModel: nextModel,
          estimatedTokens,
          ...(this.opts.handoff?.maxChars ? { defaultMaxChars: this.opts.handoff.maxChars } : {}),
        });
        if (budget.needsHandoff) {
          const summary = buildHandoffPrompt(history, {
            ...this.opts.handoff,
            maxChars: budget.maxChars,
            maxTurns: budget.maxTurns,
            perMessageChars: budget.perMessageChars,
          });
          if (summary.trim()) modelSwitchHandoff = summary;
        }
      }
      // Idle session whose model/effort/profile/permissionMode changed: close it
      // cleanly and reopen with the updated configuration.
      await this.close(threadId);
    }
    const cwd = this.cwdFor(thread);
    const bridge = this.resolveBridge(profile.harnessId);
    const resumeSessionId = this.resumeSessionIdFor(thread);
    const { mcpConfigPath, serverNames: attachedMcpServers } = this.buildMcpConfig(thread);
    const profileSecrets = this.opts.resolveSecretsAsync
      ? await this.opts.resolveSecretsAsync(profile)
      : this.resolveSecrets(profile.id);
    let mcpSecrets: Record<string, string> = {};
    if (this.opts.mcpGateway) {
      try {
        mcpSecrets = await this.opts.mcpGateway.resolveEnvSecretsForThread(thread);
      } catch {
        mcpSecrets = {};
      }
    }
    const session = await bridge.openSession({
      profile,
      resolvedSecrets: { ...mcpSecrets, ...profileSecrets },
      cwd,
      ...(thread.model ? { model: thread.model } : {}),
      ...(thread.effort ? { effort: thread.effort } : {}),
      ...(resumeSessionId ? { resumeSessionId } : {}),
      ...(mcpConfigPath ? { mcpConfigPath } : {}),
      permissionMode: thread.permissionMode,
    });
    const live: LiveSession = {
      session, profileId: profile.id, model: thread.model ?? profile.defaultModel ?? null, configKey, lastActivityAt: Date.now(), running: false,
      cancelled: false, errored: false,
      deltaBuffer: "", deltaTimer: null, thinkingBuffer: "", thinkingTimer: null, turnHadDelta: false,
      unsubscribe: () => {}, unsubSessionId: null, unsubStderr: null, pendingHandoff: modelSwitchHandoff, lastPersistedUsage: null,
      currentTurn: null, attachedMcpServers, sentEnvironmentContext: false,
    };
    live.unsubscribe = session.onEvent((e) => this.handleEvent(threadId, live, e));
    // Handoff decision happens BEFORE the session row exists: once this
    // profile has a row, the cross-harness summary would never be queued.
    if (modelSwitchHandoff) {
      const rec = this.repos.threadEvents.append(threadId, "system", {
        type: "handoff",
        profileName: `${profile.name} (${thread.model ?? profile.defaultModel ?? "new model"})`,
      });
      this.onPersisted(rec);
    } else {
      this.maybeQueueHandoff(threadId, profile, live);
    }
    // Persist the native session ID the moment the harness assigns it (Pi
    // creates its session lazily); also backfill the legacy column.
    if (session.onSessionIdChange) {
      live.unsubSessionId = session.onSessionIdChange((id) => {
        this.repos.threadSessions.upsert({ threadId, profileId: profile.id, harnessSessionId: id });
        this.repos.threads.patch(threadId, { harnessSessionId: id });
      });
    }
    if (session.onStderrLine && this.opts.onHarnessOutputLine) {
      const cb = this.opts.onHarnessOutputLine;
      live.unsubStderr = session.onStderrLine((line) => {
        try { cb(profile.harnessId, line); } catch { /* listener isolation */ }
      });
    }
    if (session.sessionId) {
      this.repos.threadSessions.upsert({ threadId, profileId: profile.id, harnessSessionId: session.sessionId });
      if (session.sessionId !== thread.harnessSessionId) {
        this.repos.threads.patch(threadId, { harnessSessionId: session.sessionId });
      }
    }
    this.sessions.set(threadId, live);
    return live;
  }

  /** True while a live turn is running or the thread is marked running. */
  isRunning(threadId: string): boolean {
    const live = this.sessions.get(threadId);
    if (live?.running) return true;
    return this.repos.threads.get(threadId)?.status === "running";
  }

  private emitThreadUpdated(thread: ThreadRecord | null): void {
    if (!thread) return;
    try { this.opts.onThreadUpdated?.(thread); } catch { /* listener isolation */ }
  }

  private handleRateLimitFailure(
    threadId: string,
    message: string,
    originalText: string,
    alreadyFallback: boolean,
  ): "retry_fallback" | "handled" | "none" {
    if (!isRateLimitError(message)) return "none";
    const settings = this.repos.threadSettings.get();
    const thread = this.repos.threads.get(threadId);
    if (!thread) return "none";

    // 1. Try fallback model once when configured and distinct from current (profileId, model).
    if (!alreadyFallback && settings.fallbackModel) {
      const fb = parseModelPreference(settings.fallbackModel);
      if (fb) {
        const fbProfile = this.repos.profiles.get(fb.profileId);
        const currentModel = thread.model ?? this.repos.profiles.get(thread.profileId)?.defaultModel ?? null;
        const isDistinct = fb.profileId !== thread.profileId || fb.modelId !== currentModel;
        if (fbProfile && isDistinct && fbProfile.status !== "needs_auth" && fbProfile.status !== "error") {
          const switched = this.repos.threads.patch(threadId, {
            profileId: fb.profileId,
            model: fb.modelId,
            lastError: null,
          });
          this.emitThreadUpdated(switched);
          const ev = this.repos.threadEvents.append(threadId, "system", {
            type: "status",
            status: "running",
            detail: `Rate limit hit — switched to fallback model ${fbProfile.name} · ${fb.modelId} and retrying.`,
          } as unknown as NormalizedEvent);
          this.onPersisted(ev);
          void originalText;
          return "retry_fallback";
        }
      }
    }

    // 2. Schedule snooze / auto-resume using the active profile's real quota reset timestamp.
    const profile = this.repos.profiles.get(thread.profileId);
    const resetMs = extractFutureQuotaResetMs(profile?.quotaSnapshotJson, Date.now());
    if (resetMs !== null && (settings.snoozeUntilLimitsReset || settings.resumeAfterUsageLimits)) {
      const patch: Parameters<Repositories["threads"]["patch"]>[1] = {};
      const parts: string[] = [];
      if (settings.snoozeUntilLimitsReset) {
        patch.snoozedUntil = resetMs;
        parts.push("snoozed");
      }
      if (settings.resumeAfterUsageLimits) {
        patch.autoResumeAt = resetMs;
        patch.autoResumeCancelled = false;
        parts.push("auto-resume scheduled");
      }
      const updated = this.repos.threads.patch(threadId, patch);
      this.emitThreadUpdated(updated);
      const ev = this.repos.threadEvents.append(threadId, "system", {
        type: "status",
        status: "idle",
        detail: `Usage limit reached — ${parts.join(" & ")} for ${new Date(resetMs).toISOString()}.`,
      } as unknown as NormalizedEvent);
      this.onPersisted(ev);
      return "handled";
    }
    return "none";
  }

  /**
   * Records the user turn, then runs the harness turn in the background.
   * Optional pre-resolved attachments + context suffix are appended only to
   * the harness payload (the timeline keeps the clean user message text).
   */
  async sendMessage(
    threadId: string,
    text: string,
    opts: {
      attachments?: MessageAttachment[];
      attachmentContext?: string;
      /** Skip persisting a `user_message` event (e.g. system auto-resume prompts). */
      skipUserMessage?: boolean;
      _isFallbackRetry?: boolean;
    } = {},
  ): Promise<void> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`thread not found: ${threadId}`);
    if (!opts._isFallbackRetry && !opts.skipUserMessage) {
      const rec = this.repos.threadEvents.append(threadId, "user", { type: "user_message", text });
      this.onPersisted(rec);
    }
    this.repos.threads.patch(threadId, { status: "running" });
    let live: LiveSession;
    try {
      live = await this.getOrCreate(threadId);
    } catch (e) {
      // Session creation failed (e.g. profile not signed in or invalid model):
      // persist a visible error event and surface it on the thread instead of
      // leaving it stuck in "running" or blank in the timeline.
      const msg = e instanceof Error ? e.message : String(e);
      const errRec = this.repos.threadEvents.append(threadId, thread.profileId, { type: "error", message: msg });
      this.onPersisted(errRec);
      this.repos.threads.patch(threadId, { status: "error", lastError: msg });
      const rlAction = this.handleRateLimitFailure(threadId, msg, text, Boolean(opts._isFallbackRetry));
      if (rlAction === "retry_fallback") {
        await this.sendMessage(threadId, text, { ...opts, _isFallbackRetry: true });
        return;
      }
      throw e;
    }
    const cwd = this.cwdFor(thread);
    try {
      await this.opts.beforeTurn?.(threadId, cwd);
    } catch {
      /* pre-turn hooks are best-effort */
    }
    live.running = true;
    live.cancelled = false;
    live.errored = false;
    live.lastActivityAt = Date.now();
    // Transport-only time & product-awareness context (never persisted).
    let payload = text;
    const timeContext = this.opts.formatTimeContext ? this.opts.formatTimeContext() : null;
    if (timeContext) payload = `${timeContext}\n${payload}`;
    if (!live.sentEnvironmentContext && this.opts.formatEnvironmentContext) {
      const envContext = this.opts.formatEnvironmentContext(thread, live.attachedMcpServers);
      if (envContext) payload = `${envContext}\n${payload}`;
      live.sentEnvironmentContext = true;
    }
    // Prepend a one-shot bounded handoff summary when this profile takes over
    // a thread that already has history (blueprint §6).
    if (live.pendingHandoff) {
      payload = `${live.pendingHandoff}\n\n---\n\n${payload}`;
      live.pendingHandoff = null;
    }
    if (opts.attachmentContext) payload = `${payload}${opts.attachmentContext}`;
    const attachments = opts.attachments ?? [];
    const turnStartSeq = this.repos.threadEvents.listByThread(threadId, 10000).at(-1)?.seq ?? 0;
    let turn: Promise<void> | null = null;
    turn = (async () => {
      let shouldRetryFallback = false;
      try {
        if (attachments.length > 0 && live.session.sendMessageWithAttachments) {
          await live.session.sendMessageWithAttachments(payload, attachments);
        } else {
          await live.session.sendMessage(payload);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.handleEvent(threadId, live, { type: "error", message: msg });
        const rlAction = this.handleRateLimitFailure(threadId, msg, text, Boolean(opts._isFallbackRetry));
        if (rlAction === "retry_fallback") shouldRetryFallback = true;
      } finally {
        this.flushBuffers(threadId, live);
        live.running = false;
        live.lastActivityAt = Date.now();
        let settledThread = this.repos.threads.get(threadId);
        // Preserve `status: "running"` during intentional shutdown so the next
        // launch's `resumeRunningThreads()` finds and resumes this turn.
        if (!this.shuttingDown && settledThread && settledThread.status === "running" && !live.errored) {
          settledThread = this.repos.threads.patch(threadId, { status: "idle" }) ?? settledThread;
        }
        try {
          if (!shouldRetryFallback) await this.opts.afterTurn?.(threadId, cwd);
        } catch {
          /* post-turn hooks are best-effort */
        }
        if (!this.shuttingDown && !shouldRetryFallback && settledThread && this.opts.onTurnSettled) {
          try {
            const turnEvents = this.repos.threadEvents.listAfterSeq(threadId, turnStartSeq, 500);
            let lastAssistantText: string | null = null;
            let deltaAccum = "";
            for (const ev of turnEvents) {
              if (ev.type === "assistant_message") {
                try {
                  const p = JSON.parse(ev.payloadJson) as { text?: unknown };
                  if (typeof p.text === "string" && p.text.trim()) {
                    lastAssistantText = p.text;
                    deltaAccum = "";
                  }
                } catch { /* ignore malformed payload */ }
              } else if (ev.type === "assistant_delta") {
                try {
                  const p = JSON.parse(ev.payloadJson) as { text?: unknown };
                  if (typeof p.text === "string") deltaAccum += p.text;
                } catch { /* ignore malformed payload */ }
              }
            }
            if (!lastAssistantText && deltaAccum.trim()) lastAssistantText = deltaAccum;
            const outcomeStatus: "idle" | "error" =
              live.errored || settledThread.status === "error" ? "error" : "idle";
            await this.opts.onTurnSettled(settledThread, {
              status: outcomeStatus,
              error: settledThread.lastError ?? null,
              lastAssistantText,
              ...(live.cancelled ? { cancelled: true } : {}),
            });
          } catch {
            /* turn-settled listeners are best-effort */
          }
        }
        if (live.currentTurn === turn) live.currentTurn = null;
      }
      if (shouldRetryFallback) {
        try {
          await this.sendMessage(threadId, text, { ...opts, _isFallbackRetry: true });
        } catch { /* error already persisted */ }
      }
    })();
    live.currentTurn = turn;
  }

  /**
   * Re-dispatches the last failed user turn (blueprint §3.2). Finds the latest
   * `error` event (<= upToSeq) and its preceding user message, then runs it
   * again through sendMessage. Throws ConflictError when busy or when there is
   * no failed turn to retry.
   */
  async retryLastFailed(
    threadId: string,
    upToSeq?: number,
  ): Promise<{ retried: true; text: string; fromSeq: number }> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`thread not found: ${threadId}`);
    if (this.isRunning(threadId) || thread.status === "running") {
      throw new ConflictError("cannot retry while the thread is running");
    }
    const events = this.repos.threadEvents.listByThread(threadId, 5000);
    const maxAllowed = upToSeq !== undefined ? upToSeq : Number.MAX_SAFE_INTEGER;
    let errorIndex = -1;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.seq > maxAllowed) continue;
      if (e.type === "error") {
        errorIndex = i;
        break;
      }
    }
    if (errorIndex < 0 && thread.status === "error") {
      errorIndex = events.length; // fall back to the last user turn when status is error
    }
    if (errorIndex < 0) throw new Error("no failed turn to retry");
    let text: string | null = null;
    let fromSeq = 0;
    const start = Math.min(errorIndex - 1, events.length - 1);
    for (let i = start; i >= 0; i--) {
      const e = events[i]!;
      if (e.seq > maxAllowed) continue;
      if (e.type !== "user_message") continue;
      try {
        const payload = JSON.parse(e.payloadJson) as { text?: unknown };
        if (typeof payload.text === "string" && payload.text.length > 0) {
          text = payload.text;
          fromSeq = e.seq;
          break;
        }
      } catch {
        /* malformed payload: keep searching earlier */
      }
    }
    if (text === null) throw new Error("no failed turn to retry");
    await this.sendMessage(threadId, text);
    return { retried: true, text, fromSeq };
  }

  /** Like sendMessage, but resolves once the background turn finishes. */
  async sendMessageAndWait(
    threadId: string,
    text: string,
    opts: { attachments?: MessageAttachment[]; attachmentContext?: string } = {},
  ): Promise<void> {
    await this.sendMessage(threadId, text, opts);
    const live = this.sessions.get(threadId);
    if (live?.currentTurn) await live.currentTurn;
  }

  async cancel(threadId: string): Promise<void> {
    const live = this.sessions.get(threadId);
    if (!live) return;
    live.cancelled = true;
    this.flushBuffers(threadId, live);
    await live.session.cancel();
    live.running = false;
    live.lastActivityAt = Date.now();
    this.repos.threads.patch(threadId, { status: "idle" });
  }

  async respondPermission(threadId: string, requestId: string, decision: "allow" | "deny"): Promise<void> {
    const live = await this.getOrCreate(threadId);
    await live.session.respondPermission(requestId, decision);
  }

  async respondAllPermissions(threadId: string, decision: "allow" | "deny"): Promise<number> {
    const live = this.sessions.get(threadId);
    if (!live) return 0;
    if (live.session.respondAllPermissions) {
      return await live.session.respondAllPermissions(decision);
    }
    // Fallback for sessions without batch responder: approve/deny undecided permission_request events.
    const events = this.repos.threadEvents.listByThread(threadId, 1000);
    const pending = new Set<string>();
    for (const ev of events) {
      try {
        const payload = JSON.parse(ev.payloadJson) as { type?: string; requestId?: string };
        if (payload.type === "permission_request" && payload.requestId) pending.add(payload.requestId);
        else if (payload.type === "permission_response" && payload.requestId) pending.delete(payload.requestId);
      } catch { /* ignore */ }
    }
    let count = 0;
    for (const reqId of pending) {
      try {
        await live.session.respondPermission(reqId, decision);
        count += 1;
      } catch { /* already resolved */ }
    }
    return count;
  }

  /**
   * Context snapshot for GET /api/threads/:id/context (context-limit
   * blueprint §2). Harness-reported `context_usage` always wins and is
   * flagged `estimated: false`. Otherwise the limit falls back to the
   * model's known context window and usage to a ~4 chars/token estimate
   * over the thread events, flagged `estimated: true` so the UI can show
   * it honestly instead of passing an estimate off as measured.
   */
  async contextInfo(threadId: string): Promise<{
    profileId: string;
    harnessSessionId: string | null;
    usedTokens: number | null;
    limitTokens: number | null;
    usedPct: number | null;
    estimated: boolean;
    lastCompactedAt: number | null;
    capabilities: { manualCompaction: boolean; contextUsage: boolean; fork: boolean; editMessage: boolean };
  }> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`thread not found: ${threadId}`);
    const profile = this.repos.profiles.get(thread.profileId);
    if (!profile) throw new Error(`profile not found: ${thread.profileId}`);
    const bridge = this.resolveBridge(profile.harnessId);
    const row = this.repos.threadSessions.get(threadId, profile.id);
    const live = this.sessions.get(threadId);
    const liveId = live && live.profileId === profile.id ? live.session.sessionId : null;

    const reportedUsed = row?.contextUsedTokens ?? null;
    const reportedLimit = row?.contextLimitTokens ?? null;
    const limitTokens = reportedLimit ?? knownContextWindow(thread.model ?? profile.defaultModel);

    let usedTokens: number | null;
    let estimated: boolean;
    if (reportedUsed !== null) {
      usedTokens = reportedUsed;
      estimated = false;
    } else {
      const events = this.repos.threadEvents.listByThread(threadId, 1000);
      const est = estimateTokensFromEvents(events);
      if (est > 0 || limitTokens !== null) {
        usedTokens = est;
        estimated = true;
      } else {
        usedTokens = null;
        estimated = false;
      }
    }

    let usedPct: number | null;
    if (row?.contextUsedPct != null && reportedUsed !== null) {
      usedPct = row.contextUsedPct;
    } else if (usedTokens !== null && limitTokens !== null && limitTokens > 0) {
      usedPct = Math.min(100, Math.round((usedTokens / limitTokens) * 1000) / 10);
    } else {
      usedPct = null;
    }

    return {
      profileId: profile.id,
      harnessSessionId: row?.harnessSessionId ?? liveId ?? null,
      usedTokens,
      limitTokens,
      usedPct,
      estimated,
      lastCompactedAt: row?.lastCompactedAt ?? null,
      capabilities: bridge.capabilities(),
    };
  }

  /**
   * Native manual compaction. 409 while the thread is running (a compaction
   * mid-turn would corrupt the active tool call); 400 when the harness does
   * not declare manualCompaction.
   */
  async compact(threadId: string): Promise<void> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`thread not found: ${threadId}`);
    const live = this.sessions.get(threadId);
    if (live?.running || thread.status === "running") {
      throw new ConflictError("cannot compact while the thread is running");
    }
    const profile = this.repos.profiles.get(thread.profileId);
    if (!profile) throw new Error(`profile not found: ${thread.profileId}`);
    const bridge = this.resolveBridge(profile.harnessId);
    if (!bridge.capabilities().manualCompaction) {
      throw new UnsupportedError(`harness "${profile.harnessId}" does not support manual compaction`);
    }
    const session = await this.getOrCreate(threadId);
    if (!session.session.compact) {
      throw new UnsupportedError(`harness "${profile.harnessId}" does not support manual compaction`);
    }
    await session.session.compact();
    this.repos.threadSessions.markCompacted(threadId, profile.id);
  }

  /**
   * Drops the (thread, profile) session row and closes the live session so
   * the next message starts a fresh native context. `thread_events` (the UI
   * history) stays intact; withHandoff seeds the next turn with a bounded
   * summary instead of a bare start.
   */
  async resetContext(threadId: string, opts: { withHandoff?: boolean } = {}): Promise<void> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`thread not found: ${threadId}`);
    const profile = this.repos.profiles.get(thread.profileId);
    if (!profile) throw new Error(`profile not found: ${thread.profileId}`);
    const live = this.sessions.get(threadId);
    if (live) {
      if (live.running) throw new ConflictError("cannot reset context while the thread is running");
      await this.close(threadId);
    }
    this.repos.threadSessions.deleteByThreadProfile(threadId, profile.id);
    this.repos.threads.patch(threadId, { harnessSessionId: null });
    if (opts.withHandoff) {
      const history = this.repos.threadEvents.listByThread(threadId, 1000);
      const summary = buildHandoffPrompt(history, this.opts.handoff);
      if (summary.trim()) {
        // Seed the next session with the summary via a fresh live session queue.
        const nextLive = await this.getOrCreate(threadId);
        nextLive.pendingHandoff = summary;
      }
    }
  }

  async close(threadId: string): Promise<void> {
    const live = this.sessions.get(threadId);
    if (!live) return;
    this.sessions.delete(threadId);
    this.flushBuffers(threadId, live);
    live.unsubscribe();
    live.unsubSessionId?.();
    live.unsubStderr?.();
    try { await live.session.close(); } catch { /* shutdown best-effort */ }
  }

  async closeAll(): Promise<void> {
    this.shuttingDown = true;
    if (this.sweepTimer) { clearInterval(this.sweepTimer); this.sweepTimer = null; }
    for (const threadId of [...this.sessions.keys()]) await this.close(threadId);
  }

  /**
   * Auto-resume top-level threads and subagents left in `status: "running"`
   * when the app/server closed or restarted. Parent threads are resumed before
   * subagents; archived, snoozed, and already-live threads are skipped. Profiles
   * that are missing or unusable downgrade honestly to `idle` with a notice.
   */
  async resumeRunningThreads(
    opts: { now?: () => number; forceInTest?: boolean } = {},
  ): Promise<{ resumed: string[]; skipped: string[]; failed: string[] }> {
    const isTest = process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);
    if (isTest && !opts.forceInTest) {
      return { resumed: [], skipped: [], failed: [] };
    }
    const nowMs = (opts.now ?? (() => Date.now()))();
    const candidates = this.repos.threads
      .list()
      .filter((t) => t.status === "running")
      .sort((a, b) => {
        const aIsSub = a.parentThreadId ? 1 : 0;
        const bIsSub = b.parentThreadId ? 1 : 0;
        return aIsSub - bIsSub;
      });

    const resumed: string[] = [];
    const skipped: string[] = [];
    const failed: string[] = [];

    for (const thread of candidates) {
      if (this.sessions.get(thread.id)?.running) {
        skipped.push(thread.id);
        continue;
      }
      if (thread.archivedAt != null || (thread.snoozedUntil != null && thread.snoozedUntil > nowMs)) {
        skipped.push(thread.id);
        continue;
      }
      const profile = this.repos.profiles.get(thread.profileId);
      if (!profile || profile.status === "needs_auth" || profile.status === "error") {
        const reason = !profile
          ? "profile no longer exists"
          : `profile ${profile.name} requires attention (${profile.status})`;
        const patched = this.repos.threads.patch(thread.id, { status: "idle" });
        this.emitThreadUpdated(patched);
        const ev = this.repos.threadEvents.append(thread.id, "system", {
          type: "status",
          status: "idle",
          detail: `App restarted — could not auto-resume (${reason}).`,
        } as unknown as NormalizedEvent);
        this.onPersisted(ev);
        skipped.push(thread.id);
        continue;
      }
      try {
        const ev = this.repos.threadEvents.append(thread.id, "system", {
          type: "status",
          status: "running",
          detail: AUTO_RESTART_RESUME_PROMPT,
        });
        this.onPersisted(ev);
        await this.sendMessage(thread.id, AUTO_RESTART_RESUME_PROMPT, { skipUserMessage: true });
        resumed.push(thread.id);
      } catch (e) {
        const msg = `Auto-resume failed: ${e instanceof Error ? e.message : String(e)}`;
        const errRec = this.repos.threadEvents.append(thread.id, "system", { type: "error", message: msg });
        this.onPersisted(errRec);
        const patched = this.repos.threads.patch(thread.id, { status: "error", lastError: msg });
        this.emitThreadUpdated(patched);
        failed.push(thread.id);
      }
    }
    return { resumed, skipped, failed };
  }
}

export const AUTO_RESTART_RESUME_PROMPT =
  "Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";