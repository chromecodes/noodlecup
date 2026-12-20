import { useEffect, useRef, useState } from "react";
import type { PatchThreadInput, ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import {
  ChevronRight,
  Folder,
  FolderPlus,
  Moon,
  PanelLeft,
  Pin,
  Plus,
  Settings2,
  SlidersHorizontal,
  Sun,
  Trash2,
} from "lucide-react";
import { harnessShortLabel } from "../lib/format.js";
import type { ThemeMode } from "../lib/prefs.js";
import { cn } from "../lib/cn.js";
import { BrandMark } from "./BrandMark.js";
import { ProjectSelector } from "./ProjectSelector.js";
import { StatusDot } from "./StatusDot.js";
import { ThreadMenu } from "./ThreadMenu.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";

function ThreadRow({
  thread,
  profile,
  selected,
  onSelectThread,
  onPatchThread,
  onDeleteThread,
  onRegenerateTitle,
}: {
  thread: ThreadRecord;
  profile: ProfileRecord | undefined;
  selected: boolean;
  onSelectThread: (id: string) => void;
  onPatchThread: (id: string, patch: PatchThreadInput) => void;
  onDeleteThread: (id: string) => void;
  onRegenerateTitle: (id: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState(thread.title);
  const renamingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    renamingRef.current = renaming;
    if (renaming) inputRef.current?.select();
  }, [renaming]);

  const commitRename = () => {
    if (!renamingRef.current) return;
    renamingRef.current = false;
    setRenaming(false);
    const v = draftTitle.trim();
    if (v && v !== thread.title) onPatchThread(thread.id, { title: v });
  };

  const cancelRename = () => {
    renamingRef.current = false;
    setDraftTitle(thread.title);
    setRenaming(false);
  };

  const isPinned = thread.pinnedAt != null;
  const isUnread = (thread.lastReadAt ?? 0) === 0;

  if (renaming) {
    return (
      <div className="flex w-full items-center gap-2 rounded-lg border border-[var(--surface-selected-border)] bg-[var(--surface-selected)] px-2 py-1">
        <input
          ref={inputRef}
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); commitRename(); }
            if (e.key === "Escape") { e.preventDefault(); cancelRename(); }
          }}
          className="w-full bg-transparent text-[13px] text-[var(--foreground)] outline-none"
          aria-label="Thread title"
          placeholder="Thread title"
        />
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        // The ⋯ trigger manages its own menu; don't also select the thread.
        if ((e.target as HTMLElement).closest("[data-thread-menu-trigger]")) return;
        onSelectThread(thread.id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectThread(thread.id); }
      }}
      onContextMenu={(e) => { e.preventDefault(); setMenuOpen(true); }}
      className={cn(
        "group/thread flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-[13px] transition",
        selected
          ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
          : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
      )}
    >
      <StatusDot status={thread.status} />
      {isPinned ? (
        <span className="flex shrink-0" title="Pinned">
          <Pin className="h-3 w-3 text-[var(--subtle-foreground)]" aria-label="Pinned" />
        </span>
      ) : null}
      <span className={cn("flex-1 truncate", isUnread && "font-semibold text-[var(--foreground)]")}>
        {thread.title}
      </span>
      {isUnread ? (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--primary)]" title="Unread" aria-label="Unread" />
      ) : null}
      {profile ? <Badge variant="muted" className="text-[10px]">{harnessShortLabel(profile.harnessId)}</Badge> : null}
      <ThreadMenu
        thread={thread}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        onPatch={(patch) => onPatchThread(thread.id, patch)}
        onRename={() => { setDraftTitle(thread.title); setRenaming(true); }}
        onRegenerate={() => onRegenerateTitle(thread.id)}
        onDelete={() => onDeleteThread(thread.id)}
      />
    </div>
  );
}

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
  onAddProject,
  onManageProjects,
  onDeleteProject,
  onOpenProviders,
  onPatchThread,
  onDeleteThread,
  onRegenerateTitle,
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
  onAddProject: () => void;
  onManageProjects: () => void;
  onDeleteProject: (id: string) => void;
  onOpenProviders: () => void;
  onPatchThread: (id: string, patch: PatchThreadInput) => void;
  onDeleteThread: (id: string) => void;
  onRegenerateTitle: (id: string) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}) {
  const [archivedOpen, setArchivedOpen] = useState(false);
  const focusedProject = selectedProjectId ? projects.find((p) => p.id === selectedProjectId) ?? null : null;

  const scopedArchived = focusedProject
    ? threads.filter((t) => t.projectId === focusedProject.id && t.archivedAt != null)
    : threads.filter((t) => t.archivedAt != null);
  const scopedActive = focusedProject
    ? threads.filter((t) => t.projectId === focusedProject.id && t.archivedAt == null)
    : threads.filter((t) => t.archivedAt == null);

  const renderThreadRow = (t: ThreadRecord) => (
    <ThreadRow
      key={t.id}
      thread={t}
      profile={profiles.find((x) => x.id === t.profileId)}
      selected={t.id === activeThreadId}
      onSelectThread={onSelectThread}
      onPatchThread={onPatchThread}
      onDeleteThread={onDeleteThread}
      onRegenerateTitle={onRegenerateTitle}
    />
  );

  const archivedSection = scopedArchived.length > 0 ? (
    <div className="mt-2 border-t border-[var(--border-seam)] pt-1.5">
      <button
        type="button"
        onClick={() => setArchivedOpen((v) => !v)}
        aria-expanded={archivedOpen}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)] transition hover:text-[var(--foreground)]"
      >
        <ChevronRight className={cn("h-3 w-3 shrink-0 transition-transform", archivedOpen && "rotate-90")} />
        <span>Archived ({scopedArchived.length})</span>
      </button>
      {archivedOpen ? (
        <div className="mt-0.5 space-y-0.5">{scopedArchived.map(renderThreadRow)}</div>
      ) : null}
    </div>
  ) : null;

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
            onAddProject={onAddProject}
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
          <div className="mt-0.5 space-y-0.5">
            {scopedActive.map(renderThreadRow)}
            {scopedActive.length === 0 ? (
              <div className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">No threads</div>
            ) : null}
            {archivedSection}
          </div>
        ) : (
          <>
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

            {projects.map((p) => {
              const projectThreads = threads.filter((t) => t.projectId === p.id && t.archivedAt == null);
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

            {archivedSection}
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