import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, WifiOff } from "lucide-react";
import type { ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import {
  filterThreads, formatElapsedSince, groupThreadsForMobileInbox, isThreadUnread, threadStatusTone,
} from "@noodlecup/mobile-core";
import { Badge, BottomSheet, Button, Card, EmptyState, ExpandableSearchHeader, Fab, Input, SectionLabel, SegmentedControl, SheetSelect, Skeleton, StatusDot } from "../components/ui/primitives.js";
import { rpc, errorText } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";
import type { ThreadFilter } from "@noodlecup/mobile-core";

const TONE_BADGE: Record<string, "success" | "destructive" | "muted" | "warning"> = {
  running: "success", error: "destructive", idle: "muted", muted: "muted",
};
const DOT_TONE: Record<string, "success" | "destructive" | "muted" | "warning"> = TONE_BADGE;

type PriorityReason = "approval" | "question" | "error";

const REASON_BADGE: Record<PriorityReason, "warning" | "primary" | "destructive"> = {
  approval: "warning", question: "primary", error: "destructive",
};

export function ThreadsView({ client, connected, pendingApprovalThreadIds, pendingQuestionThreadIds, onOpenThread }: {
  client: RelayClient; connected: boolean; pendingApprovalThreadIds: ReadonlySet<string>;
  pendingQuestionThreadIds?: ReadonlySet<string>; onOpenThread: (id: string) => void;
}) {
  const [threads, setThreads] = useState<ThreadRecord[] | null>(null);
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ThreadFilter>("working");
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

  // Decisions 3+4: Working (processing/running) · General (ALL incl. archived) · Project (ALL in project incl. archived).
  const visible = useMemo(() => {
    const all = threads ?? [];
    return filterThreads(all, filter, {
      search,
      projectId: filter === "project" ? (newProjectId ?? undefined) : undefined,
      includeArchived: filter === "all" || filter === "project",
      pendingThreadIds: pendingApprovalThreadIds,
    });
  }, [threads, filter, search, newProjectId, pendingApprovalThreadIds]);

  // groupThreadsForMobileInbox skips archived by design — render them separately below.
  const activeRows = useMemo(() => visible.filter((t) => t.archivedAt == null), [visible]);
  const archivedRows = useMemo(() => visible.filter((t) => t.archivedAt != null), [visible]);
  const groups = useMemo(() => groupThreadsForMobileInbox(activeRows, pendingApprovalThreadIds), [activeRows, pendingApprovalThreadIds]);

  // Decision 5: unified Priority card — approvals, pending questions, failed threads (never archived).
  const priorityItems = useMemo(() => {
    const byId = new Map((threads ?? []).map((t) => [t.id, t] as const));
    const items: Array<{ thread: ThreadRecord; reason: PriorityReason }> = [];
    const seen = new Set<string>();
    const push = (id: string, reason: PriorityReason) => {
      if (seen.has(id)) return;
      const t = byId.get(id);
      if (!t || t.archivedAt != null) return;
      seen.add(id);
      items.push({ thread: t, reason });
    };
    for (const id of pendingApprovalThreadIds) push(id, "approval");
    for (const id of pendingQuestionThreadIds ?? []) push(id, "question");
    for (const t of threads ?? []) if (t.status === "error") push(t.id, "error");
    return items.sort((a, b) => b.thread.updatedAt - a.thread.updatedAt);
  }, [threads, pendingApprovalThreadIds, pendingQuestionThreadIds]);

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
          {t.archivedAt != null ? <Badge tone="muted">Archived</Badge> : null}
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
      {/* Decision 2+6: expanding search icon, no "+ New" in the header — the FAB is the only create entry */}
      <ExpandableSearchHeader title="Threads" search={search} onSearch={setSearch} placeholder="Search threads…" ariaLabel="Search threads" />

      <SegmentedControl
        ariaLabel="Thread filter" value={filter} onChange={setFilter}
        options={[{ value: "working", label: "Working" }, { value: "all", label: "General" }, { value: "project", label: "Project" }]}
      />
      {filter === "project" ? (
        <SheetSelect label="Project" value={newProjectId} placeholder="Select project…" options={projects.map((p) => ({ value: p.id, label: p.name }))} onChange={setNewProjectId} />
      ) : null}
      {error ? <p role="alert" style={{ color: "var(--destructive-text)", fontSize: 14, margin: 0 }}>{error}</p> : null}

      {priorityItems.length > 0 ? (
        <section aria-label="Priority">
          <SectionLabel right={<span className="tnum" style={{ fontSize: 11, color: "var(--subtle-foreground)" }}>{priorityItems.length}</span>}>
            <span style={{ color: "var(--warning-text)", textTransform: "uppercase", letterSpacing: "0.08em", fontSize: 11, fontWeight: 700 }}>Priority</span>
          </SectionLabel>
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
                  <Badge tone={REASON_BADGE[reason]}>{reason}</Badge>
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

      {visible.length === 0 ? (
        <Card><EmptyState title="No threads" body="Nothing matches this filter yet." action={<Button variant="primary" onClick={() => setShowNew(true)}>Start a thread</Button>} /></Card>
      ) : (
        <>
          {section("Needs approval", groups.needsApproval, "warning")}
          {section("Running", groups.running)}
          {section("Error", groups.error, "destructive")}
          {section("Recent", groups.recent)}
          {archivedRows.length > 0 ? section("Archived", archivedRows) : null}
        </>
      )}

      {/* Decision 6: single bottom-right FAB — the only create entry on Threads */}
      <Fab label="New thread" onClick={() => setShowNew(true)} />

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
