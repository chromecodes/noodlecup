import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { ProfileRecord, ThreadRecord } from "@noodlecup/domain";
import {
  buildSubagentForest, computeAccumulatedLimits, formatElapsedSince, formatRemainingPct,
  quotaRemainingTone, type SubagentThreadSummaryLike,
} from "@noodlecup/mobile-core";
import { Badge, Button, Card, ConfirmDialog, EmptyState } from "../components/ui/primitives.js";
import { rpc, errorText } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";

const TONE_VAR: Record<string, string> = { blue: "var(--chart-primary)", yellow: "var(--chart-warning)", red: "var(--chart-destructive)", muted: "var(--chart-muted)" };

interface SubagentsResponse { parent: unknown; subagents: Array<SubagentThreadSummaryLike & { title: string }> }

export function OverviewView({ client, connected, onOpenThread }: { client: RelayClient; connected: boolean; onOpenThread: (id: string) => void }) {
  const [profiles, setProfiles] = useState<ProfileRecord[] | null>(null);
  const [threads, setThreads] = useState<ThreadRecord[] | null>(null);
  const [subagents, setSubagents] = useState<Array<SubagentThreadSummaryLike & { title: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [stopTarget, setStopTarget] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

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

  if (!connected) return <EmptyState title="Host offline" body="Connect to your host over the E2EE relay to see quota and running agents." />;
  if (loading && !profiles) return <EmptyState title="Loading overview…" />;
  if (error) return <EmptyState title="Overview unavailable" body={error} action={<Button onClick={() => void load()}>Retry</Button>} />;

  const limits = computeAccumulatedLimits(profiles ?? [], now);
  const running = (threads ?? []).filter((t) => t.status === "running");
  const forest = buildSubagentForest(subagents);
  const renderNode = (node: { thread: SubagentThreadSummaryLike & { title: string }; depth: number; children: never[] }, indent: number): React.ReactNode => (
    <div key={node.thread.id} style={{ marginLeft: indent * 18, padding: "8px 0", borderTop: "1px solid var(--border)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
        <button type="button" onClick={() => onOpenThread(node.thread.id)} style={{ background: "none", border: "none", color: "var(--foreground)", fontSize: 15, fontWeight: 600, textAlign: "left", padding: 0, cursor: "pointer" }}>
          {node.thread.title || node.thread.id}
        </button>
        <Badge tone={node.thread.status === "running" ? "success" : "muted"}>{node.thread.status}</Badge>
      </div>
      <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
        {node.thread.harnessId ?? "—"} · {node.thread.model ?? "—"} · updated {formatElapsedSince(node.thread.updatedAt, now)} ago
      </div>
      {(node as { children: Array<{ thread: SubagentThreadSummaryLike & { title: string }; depth: number; children: never[] }> }).children.map((c) => renderNode(c as never, indent + 1))}
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>Overview</h2>
        <Button variant="ghost" onClick={() => void load()}><RefreshCw size={16} aria-hidden /> Refresh</Button>
      </div>

      <section aria-label="Quota limits">
        <h3 style={{ fontSize: 15, margin: "4px 0 8px" }}>Quota limits</h3>
        {limits.reportingProfileCount === 0 ? (
          <Card><EmptyState title="No quota reported" body="Profiles have not reported quota yet. Values stay honest — nothing is estimated here." /></Card>
        ) : (
          limits.windows.filter((w) => w.reportingCount > 0).map((w) => {
            const tone = quotaRemainingTone(w.leftPct);
            return (
              <Card key={w.windowKey} style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <strong>{w.title}</strong>
                  <span>{w.leftPct === null ? "—" : formatRemainingPct(w.leftPct)} left</span>
                </div>
                <div style={{ height: 10, borderRadius: 999, background: "var(--muted)", marginTop: 8, overflow: "hidden" }} role="progressbar" aria-valuenow={w.leftPct ?? undefined} aria-valuemin={0} aria-valuemax={100} aria-label={`${w.title} remaining`}>
                  <div style={{ height: "100%", width: `${w.leftPct ?? 0}%`, background: TONE_VAR[tone] }} />
                </div>
                <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6 }}>
                  {w.reportingCount} reporting · {w.resetCountdown ? `resets in ${w.resetCountdown}` : "reset —"}
                  {w.refreshLine ? ` · ${w.refreshLine}` : ""}
                </div>
              </Card>
            );
          })
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {(profiles ?? []).map((p) => (
            <div key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <div style={{ fontSize: 14 }}>
                <div style={{ fontWeight: 600 }}>{p.name}</div>
                <div style={{ color: "var(--muted-foreground)", fontSize: 12 }}>{p.accountLabel ?? p.planLabel ?? "—"} · {p.status}</div>
              </div>
              <Button variant="ghost" disabled={refreshingId === p.id} onClick={() => {
                setRefreshingId(p.id);
                void rpc(client, "POST", `/api/profiles/${encodeURIComponent(p.id)}/discover`).then(() => load()).catch((e) => setError(errorText(e))).finally(() => setRefreshingId(null));
              }}>
                {refreshingId === p.id ? "Refreshing…" : "Refresh quota"}
              </Button>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="Running agents">
        <h3 style={{ fontSize: 15, margin: "4px 0 8px" }}>Running agents</h3>
        {running.length === 0 && forest.length === 0 ? (
          <Card><EmptyState title="Nothing running" body="No agents are currently running on your host." /></Card>
        ) : (
          <Card>
            {running.map((t) => (
              <div key={t.id} style={{ padding: "8px 0", borderTop: "1px solid var(--border)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                  <button type="button" onClick={() => onOpenThread(t.id)} style={{ background: "none", border: "none", color: "var(--foreground)", fontSize: 15, fontWeight: 600, textAlign: "left", padding: 0, cursor: "pointer" }}>{t.title}</button>
                  <Badge tone="success">running</Badge>
                </div>
                <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
                  {t.harnessSessionId ? "" : ""}{t.model ?? "—"} · updated {formatElapsedSince(t.updatedAt, now)} ago
                </div>
                <Button variant="destructive" style={{ marginTop: 6 }} onClick={() => setStopTarget(t.id)}>Stop agent</Button>
              </div>
            ))}
            {forest.map((n) => renderNode(n as never, 0))}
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
