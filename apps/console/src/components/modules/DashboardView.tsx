import { useMemo } from "react";
import { GitBranch, Plus } from "lucide-react";
import type { GitStatus, ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { compactPath } from "../../lib/projects.js";
import { isRunning, isUnread } from "../../lib/sidebar.js";
import { cn } from "../../lib/cn.js";
import { ProviderIcon } from "../ProviderIcon.js";
import { Button } from "../ui/button.js";

export interface DashboardViewProps {
  projects: ProjectRecord[];
  threads: ThreadRecord[];
  profiles?: ProfileRecord[];
  gitStatuses?: Record<string, GitStatus>;
  openThread: (threadId: string) => void;
  /** Also accepted under the `ModuleContext` name. */
  onOpenThread?: (threadId: string) => void;
  startNewThread: (projectId?: string | null) => void;
  /** Also accepted under the `ModuleContext` name. */
  onNewThread?: (projectId?: string | null) => void;
}

type Urgency = "attention" | "running" | "error" | "recent";

const URGENCY_ORDER: Urgency[] = ["attention", "running", "error", "recent"];

const URGENCY_LABEL: Record<Urgency, string> = {
  attention: "Needs attention",
  running: "Running",
  error: "Error",
  recent: "Recent",
};

/**
 * Urgency bucket for one thread: unread (awaiting input) first, then
 * running, then errored, then everything else — the dashboard queue order.
 */
function urgencyOf(thread: ThreadRecord): Urgency {
  if (isRunning(thread)) return "running";
  if (thread.status === "error") return "error";
  if (isUnread(thread)) return "attention";
  return "recent";
}

function KpiCard({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] px-4 py-3">
      <div className="text-[11px] font-medium tracking-wide text-[var(--subtle-foreground)] uppercase">
        {label}
      </div>
      <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--foreground)]">{value}</div>
      {hint ? <div className="mt-0.5 text-[11px] text-[var(--subtle-foreground)]">{hint}</div> : null}
    </div>
  );
}

function ThreadRow({
  thread,
  profileHarnessId,
  selected,
  onOpen,
}: {
  thread: ThreadRecord;
  profileHarnessId?: string;
  selected?: boolean;
  onOpen: (threadId: string) => void;
}) {
  const running = isRunning(thread);
  return (
    <button
      type="button"
      onClick={() => onOpen(thread.id)}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
        selected
          ? "bg-[var(--state-active)] text-[var(--foreground)]"
          : "text-[var(--readback-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
      )}
    >
      <span className="flex w-4 shrink-0 items-center justify-center" aria-hidden>
        {running ? (
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--attention)]" title="Running" />
        ) : thread.status === "error" ? (
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--destructive)]" title="Error" />
        ) : isUnread(thread) ? (
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--primary)]" title="Unread" />
        ) : (
          <ProviderIcon harnessId={profileHarnessId} className="h-3.5 w-3.5 text-[var(--subtle-foreground)] opacity-85" />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{thread.title}</span>
      {thread.model ? (
        <span className="hidden max-w-[160px] shrink-0 truncate text-[11px] text-[var(--subtle-foreground)] sm:block">
          {thread.model}
        </span>
      ) : null}
    </button>
  );
}

/**
 * Dashboard module: KPI strip (running / needs attention / errors /
 * projects), an urgency-sorted thread queue, and a projects overview grid.
 * Purely prop-driven — data and navigation arrive from the shell context.
 */
