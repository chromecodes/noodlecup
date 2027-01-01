import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import type { ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import {
  filterThreads, groupThreadsForMobileInbox, isThreadUnread, threadStatusTone,
} from "@noodlecup/mobile-core";
import { Badge, Button, Card, EmptyState, Input, SegmentedControl, SheetSelect } from "../components/ui/primitives.js";
import { rpc, errorText } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";
import type { ThreadFilter } from "@noodlecup/mobile-core";

const TONE_BADGE: Record<string, "success" | "destructive" | "muted" | "warning"> = {
  running: "success", error: "destructive", idle: "muted", muted: "muted",
};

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

  if (!connected) return <EmptyState title="Host offline" body="Reconnect to see your threads." />;
  if (loading && !threads) return <EmptyState title="Loading threads…" />;
  if (error && !threads) return <EmptyState title="Threads unavailable" body={error} action={<Button onClick={() => void load()}>Retry</Button>} />;

  const row = (t: ThreadRecord) => (
    <button
      key={t.id} type="button" onClick={() => onOpenThread(t.id)}
      style={{ display: "block", width: "100%", textAlign: "left", background: "var(--card)", border: "1px solid var(--border)", borderRadius: 12, padding: 12, color: "var(--foreground)", cursor: "pointer", marginBottom: 8 }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
        <span style={{ fontWeight: 600, fontSize: 15 }}>{t.title}</span>
        <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {pendingApprovalThreadIds.has(t.id) ? <Badge tone="warning">approval needed</Badge> : null}
          {isThreadUnread(t) ? <Badge tone="primary">unread</Badge> : null}
          <Badge tone={TONE_BADGE[threadStatusTone(t.status)]}>{t.status}</Badge>
        </span>
      </div>
      <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{t.model ?? profiles.find((p) => p.id === t.profileId)?.defaultModel ?? "—"}</div>
    </button>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>Threads</h2>
        <Button variant="primary" onClick={() => setShowNew((v) => !v)}><Plus size={16} aria-hidden /> New thread</Button>
      </div>

      {showNew ? (
        <Card style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <SheetSelect label="Profile" value={newProfileId} placeholder="Select profile…" options={profiles.map((p) => ({ value: p.id, label: p.name, hint: p.harnessId }))} onChange={(v) => { setNewProfileId(v); void discoverModels(v); }} />
          <SheetSelect label="Project" value={newProjectId} placeholder="No project" options={[{ value: "", label: "No project" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} onChange={(v) => setNewProjectId(v || null)} />
          <SheetSelect label="Model" value={newModel} placeholder="Profile default" options={models.map((m) => ({ value: m, label: m }))} onChange={setNewModel} />
          <label style={{ fontSize: 13, color: "var(--muted-foreground)" }}>Effort (free text; blank uses profile default)
            <Input value={newEffort} onChange={(e) => setNewEffort(e.target.value)} placeholder="e.g. high" />
          </label>
          <Button variant="primary" disabled={!newProfileId || creating} onClick={() => void create()}>{creating ? "Creating…" : "Create thread"}</Button>
        </Card>
      ) : null}

      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search threads…" aria-label="Search threads" />
      <SegmentedControl
        ariaLabel="Thread filter" value={filter} onChange={setFilter}
        options={[{ value: "active", label: "Active" }, { value: "all", label: "All" }, { value: "archived", label: "Archived" }, { value: "project", label: "Project" }]}
      />
      {filter === "project" ? (
        <SheetSelect label="Project" value={newProjectId} placeholder="Select project…" options={projects.map((p) => ({ value: p.id, label: p.name }))} onChange={setNewProjectId} />
      ) : null}
      {error ? <p role="alert" style={{ color: "var(--destructive-text)" }}>{error}</p> : null}

      {visible.length === 0 ? (
        <EmptyState title="No threads" body="Nothing matches this filter yet." action={<Button variant="primary" onClick={() => setShowNew(true)}>Start a thread</Button>} />
      ) : (
        <>
          {groups.needsApproval.length > 0 ? <section aria-label="Needs approval"><h3 style={{ fontSize: 14, margin: "4px 0 8px", color: "var(--warning-text)" }}>Needs approval</h3>{groups.needsApproval.map(row)}</section> : null}
          {groups.running.length > 0 ? <section aria-label="Running"><h3 style={{ fontSize: 14, margin: "4px 0 8px" }}>Running</h3>{groups.running.map(row)}</section> : null}
          {groups.error.length > 0 ? <section aria-label="Error"><h3 style={{ fontSize: 14, margin: "4px 0 8px", color: "var(--destructive-text)" }}>Error</h3>{groups.error.map(row)}</section> : null}
          {groups.recent.length > 0 ? <section aria-label="Recent"><h3 style={{ fontSize: 14, margin: "4px 0 8px" }}>Recent</h3>{groups.recent.map(row)}</section> : null}
        </>
      )}
    </div>
  );
}
