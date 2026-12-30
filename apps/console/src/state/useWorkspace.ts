import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CreateThreadInput,
  ProfileDiscovery,
  ProfileRecord,
  ProjectRecord,
  SnoozeThreadInput,
  ThreadEventRecord,
  ThreadRecord,
  ThreadSettings,
} from "@noodlecup/domain";
import { defaultThreadSettings } from "@noodlecup/domain";
import {
  api,
  ApiError,
  resolveAuthenticatedWsUrl,
  wsUrl,
  type BrainstormUpdateEvent,
  type HarnessInfo,
  type ThreadContext,
} from "../api.js";
import { shouldUseMobileShell } from "../lib/mobile.js";
import { postServiceWorkerDismiss, updateAppBadge } from "../lib/mobileApi.js";
import { isCapacitorNative } from "../lib/mobileConnection.js";
import { showAgentNotification } from "../lib/notifications.js";
import { isUnread } from "../lib/sidebar.js";
import { foldTimeline } from "../lib/timeline.js";
import {
  DEFAULT_LAZY_RESPONSES,
  formatLazyContextNotice,
  mergeOlderEventPage,
  type LazyEventsMeta,
} from "../lib/timelineWindow.js";
import {
  computeReadTarget,
  reconcileThreadsWithPending,
  resolvePendingOnPatchError,
  resolvePendingOnPatchSuccess,
} from "../lib/threadReadState.js";
import {
  readLastActiveThreadId,
  resolveRestoredThreadId,
  writeLastActiveThreadId,
} from "../lib/workspacePrefs.js";

export type WsState = "connecting" | "open" | "closed";

export interface UseWorkspaceOptions {
  /** Invoked when the server closes `/ws` with code 4001 (unauthorized / revoked device). */
  onUnauthorized?: () => void;
}

/**
 * Centralized workspace state + WebSocket replay hook for projects, profiles,
 * threads, discoveries, and active thread event streaming.
 */