export function DashboardView({
  projects,
  threads,
  profiles = [],
  gitStatuses = {},
  openThread,
  onOpenThread,
  startNewThread,
  onNewThread,
}: DashboardViewProps) {
  const open = onOpenThread ?? openThread;
  const newThread = onNewThread ?? startNewThread;

  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);

  const stats = useMemo(() => {
    let running = 0;
    let attention = 0;
    let errors = 0;
    for (const t of threads) {
      if (isRunning(t)) running += 1;
      else if (t.status === "error") errors += 1;
      else if (isUnread(t)) attention += 1;
    }
    return { running, attention, errors };
  }, [threads]);

  const grouped = useMemo(() => {
    const buckets = new Map<Urgency, ThreadRecord[]>();
    for (const t of threads) {
      const key = urgencyOf(t);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(t);
      else buckets.set(key, [t]);
    }
    for (const list of buckets.values()) list.sort((a, b) => b.updatedAt - a.updatedAt);
    return buckets;
  }, [threads]);

  const threadCountByProject = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of threads) {
      if (t.projectId === null) continue;
      counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
    }
    return counts;
  }, [threads]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--background)]">
      <div className="mx-auto w-full max-w-5xl px-4 py-4 md:px-5 md:py-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold tracking-tight text-[var(--foreground)]">Dashboard</h1>
          <Button variant="default" size="sm" onClick={() => newThread()}>
            <Plus className="h-3.5 w-3.5" />
            <span>New Thread</span>
          </Button>
        </div>

        <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard label="Running" value={stats.running} hint="active turns" />
          <KpiCard label="Needs Attention" value={stats.attention} hint="unread threads" />
          <KpiCard label="Errors" value={stats.errors} hint="errored threads" />
          <KpiCard label="Projects" value={projects.length} hint="configured repos" />
        </div>

        <section aria-label="Active and recent threads" className="mb-6">
          <h2 className="mb-2 px-1 text-[12px] font-medium text-[var(--subtle-foreground)]">
            Active &amp; Recent Threads
          </h2>
          {threads.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
              No threads yet. Start one from the button above.
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-2">
              {URGENCY_ORDER.map((urgency) => {
                const list = grouped.get(urgency) ?? [];
                if (list.length === 0) return null;
                return (
                  <div key={urgency} className="mb-1 last:mb-0">
                    <div className="flex items-center gap-1.5 px-2 pt-1.5 pb-1">
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          urgency === "running" && "bg-[var(--attention)]",
                          urgency === "error" && "bg-[var(--destructive)]",
                          urgency === "attention" && "bg-[var(--primary)]",
                          urgency === "recent" && "bg-[var(--subtle-foreground)]",
                        )}
                        aria-hidden
                      />
                      <span className="text-[11px] font-medium text-[var(--subtle-foreground)]">
                        {URGENCY_LABEL[urgency]}
                      </span>
                      <span className="text-[11px] text-[var(--subtle-foreground)]">· {list.length}</span>
                    </div>
                    <div className="space-y-0.5">
                      {list.map((t) => (
                        <ThreadRow
                          key={t.id}
                          thread={t}
                          profileHarnessId={profileById.get(t.profileId)?.harnessId}
                          onOpen={open}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section aria-label="Projects overview">
          <h2 className="mb-2 px-1 text-[12px] font-medium text-[var(--subtle-foreground)]">
            Projects Overview
          </h2>
          {projects.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border)] px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
              No projects yet. Add one from the thread sidebar.
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {projects.map((project) => {
                const git = gitStatuses[project.id];
                const count = threadCountByProject.get(project.id) ?? 0;
                return (
                  <div
                    key={project.id}
                    className="group min-w-0 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3.5"
                  >
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--foreground)]" title={project.rootPath}>
                        {project.name}
                      </span>
                      {git?.isGitRepo ? (
                        <span
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                            git.dirty
                              ? "bg-[var(--surface-warning)] text-[var(--warning-text)]"
                              : "bg-[var(--muted)] text-[var(--muted-foreground)]",
                          )}
                          title={git.dirty ? `${git.changedCount} changed file(s)` : "Clean working tree"}
                        >
                          <GitBranch className="h-3 w-3" aria-hidden />
                          <span className="max-w-[110px] truncate font-mono">{git.branch ?? "—"}</span>
                          {git.dirty ? <span className="h-1 w-1 rounded-full bg-[var(--warning)]" aria-hidden /> : null}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-[var(--muted-foreground)]" title={project.rootPath}>
                      {compactPath(project.rootPath)}
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-[var(--subtle-foreground)]">
                        {count} {count === 1 ? "thread" : "threads"}
                      </span>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="transition focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
                        onClick={() => newThread(project.id)}
                        aria-label={`New thread in ${project.name}`}
                      >
                        <Plus className="h-3 w-3" />
                        <span>New thread in project</span>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
