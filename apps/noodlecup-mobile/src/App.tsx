import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Copy, Gauge, MessagesSquare, NotebookPen, Radio, Settings, Wifi } from "lucide-react";
import type { ThreadRecord } from "@noodlecup/domain";
import { RelayClient, type RelayConnectionState } from "./transport/relayClient.js";
import { PairScreen } from "./components/PairScreen.js";
import { Badge, BottomSheet, Button, IconButton, ListRow, StatusDot, type BadgeTone } from "./components/ui/primitives.js";
import { OverviewView } from "./modules/OverviewView.js";
import { ThreadsView } from "./modules/ThreadsView.js";
import { ThreadDetailView } from "./modules/ThreadDetailView.js";
import { NotesView } from "./modules/NotesView.js";
import { SettingsView } from "./modules/SettingsView.js";
import { loadPrefs, savePrefs, type MobilePrefs } from "./lib/prefs.js";
import { copyText, errorText, rpc } from "./lib/rpc.js";
import { relayHostLabel } from "./lib/format.js";
import { attachGlobalBackBridge, dispatchBack, registerBackHandler } from "./lib/backNavigation.js";

type Tab = "overview" | "threads" | "notes" | "settings";

const STATE_LABEL: Record<RelayConnectionState, string> = {
  unpaired: "Unpaired", connecting: "Connecting…", handshaking: "Handshaking…",
  connected: "Connected (E2EE)", reconnecting: "Reconnecting…", host_offline: "Host offline",
  revoked: "Revoked", error: "Connection error",
};

function stateTone(state: RelayConnectionState): BadgeTone {
  if (state === "connected") return "success";
  if (state === "error" || state === "revoked" || state === "host_offline") return "destructive";
  if (state === "unpaired") return "muted";
  return "warning";
}

/** Decision 1: pulse only for live/establishing states; error & unpaired stay solid. */
function statePulse(state: RelayConnectionState): boolean {
  return state === "connected" || state === "connecting" || state === "reconnecting" || state === "handshaking";
}

