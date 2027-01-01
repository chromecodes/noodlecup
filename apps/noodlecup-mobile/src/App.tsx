import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BellRing, ChevronRight, Gauge, MessagesSquare, NotebookPen, Settings } from "lucide-react";
import { RelayClient, type RelayConnectionState } from "./transport/relayClient.js";
import { PairScreen } from "./components/PairScreen.js";
import { Badge, StatusDot, type BadgeTone } from "./components/ui/primitives.js";
import { OverviewView } from "./modules/OverviewView.js";
import { ThreadsView } from "./modules/ThreadsView.js";
import { ThreadDetailView } from "./modules/ThreadDetailView.js";
import { NotesView } from "./modules/NotesView.js";
import { SettingsView } from "./modules/SettingsView.js";
import { loadPrefs, savePrefs, type MobilePrefs } from "./lib/prefs.js";
import { errorText } from "./lib/rpc.js";
import { relayHostLabel } from "./lib/format.js";

type Tab = "overview" | "threads" | "notes" | "settings";

const STATE_LABEL: Record<RelayConnectionState, string> = {
  unpaired: "Unpaired", connecting: "Connecting…", handshaking: "Handshaking…",
  connected: "Connected (E2EE)", reconnecting: "Reconnecting…", host_offline: "Host offline",
  revoked: "Revoked", error: "Connection error",
};

function stateTone(state: RelayConnectionState): BadgeTone {
  if (state === "connected") return "success";
  if (state === "error" || state === "revoked") return "destructive";
  return "warning";
}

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
        <PairScreen
          onPair={handlePair}
          busy={pairBusy}
          revoked={state === "revoked"}
          error={pairError ?? client.lastError}
        />
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100dvh", fontSize, background: "var(--canvas)" }}>
      <header
        style={{
          display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
          padding: "calc(12px + env(safe-area-inset-top)) 16px 10px",
          borderBottom: "1px solid var(--border-hairline)",
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 17, letterSpacing: "-0.01em" }}>Noodlecup Mobile</div>
          <div className="tnum" style={{ fontSize: 12, color: "var(--subtle-foreground)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {relayHostLabel(client.relayUrl)}
          </div>
        </div>
        <Badge tone={stateTone(state)}>
          <StatusDot tone={stateTone(state)} pulse={connected} />
          {STATE_LABEL[state]}
        </Badge>
      </header>

      {connected && approvalCount > 0 && prefs.approvalBannerPersist ? (
        <button
          type="button"
          className="nc-press"
          onClick={() => { setTab("threads"); setOpenThreadId(null); }}
          style={{
            display: "flex", alignItems: "center", gap: 10, margin: "10px 16px 0", padding: "11px 12px",
            borderRadius: 14, background: "var(--surface-warning)", border: "1px solid var(--surface-warning-border)",
            color: "var(--warning-text)", fontWeight: 600, fontSize: 14, textAlign: "left", cursor: "pointer",
          }}
        >
          <BellRing size={18} aria-hidden style={{ flexShrink: 0 }} />
          <span className="tnum" style={{ flex: 1 }}>
            {approvalCount} thread{approvalCount > 1 ? "s" : ""} need{approvalCount > 1 ? "" : "s"} approval — tap to review
          </span>
          <ChevronRight size={16} aria-hidden style={{ flexShrink: 0, opacity: 0.7 }} />
        </button>
      ) : null}

      <main style={{ flex: 1, overflowY: "auto", padding: 16, paddingBottom: prefs.density === "compact" ? 8 : 16 }}>
        <div key={openThreadId ?? tab} className="nc-view-in" style={{ height: "100%" }}>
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
        </div>
      </main>

      {!openThreadId ? (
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
                  {id === "threads" && approvalCount > 0 ? (
                    <span
                      className="tnum"
                      style={{
                        position: "absolute", top: 5, right: "calc(50% - 24px)", minWidth: 16, height: 16,
                        borderRadius: 999, background: "var(--warning)", color: "var(--primary-foreground)",
                        fontSize: 10.5, fontWeight: 700, display: "inline-flex", alignItems: "center", justifyContent: "center",
                        padding: "0 4px",
                      }}
                    >
                      {approvalCount}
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