export function useWorkspace(options?: UseWorkspaceOptions) {
  const onUnauthorizedRef = useRef(options?.onUnauthorized);
  onUnauthorizedRef.current = options?.onUnauthorized;
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [threads, setThreads] = useState<ThreadRecord[]>([]);
  const [harnesses, setHarnesses] = useState<HarnessInfo[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(() => readLastActiveThreadId());
  const hasLoadedThreadsRef = useRef(false);
  const [records, setRecords] = useState<ThreadEventRecord[]>([]);
  const [lazyMeta, setLazyMeta] = useState<LazyEventsMeta | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [discoveries, setDiscoveries] = useState<Record<string, ProfileDiscovery>>({});
  const [discoverLoading, setDiscoverLoading] = useState<Set<string>>(() => new Set());
  const [wsState, setWsState] = useState<WsState>("connecting");
  const [secretBackend, setSecretBackend] = useState("");
  const [threadSettings, setThreadSettings] = useState<ThreadSettings>(() => defaultThreadSettings());
  const [error, setError] = useState<string | null>(null);
  const [threadContext, setThreadContext] = useState<ThreadContext | null>(null);
  /** Bumped whenever the WS broadcasts `git_diff_changed` (drives GitDiffTab refreshes). */
  const [gitDiffTick, setGitDiffTick] = useState(0);
  /**
   * Bumped whenever the WS broadcasts `mcp_server_updated` (drives live
   * Settings → Tools / Integrations MCP refreshes; 0.1 integration wiring).
   */
  const [mcpServersTick, setMcpServersTick] = useState(0);
  /**
   * Bumped whenever the WS broadcasts `brainstorm_updated` (drives live
   * Brainstorm surface refreshes; dual-surface blueprint §5). The last
   * payload lets surfaces show a targeted "Agent updated" pulse and ignore
   * updates for other boards.
   */
  const [brainstormTick, setBrainstormTick] = useState(0);
  const [lastBrainstormUpdate, setLastBrainstormUpdate] = useState<BrainstormUpdateEvent | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef(0);
  const inflightDiscoverRef = useRef<Set<string>>(new Set());
  const activeProjectIdRef = useRef<string | null>(null);
  /**
   * Optimistic read/unread intent guard (Bug 8): prevents stale 4s thread
   * polls from reverting a recent `lastReadAt` patch while the server catches up.
   * Maps `threadId -> targetLastReadAt` (`0` = explicit mark-unread).
   */
  const pendingReadRef = useRef<Map<string, number>>(new Map());

  const reconcileThreads = useCallback(
    (incoming: ThreadRecord[]): ThreadRecord[] => reconcileThreadsWithPending(incoming, pendingReadRef.current),
    [],
  );

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;
  const activeProfile = profiles.find((p) => p.id === activeThread?.profileId) ?? null;
  const activeProject = projects.find((p) => p.id === activeThread?.projectId) ?? null;
  const isRunning = activeThread?.status === "running";

  // Keep the active project id in a ref so the WS handler can filter
  // `git_diff_changed` broadcasts without re-subscribing.
  useEffect(() => {
    activeProjectIdRef.current = activeThread?.projectId ?? null;
  }, [activeThread?.projectId]);
  const timeline = useMemo(() => foldTimeline(records, isRunning), [records, isRunning]);
  const modelsForActive = activeThread ? (discoveries[activeThread.profileId]?.models ?? []) : [];

  const refreshAll = useCallback(async () => {
    try {
      const [ps, prs, ts, hs] = await Promise.all([api.projects(), api.profiles(), api.threads(), api.harnesses()]);
      setProjects(ps);
      setProfiles(prs);
      setThreads(reconcileThreads(ts));
      setHarnesses(hs);
      hasLoadedThreadsRef.current = true;
      setActiveThreadId((cur) => resolveRestoredThreadId(cur, ts));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [reconcileThreads]);

  useEffect(() => {
    void refreshAll();
    void api.health().then((h) => setSecretBackend(h.secretBackend)).catch(() => {});
    void api.threadSettings().then((s) => setThreadSettings(s)).catch(() => {});
  }, [refreshAll]);

  // Persist the active thread once initial threads have loaded so transient
  // empty state never overwrites the saved ID before restoration completes.
  useEffect(() => {
    if (!hasLoadedThreadsRef.current) return;
    writeLastActiveThreadId(activeThreadId);
  }, [activeThreadId]);

  const updateThreadSettings = useCallback(async (next: ThreadSettings) => {
    setThreadSettings(next);
    try {
      const saved = await api.updateThreadSettings(next);
      setThreadSettings(saved);
      return saved;
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      return next;
    }
  }, []);

  const refreshThreadContext = useCallback(async (threadId: string) => {
    try {
      const ctx = await api.threadContext(threadId);
      setThreadContext(ctx);
    } catch { /* context endpoint is best-effort */ }
  }, []);

  // Initial adaptive lazy load when active thread changes (≤3 latest responses or 1 loop).
  useEffect(() => {
    if (!activeThreadId) {
      setRecords([]);
      setLazyMeta(null);
      setLoadingEarlier(false);
      setThreadContext(null);
      lastSeqRef.current = 0;
      return;
    }
    let cancelled = false;
    setRecords([]);
    setLazyMeta(null);
    setLoadingEarlier(false);
    setThreadContext(null);
    lastSeqRef.current = 0;
    void api.eventsPage(activeThreadId, { maxResponses: DEFAULT_LAZY_RESPONSES }).then((page) => {
      if (cancelled) return;
      setRecords(page.events);
      setLazyMeta({
        hasMore: page.hasMore,
        oldestSeq: page.oldestSeq,
        totalCount: page.totalCount,
        loadedResponses: page.loadedResponses,
        loadedBytes: page.loadedBytes,
        mode: page.mode,
      });
      lastSeqRef.current = page.newestSeq ?? page.events[page.events.length - 1]?.seq ?? 0;
    }).catch((e: unknown) => {
      if (!cancelled) setError(e instanceof Error ? e.message : String(e));
    });
    void refreshThreadContext(activeThreadId);
    return () => { cancelled = true; };
  }, [activeThreadId, refreshThreadContext]);

  const loadEarlierEvents = useCallback(async () => {
    if (!activeThreadId || !lazyMeta?.hasMore || !lazyMeta.oldestSeq || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const nextResponses = lazyMeta.mode === "single_loop" ? 1 : DEFAULT_LAZY_RESPONSES;
      const page = await api.eventsPage(activeThreadId, {
        beforeSeq: lazyMeta.oldestSeq,
        maxResponses: nextResponses,
      });
      setRecords((cur) => mergeOlderEventPage(cur, page.events));
      setLazyMeta((prev) => ({
        hasMore: page.hasMore,
        oldestSeq: page.oldestSeq,
        totalCount: page.totalCount,
        loadedResponses: (prev?.loadedResponses ?? 0) + page.loadedResponses,
        loadedBytes: (prev?.loadedBytes ?? 0) + page.loadedBytes,
        mode: page.mode === "single_loop" || prev?.mode === "single_loop" ? "single_loop" : "responses",
      }));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingEarlier(false);
    }
  }, [activeThreadId, lazyMeta, loadingEarlier]);

  // WebSocket subscribe with reconnect + afterSeq replay handled server-side.
  useEffect(() => {
    if (!activeThreadId) return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const attach = (url: string) => {
      if (closed) return;
      const ws = new WebSocket(url);
      wsRef.current = ws;
      setWsState("connecting");
      ws.onopen = () => {
        setWsState("open");
        ws.send(JSON.stringify({ type: "subscribe", threadId: activeThreadId, afterSeq: lastSeqRef.current }));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type: string;
            record?: ThreadEventRecord;
            projectId?: string;
            thread?: ThreadRecord;
            settings?: ThreadSettings;
            threadId?: string;
            readAt?: number;
            title?: string;
            body?: string;
            tag?: string;
            // `brainstorm_updated` payload fields (dual-surface blueprint §5).
            boardId?: string;
            version?: number;
            updatedAt?: number;
          };
          if (msg.type === "settings_threads" && msg.settings) {
            setThreadSettings(msg.settings);
            return;
          }
          if (msg.type === "thread_read" && typeof msg.threadId === "string") {
            const readAt = typeof msg.readAt === "number" ? msg.readAt : Date.now();
            setThreads((cur) =>
              cur.map((x) =>
                x.id === msg.threadId
                  ? { ...x, lastReadAt: Math.max(x.lastReadAt ?? 0, readAt) }
                  : x,
              ),
            );
            postServiceWorkerDismiss(msg.tag ?? `noodlecup-thread-${msg.threadId}`);
            return;
          }
          if (msg.type === "notification" && msg.title && msg.body) {
            if (showAgentNotification(msg.title, msg.body, msg.tag) && msg.tag && ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: "notif_ack", tag: msg.tag }));
              } catch { /* dropped */ }
            }
            return;
          }
          if (msg.type === "thread_updated" && msg.thread) {
            const incoming = msg.thread;
            setThreads((cur) => cur.map((x) => (x.id === incoming.id ? incoming : x)));
            return;
          }
          if (msg.type === "git_diff_changed") {
            // Track A broadcasts repo changes; ignore other projects' repos.
            const pid = typeof msg.projectId === "string" ? msg.projectId : null;
            if (pid !== null && activeProjectIdRef.current !== null && pid !== activeProjectIdRef.current) return;
            setGitDiffTick((t) => t + 1);
            return;
          }
          if (msg.type === "mcp_server_updated") {
            // MCP server create/patch/test/oauth refresh — sections re-fetch on the tick.
            setMcpServersTick((t) => t + 1);
            return;
          }
          if (msg.type === "brainstorm_updated" && typeof msg.boardId === "string") {
            // Board/decision/task mutation — Brainstorm surfaces re-fetch on
            // the tick and pulse on their own boardId only (blueprint §5).
            setLastBrainstormUpdate({
              boardId: msg.boardId,
              threadId: typeof msg.threadId === "string" ? msg.threadId : null,
              projectId: typeof msg.projectId === "string" ? msg.projectId : null,
              version: typeof msg.version === "number" ? msg.version : 0,
              updatedAt: typeof msg.updatedAt === "number" ? msg.updatedAt : Date.now(),
            });
            setBrainstormTick((t) => t + 1);
            return;
          }
          if (msg.type === "event" && msg.record) {
            const rec = msg.record;
            if (rec.seq > lastSeqRef.current) {
              lastSeqRef.current = rec.seq;
              setRecords((cur) => (cur.some((r) => r.seq === rec.seq) ? cur : [...cur, rec]));
            }
            if (rec.type === "status" || rec.type === "error") void refreshAll();
            // Context-affecting lifecycle events refresh the context pill.
            // `status` fires at every turn start/end, so usage updates
            // automatically after each turn; compaction/handoff resize context.
            if (rec.type === "status" || rec.type === "compaction" || rec.type === "handoff") void refreshThreadContext(activeThreadId);
          }
        } catch { /* ignore malformed frame */ }
      };
      ws.onclose = (ev) => {
        setWsState("closed");
        if (ev.code === 4001) {
          closed = true;
          onUnauthorizedRef.current?.();
          return;
        }
        if (!closed) retry = setTimeout(connect, 1000);
      };
      ws.onerror = () => {
        try { ws.close(); } catch { /* noop */ }
      };
    };
    const connect = () => {
      if (closed) return;
      if (!isCapacitorNative()) {
        attach(wsUrl());
        return;
      }
      setWsState("connecting");
      void resolveAuthenticatedWsUrl()
        .then((url) => attach(url))
        .catch((err: unknown) => {
          setWsState("closed");
          if (err instanceof ApiError && err.status === 401) {
            closed = true;
            onUnauthorizedRef.current?.();
            return;
          }
          if (!closed) retry = setTimeout(connect, 1000);
        });
    };
    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      try { wsRef.current?.close(); } catch { /* noop */ }
    };
  }, [activeThreadId, refreshAll, refreshThreadContext]);

  // Throttled activity heartbeat for `activeDeviceFirst` notification routing.
  useEffect(() => {
    let lastSent = 0;
    const send = () => {
      const now = Date.now();
      if (now - lastSent < 30_000) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      lastSent = now;
      try {
        const channel = shouldUseMobileShell(window.innerWidth, window.location.search)
          ? "mobile"
          : "desktop";
        ws.send(JSON.stringify({ type: "activity", channel }));
      } catch { /* dropped */ }
    };
    window.addEventListener("pointerdown", send, { passive: true });
    window.addEventListener("keydown", send, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", send);
      window.removeEventListener("keydown", send);
    };
  }, []);

  // Keep the installed PWA app badge synchronized with non-archived unread threads.
  useEffect(() => {
    let unreadCount = 0;
    for (const t of threads) {
      if (t.archivedAt == null && isUnread(t)) unreadCount += 1;
    }
    updateAppBadge(unreadCount);
  }, [threads]);

  // Safety poll for thread status dots in sidebar
  useEffect(() => {
    const t = setInterval(() => {
      void api.threads().then((list) => setThreads(reconcileThreads(list))).catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, [reconcileThreads]);

  /** Fetch one profile's model list, deduped while in flight. Resolves true on success. */
  const discoverProfile = useCallback(async (profileId: string): Promise<boolean> => {
    if (inflightDiscoverRef.current.has(profileId)) return false;
    inflightDiscoverRef.current.add(profileId);
    setDiscoverLoading((cur) => new Set(cur).add(profileId));
    try {
      const discoveryResult = await api.discover(profileId);
      setDiscoveries((cur) => (cur[profileId] ? cur : { ...cur, [profileId]: discoveryResult }));
      return true;
    } catch {
      return false;
    } finally {
      inflightDiscoverRef.current.delete(profileId);
      setDiscoverLoading((cur) => {
        const next = new Set(cur);
        next.delete(profileId);
        return next;
      });
    }
  }, []);

  /** Overwrite one cached profile discovery after an explicit refresh in Settings. */
  const setDiscovery = useCallback((profileId: string, discoveryResult: ProfileDiscovery) => {
    setDiscoveries((cur) => ({ ...cur, [profileId]: discoveryResult }));
  }, []);

  /** Lazy discovery across every configured profile (model selector open). Never refetches loaded profiles. */
  const ensureAllDiscovered = useCallback(async () => {
    const missing = profiles.filter((profile) => !discoveries[profile.id]);
    await Promise.allSettled(missing.map((profile) => discoverProfile(profile.id)));
  }, [profiles, discoveries, discoverProfile]);

  // Fetch dynamic model list for active profile
  useEffect(() => {
    if (!activeThread?.profileId || discoveries[activeThread.profileId]) return;
    const pid = activeThread.profileId;
    void discoverProfile(pid).then((ok) => {
      if (ok) void refreshAll();
    });
  }, [activeThread?.profileId, discoveries, refreshAll, discoverProfile]);

  /** Patch any thread (not just the active one) and merge the result into state. */
  const patchThread = useCallback(async (id: string, patch: Parameters<typeof api.patchThread>[1]) => {
    const hasReadPatch = patch.lastReadAt !== undefined;
    const sentTarget = hasReadPatch ? (patch.lastReadAt ?? 0) : 0;
    let prevLastReadAt: number | undefined;
    if (hasReadPatch) {
      pendingReadRef.current.set(id, sentTarget);
      setThreads((cur) =>
        cur.map((x) => {
          if (x.id !== id) return x;
          prevLastReadAt = x.lastReadAt ?? 0;
          return { ...x, lastReadAt: sentTarget };
        }),
      );
    }
    try {
      const updated = await api.patchThread(id, patch);
      if (hasReadPatch) {
        resolvePendingOnPatchSuccess(pendingReadRef.current, id, sentTarget);
      }
      setThreads((cur) => cur.map((x) => (x.id === updated.id ? updated : x)));
      return updated;
    } catch (e: unknown) {
      if (hasReadPatch && resolvePendingOnPatchError(pendingReadRef.current, id, sentTarget) && prevLastReadAt !== undefined) {
        const rollback = prevLastReadAt;
        setThreads((cur) => cur.map((x) => (x.id === id ? { ...x, lastReadAt: rollback } : x)));
      }
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, []);

  /** Mark a thread as read up to at least `updatedAt` (Bug 8). */
  const markThreadRead = useCallback(
    async (id: string, minTimestamp = 0) => {
      const target = computeReadTarget(minTimestamp);
      const existing = pendingReadRef.current.get(id);
      if (existing !== undefined && existing >= target) return;
      let prevLastReadAt: number | undefined;
      pendingReadRef.current.set(id, target);
      setThreads((cur) =>
        cur.map((x) => {
          if (x.id !== id) return x;
          prevLastReadAt = x.lastReadAt ?? 0;
          return { ...x, lastReadAt: target };
        }),
      );
      try {
        const updated = await api.patchThread(id, { lastReadAt: target });
        resolvePendingOnPatchSuccess(pendingReadRef.current, id, target);
        setThreads((cur) => cur.map((x) => (x.id === updated.id ? updated : x)));
      } catch {
        if (resolvePendingOnPatchError(pendingReadRef.current, id, target) && prevLastReadAt !== undefined) {
          const rollback = prevLastReadAt;
          setThreads((cur) => cur.map((x) => (x.id === id ? { ...x, lastReadAt: rollback } : x)));
        }
      }
    },
    [],
  );

  const patchActive = useCallback(async (patch: Parameters<typeof api.patchThread>[1]) => {
    if (!activeThreadId) return;
    await patchThread(activeThreadId, patch);
  }, [activeThreadId, patchThread]);

  /** Delete a thread; clears the active selection when the deleted thread was active. */
  const deleteThread = useCallback(async (id: string) => {
    try {
      await api.deleteThread(id);
      setThreads((cur) => cur.filter((x) => x.id !== id));
      setActiveThreadId((cur) => (cur === id ? null : cur));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  /** Re-derive a thread title server-side from its first user message. */
  const regenerateThreadTitle = useCallback(async (id: string) => {
    try {
      const updated = await api.regenerateThreadTitle(id);
      setThreads((cur) => cur.map((x) => (x.id === updated.id ? updated : x)));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  /** Creates a thread (project attached or `projectId: null` projectless), selects it, and returns the record. */
  const createAndSelectThread = useCallback(async (input: CreateThreadInput) => {
    const created = await api.createThread({ ...input, title: input.title ?? "New Thread" });
    setThreads((cur) => [created, ...cur]);
    setActiveThreadId(created.id);
    return created;
  }, []);

  /** Fork the active (or given) thread at `upToSeq`; prepends, selects, and returns the new thread. */
  const forkThread = useCallback(async (threadId: string, upToSeq: number, title?: string) => {
    try {
      const created = await api.forkThread(threadId, upToSeq, title);
      setThreads((cur) => [created, ...cur.filter((t) => t.id !== created.id)]);
      setActiveThreadId(created.id);
      return created;
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, []);

  const activeHarness = activeProfile ? harnesses.find((h) => h.harnessId === activeProfile.harnessId) ?? null : null;
  const activeCapabilities = threadContext?.capabilities ?? activeHarness?.capabilities ?? null;

  const snoozeThread = useCallback(async (id: string, until: SnoozeThreadInput["until"]) => {
    try {
      const updated = await api.snoozeThread(id, until);
      setThreads((cur) => cur.map((x) => (x.id === updated.id ? updated : x)));
      return updated;
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, []);

  const settleThread = useCallback(async (id: string, settled: boolean) => {
    try {
      const updated = await api.settleThread(id, settled);
      setThreads((cur) => cur.map((x) => (x.id === updated.id ? updated : x)));
      return updated;
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, []);

  const cancelAutoResume = useCallback(async (id: string) => {
    try {
      const updated = await api.cancelAutoResume(id);
      setThreads((cur) => cur.map((x) => (x.id === updated.id ? updated : x)));
      return updated;
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, []);

  return {
    projects,
    profiles,
    threads,
    harnesses,
    threadSettings,
    updateThreadSettings,
    snoozeThread,
    settleThread,
    cancelAutoResume,
    activeThreadId,
    setActiveThreadId,
    activeThread,
    activeProfile,
    activeProject,
    isRunning,
    timeline,
    rawRecords: records,
    recordsLength: records.length,
    modelsForActive,
    discoveries,
    discoverLoading,
    discoverProfile,
    setDiscovery,
    ensureAllDiscovered,
    wsState,
    secretBackend,
    threadContext,
    activeCapabilities,
    gitDiffTick,
    mcpServersTick,
    brainstormTick,
    lastBrainstormUpdate,
    refreshThreadContext,
    error,
    setError,
    hasMoreEarlier: Boolean(lazyMeta?.hasMore),
    loadingEarlier,
    lazyNotice: lazyMeta?.hasMore ? formatLazyContextNotice(lazyMeta, records.length) : null,
    loadEarlierEvents,
    refreshAll,
    patchThread,
    markThreadRead,
    patchActive,
    deleteThread,
    regenerateThreadTitle,
    createAndSelectThread,
    forkThread,
  };
}
