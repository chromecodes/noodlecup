import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, RefreshCw, Square, WifiOff } from "lucide-react";
import type { ProfileRecord, ThreadRecord } from "@noodlecup/domain";
import {
  buildSubagentForest, computeAccumulatedLimits, formatElapsedSince, formatRemainingPct,
  type SubagentThreadSummaryLike, type SubagentTreeNode,
} from "@noodlecup/mobile-core";
import { Badge, Button, Card, ConfirmDialog, ConnectionDot, EmptyState, IconButton, ListRow, QuotaRing, SectionLabel, SheetSelect, Skeleton, StackedQuotaBar, StatusDot, type BadgeTone } from "../components/ui/primitives.js";
import { rpc, errorText } from "../lib/rpc.js";
import { parseQuotaRefreshHours, quotaRefreshLabel, quotaRefreshOptions, type MobilePrefs } from "../lib/prefs.js";
import { collectPriorityThreads, PRIORITY_REASON_BADGE } from "../lib/priority.js";
import { quotaToneVar, weeklyRemainingSegments } from "../lib/quotaDisplay.js";
import type { RelayClient } from "../transport/relayClient.js";

interface SubagentsResponse { parent: unknown; subagents: Array<SubagentThreadSummaryLike & { title: string }> }

type AgentNode = SubagentTreeNode<SubagentThreadSummaryLike & { title: string }>;

/**
 * Wireframe v3 Overview — zero-friction order: Priority (inline, direct 1-tap)
 * → Weekly Quota Ring → Stacked Weekly Remaining bar (one refresh) → Running
 * agents. No session windows, no per-profile list, no global reroute banner.
 */
