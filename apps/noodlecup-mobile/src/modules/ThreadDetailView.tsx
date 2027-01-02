import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, GitFork, Info, MoreVertical, Square, Volume2 } from "lucide-react";
import type { ProfileRecord, ProjectRecord, ThreadEventRecord, ThreadRecord } from "@noodlecup/domain";
import { splitSpeechChunks } from "@noodlecup/mobile-core";
import { MobileComposer } from "../components/MobileComposer.js";
import { ThreadTimeline } from "../components/ThreadTimeline.js";
import { Banner, BottomSheet, Button, ConfirmDialog, EmptyState, IconButton, ListRow } from "../components/ui/primitives.js";
import {
  extractThreadStatus,
  foldTimeline,
  mergeThreadEvents,
  relayEventToThreadEventRecord,
} from "../lib/timeline.js";
import { copyText, errorText, rpc } from "../lib/rpc.js";
import { isSlowOrMeteredConnection, type MobilePrefs } from "../lib/prefs.js";
import type { RelayClient } from "../transport/relayClient.js";

function asArray<T>(v: unknown): T[] { return Array.isArray(v) ? (v as T[]) : []; }

const LAZY_PAGE_QUERY = "lazy=1&maxResponses=5&maxBytes=65536&maxEvents=100";

interface EventPageMeta {
  events: ThreadEventRecord[];
  hasMore: boolean;
  oldestSeq: number | null;
}

function extractEventPage(page: unknown): EventPageMeta {
  if (Array.isArray(page)) {
    const events = page as ThreadEventRecord[];
    const oldestSeq = events.length > 0 ? Math.min(...events.map((e) => e.seq)) : null;
    return { events, hasMore: false, oldestSeq };
  }
  const obj = page as { events?: unknown; hasMore?: unknown; oldestSeq?: unknown } | null;
  const events = asArray<ThreadEventRecord>(obj?.events);
  const oldestSeq =
    typeof obj?.oldestSeq === "number" && Number.isFinite(obj.oldestSeq)
      ? obj.oldestSeq
      : events.length > 0
        ? Math.min(...events.map((e) => e.seq))
        : null;
  return { events, hasMore: obj?.hasMore === true, oldestSeq };
}

/**
 * Thread view with full desktop UI parity (`ThreadTimeline` + `MobileComposer`).
 * `threadId === null` renders the draft chat: pick optional project/profile,
 * show an optimistic user bubble immediately on send, lazily create the thread
 * (`POST /api/threads` -> `POST /api/threads/:id/messages`), and transition
 * seamlessly into live E2EE streaming with zero per-delta RPC storms.
 */
