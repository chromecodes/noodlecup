import type { ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { Folder, FolderPlus, Moon, PanelLeft, Plus, SlidersHorizontal, Sun, Trash2 } from "lucide-react";
import { harnessShortLabel } from "../lib/format.js";
import type { ThemeMode } from "../lib/prefs.js";
import { cn } from "../lib/cn.js";
import { AddProjectForm } from "./AddProjectForm.js";
import { BrandMark } from "./BrandMark.js";
import { ProjectSelector } from "./ProjectSelector.js";
import { StatusDot } from "./StatusDot.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";

export function Sidebar({
  collapsed,
  onToggleCollapse,
  projects,
  profiles,
  threads,
  activeThreadId,
  onSelectThread,
  onNewThread,
  selectedProjectId,
  onSelectProject,
  onManageProjects,
  addingProject,
  onToggleAddProject,
  onCreateProject,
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
  onNewThread: () => void;
  /** Currently focused project filter; `null`/undefined means "All Projects". */
  selectedProjectId?: string | null;
  onSelectProject?: (id: string | null) => void;
  onManageProjects?: () => void;
  addingProject: boolean;
  onToggleAddProject: (open: boolean) => void;
  onCreateProject: (name: string, rootPath: string) => Promise<void>;
  onDeleteProject: (id: string) => void;
  onOpenProviders: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}) {
  const focusedProject = selectedProjectId ? projects.find((p) => p.id === selectedProjectId) ?? null : null;
  const focusedThreads = focusedProject ? threads.filter((t) => t.projectId === focusedProject.id) : [];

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

      <div className="space-y-2 px-2.5 pb-2">
        {onSelectProject ? (
          <ProjectSelector
            projects={projects}
            threads={threads}
            selectedProjectId={selectedProjectId ?? null}
            onSelectProject={onSelectProject}
            onAddProject={() => onToggleAddProject(true)}
            onManageProjects={onManageProjects}
          />
        ) : null}
        <Button variant="secondary" size="md" className="w-full justify-start gap-2 rounded-lg" onClick={onNewThread}>
          <Plus className="h-3.5 w-3.5" />
          <span>New Thread</span>
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {focusedProject ? (
          <>
            {addingProject ? <AddProjectForm onDone={onCreateProject} onCancel={() => onToggleAddProject(false)} /> : null}
            <div className="mt-0.5 space-y-0.5">
              {focusedThreads.map(renderThreadRow)}
              {focusedThreads.length === 0 ? (
                <div className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">No threads</div>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between px-1.5 py-1.5">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">Projects</span>
              <Button variant="ghost" size="xs" className="h-5 gap-1 px-1.5 text-[11px]" onClick={() => onToggleAddProject(!addingProject)}>
                <FolderPlus className="h-3 w-3" />
                <span>Add</span>
              </Button>
            </div>

            {addingProject ? <AddProjectForm onDone={onCreateProject} onCancel={() => onToggleAddProject(false)} /> : null}

            {projects.map((p) => {
              const projectThreads = threads.filter((t) => t.projectId === p.id);
              return (
                <div key={p.id} className="mb-2.5">
                  <div className="group flex items-center justify-between gap-1 px-1.5 py-0.5 text-xs">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--foreground)]" title={p.rootPath}>
                      <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                      <span className="truncate">{p.name}</span>
                    </span>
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
                  <div className="mt-0.5 space-y-0.5">
                    {projectThreads.map(renderThreadRow)}
                    {projectThreads.length === 0 ? (
                      <div className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">No threads</div>
                    ) : null}
                  </div>
                </div>
              );
            })}

            {projects.length === 0 ? (
              <div className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">No projects yet. Click “Add” above.</div>
            ) : null}
          </>
        )}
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
