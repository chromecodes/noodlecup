import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowLeft, Check, ChevronDown, Copy, GitFork, Info, MoreVertical,
  SendHorizontal, Square, Star, Volume2, X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ProfileRecord, ThreadEventRecord, ThreadRecord } from "@noodlecup/domain";
import { splitSpeechChunks } from "@noodlecup/mobile-core";
import { Badge, Banner, BottomSheet, Button, ConfirmDialog, EmptyState, IconButton, ListRow, Textarea } from "../components/ui/primitives.js";
import { parseThreadEvent, pendingPermissionIds, type ParsedThreadEvent } from "../lib/threadEvents.js";
import { copyText, rpc, errorText } from "../lib/rpc.js";
import { isSlowOrMeteredConnection, type MobilePrefs } from "../lib/prefs.js";
import type { RelayClient } from "../transport/relayClient.js";

function asArray<T>(v: unknown): T[] { return Array.isArray(v) ? (v as T[]) : []; }

/**
 * Thread view; `threadId === null` renders the Wireframe v3 #9 ChatGPT-style
 * draft chat: calm greeting, compact profile pill (defaults to last-used or
 * first profile — zero setup wall), bottom composer. The first send lazily
 * creates the thread (POST /api/threads → onThreadCreated(id)) and dispatches
 * the message to it, transitioning seamlessly into the live thread.
 */
