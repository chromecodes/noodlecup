import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, GitBranch, Maximize2, RefreshCw } from "lucide-react";
import type { GitStatus, ProfileDiscovery, ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { api } from "../../api.js";
import {
  buildSubagentTree,
  countSubagentsByStatus,
  subagentForkSourceLabel,
  type SubagentSummary,
  type ThreadSubagentsResponse,
} from "../../lib/subagents.js";
import { cn } from "../../lib/cn.js";
import {
  SubagentStatusChips,
  SubagentTree,
  subagentStatusBadgeVariant,
} from "../SubagentTree.js";
import type { OpenFileInPanelHandler, OpenInAppHandler } from "../FileReferenceLink.js";
import { ParallelChatTab } from "./ParallelChatTab.js";
import { ProviderIcon } from "../ProviderIcon.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";

/** Header metadata for the subagent thread opened inside the panel. */
interface FocusedSubagentMeta {
  title: string;
  status: string;
  model: string | null;
  harnessId: string | null;
  eventCount: number | null;
  forkSourceJson: string | null;
}

export interface SubagentsTabProps {
  /** Active main-workspace thread whose subagents are listed (null → empty state). */
  threadId: string | null;
  threads: ThreadRecord[];
  /** Subagent thread currently focused inside this tab (persisted on the tab record). */
  focusedThreadId: string | null;
  /** Persist the focused subagent id (`null` returns to the tree list). */
  onSelectThread: (threadId: string | null) => void;
  /** Promote the focused subagent to the main workspace ("Open full view"). */
  openThread?: (threadId: string) => void;
  projects: ProjectRecord[];
  profiles: ProfileRecord[];
  discoveries: Record<string, ProfileDiscovery>;
  discoverLoading: ReadonlySet<string>;
  gitStatuses: Record<string, GitStatus>;
  /** Shell creates a fresh thread and focuses it in this panel tab. */
  createParallelThread: () => Promise<string | null>;
  ensureDiscovered: () => void;
  onError: (message: string) => void;
  onOpenFileInPanel?: OpenFileInPanelHandler;
  onOpenFileReference?: OpenInAppHandler;
  onOpenUrl?: (url: string) => void;
}

/**
 * Right Panel `Subagents` tab (blueprint §7.5): a recursive collapsible tree
 * of ALL subagents of the active thread, plus in-panel thread detail — any
 * clicked subagent opens right here (reusing `ParallelChatTab`'s live
 * `Timeline` + `Composer` + WS session) without navigating the main
 * workspace away from the parent thread.
 */
export function SubagentsTab({
  threadId,
  threads,
  focusedThreadId,
  onSelectThread,
  openThread,
  projects,
  profiles,
  discoveries,
  discoverLoading,
  gitStatuses,
  createParallelThread,
  ensureDiscovered,
  onError,
  onOpenFileInPanel,
  onOpenFileReference,
  onOpenUrl,
}: SubagentsTabProps) {
  const [summary, setSummary] = useState<ThreadSubagentsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  // Ref keeps the fetch effect stable without re-fetching on identity changes.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  // Fetch the active thread's subagents; refetches when the thread changes or
  // the user hits Refresh.
  useEffect(() => {
    if (!threadId) {
      setSummary(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void api
      .threadSubagents(threadId)
      .then((res) => { if (!cancelled) setSummary(res); })
      .catch((e: unknown) => { if (!cancelled) onErrorRef.current(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [threadId, tick]);

  // Live status updates: merge the workspace's thread records (kept fresh by
  // WS events) into the fetched summaries — statuses/provenance stay honest
  // between explicit refreshes. `harnessId` resolves through the profile.
  const liveById = useMemo(() => new Map(threads.map((t) => [t.id, t] as const)), [threads]);
  const harnessByProfile = useMemo(
    () => new Map(profiles.map((p) => [p.id, p.harnessId] as const)),
    [profiles],
  );
  const subagents = useMemo<SubagentSummary[]>(() => {
    const base = summary?.subagents ?? [];
    if (liveById.size === 0) return base;
    return base.map((s) => {
      const live = liveById.get(s.id);
      if (!live) return s;
      return {
        ...s,
        status: live.status,
        updatedAt: live.updatedAt,
        harnessId: live.profileId ? harnessByProfile.get(live.profileId) ?? s.harnessId : s.harnessId,
        forkSourceJson: live.forkSourceJson ?? s.forkSourceJson,
      };
    });
  }, [summary, liveById, harnessByProfile]);
  const parent = summary?.parent ?? null;

  const tree = useMemo(() => buildSubagentTree(subagents), [subagents]);
  const counts = useMemo(() => countSubagentsByStatus(subagents), [subagents]);

  // Header metadata for the focused subagent: prefer the fetched summary
  // (honest event counts), fall back to the live workspace thread record.
  const focused = useMemo<FocusedSubagentMeta | null>(() => {
    if (!focusedThreadId) return null;
    const inList = subagents.find((s) => s.id === focusedThreadId) ?? null;
    const live = liveById.get(focusedThreadId) ?? null;
    if (!inList && !live) return null;
    return {
      title: inList?.title ?? live?.title ?? "Subagent thread",
      status: inList?.status ?? live?.status ?? "idle",
      model: inList?.model ?? live?.model ?? null,
      harnessId: inList?.harnessId
        ?? (live?.profileId ? harnessByProfile.get(live.profileId) ?? null : null),
      eventCount: inList?.eventCount ?? null,
      forkSourceJson: inList?.forkSourceJson ?? live?.forkSourceJson ?? null,
    };
  }, [focusedThreadId, subagents, liveById, harnessByProfile]);

  if (!threadId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <GitBranch className="h-5 w-5 text-[var(--subtle-foreground)]" />
        <p className="text-xs text-[var(--muted-foreground)]">Select a thread to view its subagents.</p>
      </div>
    );
  }

  // ---- In-panel thread detail mode (blueprint §7.5) ----
  if (focusedThreadId) {
    const forkLabel = subagentForkSourceLabel(focused?.forkSourceJson ?? null);
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] px-2 py-1.5">
          <Button variant="ghost" size="sm" onClick={() => onSelectThread(null)}>
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Subagents</span>
          </Button>
          <div className="ml-auto flex min-w-0 items-center gap-1.5">
            {focused ? (
              <>
                <ProviderIcon harnessId={focused.harnessId} className="h-3.5 w-3.5 shrink-0" />
                <span
                  className="min-w-0 max-w-[140px] truncate text-xs font-medium text-[var(--foreground)]"
                  title={focused.title}
                >
                  {focused.title}
                </span>
                <Badge variant={subagentStatusBadgeVariant(focused.status)}>{focused.status}</Badge>
                {focused.model ? (
                  <span className="hidden shrink-0 font-mono text-[10px] text-[var(--subtle-foreground)] sm:inline">
                    {focused.model}
                  </span>
                ) : null}
                {focused.eventCount !== null ? (
                  <span
                    className="hidden shrink-0 font-mono text-[10px] tabular-nums text-[var(--subtle-foreground)] sm:inline"
                    title={`${focused.eventCount.toLocaleString()} events`}
                  >
                    {focused.eventCount.toLocaleString()}
                  </span>
                ) : null}
                {forkLabel ? <Badge variant="outline" className="hidden md:inline-flex">{forkLabel}</Badge> : null}
              </>
            ) : null}
            {openThread ? (
              <Button variant="secondary" size="sm" onClick={() => openThread(focusedThreadId)}>
                <Maximize2 className="h-3 w-3" />
                <span>Open full view</span>
              </Button>
            ) : null}
          </div>
        </div>
        <div className="min-h-0 flex-1">
          <ParallelChatTab
            threadId={focusedThreadId}
            threads={threads}
            projects={projects}
            profiles={profiles}
            discoveries={discoveries}
            discoverLoading={discoverLoading}
            gitStatuses={gitStatuses}
            onSelectThread={(id) => onSelectThread(id)}
            onCreateParallel={() => {
              void createParallelThread().then((id) => { if (id) onSelectThread(id); });
            }}
            onEnsureDiscovered={ensureDiscovered}
            onError={onError}
            {...(onOpenFileInPanel ? { onOpenFileInPanel } : {})}
            {...(onOpenFileReference ? { onOpenFileReference } : {})}
            {...(openThread ? { onOpenThread: openThread } : {})}
            {...(onOpenUrl ? { onOpenUrl } : {})}
          />
        </div>
      </div>
    );
  }

  // ---- Tree list mode (default) ----
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] px-2.5 py-2">
        <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
        <span className="text-xs font-medium text-[var(--foreground)]">Subagents ({counts.total})</span>
        <SubagentStatusChips counts={counts} />
        <div className="ml-auto flex shrink-0 items-center">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setTick((t) => t + 1)}
            aria-label="Refresh subagents"
            title="Refresh"
            disabled={loading}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {subagents.length === 0 ? (
          <p className="px-1 py-6 text-center text-xs text-[var(--muted-foreground)]">
            {loading ? "Loading subagents…" : "No subagents for this thread."}
          </p>
        ) : (
          <SubagentTree
            nodes={tree}
            selectedThreadId={focusedThreadId}
            onSelect={(id) => onSelectThread(id)}
            {...(openThread ? { onOpenFullView: openThread } : {})}
            ariaLabel="Subagent threads"
          />
        )}
      </div>
    </div>
  );
}
