import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Gauge, MessagesSquare, NotebookPen, Settings } from "lucide-react";
import { RelayClient, type RelayConnectionState } from "./transport/relayClient.js";
import { PairScreen } from "./components/PairScreen.js";
import { Badge } from "./components/ui/primitives.js";
import { OverviewView } from "./modules/OverviewView.js";
import { ThreadsView } from "./modules/ThreadsView.js";
import { ThreadDetailView } from "./modules/ThreadDetailView.js";
import { NotesView } from "./modules/NotesView.js";
import { SettingsView } from "./modules/SettingsView.js";
import { loadPrefs, savePrefs, type MobilePrefs } from "./lib/prefs.js";
import { errorText } from "./lib/rpc.js";

type Tab = "overview" | "threads" | "notes" | "settings";

const STATE_LABEL: Record<RelayConnectionState, string> = {
  unpaired: "Unpaired", connecting: "Connecting…", handshaking: "Handshaking…",
  connected: "Connected (E2EE)", reconnecting: "Reconnecting…", host_offline: "Host offline",
  revoked: "Revoked", error: "Connection error",
};

export function App() {
  const clientRef = useRef<RelayClient | null>(null);
  if (!clientRef.current) clientRef.current = new RelayClient();
  const client = clientRef.current;

  const [state, setState] = useState<RelayConnectionState>(client.state);
  const [tab, setTab] = useState<Tab>("overview");
  const [openThreadId, setOpenThreadId] = useState<string | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState<ReadonlySet<string>>(new Set());
  const [prefs, setPrefs] = useState<MobilePrefs>(() => loadPrefs());
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  useEffect(() => {
    const offStatus = client.onStatus(setState);
    const offEvent = client.onEvent((e) => {
      if (/permission/i.test(e.kind) && e.threadId) {
        setPendingApprovals((prev) => new Set(prev).add(e.threadId as string));
      }
    });
    // Pair-once-forever: restore + reconnect without any re-scan.
    if (client.isPaired) void client.connect().catch(() => undefined);
    return () => { offStatus(); offEvent(); };
  }, [client]);

  const connected = state === "connected";
  const showPair = state === "unpaired" || state === "revoked" || (!client.isPaired && state !== "connecting" && state !== "handshaking");

  const applyPrefs = useCallback((p: MobilePrefs) => { setPrefs(p); savePrefs(p); }, []);

  const handlePair = useCallback(async (link: string) => {
    setPairBusy(true); setPairError(null);
    try { await client.pair(link); }
    catch (e) { setPairError(errorText(e)); throw e; }
    finally { setPairBusy(false); }
  }, [client]);

  const approvalCount = pendingApprovals.size;
  const fontSize = prefs.fontScale === "large" ? 17 : 15;

  const tabs = useMemo(() => [
    { id: "overview" as Tab, label: "Overview", icon: Gauge },
    { id: "threads" as Tab, label: "Threads", icon: MessagesSquare },
    { id: "notes" as Tab, label: "Notes", icon: NotebookPen },
    { id: "settings" as Tab, label: "Settings", icon: Settings },
  ], []);

  if (showPair) {
    return (
      <div style={{ minHeight: "100dvh", fontSize }}>
        <PairScreen onPair={handlePair} busy={pairBusy} revoked={state === "revoked"} />
        {pairError ? <p role="alert" style={{ color: "var(--destructive-text)", textAlign: "center" }}>{pairError}</p> : null}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100dvh", fontSize, background: "var(--canvas)" }}>
      <header
        style={{
          display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
          padding: "calc(10px + env(safe-area-inset-top)) 16px 8px", borderBottom: "1px solid var(--border)",
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 17 }}>Noodlecup Mobile</div>
          <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{client.relayUrl ?? "—"}</div>
        </div>
        <Badge tone={connected ? "success" : state === "error" ? "destructive" : "warning"}>
          {STATE_LABEL[state]}
        </Badge>
      </header>

      {connected && approvalCount > 0 && prefs.approvalBannerPersist ? (
        <button
          type="button" className="nc-touch"
          onClick={() => { setTab("threads"); setOpenThreadId(null); }}
          style={{ margin: "10px 16px 0", borderRadius: 10, background: "var(--surface-warning)", border: "1px solid var(--surface-warning-border)", color: "var(--warning-text)", fontWeight: 700, fontSize: 14, cursor: "pointer" }}
        >
          {approvalCount} thread{approvalCount > 1 ? "s" : ""} need approval — tap to review
        </button>
      ) : null}

      <main style={{ flex: 1, overflowY: "auto", padding: 16, paddingBottom: prefs.density === "compact" ? 8 : 16 }}>
        {openThreadId ? (
          <ThreadDetailView
            client={client} connected={connected} threadId={openThreadId} prefs={prefs}
            onBack={() => setOpenThreadId(null)}
            onEvent={(e) => { if (e.threadId) setPendingApprovals((prev) => { const n = new Set(prev); n.delete(e.threadId as string); return n; }); }}
          />
        ) : tab === "overview" ? (
          <OverviewView client={client} connected={connected} onOpenThread={(id) => setOpenThreadId(id)} />
        ) : tab === "threads" ? (
          <ThreadsView client={client} connected={connected} pendingApprovalThreadIds={pendingApprovals} onOpenThread={(id) => setOpenThreadId(id)} />
        ) : tab === "notes" ? (
          <NotesView client={client} connected={connected} />
        ) : (
          <SettingsView client={client} prefs={prefs} onPrefs={applyPrefs} onUnpaired={() => { setOpenThreadId(null); setTab("overview"); setPendingApprovals(new Set()); }} />
        )}
      </main>

      {!openThreadId ? (
        <nav
          aria-label="Primary"
          style={{
            display: "flex", borderTop: "1px solid var(--border)", background: "var(--card)",
            paddingBottom: "env(safe-area-inset-bottom)",
          }}
        >
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id} type="button" aria-current={tab === id ? "page" : undefined}
              onClick={() => setTab(id)}
              className="nc-touch"
              style={{
                flex: 1, background: "none", border: "none", cursor: "pointer", minHeight: 56,
                color: tab === id ? "var(--primary)" : "var(--muted-foreground)",
                display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, fontSize: 12, fontWeight: 600,
              }}
            >
              <Icon size={22} aria-hidden />
              {label}
              {id === "threads" && approvalCount > 0 ? <Badge tone="warning">{approvalCount}</Badge> : null}
            </button>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
