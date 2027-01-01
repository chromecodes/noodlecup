import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Cpu, RefreshCw, Square, WifiOff } from "lucide-react";
import type { ProfileRecord, ThreadRecord } from "@noodlecup/domain";
import {
  buildSubagentForest, computeAccumulatedLimits, formatElapsedSince, formatRemainingPct,
  formatResetCountdown, quotaRemainingTone, type SubagentThreadSummaryLike, type SubagentTreeNode,
} from "@noodlecup/mobile-core";
import { Badge, Button, Card, ConfirmDialog, EmptyState, IconButton, ListRow, ProgressBar, SectionLabel, SheetSelect, Skeleton, StackedQuotaBar, StatusDot } from "../components/ui/primitives.js";
import { rpc, errorText } from "../lib/rpc.js";
import { parseQuotaRefreshHours, quotaRefreshLabel, quotaRefreshOptions, type MobilePrefs } from "../lib/prefs.js";
import type { RelayClient } from "../transport/relayClient.js";

const TONE_VAR: Record<string, string> = { blue: "var(--chart-primary)", yellow: "var(--chart-warning)", red: "var(--chart-destructive)", muted: "var(--chart-muted)" };

interface SubagentsResponse { parent: unknown; subagents: Array<SubagentThreadSummaryLike & { title: string }> }

type AgentNode = SubagentTreeNode<SubagentThreadSummaryLike & { title: string }>;

