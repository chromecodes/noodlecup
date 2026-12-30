import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PatchThreadInput, ThreadEventRecord, ThreadRecord } from "@noodlecup/domain";
import { api, ApiError, resolveAuthenticatedWsUrl, wsUrl } from "../api.js";
import { isCapacitorNative } from "../lib/mobileConnection.js";
import { foldTimeline, type TimelineItem } from "../lib/timeline.js";
import {
  DEFAULT_LAZY_RESPONSES,
  formatLazyContextNotice,
  mergeOlderEventPage,
  type LazyEventsMeta,
} from "../lib/timelineWindow.js";
import type { WsState } from "./useWorkspace.js";

export interface ThreadSession {
  thread: ThreadRecord | null;
  timeline: TimelineItem[];
  rawRecords: ThreadEventRecord[];
  recordsLength: number;
  isRunning: boolean;
  wsState: WsState;
  hasMoreEarlier: boolean;
  loadingEarlier: boolean;
  lazyNotice: string | null;
  loadEarlier: () => Promise<void>;
  /** Post a message; stream events arrive via the session WebSocket. */
  send: (text: string) => Promise<void>;
  cancel: () => Promise<void>;
  respondPermission: (reqId: string, decision: "allow" | "deny") => Promise<void>;
  /** Patch the thread record (model/effort/permission mode) from the panel. */
  patch: (patch: PatchThreadInput) => Promise<void>;
  /** Re-fetch the thread record + events (after reconnects or external edits). */
  refresh: () => Promise<void>;
  onError: (message: string) => void;
}

/**
 * Self-contained controller for ONE thread, extracted for the docked right
 * panel's Parallel Chat tab (blueprint §4.3). Mirrors `useWorkspace`'s event
 * plumbing (REST replay + WebSocket subscribe + `foldTimeline`) but scoped to
 * a single arbitrary thread id — the main workspace thread is untouched.
 */
export function useThreadSession(threadId: string | null, onError?: (message: string) => void): ThreadSession {
  const [thread, setThread] = useState<ThreadRecord | null>(null);
  const [records, setRecords] = useState<ThreadEventRecord[]>([]);
  const [wsState, setWsState] = useState<WsState>("connecting");
  const [lazyMeta, setLazyMeta] = useState<LazyEventsMeta | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  // Keep reportError referentially stable so parent re-renders (inline onError
  // arrows, polls, WS ticks) never wipe and re-fetch the focused subagent thread.
  const reportError = useCallback((message: string) => {
    onErrorRef.current?.(message);
  }, []);

  const isRunning = thread?.status === "running";
  const timeline = useMemo(() => foldTimeline(records, isRunning), [records, isRunning]);

  const refreshThreadRecord = useCallback(async () => {
    if (!threadId) return;
    try {
      setThread(await api.thread(threadId));
    } catch {
      /* thread may have been deleted; the panel shows an empty state */
    }
  }, [threadId]);

  // Initial adaptive lazy load whenever the panel switches threads.
  // Loads up to 3 latest responses (or 1 loop at a time when a turn is huge).
  useEffect(() => {
    if (!threadId) {
      setThread(null);
      setRecords([]);
      setLazyMeta(null);
      setLoadingEarlier(false);
      lastSeqRef.current = 0;
      return;
    }
    let cancelled = false;
    setThread(null);
    setRecords([]);
    setLazyMeta(null);
    setLoadingEarlier(false);
    lastSeqRef.current = 0;
    void refreshThreadRecord();
    void api
      .eventsPage(threadId, { maxResponses: DEFAULT_LAZY_RESPONSES })
      .then((page) => {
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
      })
      .catch((e: unknown) => {
        if (!cancelled) reportError(e instanceof Error ? e.message : String(e));
      });
    return () => { cancelled = true; };
  }, [threadId, refreshThreadRecord, reportError]);

  const loadEarlier = useCallback(async () => {
    if (!threadId || !lazyMeta?.hasMore || !lazyMeta.oldestSeq || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const nextResponses = lazyMeta.mode === "single_loop" ? 1 : DEFAULT_LAZY_RESPONSES;
      const page = await api.eventsPage(threadId, {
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
      reportError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingEarlier(false);
    }
  }, [threadId, lazyMeta, loadingEarlier, reportError]);

  // WebSocket subscribe with reconnect; the server replays from afterSeq.
  useEffect(() => {
    if (!threadId) return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const attach = (url: string) => {
      if (closed) return;
      const ws = new WebSocket(url);
      wsRef.current = ws;
      setWsState("connecting");
      ws.onopen = () => {
        setWsState("open");
        ws.send(JSON.stringify({ type: "subscribe", threadId, afterSeq: lastSeqRef.current }));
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
            // Lifecycle events change thread status/context: refetch the record.
            if (rec.type === "status" || rec.type === "error") void refreshThreadRecord();
          }
        } catch { /* ignore malformed frame */ }
      };
      ws.onclose = (ev) => {
        setWsState("closed");
        if (ev.code === 4001) {
          closed = true;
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
  }, [threadId, refreshThreadRecord]);

  const send = useCallback(async (text: string) => {
    if (!threadId) return;
    await api.sendMessage(threadId, text);
    void refreshThreadRecord();
  }, [threadId, refreshThreadRecord]);

  const cancel = useCallback(async () => {
    if (!threadId) return;
    await api.cancel(threadId);
    void refreshThreadRecord();
  }, [threadId, refreshThreadRecord]);

  const respondPermission = useCallback(async (reqId: string, decision: "allow" | "deny") => {
    if (!threadId) return;
    await api.permission(threadId, reqId, decision);
  }, [threadId]);

  const patch = useCallback(async (p: PatchThreadInput) => {
    if (!threadId) return;
    try {
      const updated = await api.patchThread(threadId, p);
      setThread(updated);
    } catch (e: unknown) {
      reportError(e instanceof Error ? e.message : String(e));
    }
  }, [threadId, reportError]);

  const refresh = useCallback(async () => {
    await refreshThreadRecord();
    if (!threadId) return;
    try {
      const evs = await api.events(threadId, lastSeqRef.current);
      if (evs.length > 0) {
        setRecords((cur) => {
          const known = new Set(cur.map((r) => r.seq));
          const merged = [...cur, ...evs.filter((r) => !known.has(r.seq))];
          lastSeqRef.current = merged[merged.length - 1]?.seq ?? lastSeqRef.current;
          return merged;
        });
      }
    } catch { /* best-effort */ }
  }, [threadId, refreshThreadRecord]);

  const lazyNotice = lazyMeta?.hasMore ? formatLazyContextNotice(lazyMeta, records.length) : null;
  return {
    thread,
    timeline,
    rawRecords: records,
    recordsLength: records.length,
    isRunning,
    wsState,
    hasMoreEarlier: Boolean(lazyMeta?.hasMore),
    loadingEarlier,
    lazyNotice,
    loadEarlier,
    send,
    cancel,
    respondPermission,
    patch,
    refresh,
    onError: reportError,
  };
}