export function OverviewView({ client, connected, prefs, onPrefs, onOpenThread, pendingApprovalThreadIds, pendingQuestionThreadIds, errorThreadIds, onRefreshPriority, connectionDot }: {
  client: RelayClient; connected: boolean; prefs: MobilePrefs; onPrefs: (p: MobilePrefs) => void;
  onOpenThread: (id: string) => void;
  pendingApprovalThreadIds: ReadonlySet<string>; pendingQuestionThreadIds: ReadonlySet<string>;
  errorThreadIds: ReadonlySet<string>; onRefreshPriority: () => void;
  connectionDot?: { tone: BadgeTone; pulse: boolean; label: string; onClick: () => void };
}) {
  const [profiles, setProfiles] = useState<ProfileRecord[] | null>(null);
  const [threads, setThreads] = useState<ThreadRecord[] | null>(null);
  const [subagents, setSubagents] = useState<Array<SubagentThreadSummaryLike & { title: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [stopTarget, setStopTarget] = useState<string | null>(null);
  // Live clock: countdowns stay honest as time passes (30s tick, minute granularity).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const load = useCallback(async () => {
    if (!connected) return;
    setLoading(true); setError(null);
    try {
      const [p, t] = await Promise.all([
        rpc<ProfileRecord[]>(client, "GET", "/api/profiles"),
        rpc<ThreadRecord[]>(client, "GET", "/api/threads"),
      ]);
      setProfiles(Array.isArray(p) ? p : []);
      setThreads(Array.isArray(t) ? t : []);
      const running = (Array.isArray(t) ? t : []).filter((x) => x.status === "running");
      const kids: Array<SubagentThreadSummaryLike & { title: string }> = [];
      for (const parent of running.slice(0, 10)) {
        try {
          const r = await rpc<SubagentsResponse>(client, "GET", `/api/threads/${encodeURIComponent(parent.id)}/subagents`);
          for (const s of r.subagents ?? []) kids.push(s);
        } catch { /* per-parent subagents optional */ }
      }
      setSubagents(kids);
      // Keep App's failed-thread Priority set in sync with what we just fetched.
      onRefreshPriority();
    } catch (e) { setError(errorText(e)); }
    finally { setLoading(false); }
  }, [client, connected, onRefreshPriority]);

  useEffect(() => { void load(); }, [load]);

  const limits = useMemo(
    () => computeAccumulatedLimits(profiles ?? [], now),
    [profiles, now],
  );

  // Wireframe v3 #2: Priority renders INLINE here — approvals, pending questions,
  // failed threads — each row opens ThreadDetailView directly (zero extra hop).
  const priorityItems = useMemo(
    () => collectPriorityThreads(threads ?? [], pendingApprovalThreadIds, pendingQuestionThreadIds, errorThreadIds),
    [threads, pendingApprovalThreadIds, pendingQuestionThreadIds, errorThreadIds],
  );

  // Wireframe v3 #5: stacked segments show REMAINING % for weekly-reporting accounts only.
  const weeklySegments = useMemo(() => weeklyRemainingSegments(limits.weekly.entries), [limits]);

  if (!connected) return <EmptyState icon={<WifiOff size={30} aria-hidden />} title="Host offline" body="Connect to your host over the E2EE relay to see quota and running agents." />;
  if (loading && !profiles) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }} aria-label="Loading overview" role="status">
        <Card><Skeleton h={16} w="55%" /><Skeleton h={44} style={{ marginTop: 12 }} /><Skeleton h={12} style={{ marginTop: 10 }} /></Card>
        <Card><Skeleton h={16} w="40%" /><Skeleton h={44} style={{ marginTop: 12 }} /></Card>
        <Card><Skeleton h={16} w="48%" /><Skeleton h={64} style={{ marginTop: 12 }} /></Card>
      </div>
    );
  }
  if (error) return <EmptyState title="Overview unavailable" body={error} action={<Button onClick={() => void load()}>Retry</Button>} />;

  const running = (threads ?? []).filter((t) => t.status === "running");
  const forest = buildSubagentForest(subagents);
  const agentCount = running.length + forest.length;

  const weekly = limits.weekly;
  const countdownText = weekly.resetCountdown
    ? `resets in ${weekly.resetCountdown}`
    : prefs.quotaRefreshHours !== null
      ? `~${quotaRefreshLabel(prefs.quotaRefreshHours)} window (estimate)`
      : "reset —";

  const refreshAllQuota = async () => {
    setRefreshingAll(true);
    try {
      await Promise.allSettled(
        (profiles ?? []).map((p) => rpc(client, "POST", `/api/profiles/${encodeURIComponent(p.id)}/discover`)),
      );
      await load();
    } catch (e) { setError(errorText(e)); }
    finally { setRefreshingAll(false); }
  };

  const agentMeta = (t: { model?: string | null; harnessId?: string | null; updatedAt: number }): string =>
    `${t.harnessId ?? t.model ?? "—"} · updated ${formatElapsedSince(t.updatedAt, now)} ago`;

  const renderNode = (node: AgentNode, indent: number): React.ReactNode => (
    <div key={node.thread.id} style={{ marginLeft: indent > 0 ? 14 : 0, paddingLeft: indent > 0 ? 10 : 0, borderLeft: indent > 0 ? "2px solid var(--border-hairline)" : "none" }}>
      <ListRow
        title={node.thread.title || node.thread.id}
        subtitle={agentMeta(node.thread)}
        leading={<StatusDot tone={node.thread.status === "running" ? "success" : "muted"} pulse={node.thread.status === "running"} />}
        onClick={() => onOpenThread(node.thread.id)}
        trailing={<Badge tone={node.thread.status === "running" ? "success" : "muted"}>{node.thread.status}</Badge>}
      />
      {node.children.map((c) => renderNode(c, indent + 1))}
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0, overflowX: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
        <h2 style={{ margin: 0, fontSize: 20, letterSpacing: "-0.01em", flex: 1, minWidth: 0 }}>Overview</h2>
        <IconButton label="Refresh overview" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={17} aria-hidden style={loading ? { opacity: 0.5 } : undefined} />
        </IconButton>
        {connectionDot ? (
          <ConnectionDot
            tone={connectionDot.tone}
            pulse={connectionDot.pulse}
            label={connectionDot.label}
            onClick={connectionDot.onClick}
          />
        ) : null}
      </div>

      {priorityItems.length > 0 ? (
        <section aria-label="Priority">
          <SectionLabel right={<span className="tnum" style={{ fontSize: 11, color: "var(--subtle-foreground)" }}>{priorityItems.length}</span>}>Priority</SectionLabel>
          {priorityItems.map(({ thread, reason }) => (
            <button
              key={thread.id} type="button" onClick={() => onOpenThread(thread.id)}
              className="nc-press"
              style={{
                display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left",
                background: reason === "error" ? "var(--surface-destructive)" : "var(--surface-warning)",
                border: `1px solid ${reason === "error" ? "var(--surface-destructive-border)" : "var(--surface-warning-border)"}`,
                borderRadius: 14, padding: "12px 12px 12px 14px", color: "var(--foreground)", cursor: "pointer", marginBottom: 8,
              }}
            >
              <StatusDot tone={reason === "error" ? "destructive" : "warning"} pulse={false} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <span style={{ fontWeight: 600, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{thread.title}</span>
                  <Badge tone={PRIORITY_REASON_BADGE[reason]}>{reason}</Badge>
                </span>
                <span className="tnum" style={{ display: "block", fontSize: 12, color: "var(--muted-foreground)", marginTop: 3 }}>
                  {formatElapsedSince(thread.updatedAt, now)} ago · {thread.status}
                </span>
              </span>
              <ChevronRight size={16} aria-hidden style={{ color: "var(--subtle-foreground)", alignSelf: "center", flexShrink: 0 }} />
            </button>
          ))}
        </section>
      ) : null}

      {/* Wireframe v3 #4/#5: ONE weekly card — QuotaRing (weekly only, honest —) +
          live reset countdown + timeframe picker + stacked REMAINING bar with a
          single refresh that discovers/refreshes every profile. */}
      <section aria-label="Weekly quota">
        <Card>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <div style={{ flex: 1, fontSize: 14, fontWeight: 600 }}>Weekly quota</div>
            <IconButton
              label="Refresh all profiles now"
              size={40}
              disabled={refreshingAll}
              style={{ background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)", borderRadius: 10 }}
              onClick={() => void refreshAllQuota()}
            >
              <RefreshCw size={15} aria-hidden className={refreshingAll ? "nc-spin" : undefined} />
            </IconButton>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <QuotaRing leftPct={weekly.leftPct} toneVar={quotaToneVar(weekly.leftPct)} label="Weekly quota remaining" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="tnum" style={{ fontSize: 20, fontWeight: 700, letterSpacing: "-0.01em" }}>
                {weekly.leftPct === null ? "—" : `${formatRemainingPct(weekly.leftPct)} left`}
              </div>
              <div className="tnum" style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 2 }}>
                {weekly.reportingCount === 0
                  ? "No weekly quota reported yet — nothing is estimated here."
                  : `${weekly.reportingCount} reporting · ${countdownText}`}
              </div>
            </div>
          </div>
          <div style={{ marginTop: 10 }}>
            <SheetSelect
              label="Timeframe"
              value={prefs.quotaRefreshHours === null ? "" : String(prefs.quotaRefreshHours)}
              options={quotaRefreshOptions()}
              onChange={(v) => onPrefs({ ...prefs, quotaRefreshHours: parseQuotaRefreshHours(v) })}
            />
          </div>
          {weeklySegments.length > 0 ? (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Profiles · weekly remaining</div>
              <StackedQuotaBar segments={weeklySegments} />
            </div>
          ) : null}
        </Card>
      </section>

      <section aria-label="Running agents">
        <SectionLabel right={<span className="tnum" style={{ fontSize: 11, color: "var(--subtle-foreground)" }}>{agentCount}</span>}>Running agents</SectionLabel>
        {running.length === 0 && forest.length === 0 ? (
          <Card><EmptyState title="Nothing running" body="No agents are currently running on your host." /></Card>
        ) : (
          <Card style={{ padding: "4px 14px" }}>
            {running.map((t) => (
              <ListRow
                key={t.id}
                title={t.title}
                subtitle={agentMeta(t)}
                leading={<StatusDot tone="success" pulse />}
                onClick={() => onOpenThread(t.id)}
                trailing={
                  <Button
                    variant="destructive" style={{ minHeight: 40, padding: "8px 10px", fontSize: 13.5 }}
                    onClick={() => setStopTarget(t.id)}
                  >
                    <Square size={13} aria-hidden /> Stop
                  </Button>
                }
              />
            ))}
            {forest.map((n) => renderNode(n, 0))}
          </Card>
        )}
      </section>

      <ConfirmDialog
        open={stopTarget !== null}
        title="Stop this agent?"
        body="This cancels the running turn on the host. It is never queued or replayed while offline."
        confirmLabel="Stop agent" destructive
        onConfirm={() => { const id = stopTarget; setStopTarget(null); if (id) void rpc(client, "POST", `/api/threads/${encodeURIComponent(id)}/cancel`).then(() => load()).catch((e) => setError(errorText(e))); }}
        onCancel={() => setStopTarget(null)}
      />
    </div>
  );
}
