import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, Plus, Search, WifiOff } from "lucide-react";
import type { ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import {
  filterThreads, formatElapsedSince, groupThreadsForMobileInbox, isThreadUnread, threadStatusTone,
} from "@noodlecup/mobile-core";
import { Badge, BottomSheet, Button, Card, EmptyState, IconButton, Input, SectionLabel, SegmentedControl, SheetSelect, Skeleton, StatusDot } from "../components/ui/primitives.js";
import { rpc, errorText } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";
import type { ThreadFilter } from "@noodlecup/mobile-core";

const TONE_BADGE: Record<string, "success" | "destructive" | "muted" | "warning"> = {
  running: "success", error: "destructive", idle: "muted", muted: "muted",
};
const DOT_TONE: Record<string, "success" | "destructive" | "muted" | "warning"> = TONE_BADGE;

export function ThreadsView({ client, connected, pendingApprovalThreadIds, onOpenThread }: {
  client: RelayClient; connected: boolean; pendingApprovalThreadIds: ReadonlySet<string>; onOpenThread: (id: string) => void;
}) {
  const [threads, setThreads] = useState<ThreadRecord[] | null>(null);
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ThreadFilter>("active");
  const [search, setSearch] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [newProfileId, setNewProfileId] = useState<string | null>(null);
  const [newProjectId, setNewProjectId] = useState<string | null>(null);
  const [newModel, setNewModel] = useState<string | null>(null);
  const [newEffort, setNewEffort] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    if (!connected) return;
    setLoading(true); setError(null);
    try {
      const [t, p, pr] = await Promise.all([
        rpc<ThreadRecord[]>(client, "GET", "/api/threads").catch(() => [] as ThreadRecord[]),
        rpc<ProfileRecord[]>(client, "GET", "/api/profiles").catch(() => [] as ProfileRecord[]),
        rpc<ProjectRecord[]>(client, "GET", "/api/projects").catch(() => [] as ProjectRecord[]),
      ]);
      setThreads(Array.isArray(t) ? t : []);
      setProfiles(Array.isArray(p) ? p : []);
      setProjects(Array.isArray(pr) ? pr : []);
    } catch (e) { setError(errorText(e)); }
    finally { setLoading(false); }
  }, [client, connected]);

  useEffect(() => { void load(); }, [load]);

  const discoverModels = async (profileId: string) => {
    try {
      const r = await rpc<unknown>(client, "POST", `/api/profiles/${encodeURIComponent(profileId)}/discover`);
      const list = (r as { models?: unknown } | null)?.models;
      if (Array.isArray(list)) {
        setModels(list.map((m) => typeof m === "string" ? m : String((m as { id?: unknown; name?: unknown })?.id ?? (m as { name?: unknown })?.name ?? "")).filter(Boolean));
      }
    } catch { /* model list optional; profile default still applies */ }
  };

  const visible = useMemo(() => {
    const all = threads ?? [];
    return filterThreads(all, filter, { search, projectId: filter === "project" ? (newProjectId ?? undefined) : undefined });
  }, [threads, filter, search, newProjectId]);

  const groups = useMemo(() => groupThreadsForMobileInbox(visible, pendingApprovalThreadIds), [visible, pendingApprovalThreadIds]);

  const create = async () => {
    if (!newProfileId) return;
    setCreating(true);
    try {
      const created = await rpc<ThreadRecord>(client, "POST", "/api/threads", {
        projectId: newProjectId,
        profileId: newProfileId,
        ...(newModel ? { model: newModel } : {}),
        ...(newEffort.trim() ? { effort: newEffort.trim() } : {}),
      });
      setShowNew(false);
      await load();
      if (created?.id) onOpenThread(created.id);
    } catch (e) { setError(errorText(e)); }
    finally { setCreating(false); }
  };

  if (!connected) return <EmptyState icon={<WifiOff size={30} aria-hidden />} title="Host offline" body="Reconnect to see your threads." />;
  if (loading && !threads) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} aria-label="Loading threads" role="status">
        <Skeleton h={44} />
        <Skeleton h={40} />
        {[64, 64, 64].map((h, i) => <Skeleton key={i} h={h} />)}
      </div>
    );
  }
  if (error && !threads) return <EmptyState title="Threads unavailable" body={error} action={<Button onClick={() => void load()}>Retry</Button>} />;

  const row = (t: ThreadRecord) => {
    const tone = threadStatusTone(t.status);
    return (
      <button
        key={t.id} type="button" onClick={() => onOpenThread(t.id)}
        className="nc-press"
        style={{
          display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left",
          background: "var(--card)", border: "1px solid var(--border-hairline)", borderRadius: 14,
          padding: "12px 12px 12px 14px", color: "var(--foreground)", cursor: "pointer", marginBottom: 8,
          boxShadow: "var(--shadow-card)",
        }}
      >
        <StatusDot tone={pendingApprovalThreadIds.has(t.id) ? "warning" : DOT_TONE[tone] ?? "muted"} pulse={t.status === "running"} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <span style={{ fontWeight: 600, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{t.title}</span>
          </span>
          <span className="tnum" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, color: "var(--muted-foreground)", marginTop: 3 }}>
            {formatElapsedSince(t.updatedAt, now)} ago
            <span aria-hidden>·</span>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.model ?? profiles.find((p) => p.id === t.profileId)?.defaultModel ?? "—"}</span>
          </span>
        </span>
        <span style={{ display: "flex", gap: 6, flexShrink: 0 }}>
          {pendingApprovalThreadIds.has(t.id) ? <Badge tone="warning">approval</Badge> : null}
          {isThreadUnread(t) ? <Badge tone="primary">unread</Badge> : null}
          <Badge tone={TONE_BADGE[tone] ?? "muted"}>{t.status}</Badge>
          <ChevronRight size={16} aria-hidden style={{ color: "var(--subtle-foreground)", alignSelf: "center" }} />
        </span>
      </button>
    );
  };

  const section = (label: string, rows: ThreadRecord[], tone?: "warning" | "destructive") => (
    rows.length > 0 ? (
      <section aria-label={label}>
        <SectionLabel right={<span className="tnum" style={{ fontSize: 11, color: "var(--subtle-foreground)" }}>{rows.length}</span>}>
          <span style={tone ? { color: tone === "warning" ? "var(--warning-text)" : "var(--destructive-text)" } : undefined}>{label}</span>
        </SectionLabel>
        {rows.map(row)}
      </section>
    ) : null
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: 20, letterSpacing: "-0.01em" }}>Threads</h2>
        <IconButton label="New thread" variant="primary" onClick={() => setShowNew(true)}>
          <Plus size={19} aria-hidden />
        </IconButton>
      </div>

      <div style={{ position: "relative" }}>
        <Search size={16} aria-hidden style={{ position: "absolute", left: 13, top: "50%", transform: "translateY(-50%)", color: "var(--subtle-foreground)", pointerEvents: "none" }} />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search threads…" aria-label="Search threads" style={{ paddingLeft: 38, borderRadius: 999 }} />
      </div>
      <SegmentedControl
        ariaLabel="Thread filter" value={filter} onChange={setFilter}
        options={[{ value: "active", label: "Active" }, { value: "all", label: "All" }, { value: "archived", label: "Archived" }, { value: "project", label: "Project" }]}
      />
      {filter === "project" ? (
        <SheetSelect label="Project" value={newProjectId} placeholder="Select project…" options={projects.map((p) => ({ value: p.id, label: p.name }))} onChange={setNewProjectId} />
      ) : null}
      {error ? <p role="alert" style={{ color: "var(--destructive-text)", fontSize: 14, margin: 0 }}>{error}</p> : null}

      {visible.length === 0 ? (
        <Card><EmptyState title="No threads" body="Nothing matches this filter yet." action={<Button variant="primary" onClick={() => setShowNew(true)}>Start a thread</Button>} /></Card>
      ) : (
        <>
          {section("Needs approval", groups.needsApproval, "warning")}
          {section("Running", groups.running)}
          {section("Error", groups.error, "destructive")}
          {section("Recent", groups.recent)}
        </>
      )}

      {showNew ? (
        <BottomSheet title="New thread" onClose={() => setShowNew(false)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <SheetSelect label="Profile" value={newProfileId} placeholder="Select profile…" options={profiles.map((p) => ({ value: p.id, label: p.name, hint: p.harnessId }))} onChange={(v) => { setNewProfileId(v); void discoverModels(v); }} />
            <SheetSelect label="Project" value={newProjectId} placeholder="No project" options={[{ value: "", label: "No project" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} onChange={(v) => setNewProjectId(v || null)} />
            <SheetSelect label="Model" value={newModel} placeholder="Profile default" options={models.map((m) => ({ value: m, label: m }))} onChange={setNewModel} />
            <label style={{ fontSize: 13, color: "var(--muted-foreground)", display: "flex", flexDirection: "column", gap: 6 }}>
              Effort (free text; blank uses profile default)
              <Input value={newEffort} onChange={(e) => setNewEffort(e.target.value)} placeholder="e.g. high" />
            </label>
            <Button variant="primary" style={{ minHeight: 48 }} disabled={!newProfileId || creating} onClick={() => void create()}>
              {creating ? "Creating…" : "Create thread"}
            </Button>
          </div>
        </BottomSheet>
      ) : null}
    </div>
  );
}
