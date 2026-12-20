import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  HarnessBridge,
  HarnessSession,
  NormalizedEvent,
  ProfileRecord,
  ThreadEventRecord,
  ThreadRecord,
} from "@noodlecup/domain";
import type { Repositories } from "@noodlecup/db";

export type PersistedListener = (record: ThreadEventRecord) => void;

interface LiveSession {
  session: HarnessSession;
  profileId: string;
  /** `${profile.id}|${model}|${effort}|${permissionMode}` snapshot this session was opened with. */
  configKey: string;
  lastActivityAt: number;
  running: boolean;
  deltaBuffer: string;
  deltaTimer: ReturnType<typeof setTimeout> | null;
  thinkingBuffer: string;
  thinkingTimer: ReturnType<typeof setTimeout> | null;
  turnHadDelta: boolean;
  unsubscribe: () => void;
}

/**
 * Lazy per-thread harness sessions. Streamed deltas are broadcast
 * immediately (via onPersisted-flush + ephemeral listener below) and
 * persisted coalesced (250ms) so reload never loses a completed message
 * while SQLite writes stay bounded.
 */
export class SessionManager {
  private sessions = new Map<string, LiveSession>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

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
   * Working directory for a thread: the project root for attached threads, or
   * a dedicated isolated `<noodlecupHome>/scratch/<threadId>` directory for
   * projectless threads so agents never touch an unintended repository.
   */
  private cwdFor(thread: ThreadRecord): string {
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
    this.flushBuffers(threadId, live);
    if (event.type === "assistant_message" && live.turnHadDelta) {
      // Deltas already persisted coalesced; the final full text would duplicate.
      live.turnHadDelta = false;
      return;
    }
    if (event.type === "status") {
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
      this.repos.threads.patch(threadId, { status: "error", lastError: event.message });
    }
    const rec = this.repos.threadEvents.append(threadId, this.actorFor(event, live.profileId), event);
    this.onPersisted(rec);
  }

  async getOrCreate(threadId: string): Promise<LiveSession> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`thread not found: ${threadId}`);
    const profile = this.repos.profiles.get(thread.profileId);
    if (!profile) throw new Error(`profile not found: ${thread.profileId}`);
    const configKey = this.configKeyFor(thread, profile);
    const existing = this.sessions.get(threadId);
    if (existing) {
      if (existing.running || existing.configKey === configKey) return existing;
      // Idle session whose model/effort/profile/permissionMode changed: close it
      // cleanly and reopen with the updated configuration.
      await this.close(threadId);
    }
    // Resume the harness session only when the profile is unchanged — a moved
    // thread's old harnessSessionId belongs to a different agent account.
    const keepResume = !existing || existing.profileId === profile.id;
    const cwd = this.cwdFor(thread);
    const bridge = this.resolveBridge(profile.harnessId);
    const session = await bridge.openSession({
      profile,
      resolvedSecrets: this.resolveSecrets(profile.id),
      cwd,
      ...(thread.model ? { model: thread.model } : {}),
      ...(thread.effort ? { effort: thread.effort } : {}),
      ...(keepResume && thread.harnessSessionId ? { resumeSessionId: thread.harnessSessionId } : {}),
      permissionMode: thread.permissionMode,
    });
    const live: LiveSession = {
      session, profileId: profile.id, configKey, lastActivityAt: Date.now(), running: false,
      deltaBuffer: "", deltaTimer: null, thinkingBuffer: "", thinkingTimer: null, turnHadDelta: false, unsubscribe: () => {},
    };
    live.unsubscribe = session.onEvent((e) => this.handleEvent(threadId, live, e));
    this.sessions.set(threadId, live);
    if (session.sessionId && session.sessionId !== thread.harnessSessionId) {
      this.repos.threads.patch(threadId, { harnessSessionId: session.sessionId });
    }
    return live;
  }

  /** Records the user turn, then runs the harness turn in the background. */
  async sendMessage(threadId: string, text: string): Promise<void> {
    const thread = this.repos.threads.get(threadId);
    if (!thread) throw new Error(`thread not found: ${threadId}`);
    const rec = this.repos.threadEvents.append(threadId, "user", { type: "user_message", text });
    this.onPersisted(rec);
    this.repos.threads.patch(threadId, { status: "running" });
    let live: LiveSession;
    try {
      live = await this.getOrCreate(threadId);
    } catch (e) {
      // Session creation failed (e.g. profile not signed in): surface the
      // error on the thread instead of leaving it stuck in "running".
      const msg = e instanceof Error ? e.message : String(e);
      this.repos.threads.patch(threadId, { status: "error", lastError: msg });
      throw e;
    }
    live.running = true;
    live.lastActivityAt = Date.now();
    void live.session.sendMessage(text).catch((e: Error) => {
      this.handleEvent(threadId, live, { type: "error", message: e.message });
    }).finally(() => {
      this.flushBuffers(threadId, live);
      live.running = false;
      live.lastActivityAt = Date.now();
      const t = this.repos.threads.get(threadId);
      if (t && t.status === "running") this.repos.threads.patch(threadId, { status: "idle" });
    });
  }

  async cancel(threadId: string): Promise<void> {
    const live = this.sessions.get(threadId);
    if (!live) return;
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

  async close(threadId: string): Promise<void> {
    const live = this.sessions.get(threadId);
    if (!live) return;
    this.sessions.delete(threadId);
    this.flushBuffers(threadId, live);
    live.unsubscribe();
    try { await live.session.close(); } catch { /* shutdown best-effort */ }
  }

  async closeAll(): Promise<void> {
    if (this.sweepTimer) { clearInterval(this.sweepTimer); this.sweepTimer = null; }
    for (const threadId of [...this.sessions.keys()]) await this.close(threadId);
  }
}
