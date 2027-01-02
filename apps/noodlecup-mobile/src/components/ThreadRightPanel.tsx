import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Folder,
  GitFork,
  Globe,
  Minimize2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import type {
  BrowserTabInfo,
  CheckpointRecord,
  TerminalSessionRecord,
  ThreadRecord,
  ThreadStats,
} from "@noodlecup/domain";
import {
  RELAY_TOO_LARGE_MESSAGE,
  contextToneVar,
  formatBytes,
  formatCostUsd,
  formatShortTime,
  formatTokenCount,
  isRelayTooLargeError,
  normalizeSafeUrl,
  type ThreadContextInfo,
} from "../lib/threadHelpers.js";
import { copyText, errorText, rpc } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";
import {
  Badge,
  Banner,
  BottomSheet,
  Button,
  EmptyState,
  IconButton,
  Input,
  ListRow,
  ProgressBar,
  SectionLabel,
  SegmentedControl,
  StatusDot,
} from "./ui/primitives.js";

export type RightPanelTab = "info" | "subagents" | "browser" | "terminal" | "files";

const PANEL_TABS: ReadonlyArray<{ value: RightPanelTab; label: string }> = [
  { value: "info", label: "Info" },
  { value: "subagents", label: "Subagents" },
  { value: "browser", label: "Browser" },
  { value: "terminal", label: "Terminal" },
  { value: "files", label: "Files" },
];

function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function threadStatusTone(status: string | undefined): "success" | "warning" | "destructive" | "muted" {
  if (status === "running") return "success";
  if (status === "error") return "destructive";
  if (status === "idle") return "muted";
  return "warning";
}

function formatStatCellError(err: unknown): string {
  return isRelayTooLargeError(err) ? RELAY_TOO_LARGE_MESSAGE : errorText(err);
}

/* --- Info Tab ------------------------------------------------------------ */

