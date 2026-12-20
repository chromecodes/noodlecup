import { useState } from "react";
import type { ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  Inbox,
  Moon,
  PanelLeft,
  Plus,
  Settings2,
  SlidersHorizontal,
  Sun,
  Trash2,
} from "lucide-react";
import { harnessShortLabel } from "../lib/format.js";
import type { ThemeMode } from "../lib/prefs.js";
import { readCollapsedProjectsPref, writeCollapsedProjectsPref } from "../lib/prefs.js";
import { cn } from "../lib/cn.js";
import { BrandMark } from "./BrandMark.js";
import { StatusDot } from "./StatusDot.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";

const countBadgeClass =
  "inline-flex shrink-0 items-center rounded bg-[var(--muted)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted-foreground)]";

export function Sidebar({
  collapsed,
  onToggleCollapse,
  projects,
  profiles,
  threads,
  activeThreadId,
  onSelectThread,
  onNewThread,
  onNewThreadForProject,
  onAddProject,
  onManageProjects,
  onDeleteProject,
  onOpenProviders,
  theme,
  onToggleTheme,
}: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  projects: ProjectRecord[];
  profiles: ProfileRecord[];
  threads: ThreadRecord[];
  activeThreadId: string | null;
  onSelectThread: (id: string) => void;
  /** Opens the fresh start page — no DB row is created here. */
  onNewThread: () => void;
  /** Opens the fresh start page pre-selected to a project (hover `+`). */
  onNewThreadForProject: (projectId: string) => void;
  onAddProject: () => void;
  onManageProjects: () => void;
  onDeleteProject: (id: string) => void;
  onOpenProviders: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}) {
  // Collapsed project sections persist across sessions; the "No project"
  // section is session-local.
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => new Set(readCollapsedProjectsPref()));
  const [projectlessCollapsed, setProjectlessCollapsed] = useState(false);

  const projectlessThreads = threads.filter((t) => t.projectId === null);

  const toggleProject = (id: string) => {
    setCollapsedProjects((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeCollapsedProjectsPref([...next]);
      return next;
    });
  };

  const renderThreadRow = (t: ThreadRecord) => {
    const prof = profiles.find((x) => x.id === t.profileId);
    const selected = t.id === activeThreadId;
    return (
      <button
        type="button"
        key={t.id}
        onClick={() => onSelectThread(t.id)}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-[13px] transition",
          selected
            ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
            : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
        )}
      >
        <StatusDot status={t.status} />
        <span className="flex-1 truncate">{t.title}</span>
        {prof ? <Badge variant="muted" className="text-[10px]">{harnessShortLabel(prof.harnessId)}</Badge> : null}
      </button>
    );
  };

  if (collapsed) {
    return (
      <div className="flex w-10 shrink-0 flex-col items-center border-r border-[var(--sidebar-border)] bg-[var(--sidebar)] py-2.5">
        <Button variant="ghost" size="icon-sm" onClick={onToggleCollapse} title="Expand sidebar" aria-label="Expand sidebar">
          <PanelLeft className="h-4 w-4" />
        </Button>
      </div>
    );
  }

  return (
    <aside className="flex w-[260px] shrink-0 flex-col border-r border-[var(--sidebar-border)] bg-[var(--sidebar)]">
      <div className="flex items-center justify-between px-3 py-2.5">
        <div className="flex items-center gap-2 text-sm font-semibold tracking-tight text-[var(--sidebar-foreground)]">
          <BrandMark className="text-[var(--primary)]" />
          <span>Noodlecup</span>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={onToggleCollapse} title="Collapse sidebar" aria-label="Collapse sidebar">
          <PanelLeft className="h-4 w-4" />
        </Button>
      </div>

      <div className="px-2.5 pb-2">
        <Button variant="secondary" size="md" className="w-full justify-start gap-2 rounded-lg" onClick={onNewThread}>
          <Plus className="h-3.5 w-3.5" />
          <span>New Thread</span>
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {/* Projectless threads (threads with projectId === null) */}
        {projectlessThreads.length > 0 ? (
          <div className="mb-2.5">
            <button
              type="button"
              onClick={() => setProjectlessCollapsed((v) => !v)}
              className="flex w-full cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-xs font-medium text-[var(--foreground)] transition hover:bg-[var(--state-hover)]"
              aria-expanded={!projectlessCollapsed}
            >
              {projectlessCollapsed ? (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
              )}
              <Inbox className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
              <span className="min-w-0 flex-1 truncate text-left">No project</span>
              <span className={countBadgeClass}>{projectlessThreads.length}</span>
            </button>
            {projectlessCollapsed ? null : (
              <div className="mt-0.5 space-y-0.5">{projectlessThreads.map(renderThreadRow)}</div>
            )}
          </div>
        ) : null}

        <div className="flex items-center justify-between px-1.5 py-1.5">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">Projects</span>
          <div className="flex items-center gap-0.5">
            <Button variant="ghost" size="xs" className="h-5 gap-1 px-1.5 text-[11px]" onClick={onManageProjects} title="Manage projects">
              <Settings2 className="h-3 w-3" />
              <span>Manage</span>
            </Button>
            <Button variant="ghost" size="xs" className="h-5 gap-1 px-1.5 text-[11px]" onClick={onAddProject} title="Add a project from the folder browser">
              <FolderPlus className="h-3 w-3" />
              <span>Add</span>
            </Button>
          </div>
        </div>

        {/* Every project renders as a collapsible group — all threads always visible */}
        {projects.map((p) => {
          const projectThreads = threads.filter((t) => t.projectId === p.id);
          const isCollapsed = collapsedProjects.has(p.id);
          return (
            <div key={p.id} className="mb-2.5">
              <div className="group flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition hover:bg-[var(--state-hover)]">
                <button
                  type="button"
                  onClick={() => toggleProject(p.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                  aria-expanded={!isCollapsed}
                  aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${p.name}`}
                  title={p.rootPath}
                >
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                  )}
                  <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                  <span className="min-w-0 flex-1 truncate font-medium text-[var(--foreground)]">{p.name}</span>
                  <span className={countBadgeClass}>{projectThreads.length}</span>
                </button>
                <button
                  type="button"
                  className="cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] opacity-0 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] group-hover:opacity-100"
                  title={`New thread in ${p.name}`}
                  aria-label={`New thread in ${p.name}`}
                  onClick={() => onNewThreadForProject(p.id)}
                >
                  <Plus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  className="cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] opacity-0 transition hover:bg-[var(--surface-destructive)] hover:text-[var(--destructive-text)] group-hover:opacity-100"
                  title="Delete project"
                  aria-label={`Delete project ${p.name}`}
                  onClick={() => onDeleteProject(p.id)}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
              {isCollapsed ? null : (
                <div className="mt-0.5 space-y-0.5">
                  {projectThreads.map(renderThreadRow)}
                  {projectThreads.length === 0 ? (
                    <div className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">No threads</div>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}

        {projects.length === 0 ? (
          <div className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">
            No projects yet. Start a projectless thread above, or click “Add” to browse a project folder.
          </div>
        ) : null}
      </div>

      <div className="flex items-center gap-1 border-t border-[var(--sidebar-border)] px-2 py-2">
        <Button variant="ghost" size="md" className="min-w-0 flex-1 justify-start gap-2 rounded-lg px-2" onClick={onOpenProviders}>
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Providers &amp; Accounts</span>
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onToggleTheme}
          title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          aria-label="Toggle color theme"
        >
          {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </Button>
      </div>
    </aside>
  );
}