export function ThreadDetailView({ client, connected, threadId, prefs, onPrefs, onBack, onThreadCreated, onEvent }: {
  client: RelayClient; connected: boolean; threadId: string | null; prefs: MobilePrefs;
  onPrefs: (p: MobilePrefs) => void; onBack: () => void;
  onThreadCreated?: (id: string) => void;
  onEvent?: (e: { kind: string; threadId?: string; seq?: number }) => void;
}) {
  const [thread, setThread] = useState<ThreadRecord | null>(null);
  const [events, setEvents] = useState<ThreadEventRecord[]>([]);
  const [profiles, setProfiles] = useState<ProfileRecord[] | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [showJump, setShowJump] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const load = useCallback(async () => {
    if (!connected) { setLoading(false); return; }
    setLoading(true); setError(null);
    try {
      if (threadId === null) {
        // Draft chat: only profiles are needed to enable the first send.
        const p = await rpc<ProfileRecord[]>(client, "GET", "/api/profiles");
        setProfiles(Array.isArray(p) ? p : []);
        return;
      }
      const [tList, page] = await Promise.all([
        rpc<ThreadRecord[]>(client, "GET", "/api/threads").catch(() => [] as ThreadRecord[]),
        rpc<unknown>(client, "GET", `/api/threads/${encodeURIComponent(threadId)}/events?afterSeq=0&limit=200`),
      ]);
      setThread(asArray<ThreadRecord>(tList).find((x) => x.id === threadId) ?? null);
      const evs = Array.isArray(page) ? (page as ThreadEventRecord[]) : asArray<ThreadEventRecord>((page as { events?: unknown })?.events);
      setEvents(evs);
      const maxSeq = evs.reduce((m, e) => Math.max(m, e.seq), 0);
      if (maxSeq) client.noteSeq(threadId, maxSeq);
    } catch (e) { setError(errorText(e)); }
    finally { setLoading(false); }
  }, [client, connected, threadId]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (threadId === null) return;
    void client.subscribeThread(threadId).catch(() => undefined);
    return client.onEvent((e) => {
      onEvent?.(e);
      if (e.threadId === threadId && typeof e.seq === "number") void load();
    });
  }, [client, threadId, load, onEvent]);

  // No scroll hijack: auto-scroll only while the user is already at the bottom.
  useEffect(() => {
    if (atBottomRef.current) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [events.length]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    atBottomRef.current = atBottom;
    setShowJump(!atBottom);
  }, []);

  // Draft default: last-used profile when it still exists, else the first available.
  const activeProfileId = useMemo(() => {
    if (threadId !== null) return null;
    const list = profiles ?? [];
    return list.find((p) => p.id === prefs.lastProfileId)?.id ?? list[0]?.id ?? null;
  }, [threadId, profiles, prefs.lastProfileId]);
  const activeProfile = useMemo(
    () => (profiles ?? []).find((p) => p.id === activeProfileId) ?? null,
    [profiles, activeProfileId],
  );

  const parsed = useMemo(() => events.map(parseThreadEvent), [events]);
  const pending = useMemo(() => pendingPermissionIds(parsed), [parsed]);
  const lastAssistant = useMemo(
    () => [...parsed].reverse().find((e) => !e.isPermission && !e.collapsible && e.text) ?? null,
    [parsed],
  );

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true); setNotice(null);
    try {
      if (threadId === null) {
        if (!activeProfileId) throw new Error("No profile available — connect one on the host first.");
        // Lazy create, send the first message, and only then transition to the
        // live thread so subscribeThread/load() never race ahead of POST /messages.
        const created = await rpc<ThreadRecord>(client, "POST", "/api/threads", { profileId: activeProfileId });
        await rpc(client, "POST", `/api/threads/${encodeURIComponent(created.id)}/messages`, { text });
        onThreadCreated?.(created.id);
      } else {
        await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/messages`, { text });
        await load();
      }
      setDraft("");
    } catch (e) { setError(errorText(e)); }
    finally { setSending(false); }
  };

  const chooseProfile = (id: string) => {
    onPrefs({ ...prefs, lastProfileId: id });
    setPickerOpen(false);
  };

  const decide = async (reqId: string | null, decision: "allow" | "deny") => {
    if (!reqId || threadId === null) return;
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/permissions/${encodeURIComponent(reqId)}`, { decision });
      setNotice(`Permission ${decision === "allow" ? "approved" : "denied"}.`);
      await load();
    } catch (e) { setNotice(`No longer pending or unavailable: ${errorText(e)}`); }
  };

  const speak = async (text: string) => {
    if (prefs.blockTtsOnCellular && isSlowOrMeteredConnection()) {
      setNotice("Cellular/low-bandwidth guard is on — tap again on Wi-Fi, or disable it in Settings.");
      return;
    }
    const chunks = splitSpeechChunks(text);
    if (chunks.length === 0) return;
    setTtsBusy(true); setNotice(null);
    try {
      const status = await rpc<{ available?: boolean; ready?: boolean }>(client, "GET", "/api/tts/status").catch(() => null);
      if (status && status.available === false) throw new Error("503 kokoro_offline");
      const res = await client.request("POST", "/api/tts/synthesize", { text: chunks[0]?.text, ...(prefs.ttsVoice ? { voice: prefs.ttsVoice } : {}), speed: prefs.ttsSpeed });
      if (res.status === 503) { setNotice("Kokoro is offline on the host."); return; }
      const b64 = (res.body as { audioBase64?: unknown; data?: unknown } | null)?.audioBase64 ?? (res.body as { data?: unknown } | null)?.data;
      if (typeof b64 !== "string") { setNotice("Audio format not supported over the relay yet (Opus is Phase 4)."); return; }
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" }));
      audioRef.current?.pause();
      audioRef.current = new Audio(url);
      await audioRef.current.play();
    } catch (e) {
      setNotice(/kokoro_offline|503/.test(errorText(e)) ? "Kokoro is offline on the host." : `TTS unavailable: ${errorText(e)}`);
    } finally { setTtsBusy(false); }
  };

  if (!connected) return <EmptyState title="Host offline" body="Reconnect to view this thread." action={<Button onClick={onBack}><ArrowLeft size={16} aria-hidden /> Back</Button>} />;
  if (loading && events.length === 0 && (threadId !== null || profiles === null)) return <EmptyState title={threadId === null ? "Preparing chat…" : "Loading thread…"} />;
  if (error && threadId !== null && !thread) return <EmptyState title="Thread unavailable" body={error} action={<Button onClick={() => void load()}>Retry</Button>} />;

  const toggle = (seq: number) => setExpanded((prev) => { const n = new Set(prev); if (n.has(seq)) n.delete(seq); else n.add(seq); return n; });

  const quietAction = (label: string, icon: React.ReactNode, onClick: () => void, disabled = false) => (
    <IconButton label={label} size={38} disabled={disabled} onClick={onClick}
      style={{ background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)", borderRadius: 10 }}>
      {icon}
    </IconButton>
  );

  const renderEvent = (e: ParsedThreadEvent) => {
    if (e.isPermission && e.permissionRequestId) {
      const stillPending = pending.includes(e.permissionRequestId);
      return (
        <div key={e.seq} style={{ margin: "4px 0 12px", borderRadius: 16, border: "1px solid var(--surface-warning-border)", background: "var(--surface-warning)", padding: "12px 14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, color: "var(--warning-text)", fontSize: 14.5 }}>
            <Badge tone="warning">permission</Badge> requested
            {!stillPending ? <Badge tone="muted" style={{ marginLeft: "auto" }}>no longer pending</Badge> : null}
          </div>
          {e.text ? <div className="nc-markdown" style={{ fontSize: 14, marginTop: 8 }}><ReactMarkdown remarkPlugins={[remarkGfm]}>{e.text}</ReactMarkdown></div> : null}
          {stillPending ? (
            <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
              <Button variant="primary" style={{ flex: 1 }} onClick={() => void decide(e.permissionRequestId, "allow")}><Check size={16} aria-hidden /> Approve</Button>
              <Button variant="destructive" style={{ flex: 1 }} onClick={() => void decide(e.permissionRequestId, "deny")}><X size={16} aria-hidden /> Deny</Button>
            </div>
          ) : null}
        </div>
      );
    }
    if (e.collapsible) {
      const open = expanded.has(e.seq);
      return (
        <div key={e.seq} style={{ margin: "0 0 8px", borderRadius: 12, border: "1px solid var(--border-hairline)", background: "var(--card)", overflow: "hidden" }}>
          <button
            type="button" onClick={() => toggle(e.seq)}
            style={{
              display: "flex", alignItems: "center", gap: 8, width: "100%", minHeight: 44, padding: "8px 12px",
              background: "none", border: "none", color: "var(--muted-foreground)", fontSize: 13.5, fontWeight: 600,
              textAlign: "left", cursor: "pointer",
            }}
          >
            <ChevronDown size={15} aria-hidden style={{ transform: open ? "none" : "rotate(-90deg)", transition: "transform 140ms ease-out", flexShrink: 0 }} />
            {e.toolName ?? e.type}
          </button>
          {open ? (
            <div className="nc-code" style={{ margin: "0 10px 10px", padding: "8px 10px", borderRadius: 8, background: "var(--surface-recessed)" }}>
              {e.text ?? JSON.stringify(e.raw)}
            </div>
          ) : null}
        </div>
      );
    }
    if (!e.text) return null;

    // Real shipped event type from the host bridge: user turns bubble right.
    if (e.type === "user_message") {
      return (
        <div key={e.seq} style={{ display: "flex", justifyContent: "flex-end", margin: "0 0 12px" }}>
          <div style={{
            maxWidth: "85%", background: "var(--surface-selected)", border: "1px solid var(--surface-selected-border)",
            borderRadius: "16px 16px 4px 16px", padding: "9px 12px", fontSize: 15, lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-word",
          }}>
            {e.text}
          </div>
        </div>
      );
    }

    return (
      <div key={e.seq} style={{ margin: "0 0 14px" }}>
        <div className="nc-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{e.text}</ReactMarkdown></div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 7 }}>
          {quietAction("Copy message", <Copy size={15} aria-hidden />, () => void copyText(e.text ?? ""))}
          <span role="group" aria-label="Rate this reply" style={{ display: "inline-flex", gap: 2, padding: "0 4px" }}>
            {[1, 2, 3, 4, 5].map((n) => (
              <IconButton
                key={n} size={34} label={`Rate ${n} of 5`}
                onClick={() => void rpc(client, "PUT", `/api/threads/${encodeURIComponent(threadId ?? "")}/ratings`, { rating: n }).then(() => setNotice(`Rated ${n}/5.`)).catch((err) => setNotice(errorText(err)))}
              >
                <Star size={14} aria-hidden style={{ color: "var(--subtle-foreground)" }} />
              </IconButton>
            ))}
          </span>
          {quietAction(ttsBusy ? "Speaking…" : "Listen", <Volume2 size={15} aria-hidden />, () => void speak(e.text ?? ""), ttsBusy)}
          {quietAction("Fork from here", <GitFork size={15} aria-hidden />, () =>
            void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId ?? "")}/fork`, { upToSeq: e.seq }).then(() => setNotice("Fork created.")).catch((err) => setNotice(errorText(err))))}
        </div>
      </div>
    );
  };

  const running = threadId !== null && thread?.status === "running";
  const draftMode = threadId === null;
  const sendDisabled = !draft.trim() || sending || (draftMode && !activeProfileId);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, paddingBottom: 10 }}>
        <IconButton label="Back" onClick={onBack}><ArrowLeft size={19} aria-hidden /></IconButton>
        {draftMode ? (
          <>
            {/* Compact optional profile pill — zero setup wall; tap to switch. */}
            <button
              type="button" onClick={() => setPickerOpen(true)} className="nc-press"
              aria-label={`Profile: ${activeProfile?.name ?? "none"} — tap to change`}
              style={{
                display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "70%",
                background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)",
                borderRadius: 999, padding: "6px 12px", fontSize: 13, fontWeight: 600,
                color: "var(--foreground)", cursor: "pointer",
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {activeProfile ? activeProfile.name : profiles === null ? "Loading profile…" : "No profile"}
              </span>
              <ChevronDown size={14} aria-hidden style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
            </button>
            <div style={{ flex: 1 }} />
          </>
        ) : (
          <>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 16.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", letterSpacing: "-0.01em" }}>{thread?.title ?? "Thread"}</div>
              <div className="tnum" style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--muted-foreground)" }}>
                {running ? <span aria-hidden style={{ width: 7, height: 7, borderRadius: 999, background: "var(--success)", display: "inline-block" }} className="nc-pulse-dot" /> : null}
                {thread?.status ?? "—"}
                {pending.length > 0 ? <span> · {pending.length} approval{pending.length > 1 ? "s" : ""} needed</span> : null}
              </div>
            </div>
            {running ? (
              <Button variant="destructive" style={{ minHeight: 40, padding: "8px 12px", fontSize: 13.5 }} onClick={() => setCancelOpen(true)}>
                <Square size={13} aria-hidden /> Stop
              </Button>
            ) : null}
            <IconButton label="Thread actions" onClick={() => setMenuOpen(true)}><MoreVertical size={19} aria-hidden /></IconButton>
          </>
        )}
      </div>

      {notice ? <div style={{ marginBottom: 8 }}><Banner tone="muted" role="status">{notice}</Banner></div> : null}
      {error ? <div style={{ marginBottom: 8 }}><Banner tone="destructive" role="alert">{error}</Banner></div> : null}

      {draftMode ? (
        /* Calm ChatGPT-style empty state — no forms, no walls. */
        <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, textAlign: "center", padding: 24 }}>
          <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.01em" }}>What can I help with?</div>
          <div style={{ fontSize: 13.5, color: "var(--muted-foreground)", maxWidth: 300, lineHeight: 1.5 }}>
            Send your first message and the thread starts on your host through the E2EE relay.
          </div>
          {profiles !== null && (profiles ?? []).length === 0 ? (
            <div style={{ marginTop: 6, maxWidth: 300 }}>
              <Banner tone="warning">No profiles are connected yet — connect one on the host to start chatting.</Banner>
            </div>
          ) : null}
        </div>
      ) : (
        <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <div ref={scrollRef} onScroll={onScroll} style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden", overscrollBehavior: "contain", WebkitOverflowScrolling: "touch", paddingTop: 2 }}>
            {parsed.length === 0 ? <EmptyState title="No messages yet" body="Send the first message below." /> : parsed.map(renderEvent)}
            <div ref={bottomRef} />
          </div>
          {showJump ? (
            <button
              type="button"
              className="nc-press nc-blur"
              onClick={() => { atBottomRef.current = true; setShowJump(false); bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }}
              style={{
                position: "absolute", bottom: 10, right: 10, display: "inline-flex", alignItems: "center", gap: 6,
                borderRadius: 999, border: "1px solid var(--border-strong)", padding: "8px 13px",
                color: "var(--foreground)", fontSize: 13, fontWeight: 600, cursor: "pointer", boxShadow: "var(--shadow-float)",
              }}
            >
              <ArrowDown size={14} aria-hidden /> Jump to latest
            </button>
          ) : null}
        </div>
      )}

      <div style={{ paddingTop: 10, paddingBottom: "calc(10px + env(safe-area-inset-bottom))" }}>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 8, background: "var(--surface-recessed)", border: "1px solid var(--input)", borderRadius: 22, padding: "6px 6px 6px 14px" }}>
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={draftMode ? "Message…" : running ? "Steer the running agent…" : "Message…"}
            aria-label="Message"
            rows={1}
            style={{ background: "transparent", border: "none", padding: "8px 0", minHeight: 40, maxHeight: 120, resize: "none", flex: 1 }}
          />
          <IconButton
            label={sending ? "Sending…" : "Send"}
            variant="primary" size={40}
            disabled={sendDisabled}
            onClick={() => void send()}
            style={{ borderRadius: 999, flexShrink: 0 }}
          >
            <SendHorizontal size={17} aria-hidden />
          </IconButton>
        </div>
      </div>

      {draftMode && pickerOpen ? (
        <BottomSheet title="Choose profile" onClose={() => setPickerOpen(false)}>
          {(profiles ?? []).length === 0 ? (
            <EmptyState title="No profiles available" body="Connect a profile on the host first — nothing is invented here." />
          ) : (
            <div>
              {(profiles ?? []).map((p, i) => (
                <ListRow
                  key={p.id}
                  borderTop={i > 0}
                  title={<span style={p.id === activeProfileId ? { color: "var(--primary)" } : undefined}>{p.name}</span>}
                  subtitle={[p.harnessId, p.defaultModel].filter(Boolean).join(" · ") || undefined}
                  onClick={() => chooseProfile(p.id)}
                  trailing={p.id === activeProfileId ? <Check size={18} aria-hidden style={{ color: "var(--primary)" }} /> : null}
                />
              ))}
            </div>
          )}
        </BottomSheet>
      ) : null}

      {!draftMode && menuOpen ? (
        <BottomSheet title="Thread actions" onClose={() => setMenuOpen(false)}>
          <div>
            {running ? (
              <ListRow
                borderTop={false} title="Stop turn" subtitle="Cancels the running turn on the host."
                leading={<Square size={17} aria-hidden style={{ color: "var(--destructive-text)" }} />}
                onClick={() => { setMenuOpen(false); setCancelOpen(true); }}
              />
            ) : null}
            {lastAssistant ? (
              <>
                <ListRow
                  borderTop={running} title="Fork latest reply" subtitle={`Fork the thread up to seq ${lastAssistant.seq}.`}
                  leading={<GitFork size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
                  onClick={() => {
                    setMenuOpen(false);
                    void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId ?? "")}/fork`, { upToSeq: lastAssistant.seq }).then(() => setNotice("Fork created.")).catch((err) => setNotice(errorText(err)));
                  }}
                />
                <ListRow
                  title="Listen to last reply" subtitle={ttsBusy ? "Speaking…" : "Read the latest assistant reply aloud."}
                  leading={<Volume2 size={17} aria-hidden style={{ color: "var(--foreground)" }} />}
                  onClick={() => { setMenuOpen(false); void speak(lastAssistant.text ?? ""); }}
                />
              </>
            ) : null}
            <ListRow
              borderTop={!!lastAssistant} title="Thread info" subtitle="Title, status and event count."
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
            <div style={{ color: "var(--muted-foreground)" }}>Events loaded: {events.length}</div>
            <div className="nc-code" style={{ color: "var(--muted-foreground)" }}>ID: {threadId}</div>
          </div>
        </BottomSheet>
      ) : null}

      {!draftMode ? (
        <ConfirmDialog open={cancelOpen} title="Stop this turn?" body="Cancels the running turn. Never queued offline." confirmLabel="Stop turn" destructive
          onConfirm={() => { setCancelOpen(false); void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId ?? "")}/cancel`).then(() => load()).catch((e) => setError(errorText(e))); }}
          onCancel={() => setCancelOpen(false)} />
      ) : null}
    </div>
  );
}