export function ThreadDetailView({ client, connected, threadId, prefs, onPrefs, onBack, onThreadCreated, onEvent }: {
  client: RelayClient; connected: boolean; threadId: string | null; prefs: MobilePrefs;
  onPrefs: (p: MobilePrefs) => void; onBack: () => void;
  onThreadCreated?: (id: string) => void;
  onEvent?: (e: { kind: string; threadId?: string; seq?: number }) => void;
}) {
  const [thread, setThread] = useState<ThreadRecord | null>(null);
  const [events, setEvents] = useState<ThreadEventRecord[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [oldestSeq, setOldestSeq] = useState<number | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [initialLoadedFor, setInitialLoadedFor] = useState<string | null>(null);
  const [optimisticUser, setOptimisticUser] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ProfileRecord[] | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [speakingKey, setSpeakingKey] = useState<string | null>(null);
  const [showJump, setShowJump] = useState(false);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const resyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevStatusRef = useRef<string | null>(null);
  const createdThreadIdRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!connected) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      if (threadId === null) {
        const [p, proj] = await Promise.all([
          rpc<ProfileRecord[]>(client, "GET", "/api/profiles"),
          rpc<ProjectRecord[]>(client, "GET", "/api/projects").catch(() => [] as ProjectRecord[]),
        ]);
        setProfiles(Array.isArray(p) ? p : []);
        setProjects(asArray<ProjectRecord>(proj));
        return;
      }
      const [tList, page, proj] = await Promise.all([
        rpc<ThreadRecord[]>(client, "GET", "/api/threads").catch(() => [] as ThreadRecord[]),
        rpc<unknown>(client, "GET", `/api/threads/${encodeURIComponent(threadId)}/events?${LAZY_PAGE_QUERY}`),
        rpc<ProjectRecord[]>(client, "GET", "/api/projects").catch(() => [] as ProjectRecord[]),
      ]);
      const found = asArray<ThreadRecord>(tList).find((x) => x.id === threadId) ?? null;
      setThread(found);
      prevStatusRef.current = found?.status ?? null;
      setProjects(asArray<ProjectRecord>(proj));
      const parsedPage = extractEventPage(page);
      setHasMore(parsedPage.hasMore);
      setOldestSeq(parsedPage.oldestSeq);
      setEvents((prev) => {
        // When transitioning straight from draft send, preserve seeded events until
        // the server confirms them, merging deterministically by seq.
        const shouldKeep = createdThreadIdRef.current === threadId && prev.length > 0;
        return shouldKeep ? mergeThreadEvents(prev, parsedPage.events) : parsedPage.events;
      });
      if (parsedPage.events.length > 0) setOptimisticUser(null);
      const maxSeq = parsedPage.events.reduce((m, e) => Math.max(m, e.seq), 0);
      if (maxSeq) client.noteSeq(threadId, maxSeq);
      setInitialLoadedFor(threadId);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [client, connected, threadId]);

  useEffect(() => { void load(); }, [load]);

  const scheduleIncrementalResync = useCallback((tid: string) => {
    if (resyncTimerRef.current) return;
    resyncTimerRef.current = setTimeout(() => {
      resyncTimerRef.current = null;
      const lastSeq = Math.max(
        client.lastSeqForThread(tid),
        eventsRef.current.reduce((m, e) => Math.max(m, e.seq), 0),
      );
      void rpc<unknown>(
        client,
        "GET",
        `/api/threads/${encodeURIComponent(tid)}/events?${LAZY_PAGE_QUERY}`,
      ).then((page) => {
        const incoming = extractEventPage(page);
        if (incoming.events.length === 0) return;
        setEvents((prev) => mergeThreadEvents(prev, incoming.events));
        const maxSeq = incoming.events.reduce((m, e) => Math.max(m, e.seq), lastSeq);
        if (maxSeq > 0) client.noteSeq(tid, maxSeq);
      }).catch(() => undefined);
    }, 350);
  }, [client]);

  const scheduleThreadRefresh = useCallback((tid: string) => {
    if (titleRefreshTimerRef.current) return;
    titleRefreshTimerRef.current = setTimeout(() => {
      titleRefreshTimerRef.current = null;
      void rpc<ThreadRecord[]>(client, "GET", "/api/threads")
        .then((list) => {
          const found = asArray<ThreadRecord>(list).find((x) => x.id === tid);
          if (found) setThread(found);
        })
        .catch(() => undefined);
    }, 600);
  }, [client]);

  const loadEarlier = useCallback(async () => {
    if (!connected || threadId === null || !hasMore || oldestSeq === null || loadingEarlier) return;
    setLoadingEarlier(true);
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    try {
      const page = await rpc<unknown>(
        client,
        "GET",
        `/api/threads/${encodeURIComponent(threadId)}/events?${LAZY_PAGE_QUERY}&beforeSeq=${oldestSeq}`,
      );
      const parsedPage = extractEventPage(page);
      setHasMore(parsedPage.hasMore);
      setOldestSeq(parsedPage.oldestSeq);
      if (parsedPage.events.length > 0) {
        setEvents((prev) => mergeThreadEvents(prev, parsedPage.events));
        requestAnimationFrame(() => {
          if (el) el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
        });
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoadingEarlier(false);
    }
  }, [client, connected, threadId, hasMore, oldestSeq, loadingEarlier]);

  // Subscribe ONLY AFTER the initial tail load finishes (and client.noteSeq has
  // recorded the real latest seq) so subscribeThread never fires with sinceSeq=0.
  useEffect(() => {
    if (threadId === null || !connected) return;
    if (initialLoadedFor === threadId) {
      void client.subscribeThread(threadId).catch(() => undefined);
    }
    const off = client.onEvent((e) => {
      if (e.threadId !== threadId) return;
      onEventRef.current?.(e);
      if (e.kind === "resync-required") {
        scheduleIncrementalResync(threadId);
        return;
      }
      const record = relayEventToThreadEventRecord(e);
      if (!record) return;
      setEvents((prev) => mergeThreadEvents(prev, [record]));
      const nextStatus = extractThreadStatus(record);
      if (nextStatus) {
        const prevStatus = prevStatusRef.current;
        prevStatusRef.current = nextStatus;
        setThread((prev) => (prev ? { ...prev, status: nextStatus } : prev));
        if (prevStatus === "running" && nextStatus !== "running") {
          scheduleThreadRefresh(threadId);
        }
      }
    });
    return () => {
      off();
      if (resyncTimerRef.current) { clearTimeout(resyncTimerRef.current); resyncTimerRef.current = null; }
      if (titleRefreshTimerRef.current) { clearTimeout(titleRefreshTimerRef.current); titleRefreshTimerRef.current = null; }
    };
  }, [client, threadId, connected, initialLoadedFor, scheduleIncrementalResync, scheduleThreadRefresh]);

  // Cleanup audio on unmount.
  useEffect(() => () => {
    audioRef.current?.pause();
    audioRef.current = null;
  }, []);

  const running = threadId !== null && thread?.status === "running";
  const draftMode = threadId === null;

  // Draft default: last-used profile when it still exists, else the first available.
  const activeProfileId = useMemo(() => {
    if (threadId !== null) return thread?.profileId ?? null;
    const list = profiles ?? [];
    return list.find((p) => p.id === prefs.lastProfileId)?.id ?? list[0]?.id ?? null;
  }, [threadId, thread?.profileId, profiles, prefs.lastProfileId]);

  const activeProfile = useMemo(
    () => (profiles ?? []).find((p) => p.id === activeProfileId) ?? null,
    [profiles, activeProfileId],
  );

  const activeProjectId = threadId === null ? selectedProjectId : (thread?.projectId ?? null);

  const timelineItems = useMemo(() => foldTimeline(events, running), [events, running]);
  const pendingIds = useMemo(
    () => timelineItems
      .filter((i): i is Extract<typeof i, { kind: "permission" }> => i.kind === "permission" && i.decision === undefined)
      .map((i) => i.requestId),
    [timelineItems],
  );
  const lastAssistant = useMemo(
    () => [...timelineItems]
      .reverse()
      .find((i): i is Extract<typeof i, { kind: "assistant" }> => i.kind === "assistant" && i.text.trim().length > 0) ?? null,
    [timelineItems],
  );

  // No scroll hijack: auto-scroll only while the user is already at the bottom.
  const scrollSignal = events.length + (timelineItems.length > 0 && timelineItems[timelineItems.length - 1]?.kind === "assistant"
    ? (timelineItems[timelineItems.length - 1] as { text: string }).text.length
    : 0);
  useEffect(() => {
    if (atBottomRef.current) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [scrollSignal, optimisticUser]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    atBottomRef.current = atBottom;
    setShowJump(!atBottom);
  }, []);

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setNotice(null);
    setError(null);
    try {
      if (threadId === null) {
        if (!activeProfileId) throw new Error("No profile available — connect one on the host first.");
        setOptimisticUser(text);
        setDraft("");
        const body: Record<string, unknown> = { profileId: activeProfileId };
        if (selectedProjectId) body.projectId = selectedProjectId;
        if (activeProfile?.defaultModel) body.model = activeProfile.defaultModel;
        const created = await rpc<ThreadRecord>(client, "POST", "/api/threads", body);
        try {
          await rpc(client, "POST", `/api/threads/${encodeURIComponent(created.id)}/messages`, { text });
        } catch (msgErr) {
          setError(`Thread created, but failed to send message: ${errorText(msgErr)}`);
          setDraft(text);
          setOptimisticUser(null);
          setThread(created);
          createdThreadIdRef.current = created.id;
          onThreadCreated?.(created.id);
          return;
        }
        const seededEvent: ThreadEventRecord = {
          id: `optimistic-${created.id}-1`,
          threadId: created.id,
          seq: 1,
          type: "user_message",
          payloadJson: JSON.stringify({ type: "user_message", text }),
          createdAt: Date.now(),
        } as ThreadEventRecord;
        createdThreadIdRef.current = created.id;
        setThread({ ...created, status: "running" });
        prevStatusRef.current = "running";
        setEvents([seededEvent]);
        setOptimisticUser(null);
        client.noteSeq(created.id, 1);
        onThreadCreated?.(created.id);
      } else {
        setDraft("");
        await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/messages`, { text });
      }
    } catch (e) {
      setError(errorText(e));
      setDraft(text);
      setOptimisticUser(null);
    } finally {
      setSending(false);
    }
  };

  const queueMessage = async () => {
    const text = draft.trim();
    if (!text || sending || threadId === null) return;
    setSending(true);
    setNotice(null);
    setError(null);
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/queue`, { text });
      setDraft("");
      setNotice("Message queued for next turn.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  };

  const chooseProfile = (id: string) => {
    onPrefs({ ...prefs, lastProfileId: id });
  };

  const decide = async (reqId: string, decision: "allow" | "deny") => {
    if (threadId === null) return;
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/permissions/${encodeURIComponent(reqId)}`, { decision });
      setNotice(`Permission ${decision === "allow" ? "approved" : "denied"}.`);
      scheduleIncrementalResync(threadId);
    } catch (e) {
      setNotice(`No longer pending or unavailable: ${errorText(e)}`);
    }
  };

  const decideAll = async (decision: "allow" | "deny") => {
    if (threadId === null) return;
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/permissions/all`, { decision });
      setNotice(decision === "allow" ? "Approved all pending permissions." : "Denied all pending permissions.");
      scheduleIncrementalResync(threadId);
    } catch (e) {
      setNotice(`Could not update permissions: ${errorText(e)}`);
    }
  };

  const speakToggle = async (key: string, text: string) => {
    if (speakingKey === key) {
      audioRef.current?.pause();
      audioRef.current = null;
      setSpeakingKey(null);
      return;
    }
    if (prefs.blockTtsOnCellular && isSlowOrMeteredConnection()) {
      setNotice("Cellular/low-bandwidth guard is on — tap again on Wi-Fi, or disable it in Settings.");
      return;
    }
    const chunks = splitSpeechChunks(text);
    if (chunks.length === 0) return;
    setTtsBusy(true);
    setNotice(null);
    try {
      const status = await rpc<{ available?: boolean; ready?: boolean }>(client, "GET", "/api/tts/status").catch(() => null);
      if (status && status.available === false) throw new Error("503 kokoro_offline");
      const res = await client.request("POST", "/api/tts/synthesize", {
        text: chunks[0]?.text,
        ...(prefs.ttsVoice ? { voice: prefs.ttsVoice } : {}),
        speed: prefs.ttsSpeed,
      });
      if (res.status === 503) { setNotice("Kokoro is offline on the host."); return; }
      const b64 = (res.body as { audioBase64?: unknown; data?: unknown } | null)?.audioBase64
        ?? (res.body as { data?: unknown } | null)?.data;
      if (typeof b64 !== "string") { setNotice("Audio format not supported over the relay yet."); return; }
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" }));
      audioRef.current?.pause();
      const audio = new Audio(url);
      audio.onended = () => {
        setSpeakingKey((prev) => (prev === key ? null : prev));
        URL.revokeObjectURL(url);
      };
      audioRef.current = audio;
      setSpeakingKey(key);
      await audio.play();
    } catch (e) {
      setSpeakingKey(null);
      setNotice(/kokoro_offline|503/.test(errorText(e)) ? "Kokoro is offline on the host." : `TTS unavailable: ${errorText(e)}`);
    } finally {
      setTtsBusy(false);
    }
  };

  if (!connected) {
    return (
      <EmptyState
        title="Host offline"
        body="Reconnect to view this thread."
        action={<Button onClick={onBack}><ArrowLeft size={16} aria-hidden /> Back</Button>}
      />
    );
  }
  if (loading && events.length === 0 && (threadId !== null || profiles === null)) {
    return <EmptyState title={threadId === null ? "Preparing chat…" : "Loading thread…"} />;
  }
  if (error && threadId !== null && !thread && events.length === 0) {
    return <EmptyState title="Thread unavailable" body={error} action={<Button onClick={() => void load()}>Retry</Button>} />;
  }

  const sendDisabled = draftMode && !activeProfileId;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, overflow: "hidden" }}>
      {/* Compact thread header with hairline separator matching desktop */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, paddingBottom: 8, marginBottom: 6, borderBottom: "1px solid var(--border-hairline)" }}>
        <IconButton label="Back" onClick={onBack}><ArrowLeft size={19} aria-hidden /></IconButton>
        {draftMode ? (
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 16.5, letterSpacing: "-0.01em" }}>New thread</div>
          </div>
        ) : (
          <>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 16.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", letterSpacing: "-0.01em" }}>
                {thread?.title ?? "Thread"}
              </div>
              <div className="tnum" style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--muted-foreground)" }}>
                {running ? (
                  <span aria-hidden style={{ width: 7, height: 7, borderRadius: 999, background: "var(--success)", display: "inline-block" }} className="nc-pulse-dot" />
                ) : null}
                <span>{thread?.status ?? "—"}</span>
                {pendingIds.length > 0 ? (
                  <span>· {pendingIds.length} approval{pendingIds.length > 1 ? "s" : ""} needed</span>
                ) : null}
              </div>
            </div>
            {running ? (
              <Button variant="destructive" style={{ minHeight: 38, padding: "6px 12px", fontSize: 13 }} onClick={() => setCancelOpen(true)}>
                <Square size={12} aria-hidden /> Stop
              </Button>
            ) : null}
            <IconButton label="Thread actions" onClick={() => setMenuOpen(true)}><MoreVertical size={19} aria-hidden /></IconButton>
          </>
        )}
      </div>

      {notice ? <div style={{ marginBottom: 8 }}><Banner tone="muted" role="status">{notice}</Banner></div> : null}
      {error ? <div style={{ marginBottom: 8 }}><Banner tone="destructive" role="alert">{error}</Banner></div> : null}

      {draftMode ? (
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", justifyContent: optimisticUser ? "flex-start" : "center", padding: optimisticUser ? "8px 0" : 24 }}>
          {optimisticUser ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <div
                  style={{
                    maxWidth: "85%",
                    background: "var(--surface-selected)",
                    border: "1px solid var(--surface-selected-border)",
                    borderRadius: "16px 16px 4px 16px",
                    padding: "9px 13px",
                    fontSize: 15,
                    lineHeight: 1.5,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {optimisticUser}
                </div>
              </div>
              <div className="nc-shimmer-text" style={{ fontSize: 13, paddingLeft: 4 }}>
                Starting thread…
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, textAlign: "center" }}>
              <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.01em" }}>What can I help with?</div>
              <div style={{ fontSize: 13.5, color: "var(--muted-foreground)", maxWidth: 300, lineHeight: 1.5 }}>
                Pick a profile or project below and send your first message through the E2EE relay.
              </div>
              {profiles !== null && profiles.length === 0 ? (
                <div style={{ marginTop: 6, maxWidth: 300 }}>
                  <Banner tone="warning">No profiles are connected yet — connect one on the host to start chatting.</Banner>
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : (
        <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <div
            ref={scrollRef}
            onScroll={onScroll}
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              overflowX: "hidden",
              overscrollBehavior: "contain",
              WebkitOverflowScrolling: "touch",
              paddingTop: 2,
            }}
          >
            <div style={{ width: "100%", maxWidth: 768, margin: "0 auto" }}>
              {hasMore && oldestSeq !== null ? (
                <div style={{ display: "flex", justifyContent: "center", marginBottom: 10 }}>
                  <Button
                    variant="secondary"
                    disabled={loadingEarlier}
                    style={{ minHeight: 32, padding: "4px 12px", fontSize: 12, borderRadius: 999 }}
                    onClick={() => void loadEarlier()}
                  >
                    {loadingEarlier ? "Loading earlier…" : "Load earlier messages"}
                  </Button>
                </div>
              ) : null}
              {timelineItems.length === 0 ? (
                <EmptyState title="No messages yet" body="Send the first message below." />
              ) : (
                <ThreadTimeline
                  items={timelineItems}
                  pendingCount={pendingIds.length}
                  speakingKey={speakingKey}
                  ttsBusy={ttsBusy}
                  onCopy={(text) => void copyText(text)}
                  onRate={(rating) =>
                    void rpc(client, "PUT", `/api/threads/${encodeURIComponent(threadId)}/ratings`, { rating })
                      .then(() => setNotice(`Rated ${rating}/5.`))
                      .catch((err) => setNotice(errorText(err)))
                  }
                  onSpeakToggle={(key, text) => void speakToggle(key, text)}
                  onFork={(upToSeq) =>
                    void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/fork`, { upToSeq })
                      .then(() => setNotice("Fork created."))
                      .catch((err) => setNotice(errorText(err)))
                  }
                  onPermission={(reqId, decision) => void decide(reqId, decision)}
                  onPermissionAll={(decision) => void decideAll(decision)}
                />
              )}
              <div ref={bottomRef} />
            </div>
          </div>
          {showJump ? (
            <button
              type="button"
              className="nc-press nc-blur"
              onClick={() => {
                atBottomRef.current = true;
                setShowJump(false);
                bottomRef.current?.scrollIntoView({ behavior: "smooth" });
              }}
              style={{
                position: "absolute",
                bottom: 10,
                right: 10,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                borderRadius: 999,
                border: "1px solid var(--border-strong)",
                padding: "8px 13px",
                color: "var(--foreground)",
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
                boxShadow: "var(--shadow-float)",
              }}
            >
              <ArrowDown size={14} aria-hidden /> Jump to latest
            </button>
          ) : null}
        </div>
      )}

      <MobileComposer
        value={draft}
        onChange={setDraft}
        onSend={() => void send()}
        onQueue={() => void queueMessage()}
        onStop={() => setCancelOpen(true)}
        sending={sending}
        running={running}
        draftMode={draftMode}
        connected={connected}
        profiles={profiles ?? []}
        activeProfileId={activeProfileId}
        activeModel={draftMode ? (activeProfile?.defaultModel ?? null) : (thread?.model ?? null)}
        onSelectProfile={draftMode ? chooseProfile : undefined}
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={draftMode ? setSelectedProjectId : undefined}
        permissionMode={thread?.permissionMode ?? "prompt"}
        onOpenInfo={!draftMode ? () => setInfoOpen(true) : undefined}
        sendDisabled={sendDisabled}
      />

      {!draftMode && menuOpen ? (
        <BottomSheet title="Thread actions" onClose={() => setMenuOpen(false)}>
          <div>
            {running ? (
              <ListRow
                borderTop={false}
                title="Stop turn"
                subtitle="Cancels the running turn on the host."
                leading={<Square size={17} aria-hidden style={{ color: "var(--destructive-text)" }} />}
                onClick={() => { setMenuOpen(false); setCancelOpen(true); }}
              />
            ) : null}
            {lastAssistant ? (
              <>
                <ListRow
                  borderTop={running}
                  title="Fork latest reply"
                  subtitle={`Fork the thread up to seq ${lastAssistant.upToSeq ?? lastAssistant.seq ?? 0}.`}
                  leading={<GitFork size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
                  onClick={() => {
                    setMenuOpen(false);
                    const upToSeq = lastAssistant.upToSeq ?? lastAssistant.seq;
                    if (upToSeq === undefined) return;
                    void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/fork`, { upToSeq })
                      .then(() => setNotice("Fork created."))
                      .catch((err) => setNotice(errorText(err)));
                  }}
                />
                <ListRow
                  title="Listen to last reply"
                  subtitle={speakingKey === lastAssistant.key ? "Tap to stop speaking." : ttsBusy ? "Speaking…" : "Read the latest assistant reply aloud."}
                  leading={<Volume2 size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
                  onClick={() => { setMenuOpen(false); void speakToggle(lastAssistant.key, lastAssistant.text); }}
                />
              </>
            ) : null}
            <ListRow
              borderTop={!!lastAssistant}
              title="Thread info"
              subtitle="Title, status and event count."
              leading={<Info size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
              onClick={() => { setMenuOpen(false); setInfoOpen(true); }}
            />
          </div>
        </BottomSheet>
      ) : null}

      {!draftMode && infoOpen ? (
        <BottomSheet title="Thread info" onClose={() => setInfoOpen(false)}>
          <div className="tnum" style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 14 }}>
            <div><strong style={{ fontSize: 15 }}>{thread?.title ?? "Thread"}</strong></div>
            <div style={{ color: "var(--muted-foreground)" }}>Status: {thread?.status ?? "—"}</div>
            <div style={{ color: "var(--muted-foreground)" }}>Model: {thread?.model ?? "—"}</div>
            <div style={{ color: "var(--muted-foreground)" }}>Permission mode: {thread?.permissionMode ?? "prompt"}</div>
            <div style={{ color: "var(--muted-foreground)" }}>Events loaded: {events.length}</div>
            <div className="nc-code" style={{ color: "var(--muted-foreground)" }}>ID: {threadId}</div>
          </div>
        </BottomSheet>
      ) : null}

      {!draftMode ? (
        <ConfirmDialog
          open={cancelOpen}
          title="Stop this turn?"
          body="Cancels the running turn. Never queued offline."
          confirmLabel="Stop turn"
          destructive
          onConfirm={() => {
            setCancelOpen(false);
            void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/cancel`)
              .then(() => scheduleIncrementalResync(threadId))
              .catch((e) => setError(errorText(e)));
          }}
          onCancel={() => setCancelOpen(false)}
        />
      ) : null}
    </div>
  );
}
