import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ProfileDiscovery,
  ProfileRecord,
  ProjectRecord,
  ThreadEventRecord,
  ThreadRecord,
} from "@noodlecup/domain";
import { api, wsUrl, type HarnessInfo, type ThreadContext } from "../api.js";
import { foldTimeline } from "../lib/timeline.js";

export type WsState = "connecting" | "open" | "closed";

/**
 * Centralized workspace state + WebSocket replay hook for projects, profiles,
 * threads, discoveries, and active thread event streaming.
 */
export function useWorkspace() {
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [threads, setThreads] = useState<ThreadRecord[]>([]);
  const [harnesses, setHarnesses] = useState<HarnessInfo[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [records, setRecords] = useState<ThreadEventRecord[]>([]);
  const [discoveries, setDiscoveries] = useState<Record<string, ProfileDiscovery>>({});
  const [wsState, setWsState] = useState<WsState>("connecting");
  const [secretBackend, setSecretBackend] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [threadContext, setThreadContext] = useState<ThreadContext | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef(0);

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;
  const activeProfile = profiles.find((p) => p.id === activeThread?.profileId) ?? null;
  const activeProject = projects.find((p) => p.id === activeThread?.projectId) ?? null;
  const isRunning = activeThread?.status === "running";
  const timeline = useMemo(() => foldTimeline(records, isRunning), [records, isRunning]);
  const modelsForActive = activeThread ? (discoveries[activeThread.profileId]?.models ?? []) : [];

  const refreshAll = useCallback(async () => {
    try {
      const [ps, prs, ts, hs] = await Promise.all([api.projects(), api.profiles(), api.threads(), api.harnesses()]);
      setProjects(ps);
      setProfiles(prs);
      setThreads(ts);
      setHarnesses(hs);
      setActiveThreadId((cur) => cur ?? ts[0]?.id ?? null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    void api.health().then((h) => setSecretBackend(h.secretBackend)).catch(() => {});
  }, [refreshAll]);

  const refreshThreadContext = useCallback(async (threadId: string) => {
    try {
      const ctx = await api.threadContext(threadId);
      setThreadContext(ctx);
    } catch { /* context endpoint is best-effort */ }
  }, []);

  // Initial + afterSeq replay load when active thread changes
  useEffect(() => {
    if (!activeThreadId) {
      setRecords([]);
      setThreadContext(null);
      lastSeqRef.current = 0;
      return;
    }
    let cancelled = false;
    setRecords([]);
    setThreadContext(null);
    lastSeqRef.current = 0;
    void api.events(activeThreadId, 0).then((evs) => {
      if (cancelled) return;
      setRecords(evs);
      lastSeqRef.current = evs[evs.length - 1]?.seq ?? 0;
    }).catch((e: unknown) => {
      if (!cancelled) setError(e instanceof Error ? e.message : String(e));
    });
    void refreshThreadContext(activeThreadId);
    return () => { cancelled = true; };
  }, [activeThreadId, refreshThreadContext]);

  // WebSocket subscribe with reconnect + afterSeq replay handled server-side.
  useEffect(() => {
    if (!activeThreadId) return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      const ws = new WebSocket(wsUrl());
      wsRef.current = ws;
      setWsState("connecting");
      ws.onopen = () => {
        setWsState("open");
        ws.send(JSON.stringify({ type: "subscribe", threadId: activeThreadId, afterSeq: lastSeqRef.current }));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type: string; record?: ThreadEventRecord };
          if (msg.type === "event" && msg.record) {
            const rec = msg.record;
            if (rec.seq > lastSeqRef.current) {
              lastSeqRef.current = rec.seq;
              setRecords((cur) => (cur.some((r) => r.seq === rec.seq) ? cur : [...cur, rec]));
            }
            if (rec.type === "status" || rec.type === "error") void refreshAll();
            // Context-affecting lifecycle events refresh the context pill.
            if (rec.type === "compaction" || rec.type === "handoff") void refreshThreadContext(activeThreadId);
          }
        } catch { /* ignore malformed frame */ }
      };
      ws.onclose = () => {
        setWsState("closed");
        if (!closed) retry = setTimeout(connect, 1000);
      };
      ws.onerror = () => {
        try { ws.close(); } catch { /* noop */ }
      };
    };
    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      try { wsRef.current?.close(); } catch { /* noop */ }
    };
  }, [activeThreadId, refreshAll, refreshThreadContext]);

  // Safety poll for thread status dots in sidebar
  useEffect(() => {
    const t = setInterval(() => {
      void api.threads().then(setThreads).catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, []);

  // Fetch dynamic model list for active profile
  useEffect(() => {
    if (!activeThread?.profileId || discoveries[activeThread.profileId]) return;
    const pid = activeThread.profileId;
    void api.discover(pid).then((d) => {
      setDiscoveries((cur) => ({ ...cur, [pid]: d }));
      void refreshAll();
    }).catch(() => {});
  }, [activeThread?.profileId, discoveries, refreshAll]);

  const patchActive = useCallback(async (patch: Parameters<typeof api.patchThread>[1]) => {
    if (!activeThreadId) return;
    try {
      const updated = await api.patchThread(activeThreadId, patch);
      setThreads((cur) => cur.map((x) => (x.id === updated.id ? updated : x)));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [activeThreadId]);

  const createAndSelectThread = useCallback(async (projectId: string, profileId: string) => {
    const created = await api.createThread({ projectId, profileId, title: "New Thread" });
    setThreads((cur) => [created, ...cur]);
    setActiveThreadId(created.id);
    return created;
  }, []);

  const activeHarness = activeProfile ? harnesses.find((h) => h.harnessId === activeProfile.harnessId) ?? null : null;
  const activeCapabilities = threadContext?.capabilities ?? activeHarness?.capabilities ?? null;

  return {
    projects,
    profiles,
    threads,
    harnesses,
    activeThreadId,
    setActiveThreadId,
    activeThread,
    activeProfile,
    activeProject,
    isRunning,
    timeline,
    recordsLength: records.length,
    modelsForActive,
    wsState,
    secretBackend,
    threadContext,
    activeCapabilities,
    refreshThreadContext,
    error,
    setError,
    refreshAll,
    patchActive,
    createAndSelectThread,
  };
}