export function OverviewView({ client, connected, prefs, onPrefs, onOpenThread }: {
  client: RelayClient; connected: boolean; prefs: MobilePrefs; onPrefs: (p: MobilePrefs) => void; onOpenThread: (id: string) => void;
}) {
  const [profiles, setProfiles] = useState<ProfileRecord[] | null>(null);
  const [threads, setThreads] = useState<ThreadRecord[] | null>(null);
  const [subagents, setSubagents] = useState<Array<SubagentThreadSummaryLike & { title: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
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
    } catch (e) { setError(errorText(e)); }
    finally { setLoading(false); }
  }, [client, connected]);

  useEffect(() => { void load(); }, [load]);

  const limits = useMemo(
    () => computeAccumulatedLimits(profiles ?? [], now),
    [profiles, now],
  );
  // Decision 7: live countdown from the soonest real window reset timestamp — never a fixed literal.
  const soonestResetMs = useMemo(() => {
    let soonest: number | null = null;
    for (const w of limits.windows) {
      if (w.reportingCount === 0 || !w.nextResetAt) continue;
      const ms = Date.parse(w.nextResetAt);
      if (Number.isFinite(ms) && (soonest === null || ms < soonest)) soonest = ms;
    }
    return soonest;
  }, [limits]);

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

  const resetCountdown = soonestResetMs !== null
    ? formatResetCountdown(new Date(soonestResetMs).toISOString(), now)
    : null;
  const refreshing = refreshingAll || refreshingId !== null;
  const countdownText = resetCountdown !== null
    ? `resets in ${resetCountdown}`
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
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: 20, letterSpacing: "-0.01em" }}>Overview</h2>
        <IconButton label="Refresh overview" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={17} aria-hidden style={loading ? { opacity: 0.5 } : undefined} />
        </IconButton>
      </div>

      {/* host status hero strip — derived counts only, never fabricated */}
      <Card style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px" }}>
        <StatusDot tone="success" pulse />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>Host online — E2EE relay</div>
          <div className="tnum" style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 1 }}>
            {agentCount === 0 ? "All quiet — nothing running" : `${agentCount} agent${agentCount > 1 ? "s" : ""} running · ${limits.reportingProfileCount} profile${limits.reportingProfileCount === 1 ? "" : "s"} reporting quota`}
          </div>
        </div>
        <Activity size={18} aria-hidden style={{ color: "var(--subtle-foreground)", flexShrink: 0 }} />
      </Card>

      <section aria-label="Quota limits">
        <SectionLabel>Quota limits</SectionLabel>
        {/* Decision 7: refresh tile — live countdown, spinner while discovering, honest timeframe pref */}
        <Card style={{ marginBottom: 10, padding: "12px 14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <IconButton
              label="Refresh quota now"
              size={40}
              disabled={refreshing}
              style={{ background: "var(--surface-recessed)", border: "1px solid var(--border-hairline)", borderRadius: 10 }}
              onClick={() => void refreshAllQuota()}
            >
              <RefreshCw size={15} aria-hidden className={refreshing ? "nc-spin" : undefined} />
            </IconButton>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>Quota refresh</div>
              <div className="tnum" style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 1 }}>{countdownText}</div>
            </div>
            <div style={{ width: 148, flexShrink: 0 }}>
              <SheetSelect
                label="Timeframe"
                value={prefs.quotaRefreshHours === null ? "" : String(prefs.quotaRefreshHours)}
                options={quotaRefreshOptions()}
                onChange={(v) => onPrefs({ ...prefs, quotaRefreshHours: parseQuotaRefreshHours(v) })}
              />
            </div>
          </div>
        </Card>
        {limits.reportingProfileCount === 0 ? (
          <Card><EmptyState title="No quota reported" body="Profiles have not reported quota yet. Values stay honest — nothing is estimated here." /></Card>
        ) : (
          limits.windows.filter((w) => w.reportingCount > 0).map((w) => {
            const tone = quotaRemainingTone(w.leftPct);
            return (
              <Card key={w.windowKey} style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                  <strong style={{ fontSize: 15 }}>{w.title}</strong>
                  <span className="tnum" style={{ fontSize: 15, fontWeight: 700, color: tone === "muted" ? "var(--muted-foreground)" : "var(--foreground)" }}>
                    {w.leftPct === null ? "—" : formatRemainingPct(w.leftPct)} left
                  </span>
                </div>
                <div style={{ marginTop: 8 }}>
                  <ProgressBar valuePct={w.leftPct} toneVar={TONE_VAR[tone] ?? "var(--chart-muted)"} label={`${w.title} remaining`} />
                </div>
                <div className="tnum" style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 7 }}>
                  {w.reportingCount} reporting · {w.resetCountdown ? `resets in ${w.resetCountdown}` : "reset —"}
                  {w.refreshLine ? ` · ${w.refreshLine}` : ""}
                </div>
              </Card>
            );
          })
        )}
        {/* Decision 7: stacked Profiles quota overview above the per-profile rows */}
        {limits.accounts.length > 0 ? (
          <Card style={{ marginTop: 10 }}>
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 9 }}>Profiles · pooled quota</div>
            <StackedQuotaBar
              segments={limits.accounts.map((a) => ({
                label: `${a.profileName} · ${a.windowLabel ?? a.windowId}`,
                usedPct: a.usedPct,
                toneVar: TONE_VAR[quotaRemainingTone(a.leftPct)] ?? "var(--chart-muted)",
              }))}
            />
          </Card>
        ) : null}
        {(profiles ?? []).length > 0 ? (
          <Card style={{ marginTop: 10, padding: "4px 14px" }}>
            {(profiles ?? []).map((p) => (
              <ListRow
                key={p.id}
                title={p.name}
                subtitle={`${p.accountLabel ?? p.planLabel ?? "—"} · ${p.status}`}
                leading={<Cpu size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />}
                trailing={
                  <Button
                    variant="ghost" disabled={refreshingId === p.id}
                    style={{ minHeight: 40, padding: "8px 10px", fontSize: 13.5 }}
                    onClick={() => {
                      setRefreshingId(p.id);
                      void rpc(client, "POST", `/api/profiles/${encodeURIComponent(p.id)}/discover`).then(() => load()).catch((e) => setError(errorText(e))).finally(() => setRefreshingId(null));
                    }}
                  >
                    <RefreshCw size={13} aria-hidden className={refreshingId === p.id ? "nc-spin" : undefined} /> {refreshingId === p.id ? "Refreshing…" : "Refresh"}
                  </Button>
                }
              />
            ))}
          </Card>
        ) : null}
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