export function App() {
  const clientRef = useRef<RelayClient | null>(null);
  if (!clientRef.current) clientRef.current = new RelayClient();
  const client = clientRef.current;

  const [state, setState] = useState<RelayConnectionState>(client.state);
  const [tab, setTab] = useState<Tab>("overview");
  const [openThreadId, setOpenThreadId] = useState<string | null>(null);
  // Wireframe v3 #9: ChatGPT-style draft chat — FAB opens an empty chat that
  // lazily creates the thread on first send (threadId stays null until then).
  const [newChat, setNewChat] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState<ReadonlySet<string>>(new Set());
  const [pendingQuestions, setPendingQuestions] = useState<ReadonlySet<string>>(new Set());
  const [errorThreadIds, setErrorThreadIds] = useState<ReadonlySet<string>>(new Set());
  const [prefs, setPrefs] = useState<MobilePrefs>(() => loadPrefs());
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [connOpen, setConnOpen] = useState(false);
  const [rtt, setRtt] = useState<number | null>(null);

  useEffect(() => {
    const offStatus = client.onStatus(setState);
    const offEvent = client.onEvent((e) => {
      if (/permission/i.test(e.kind) && e.threadId) {
        const id = e.threadId;
        setPendingApprovals((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
      } else if (/question/i.test(e.kind) && e.threadId) {
        const id = e.threadId;
        setPendingQuestions((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
      }
    });
    // Pair-once-forever: restore + reconnect without any re-scan.
    if (client.isPaired) void client.connect().catch(() => undefined);
    return () => { offStatus(); offEvent(); };
  }, [client]);

  // Attach global back bridge once and keep a fallback root handler for Android
  // edge-swipe / 3-button back (sheets/scanners register on top in LIFO order).
  const backStateRef = useRef({ connOpen, openThreadId, newChat, tab });
  backStateRef.current = { connOpen, openThreadId, newChat, tab };

  useEffect(() => {
    const detachBridge = attachGlobalBackBridge();
    const offRoot = registerBackHandler(() => {
      const s = backStateRef.current;
      if (s.connOpen) {
        setConnOpen(false);
        return true;
      }
      if (s.openThreadId !== null || s.newChat) {
        setNewChat(false);
        setOpenThreadId(null);
        return true;
      }
      if (s.tab !== "overview") {
        setTab("overview");
        return true;
      }
      return false;
    });
    const onPopState = () => {
      if (dispatchBack()) {
        window.history.pushState({ ncGuard: true }, "");
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      offRoot();
      detachBridge();
    };
  }, []);

  const handleThreadEvent = useCallback((e: { kind: string; threadId?: string; seq?: number }) => {
    const id = e.threadId;
    if (!id) return;
    setPendingApprovals((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setPendingQuestions((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  // Decision 5: the Priority surface also folds in failed threads, straight from live data.
  const refreshPriorityThreads = useCallback(async () => {
    try {
      const t = await rpc<ThreadRecord[]>(client, "GET", "/api/threads");
      setErrorThreadIds(new Set(
        (Array.isArray(t) ? t : []).filter((x) => x.status === "error" && x.archivedAt == null).map((x) => x.id),
      ));
    } catch { /* views surface their own fetch errors; the banner stays honest (no invented failures) */ }
  }, [client]);

  const connected = state === "connected";
  const showPair = state === "unpaired" || state === "revoked" || (!client.isPaired && state !== "connecting" && state !== "handshaking");

  useEffect(() => { if (connected) void refreshPriorityThreads(); }, [connected, refreshPriorityThreads, pendingApprovals, pendingQuestions]);

  const applyPrefs = useCallback((p: MobilePrefs) => { setPrefs(p); savePrefs(p); }, []);

  const handlePair = useCallback(async (link: string) => {
    setPairBusy(true); setPairError(null);
    try { await client.pair(link); }
    catch (e) { setPairError(errorText(e)); throw e; }
    finally { setPairBusy(false); }
  }, [client]);

  // Decision 5: approvals + pending questions + failed threads — one unified Priority surface.
  const priorityIds = useMemo(() => {
    const ids = new Set<string>();
    for (const id of pendingApprovals) ids.add(id);
    for (const id of pendingQuestions) ids.add(id);
    for (const id of errorThreadIds) ids.add(id);
    return ids;
  }, [pendingApprovals, pendingQuestions, errorThreadIds]);
  const priorityCount = priorityIds.size;
  const fontSize = prefs.fontScale === "large" ? 17 : 15;

  const tabs = useMemo(() => [
    { id: "overview" as Tab, label: "Overview", icon: Gauge },
    { id: "threads" as Tab, label: "Threads", icon: MessagesSquare },
    { id: "notes" as Tab, label: "Notes", icon: NotebookPen },
    { id: "settings" as Tab, label: "Settings", icon: Settings },
  ], []);

  if (showPair) {
    return (
      <div style={{ height: "100dvh", overflowY: "auto", overflowX: "hidden", overscrollBehavior: "contain", WebkitOverflowScrolling: "touch", fontSize }}>
        <PairScreen
          onPair={handlePair}
          busy={pairBusy}
          revoked={state === "revoked"}
          error={pairError ?? client.lastError}
        />
      </div>
    );
  }

  const inThread = openThreadId !== null || newChat;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100dvh", overflow: "hidden", fontSize, background: "var(--canvas)" }}>
      {connOpen ? (
        <BottomSheet title="Connection details" onClose={() => setConnOpen(false)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "4px 2px" }}>
              <StatusDot tone={stateTone(state)} pulse={statePulse(state)} />
              <span style={{ flex: 1, fontSize: 15, fontWeight: 600 }}>{STATE_LABEL[state]}</span>
              <Badge tone="primary">E2EE relay</Badge>
            </div>
            <ListRow
              title="Relay host"
              subtitle={<span className="nc-code" style={{ fontSize: 12 }}>{relayHostLabel(client.relayUrl)}</span>}
              leading={<Wifi size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
              trailing={
                <IconButton label="Copy relay URL" size={38} disabled={!client.relayUrl}
                  style={{ background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)", borderRadius: 10 }}
                  onClick={() => void copyText(client.relayUrl ?? "")}>
                  <Copy size={14} aria-hidden />
                </IconButton>
              }
            />
            <ListRow
              title={<>SAS safety code <span className="tnum nc-code" style={{ fontSize: 13, color: "var(--primary)" }}>{client.sas ?? "—"}</span></>}
              subtitle="Compare with your host screen before trusting the tunnel."
              leading={<Radio size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
            />
            <ListRow
              title={<>Device ID <span className="tnum nc-code" style={{ fontSize: 12.5, color: "var(--muted-foreground)" }}>{client.deviceId ? `${client.deviceId.slice(0, 10)}…` : "—"}</span></>}
              leading={<Gauge size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
              trailing={
                <IconButton label="Copy device ID" size={38} disabled={!client.deviceId}
                  style={{ background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)", borderRadius: 10 }}
                  onClick={() => void copyText(client.deviceId ?? "")}>
                  <Copy size={14} aria-hidden />
                </IconButton>
              }
            />
            <ListRow
              title={<>Round-trip ping <span className="tnum" style={{ color: rtt === null ? "var(--muted-foreground)" : "var(--success-text)", fontWeight: 700 }}>{rtt === null ? "" : `${rtt} ms`}</span></>}
              subtitle="Measured through the encrypted tunnel just now."
              leading={<Activity size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
              trailing={
                <Button variant="ghost" style={{ minHeight: 40, padding: "8px 12px", fontSize: 13.5 }}
                  onClick={() => void client.pingRtt().then(setRtt)}>
                  Ping
                </Button>
              }
            />
            <Button variant="secondary" style={{ minHeight: 48 }} onClick={() => { setConnOpen(false); setTab("settings"); }}>
              <Settings size={16} aria-hidden /> Open connection settings
            </Button>
          </div>
        </BottomSheet>
      ) : null}

      {/* Wireframe v4 #1/#5/#7: no global header; <main> is the single scroll
          container for list views (bottom padding clears the fixed FAB), while
          ThreadDetailView owns its own pinned-header/composer scroll column. */}
      <main
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: inThread ? "hidden" : "auto",
          overflowX: "hidden",
          overscrollBehavior: "contain",
          WebkitOverflowScrolling: "touch",
          padding: inThread
            ? "calc(8px + env(safe-area-inset-top)) 16px 0"
            : "calc(12px + env(safe-area-inset-top)) 16px",
          paddingBottom: inThread
            ? 0
            : tab === "threads" || tab === "notes"
              ? 88
              : prefs.density === "compact"
                ? 16
                : 24,
        }}
      >
        {/* While a draft-chat session is open the key stays "__new__" through the
            null → id transition, so the first send never remounts mid-flight. */}
        <div
          key={newChat ? "__new__" : (openThreadId ?? tab)}
          className="nc-view-in"
          style={{ height: inThread ? "100%" : undefined, minHeight: 0, minWidth: 0 }}
        >
          {openThreadId !== null || newChat ? (
            <ThreadDetailView
              client={client} connected={connected}
              threadId={newChat && openThreadId === null ? null : openThreadId}
              prefs={prefs} onPrefs={applyPrefs}
              onBack={() => { setNewChat(false); setOpenThreadId(null); }}
              onThreadCreated={(id) => setOpenThreadId(id)}
              onOpenThread={(id) => setOpenThreadId(id)}
              onEvent={handleThreadEvent}
            />
          ) : tab === "overview" ? (
            <OverviewView
              client={client} connected={connected} prefs={prefs} onPrefs={applyPrefs}
              pendingApprovalThreadIds={pendingApprovals} pendingQuestionThreadIds={pendingQuestions}
              errorThreadIds={errorThreadIds}
              onOpenThread={(id) => setOpenThreadId(id)}
              onRefreshPriority={refreshPriorityThreads}
              connectionDot={{
                tone: stateTone(state),
                pulse: statePulse(state),
                label: `Connection: ${STATE_LABEL[state]} — open details`,
                onClick: () => setConnOpen(true),
              }}
            />
          ) : tab === "threads" ? (
            <ThreadsView
              client={client} connected={connected} pendingApprovalThreadIds={pendingApprovals}
              onOpenThread={(id) => setOpenThreadId(id)}
              onNewChat={() => setNewChat(true)}
            />
          ) : tab === "notes" ? (
            <NotesView client={client} connected={connected} />
          ) : (
            <SettingsView client={client} prefs={prefs} onPrefs={applyPrefs} onUnpaired={() => { setOpenThreadId(null); setTab("overview"); setPendingApprovals(new Set()); }} />
          )}
        </div>
      </main>

      {!openThreadId && !newChat ? (
        <nav
          aria-label="Primary"
          style={{ padding: "6px 12px calc(8px + env(safe-area-inset-bottom))" }}
        >
          <div
            className="nc-blur"
            style={{
              display: "flex", borderRadius: 20, border: "1px solid var(--border-hairline)",
              boxShadow: "var(--shadow-float)", overflow: "hidden",
            }}
          >
            {tabs.map(({ id, label, icon: Icon }) => {
              const active = tab === id;
              return (
                <button
                  key={id} type="button" aria-current={active ? "page" : undefined}
                  onClick={() => setTab(id)}
                  className="nc-press"
                  style={{
                    flex: 1, background: "none", border: "none", cursor: "pointer", minHeight: 56,
                    color: active ? "var(--primary)" : "var(--muted-foreground)",
                    display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3,
                    fontSize: 11, fontWeight: 600, position: "relative", padding: "6px 2px 8px",
                  }}
                >
                  <span
                    style={{
                      display: "inline-flex", alignItems: "center", justifyContent: "center",
                      padding: active ? "3px 12px" : "3px 12px", borderRadius: 999,
                      background: active ? "var(--surface-selected)" : "transparent",
                      transition: "background var(--dur-press) ease-out",
                    }}
                  >
                    <Icon size={21} aria-hidden />
                  </span>
                  {label}
                  {id === "threads" && priorityCount > 0 ? (
                    <span
                      className="tnum"
                      style={{
                        position: "absolute", top: 5, right: "calc(50% - 24px)", minWidth: 16, height: 16,
                        borderRadius: 999, background: "var(--warning)", color: "var(--primary-foreground)",
                        fontSize: 10.5, fontWeight: 700, display: "inline-flex", alignItems: "center", justifyContent: "center",
                        padding: "0 4px",
                      }}
                    >
                      {priorityCount}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
