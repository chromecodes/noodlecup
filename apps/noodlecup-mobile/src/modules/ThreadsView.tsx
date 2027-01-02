import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, SquarePen, WifiOff } from "lucide-react";
import type { ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import {
  filterThreads, formatElapsedSince, groupThreadsForMobileInbox, isThreadUnread, threadStatusTone,
} from "@noodlecup/mobile-core";
import { Badge, BottomSheet, Button, Card, EmptyState, ExpandableSearchHeader, Fab, ListRow, SectionLabel, Skeleton, StatusDot } from "../components/ui/primitives.js";
import { rpc, errorText } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";
import type { ThreadFilter } from "@noodlecup/mobile-core";

const TONE_BADGE: Record<string, "success" | "destructive" | "muted" | "warning"> = {
  running: "success", error: "destructive", idle: "muted", muted: "muted",
};
const DOT_TONE: Record<string, "success" | "destructive" | "muted" | "warning"> = TONE_BADGE;

/**
 * Wireframe v3 #9: no "New thread" form, no Priority reroute — Priority lives
 * inline on Overview (#2/#6). The FAB opens a ChatGPT-style draft chat
 * directly; the list stays a clean inbox (Working / General / Project).
 */
export function ThreadsView({ client, connected, pendingApprovalThreadIds, onOpenThread, onNewChat }: {
  client: RelayClient; connected: boolean; pendingApprovalThreadIds: ReadonlySet<string>;
  onOpenThread: (id: string) => void; onNewChat: () => void;
}) {
  const [threads, setThreads] = useState<ThreadRecord[] | null>(null);
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ThreadFilter>("working");
  const [search, setSearch] = useState("");
  const [projectFilterId, setProjectFilterId] = useState<string | null>(null);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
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

  // Decisions 3+4: Working (processing/running) · General (ALL incl. archived) · Project (ALL in project incl. archived).
  const visible = useMemo(() => {
    const all = threads ?? [];
    return filterThreads(all, filter, {
      search,
      projectId: filter === "project" ? (projectFilterId ?? undefined) : undefined,
      includeArchived: filter === "all" || filter === "project",
      pendingThreadIds: pendingApprovalThreadIds,
    });
  }, [threads, filter, search, projectFilterId, pendingApprovalThreadIds]);

  // groupThreadsForMobileInbox skips archived by design — render them separately below.
  const activeRows = useMemo(() => visible.filter((t) => t.archivedAt == null), [visible]);
  const archivedRows = useMemo(() => visible.filter((t) => t.archivedAt != null), [visible]);
  const groups = useMemo(() => groupThreadsForMobileInbox(activeRows, pendingApprovalThreadIds), [activeRows, pendingApprovalThreadIds]);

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
          <span className="tnum" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, color: "var(--muted-foreground)", marginTop: 3, minWidth: 0 }}>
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

  const selectedProject = projectFilterId ? projects.find((p) => p.id === projectFilterId) ?? null : null;
  const plainTabStyle = (active: boolean): React.CSSProperties => ({
    background: "none",
    border: "none",
    borderBottom: active ? "2px solid var(--primary)" : "2px solid transparent",
    padding: "6px 2px 5px",
    fontSize: 15,
    fontWeight: active ? 700 : 500,
    color: active ? "var(--foreground)" : "var(--muted-foreground)",
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    maxWidth: "46%",
    minWidth: 0,
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0, overflowX: "clip" }}>
      {/* Expanding search icon, no "+ New" in the header — the FAB is the only create entry */}
      <ExpandableSearchHeader title="Threads" search={search} onSearch={setSearch} placeholder="Search threads…" ariaLabel="Search threads" />

      {/* Wireframe v4 #2: plain-text filter words with Project picker in the middle (no boxes/pills). */}
      <nav aria-label="Thread filter" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 12, padding: "2px 0", minWidth: 0 }}>
        <button
          type="button"
          aria-pressed={filter === "working"}
          onClick={() => setFilter("working")}
          style={plainTabStyle(filter === "working")}
        >
          Working
        </button>
        <span aria-hidden style={{ color: "var(--subtle-foreground)", fontSize: 13 }}>·</span>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-pressed={filter === "project"}
          onClick={() => { setFilter("project"); setProjectPickerOpen(true); }}
          style={plainTabStyle(filter === "project")}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {selectedProject ? selectedProject.name : "Project"}
          </span>
          <ChevronDown size={14} aria-hidden style={{ flexShrink: 0, color: filter === "project" ? "var(--primary)" : "var(--subtle-foreground)" }} />
        </button>
        <span aria-hidden style={{ color: "var(--subtle-foreground)", fontSize: 13 }}>·</span>
        <button
          type="button"
          aria-pressed={filter === "all"}
          onClick={() => setFilter("all")}
          style={plainTabStyle(filter === "all")}
        >
          General
        </button>
      </nav>
      {error ? <p role="alert" style={{ color: "var(--destructive-text)", fontSize: 14, margin: 0 }}>{error}</p> : null}

      {visible.length === 0 ? (
        <Card><EmptyState title="No threads" body="Nothing matches this filter yet. Tap the compose button to start a chat." /></Card>
      ) : (
        <>
          {section("Needs approval", groups.needsApproval, "warning")}
          {section("Running", groups.running)}
          {section("Error", groups.error, "destructive")}
          {section("Recent", groups.recent)}
          {archivedRows.length > 0 ? section("Archived", archivedRows) : null}
        </>
      )}

      {projectPickerOpen ? (
        <BottomSheet title="Project" onClose={() => setProjectPickerOpen(false)}>
          <div>
            <ListRow
              borderTop={false}
              title={<span style={projectFilterId === null ? { color: "var(--primary)" } : undefined}>All projects</span>}
              onClick={() => { setProjectFilterId(null); setFilter("project"); setProjectPickerOpen(false); }}
              trailing={projectFilterId === null ? <Check size={18} aria-hidden style={{ color: "var(--primary)" }} /> : null}
            />
            {projects.length === 0 ? (
              <EmptyState title="No projects" body="No projects were returned by the host." />
            ) : projects.map((p) => (
              <ListRow
                key={p.id}
                title={<span style={p.id === projectFilterId ? { color: "var(--primary)" } : undefined}>{p.name}</span>}
                onClick={() => { setProjectFilterId(p.id); setFilter("project"); setProjectPickerOpen(false); }}
                trailing={p.id === projectFilterId ? <Check size={18} aria-hidden style={{ color: "var(--primary)" }} /> : null}
              />
            ))}
          </div>
        </BottomSheet>
      ) : null}

      {/* Wireframe v4 #4: single bottom-right compose FAB with monochrome pen icon */}
      <Fab label="New chat" onClick={onNewChat} icon={<SquarePen size={19} aria-hidden />} />
    </div>
  );
}