function InfoTab({
  client,
  connected,
  thread,
  contextInfo,
  busy,
  onRegenerateTitle,
  onCompact,
  onResetWithHandoff,
  onResetClean,
  onForkLatest,
  hasForkTarget,
}: {
  client: RelayClient;
  connected: boolean;
  thread: ThreadRecord;
  contextInfo: ThreadContextInfo | null;
  busy: boolean;
  onRegenerateTitle: () => void;
  onCompact: () => void;
  onResetWithHandoff: () => void;
  onResetClean: () => void;
  onForkLatest: () => void;
  hasForkTarget: boolean;
}) {
  const [stats, setStats] = useState<ThreadStats | null>(null);
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!connected) return;
    setError(null);
    try {
      const [s, cp] = await Promise.all([
        rpc<ThreadStats>(client, "GET", `/api/threads/${encodeURIComponent(thread.id)}/stats`),
        rpc<CheckpointRecord[]>(client, "GET", `/api/threads/${encodeURIComponent(thread.id)}/checkpoints`).catch(() => [] as CheckpointRecord[]),
      ]);
      setStats(s ?? null);
      setCheckpoints(asArray<CheckpointRecord>(cp));
    } catch (e) {
      setError(formatStatCellError(e));
    }
  }, [client, connected, thread.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const usedPct = contextInfo?.usedPct ?? stats?.contextUsedPct ?? null;
  const usedTokens = contextInfo?.usedTokens ?? stats?.contextUsedTokens ?? null;
  const limitTokens = contextInfo?.limitTokens ?? stats?.contextLimitTokens ?? null;
  const estimated = contextInfo?.estimated === true;
  const pctLabel =
    usedPct !== null && Number.isFinite(usedPct)
      ? `${estimated ? "~" : ""}${Math.round(usedPct)}%`
      : "—";

  const statRows: ReadonlyArray<{ label: string; value: string }> = [
    { label: "Input tokens", value: formatTokenCount(stats?.inputTokens) },
    { label: "Output tokens", value: formatTokenCount(stats?.outputTokens) },
    { label: "Reasoning", value: formatTokenCount(stats?.reasoningTokens) },
    { label: "Cache read", value: formatTokenCount(stats?.cacheReadTokens) },
    { label: "Cache write", value: formatTokenCount(stats?.cacheWriteTokens) },
    { label: "Cost", value: formatCostUsd(stats?.costUsd) },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {error ? <Banner tone="destructive" role="alert">{error}</Banner> : null}

      {/* Context bar */}
      <div
        style={{
          borderRadius: 12,
          border: "1px solid var(--border-hairline)",
          background: "var(--surface-recessed)",
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, fontSize: 13 }}>
          <span style={{ color: "var(--muted-foreground)", fontWeight: 500 }}>Context window</span>
          <span className="tnum" style={{ fontWeight: 700, color: "var(--foreground)" }}>
            {formatTokenCount(usedTokens, estimated)} / {formatTokenCount(limitTokens)} ({pctLabel})
          </span>
        </div>
        <ProgressBar
          valuePct={usedPct !== null && Number.isFinite(usedPct) ? Math.min(100, Math.max(0, usedPct)) : null}
          toneVar={contextToneVar(usedPct)}
          label="Context window usage"
        />
        {estimated ? (
          <div style={{ fontSize: 11.5, color: "var(--subtle-foreground)" }}>
            ~ Estimated from thread events (exact count not reported by harness).
          </div>
        ) : null}
      </div>

      {/* Honest stats grid */}
      <div>
        <SectionLabel
          right={
            <button
              type="button"
              onClick={() => void load()}
              style={{
                background: "none",
                border: "none",
                color: "var(--muted-foreground)",
                fontSize: 11.5,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              <RefreshCw size={11} aria-hidden /> Refresh
            </button>
          }
        >
          Usage stats
        </SectionLabel>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 8,
          }}
        >
          {statRows.map((row) => (
            <div
              key={row.label}
              style={{
                borderRadius: 10,
                border: "1px solid var(--border-hairline)",
                background: "var(--surface-recessed)",
                padding: "8px 10px",
              }}
            >
              <div style={{ fontSize: 11, color: "var(--subtle-foreground)" }}>{row.label}</div>
              <div className="tnum" style={{ fontSize: 14, fontWeight: 700, color: "var(--foreground)", marginTop: 2 }}>
                {row.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Actions */}
      <div>
        <SectionLabel>Actions</SectionLabel>
        <div
          style={{
            borderRadius: 12,
            border: "1px solid var(--border-hairline)",
            background: "var(--surface-recessed)",
            padding: "0 10px",
          }}
        >
          <ListRow
            borderTop={false}
            title="Regenerate title"
            subtitle="Generate a concise title from the first message."
            leading={<Sparkles size={16} aria-hidden style={{ color: "var(--primary)" }} />}
            onClick={busy ? undefined : onRegenerateTitle}
          />
          <ListRow
            title="Compact context"
            subtitle="Summarize history in place."
            leading={<Minimize2 size={16} aria-hidden style={{ color: "var(--foreground)" }} />}
            onClick={busy ? undefined : onCompact}
          />
          <ListRow
            title="Reset with handoff"
            subtitle="Fresh session carrying a concise summary forward."
            leading={<ArrowLeftRight size={16} aria-hidden style={{ color: "var(--foreground)" }} />}
            onClick={busy ? undefined : onResetWithHandoff}
          />
          <ListRow
            title="Clean reset"
            subtitle="Fresh session without prior context."
            leading={<RotateCcw size={16} aria-hidden style={{ color: "var(--warning-text)" }} />}
            onClick={busy ? undefined : onResetClean}
          />
          {hasForkTarget ? (
            <ListRow
              title="Fork latest"
              subtitle="Branch a new thread from the latest reply."
              leading={<GitFork size={16} aria-hidden style={{ color: "var(--foreground)" }} />}
              onClick={busy ? undefined : onForkLatest}
            />
          ) : null}
        </div>
      </div>

      {/* Checkpoints */}
      <div>
        <SectionLabel>Checkpoints</SectionLabel>
        {checkpoints === null ? (
          <EmptyState title="Loading checkpoints…" />
        ) : checkpoints.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--subtle-foreground)", padding: "6px 2px" }}>
            No git checkpoints recorded for this thread.
          </div>
        ) : (
          <div
            style={{
              borderRadius: 12,
              border: "1px solid var(--border-hairline)",
              background: "var(--surface-recessed)",
              padding: "0 10px",
            }}
          >
            {checkpoints.map((cp, i) => (
              <ListRow
                key={cp.ref}
                borderTop={i > 0}
                title={`Turn ${cp.turn}`}
                subtitle={
                  <span className="nc-code tnum" style={{ fontSize: 11.5 }}>
                    {cp.treeHash.slice(0, 10)} · {formatShortTime(cp.createdAt)}
                  </span>
                }
              />
            ))}
          </div>
        )}
      </div>

      {/* Thread metadata */}
      <div className="tnum" style={{ fontSize: 12, color: "var(--subtle-foreground)", display: "flex", flexDirection: "column", gap: 3, padding: "2px 2px 0" }}>
        <div>Status: {thread.status}</div>
        <div>Model: {thread.model ?? "—"}</div>
        <div>Permission mode: {thread.permissionMode ?? "prompt"}</div>
        <div className="nc-code">ID: {thread.id}</div>
      </div>
    </div>
  );
}

/* --- Subagents Tab ------------------------------------------------------- */

function SubagentsTab({
  client,
  connected,
  threadId,
  onOpenThread,
}: {
  client: RelayClient;
  connected: boolean;
  threadId: string;
  onOpenThread: (id: string) => void;
}) {
  const [subagents, setSubagents] = useState<ThreadRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!connected) return;
    setError(null);
    try {
      const list = await rpc<ThreadRecord[]>(
        client,
        "GET",
        `/api/threads/${encodeURIComponent(threadId)}/subagents`,
      );
      setSubagents(asArray<ThreadRecord>(list));
    } catch (e) {
      setError(formatStatCellError(e));
    }
  }, [client, connected, threadId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <SectionLabel>Subagent threads</SectionLabel>
        <IconButton label="Refresh subagents" size={32} variant="ghost" onClick={() => void load()}>
          <RefreshCw size={14} aria-hidden />
        </IconButton>
      </div>
      {error ? <Banner tone="destructive" role="alert">{error}</Banner> : null}
      {subagents === null ? (
        <EmptyState title="Loading subagents…" />
      ) : subagents.length === 0 ? (
        <EmptyState title="No subagents" body="Spawned subagent threads for this conversation will appear here." />
      ) : (
        <div
          style={{
            borderRadius: 12,
            border: "1px solid var(--border-hairline)",
            background: "var(--surface-recessed)",
            padding: "0 10px",
          }}
        >
          {subagents.map((sub, i) => (
            <ListRow
              key={sub.id}
              borderTop={i > 0}
              leading={<StatusDot tone={threadStatusTone(sub.status)} pulse={sub.status === "running"} />}
              title={sub.title || "Subagent"}
              subtitle={
                <span className="tnum">
                  {[sub.model ?? "—", formatShortTime(sub.updatedAt)].join(" · ")}
                </span>
              }
              trailing={<ChevronRight size={15} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
              onClick={() => onOpenThread(sub.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/* --- Browser Tab --------------------------------------------------------- */

function BrowserTab({ client, connected }: { client: RelayClient; connected: boolean }) {
  const [tabs, setTabs] = useState<BrowserTabInfo[]>([]);
  const [urlInput, setUrlInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [networkOpen, setNetworkOpen] = useState(false);
  const [consoleLogs, setConsoleLogs] = useState<unknown[] | null>(null);
  const [networkErrors, setNetworkErrors] = useState<unknown[] | null>(null);

  const loadTabs = useCallback(async () => {
    if (!connected) return;
    setError(null);
    try {
      const res = await rpc<{ tabs?: BrowserTabInfo[] }>(client, "GET", "/api/browser/tabs");
      setTabs(asArray<BrowserTabInfo>(res?.tabs));
    } catch (e) {
      setError(formatStatCellError(e));
    }
  }, [client, connected]);

  useEffect(() => {
    void loadTabs();
  }, [loadTabs]);

  const loadConsole = useCallback(async () => {
    if (!connected) return;
    try {
      const res = await rpc<{ logs?: unknown[] }>(client, "GET", "/api/browser/console-logs?limit=50");
      setConsoleLogs(asArray(res?.logs));
    } catch (e) {
      setError(formatStatCellError(e));
    }
  }, [client, connected]);

  const loadNetwork = useCallback(async () => {
    if (!connected) return;
    try {
      const res = await rpc<{ errors?: unknown[] }>(client, "GET", "/api/browser/network-errors?limit=50");
      setNetworkErrors(asArray(res?.errors));
    } catch (e) {
      setError(formatStatCellError(e));
    }
  }, [client, connected]);

  const handleOpenUrl = async () => {
    const normalized = normalizeSafeUrl(urlInput);
    if (!normalized) {
      setError("Enter a valid http(s) URL.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const active = tabs.find((t) => t.active);
      if (active) {
        await rpc(client, "POST", "/api/browser/navigate", { tabId: active.id, url: normalized });
      } else {
        await rpc(client, "POST", "/api/browser/open", { url: normalized, newTab: true });
      }
      setUrlInput("");
      await loadTabs();
    } catch (e) {
      setError(formatStatCellError(e));
    } finally {
      setBusy(false);
    }
  };

  const handleNewTab = async () => {
    const normalized = normalizeSafeUrl(urlInput);
    if (!normalized) {
      setError("Enter a URL to open in a new tab.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await rpc(client, "POST", "/api/browser/open", { url: normalized, newTab: true });
      setUrlInput("");
      await loadTabs();
    } catch (e) {
      setError(formatStatCellError(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCloseTab = async (tabId: string) => {
    setBusy(true);
    setError(null);
    try {
      await rpc(client, "POST", "/api/browser/close", { tabId });
      await loadTabs();
    } catch (e) {
      setError(formatStatCellError(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleConsole = () => {
    const next = !consoleOpen;
    setConsoleOpen(next);
    if (next) void loadConsole();
  };

  const toggleNetwork = () => {
    const next = !networkOpen;
    setNetworkOpen(next);
    if (next) void loadNetwork();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {error ? <Banner tone="destructive" role="alert">{error}</Banner> : null}

      {/* URL bar */}
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <Input
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleOpenUrl();
            }
          }}
          placeholder="https://example.com"
          aria-label="Browser URL"
          style={{ flex: 1, minWidth: 0, minHeight: 40, fontSize: 13.5 }}
        />
        <Button
          variant="primary"
          disabled={busy || !urlInput.trim()}
          style={{ minHeight: 40, padding: "0 12px", fontSize: 13 }}
          onClick={() => void handleOpenUrl()}
        >
          Go
        </Button>
        <IconButton
          label="Open in new tab"
          size={40}
          variant="secondary"
          disabled={busy || !urlInput.trim()}
          onClick={() => void handleNewTab()}
        >
          <Plus size={15} aria-hidden />
        </IconButton>
      </div>

      {/* Tabs list */}
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <SectionLabel>Open tabs ({tabs.length})</SectionLabel>
          <IconButton label="Refresh tabs" size={30} variant="ghost" onClick={() => void loadTabs()}>
            <RefreshCw size={13} aria-hidden />
          </IconButton>
        </div>
        {tabs.length === 0 ? (
          <EmptyState title="No open browser tabs" body="Enter a URL above to open a live tab on the host." />
        ) : (
          <div
            style={{
              borderRadius: 12,
              border: "1px solid var(--border-hairline)",
              background: "var(--surface-recessed)",
              padding: "0 10px",
            }}
          >
            {tabs.map((tab, i) => (
              <ListRow
                key={tab.id}
                borderTop={i > 0}
                leading={<Globe size={15} aria-hidden style={{ color: tab.active ? "var(--primary)" : "var(--subtle-foreground)" }} />}
                title={
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span>{tab.title || tab.url}</span>
                    {tab.active ? <Badge tone="primary" style={{ fontSize: 10, padding: "1px 5px" }}>active</Badge> : null}
                  </span>
                }
                subtitle={<span className="nc-code" style={{ fontSize: 11 }}>{tab.url}</span>}
                trailing={
                  <IconButton label="Close tab" size={34} disabled={busy} onClick={() => void handleCloseTab(tab.id)}>
                    <X size={15} aria-hidden />
                  </IconButton>
                }
              />
            ))}
          </div>
        )}
      </div>

      {/* Collapsible Console logs */}
      <div style={{ borderRadius: 12, border: "1px solid var(--border-hairline)", background: "var(--surface-recessed)", overflow: "hidden" }}>
        <button
          type="button"
          onClick={toggleConsole}
          aria-expanded={consoleOpen}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            width: "100%",
            padding: "10px 12px",
            background: "none",
            border: "none",
            color: "var(--foreground)",
            fontSize: 13.5,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          <span>Console logs{consoleLogs ? ` (${consoleLogs.length})` : ""}</span>
          {consoleOpen ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
        </button>
        {consoleOpen ? (
          <div style={{ borderTop: "1px solid var(--border-hairline)", padding: 10, maxHeight: 200, overflowY: "auto" }}>
            {consoleLogs === null ? (
              <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>Loading…</div>
            ) : consoleLogs.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--subtle-foreground)" }}>No console logs captured.</div>
            ) : (
              consoleLogs.map((entry, idx) => (
                <pre
                  key={idx}
                  className="nc-code"
                  style={{
                    margin: idx > 0 ? "6px 0 0" : 0,
                    fontSize: 11.5,
                    color: "var(--muted-foreground)",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {typeof entry === "string" ? entry : JSON.stringify(entry)}
                </pre>
              ))
            )}
          </div>
        ) : null}
      </div>

      {/* Collapsible Network errors */}
      <div style={{ borderRadius: 12, border: "1px solid var(--border-hairline)", background: "var(--surface-recessed)", overflow: "hidden" }}>
        <button
          type="button"
          onClick={toggleNetwork}
          aria-expanded={networkOpen}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            width: "100%",
            padding: "10px 12px",
            background: "none",
            border: "none",
            color: "var(--foreground)",
            fontSize: 13.5,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          <span>Network errors{networkErrors ? ` (${networkErrors.length})` : ""}</span>
          {networkOpen ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
        </button>
        {networkOpen ? (
          <div style={{ borderTop: "1px solid var(--border-hairline)", padding: 10, maxHeight: 200, overflowY: "auto" }}>
            {networkErrors === null ? (
              <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>Loading…</div>
            ) : networkErrors.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--subtle-foreground)" }}>No network errors captured.</div>
            ) : (
              networkErrors.map((entry, idx) => (
                <pre
                  key={idx}
                  className="nc-code"
                  style={{
                    margin: idx > 0 ? "6px 0 0" : 0,
                    fontSize: 11.5,
                    color: "var(--destructive-text)",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {typeof entry === "string" ? entry : JSON.stringify(entry)}
                </pre>
              ))
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* --- Terminal Tab (polls ONLY while mounted & visible) ------------------- */

function TerminalTab({
  client,
  connected,
  thread,
}: {
  client: RelayClient;
  connected: boolean;
  thread: ThreadRecord;
}) {
  const [sessions, setSessions] = useState<TerminalSessionRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scrollback, setScrollback] = useState<string>("");
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const scrollRef = useRef<HTMLPreElement | null>(null);

  const loadSessions = useCallback(async () => {
    if (!connected) return;
    setError(null);
    try {
      const list = await rpc<TerminalSessionRecord[]>(client, "GET", "/api/terminals");
      const arr = asArray<TerminalSessionRecord>(list);
      setSessions(arr);
      setSelectedId((prev) => (prev && arr.some((s) => s.termId === prev) ? prev : arr[0]?.termId ?? null));
    } catch (e) {
      setError(formatStatCellError(e));
    }
  }, [client, connected]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const fetchScrollback = useCallback(async (termId: string) => {
    if (!connected) return;
    try {
      const res = await rpc<TerminalSessionRecord & { scrollback?: string }>(
        client,
        "GET",
        `/api/terminals/${encodeURIComponent(termId)}`,
      );
      setTooLarge(false);
      setScrollback(typeof res?.scrollback === "string" ? res.scrollback : "");
    } catch (e) {
      if (isRelayTooLargeError(e)) {
        setTooLarge(true);
        setError(RELAY_TOO_LARGE_MESSAGE);
      } else {
        setError(errorText(e));
      }
    }
  }, [client, connected]);

  // Poll every 2s ONLY while this TerminalTab component is mounted & visible.
  useEffect(() => {
    if (!connected || !selectedId) return;
    let stopped = false;
    void fetchScrollback(selectedId);
    const id = setInterval(() => {
      if (stopped || (typeof document !== "undefined" && document.hidden)) return;
      void fetchScrollback(selectedId);
    }, 2000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [connected, selectedId, fetchScrollback]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollback]);

  const handleCreate = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { threadId: thread.id };
      if (thread.projectId) body.projectId = thread.projectId;
      const created = await rpc<TerminalSessionRecord>(client, "POST", "/api/terminals", body);
      setSessions((prev) => [...prev, created]);
      setSelectedId(created.termId);
      setScrollback("");
      setTooLarge(false);
    } catch (e) {
      setError(formatStatCellError(e));
    } finally {
      setBusy(false);
    }
  };

  const handleClose = async (termId: string) => {
    setBusy(true);
    setError(null);
    try {
      await rpc(client, "DELETE", `/api/terminals/${encodeURIComponent(termId)}`);
      setSessions((prev) => {
        const next = prev.filter((s) => s.termId !== termId);
        setSelectedId((cur) => (cur === termId ? (next[0]?.termId ?? null) : cur));
        return next;
      });
    } catch (e) {
      setError(formatStatCellError(e));
    } finally {
      setBusy(false);
    }
  };

  const sendInput = async (data: string) => {
    if (!selectedId) return;
    setError(null);
    try {
      await rpc(client, "POST", `/api/terminals/${encodeURIComponent(selectedId)}/input`, { data });
      setTimeout(() => { void fetchScrollback(selectedId); }, 180);
    } catch (e) {
      setError(formatStatCellError(e));
    }
  };

  const handleSendCommand = () => {
    if (!selectedId) return;
    const text = command;
    setCommand("");
    void sendInput(`${text}\n`);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {error ? <Banner tone="destructive" role="alert">{error}</Banner> : null}

      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Button
          variant="secondary"
          disabled={busy || !connected}
          style={{ minHeight: 36, padding: "4px 12px", fontSize: 12.5 }}
          onClick={() => void handleCreate()}
        >
          <Plus size={14} aria-hidden /> New terminal
        </Button>
        {sessions.map((s) => {
          const active = s.termId === selectedId;
          return (
            <div
              key={s.termId}
              style={{
                display: "inline-flex",
                alignItems: "center",
                borderRadius: 999,
                border: `1px solid ${active ? "var(--surface-selected-border)" : "var(--border)"}`,
                background: active ? "var(--surface-selected)" : "var(--surface-recessed)",
                overflow: "hidden",
              }}
            >
              <button
                type="button"
                onClick={() => setSelectedId(s.termId)}
                style={{
                  background: "none",
                  border: "none",
                  color: active ? "var(--primary)" : "var(--muted-foreground)",
                  padding: "5px 8px 5px 10px",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <TerminalIcon size={12} aria-hidden />
                <span className="nc-code">{s.termId.slice(0, 6)}</span>
              </button>
              <button
                type="button"
                aria-label="Close terminal"
                onClick={() => void handleClose(s.termId)}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--subtle-foreground)",
                  padding: "5px 8px 5px 2px",
                  cursor: "pointer",
                  display: "inline-flex",
                }}
              >
                <Trash2 size={12} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>

      {!selectedId ? (
        <EmptyState
          title="No active terminals"
          body="Tap New terminal above to start a detached shell session on the host."
        />
      ) : (
        <>
          <pre
            ref={scrollRef}
            className="nc-code"
            style={{
              margin: 0,
              minHeight: 220,
              maxHeight: "42dvh",
              overflowY: "auto",
              overflowX: "auto",
              borderRadius: 12,
              border: "1px solid var(--border-hairline)",
              background: "var(--surface-recessed)",
              padding: 10,
              fontSize: 11.5,
              lineHeight: 1.45,
              color: "var(--foreground)",
              whiteSpace: "pre",
            }}
          >
            {tooLarge ? RELAY_TOO_LARGE_MESSAGE : scrollback || "(no output yet)"}
          </pre>

          {/* Quick keys */}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Button
              variant="secondary"
              style={{ minHeight: 32, padding: "2px 10px", fontSize: 12 }}
              onClick={() => void sendInput("\x03")}
            >
              Ctrl+C
            </Button>
            <Button
              variant="secondary"
              style={{ minHeight: 32, padding: "2px 10px", fontSize: 12 }}
              onClick={() => void sendInput("\x0c")}
            >
              Clear
            </Button>
            <Button
              variant="secondary"
              style={{ minHeight: 32, padding: "2px 10px", fontSize: 12 }}
              onClick={() => void sendInput("\n")}
            >
              Enter
            </Button>
          </div>

          {/* Command input */}
          <div style={{ display: "flex", gap: 6 }}>
            <Input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSendCommand();
                }
              }}
              placeholder="Run command…"
              aria-label="Terminal command"
              className="nc-code"
              style={{ flex: 1, minWidth: 0, minHeight: 40, fontSize: 13 }}
            />
            <Button variant="primary" style={{ minHeight: 40, padding: "0 14px", fontSize: 13 }} onClick={handleSendCommand}>
              Run
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/* --- Files Tab ----------------------------------------------------------- */

interface FilePreviewData {
  path: string;
  content: string;
  bytes: number;
  sizeBytes: number;
}

function FilesTab({
  client,
  connected,
  projectId,
}: {
  client: RelayClient;
  connected: boolean;
  projectId: string | null;
}) {
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<string[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<FilePreviewData | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadFiles = useCallback(async (search: string) => {
    if (!connected || !projectId) return;
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: "150" });
      if (search.trim()) qs.set("q", search.trim());
      const res = await rpc<{ files?: string[]; truncated?: boolean }>(
        client,
        "GET",
        `/api/projects/${encodeURIComponent(projectId)}/files?${qs.toString()}`,
      );
      setFiles(asArray<string>(res?.files));
      setTruncated(res?.truncated === true);
    } catch (e) {
      setError(formatStatCellError(e));
    }
  }, [client, connected, projectId]);

  useEffect(() => {
    if (!projectId) return;
    const t = setTimeout(() => { void loadFiles(query); }, query ? 180 : 0);
    return () => clearTimeout(t);
  }, [projectId, query, loadFiles]);

  const openFile = async (relPath: string) => {
    if (!projectId) return;
    setSelectedPath(relPath);
    setPreview(null);
    setLoadingFile(true);
    setError(null);
    try {
      const res = await rpc<FilePreviewData>(
        client,
        "GET",
        `/api/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(relPath)}`,
      );
      setPreview(res);
    } catch (e) {
      setError(formatStatCellError(e));
    } finally {
      setLoadingFile(false);
    }
  };

  if (!projectId) {
    return (
      <EmptyState
        icon={<Folder size={24} aria-hidden />}
        title="No project attached to this thread"
        body="Create a thread attached to a project to browse and preview files."
      />
    );
  }

  if (selectedPath) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Button
            variant="secondary"
            style={{ minHeight: 34, padding: "4px 10px", fontSize: 12.5 }}
            onClick={() => { setSelectedPath(null); setPreview(null); setError(null); }}
          >
            Back to files
          </Button>
          {preview ? (
            <Button
              variant="secondary"
              style={{ minHeight: 34, padding: "4px 10px", fontSize: 12.5 }}
              onClick={() => {
                void copyText(preview.content).then((ok) => {
                  if (!ok) return;
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                });
              }}
            >
              {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
              {copied ? "Copied" : "Copy"}
            </Button>
          ) : null}
        </div>
        <div className="nc-code" style={{ fontSize: 12, color: "var(--muted-foreground)", wordBreak: "break-all" }}>
          {selectedPath}
          {preview ? ` · ${formatBytes(preview.sizeBytes)}` : ""}
        </div>
        {error ? <Banner tone="destructive" role="alert">{error}</Banner> : null}
        {loadingFile ? (
          <EmptyState title="Loading file…" />
        ) : preview ? (
          <pre
            className="nc-code"
            style={{
              margin: 0,
              maxHeight: "62dvh",
              overflow: "auto",
              borderRadius: 12,
              border: "1px solid var(--border-hairline)",
              background: "var(--surface-recessed)",
              padding: 10,
              fontSize: 11.5,
              lineHeight: 1.45,
              color: "var(--foreground)",
              whiteSpace: "pre",
            }}
          >
            {preview.content}
          </pre>
        ) : null}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ position: "relative" }}>
        <Search
          size={14}
          aria-hidden
          style={{
            position: "absolute",
            left: 11,
            top: "50%",
            transform: "translateY(-50%)",
            color: "var(--subtle-foreground)",
            pointerEvents: "none",
          }}
        />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter project files…"
          aria-label="Filter project files"
          style={{ paddingLeft: 32, minHeight: 40, fontSize: 13.5 }}
        />
      </div>
      {error ? <Banner tone="destructive" role="alert">{error}</Banner> : null}
      {files === null ? (
        <EmptyState title="Loading files…" />
      ) : files.length === 0 ? (
        <EmptyState title="No matching files" />
      ) : (
        <div
          style={{
            borderRadius: 12,
            border: "1px solid var(--border-hairline)",
            background: "var(--surface-recessed)",
            padding: "0 10px",
          }}
        >
          {files.map((relPath, i) => (
            <ListRow
              key={relPath}
              borderTop={i > 0}
              leading={<FileText size={14} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
              title={
                <span className="nc-code" style={{ fontSize: 12.5, wordBreak: "break-all" }}>
                  {relPath}
                </span>
              }
              onClick={() => void openFile(relPath)}
            />
          ))}
          {truncated ? (
            <div style={{ fontSize: 11.5, color: "var(--subtle-foreground)", padding: "8px 2px", borderTop: "1px solid var(--border-hairline)" }}>
              List truncated — type to narrow results.
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

/* --- Main Right-Panel Drawer --------------------------------------------- */

export interface ThreadRightPanelProps {
  client: RelayClient;
  connected: boolean;
  thread: ThreadRecord;
  contextInfo: ThreadContextInfo | null;
  initialTab?: RightPanelTab;
  busy: boolean;
  hasForkTarget: boolean;
  onRegenerateTitle: () => void;
  onCompact: () => void;
  onResetWithHandoff: () => void;
  onResetClean: () => void;
  onForkLatest: () => void;
  onOpenThread: (id: string) => void;
  onClose: () => void;
}

export function ThreadRightPanel({
  client,
  connected,
  thread,
  contextInfo,
  initialTab = "info",
  busy,
  hasForkTarget,
  onRegenerateTitle,
  onCompact,
  onResetWithHandoff,
  onResetClean,
  onForkLatest,
  onOpenThread,
  onClose,
}: ThreadRightPanelProps) {
  const [activeTab, setActiveTab] = useState<RightPanelTab>(initialTab);

  return (
    <BottomSheet title="Thread panel" onClose={onClose} maxHeight="94dvh">
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ overflowX: "auto" }}>
          <SegmentedControl
            options={PANEL_TABS}
            value={activeTab}
            onChange={setActiveTab}
            ariaLabel="Thread panel tabs"
          />
        </div>

        {activeTab === "info" ? (
          <InfoTab
            client={client}
            connected={connected}
            thread={thread}
            contextInfo={contextInfo}
            busy={busy}
            onRegenerateTitle={() => { onRegenerateTitle(); }}
            onCompact={() => { onCompact(); }}
            onResetWithHandoff={() => { onResetWithHandoff(); }}
            onResetClean={() => { onResetClean(); }}
            onForkLatest={() => { onForkLatest(); }}
            hasForkTarget={hasForkTarget}
          />
        ) : activeTab === "subagents" ? (
          <SubagentsTab
            client={client}
            connected={connected}
            threadId={thread.id}
            onOpenThread={(id) => { onClose(); onOpenThread(id); }}
          />
        ) : activeTab === "browser" ? (
          <BrowserTab client={client} connected={connected} />
        ) : activeTab === "terminal" ? (
          <TerminalTab client={client} connected={connected} thread={thread} />
        ) : (
          <FilesTab client={client} connected={connected} projectId={thread.projectId ?? null} />
        )}
      </div>
    </BottomSheet>
  );
}
