import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Copy, GitFork, Play, Square, Star, Volume2 } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ThreadEventRecord, ThreadRecord } from "@noodlecup/domain";
import { splitSpeechChunks } from "@noodlecup/mobile-core";
import { Badge, Button, Card, ConfirmDialog, EmptyState, Textarea } from "../components/ui/primitives.js";
import { parseThreadEvent, pendingPermissionIds, type ParsedThreadEvent } from "../lib/threadEvents.js";
import { copyText, rpc, errorText } from "../lib/rpc.js";
import { isSlowOrMeteredConnection, type MobilePrefs } from "../lib/prefs.js";
import type { RelayClient } from "../transport/relayClient.js";

function asArray<T>(v: unknown): T[] { return Array.isArray(v) ? (v as T[]) : []; }

export function ThreadDetailView({ client, connected, threadId, prefs, onBack, onEvent }: {
  client: RelayClient; connected: boolean; threadId: string; prefs: MobilePrefs;
  onBack: () => void; onEvent?: (e: { kind: string; threadId?: string; seq?: number }) => void;
}) {
  const [thread, setThread] = useState<ThreadRecord | null>(null);
  const [events, setEvents] = useState<ThreadEventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const load = useCallback(async () => {
    if (!connected) { setLoading(false); return; }
    setLoading(true); setError(null);
    try {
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
    void client.subscribeThread(threadId).catch(() => undefined);
    return client.onEvent((e) => {
      onEvent?.(e);
      if (e.threadId === threadId && typeof e.seq === "number") void load();
    });
  }, [client, threadId, load, onEvent]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [events.length]);

  const parsed = useMemo(() => events.map(parseThreadEvent), [events]);
  const pending = useMemo(() => pendingPermissionIds(parsed), [parsed]);

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true); setNotice(null);
    try {
      await rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/messages`, { text });
      setDraft("");
      await load();
    } catch (e) { setError(errorText(e)); }
    finally { setSending(false); }
  };

  const decide = async (reqId: string | null, decision: "allow" | "deny") => {
    if (!reqId) return;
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
  if (loading && events.length === 0) return <EmptyState title="Loading thread…" />;
  if (error && !thread) return <EmptyState title="Thread unavailable" body={error} action={<Button onClick={() => void load()}>Retry</Button>} />;

  const toggle = (seq: number) => setExpanded((prev) => { const n = new Set(prev); if (n.has(seq)) n.delete(seq); else n.add(seq); return n; });

  const renderEvent = (e: ParsedThreadEvent) => {
    if (e.isPermission && e.permissionRequestId) {
      const stillPending = pending.includes(e.permissionRequestId);
      return (
        <Card key={e.seq} style={{ borderColor: "var(--surface-warning-border)", marginBottom: 10 }}>
          <div style={{ fontWeight: 700, color: "var(--warning-text)" }}>Permission requested</div>
          {e.text ? <div className="nc-markdown" style={{ fontSize: 14 }}><ReactMarkdown remarkPlugins={[remarkGfm]}>{e.text}</ReactMarkdown></div> : null}
          {stillPending ? (
            <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
              <Button variant="primary" style={{ flex: 1 }} onClick={() => void decide(e.permissionRequestId, "allow")}>Approve</Button>
              <Button variant="destructive" style={{ flex: 1 }} onClick={() => void decide(e.permissionRequestId, "deny")}>Deny</Button>
            </div>
          ) : <Badge tone="muted">no longer pending</Badge>}
        </Card>
      );
    }
    if (e.collapsible) {
      const open = expanded.has(e.seq);
      return (
        <Card key={e.seq} style={{ marginBottom: 8 }}>
          <button type="button" className="nc-touch" onClick={() => toggle(e.seq)} style={{ background: "none", border: "none", color: "var(--foreground)", fontWeight: 600, width: "100%", textAlign: "left", cursor: "pointer" }}>
            {open ? "▾" : "▸"} {e.toolName ?? e.type}
          </button>
          {open ? <div className="nc-code" style={{ marginTop: 6 }}>{e.text ?? JSON.stringify(e.raw)}</div> : null}
        </Card>
      );
    }
    if (!e.text) return null;
    return (
      <div key={e.seq} style={{ marginBottom: 12 }}>
        <div className="nc-markdown" style={{ fontSize: 15 }}><ReactMarkdown remarkPlugins={[remarkGfm]}>{e.text}</ReactMarkdown></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
          <Button variant="ghost" onClick={() => void copyText(e.text ?? "")}><Copy size={15} aria-hidden /> Copy</Button>
          <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            <Star size={15} aria-hidden />
            {[1, 2, 3, 4, 5].map((n) => (
              <Button key={n} variant="ghost" style={{ minWidth: 44, padding: "8px 6px" }} aria-label={`Rate ${n} of 5`} onClick={() => void rpc(client, "PUT", `/api/threads/${encodeURIComponent(threadId)}/ratings`, { rating: n }).then(() => setNotice(`Rated ${n}/5.`)).catch((err) => setNotice(errorText(err)))}>{n}</Button>
            ))}
          </span>
          <Button variant="ghost" disabled={ttsBusy} onClick={() => void speak(e.text ?? "")}><Volume2 size={15} aria-hidden /> {ttsBusy ? "Speaking…" : "Listen"}</Button>
          <Button variant="ghost" onClick={() => void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/fork`, { upToSeq: e.seq }).then(() => setNotice("Fork created.")).catch((err) => setNotice(errorText(err)))}><GitFork size={15} aria-hidden /> Fork</Button>
        </div>
      </div>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <Button variant="ghost" onClick={onBack}><ArrowLeft size={18} aria-hidden /> Threads</Button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 17, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{thread?.title ?? "Thread"}</div>
          <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{thread?.status ?? "—"}{pending.length > 0 ? ` · ${pending.length} approval${pending.length > 1 ? "s" : ""} needed` : ""}</div>
        </div>
        {thread?.status === "running" ? <Button variant="destructive" onClick={() => setCancelOpen(true)}><Square size={15} aria-hidden /> Stop</Button> : null}
      </div>
      {notice ? <p role="status" style={{ color: "var(--muted-foreground)", fontSize: 14, margin: 0 }}>{notice}</p> : null}
      {error ? <p role="alert" style={{ color: "var(--destructive-text)", fontSize: 14, margin: 0 }}>{error}</p> : null}

      <div style={{ flex: 1, overflowY: "auto", minHeight: 200 }}>
        {parsed.length === 0 ? <EmptyState title="No messages yet" body="Send the first message below." /> : parsed.map(renderEvent)}
        <div ref={bottomRef} />
      </div>

      <div>
        <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={thread?.status === "running" ? "Steer the running agent…" : "Message…"} aria-label="Message" rows={3} />
        <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
          <Button variant="primary" style={{ flex: 1 }} disabled={!draft.trim() || sending} onClick={() => void send()}><Play size={16} aria-hidden /> {sending ? "Sending…" : thread?.status === "running" ? "Steer" : "Send"}</Button>
        </div>
      </div>

      <ConfirmDialog open={cancelOpen} title="Stop this turn?" body="Cancels the running turn. Never queued offline." confirmLabel="Stop turn" destructive
        onConfirm={() => { setCancelOpen(false); void rpc(client, "POST", `/api/threads/${encodeURIComponent(threadId)}/cancel`).then(() => load()).catch((e) => setError(errorText(e))); }}
        onCancel={() => setCancelOpen(false)} />
    </div>
  );
}
