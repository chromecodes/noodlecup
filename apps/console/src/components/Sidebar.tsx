import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PatchThreadInput, ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { Popover } from "@base-ui/react/popover";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronRight,
  CirclePlus,
  FolderPlus,
  ListFilter,
  Moon,
  PanelLeft,
  Plus,
  Settings2,
  SlidersHorizontal,
  Sun,
  Trash2,
} from "lucide-react";
import {
  DEFAULT_SIDEBAR_FILTERS,
  groupActivity,
  groupThreadsForSidebar,
  isRunning,
  isUnread,
  toggleLifecycleFilter,
  type GroupActivity,
  type SidebarFilters,
} from "../lib/sidebar.js";
import type { ThemeMode } from "../lib/prefs.js";
import { readCollapsedProjectsPref, writeCollapsedProjectsPref } from "../lib/prefs.js";
import { cn } from "../lib/cn.js";
import { ProviderIcon } from "./ProviderIcon.js";
import { ThreadMenu } from "./ThreadMenu.js";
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

  const isArchived = thread.archivedAt != null;
  const unread = isUnread(thread);
  const running = isRunning(thread);

  if (renaming) {
    return (
      <div className="flex w-full items-center gap-2 rounded-lg bg-[var(--state-active)] px-2 py-1">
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
        if ((e.target as HTMLElement).closest("[data-thread-menu-trigger], [data-thread-quick-action]")) return;
        onSelectThread(thread.id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectThread(thread.id); }
      }}
      onContextMenu={(e) => { e.preventDefault(); setMenuOpen(true); }}
      className={cn(
        "group/thread flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition",
        selected
          ? "bg-[var(--state-active)] text-[var(--foreground)]"
          : "text-[var(--readback-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
      )}
    >
      {/* Fixed left slot: running pulse → unread dot → monochrome harness glyph. */}
      <span className="flex w-4 shrink-0 items-center justify-center" aria-hidden={!running && !unread}>
        {running ? (
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--attention)]" title="Running" aria-label="Running" />
        ) : unread ? (
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--primary)]" title="Unread" aria-label="Unread" />
        ) : (
          <ProviderIcon
            harnessId={profile?.harnessId}
            className="h-3.5 w-3.5 text-[var(--subtle-foreground)] opacity-85"
          />
        )}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[13px]",
          selected || unread ? "font-medium text-[var(--foreground)]" : "font-normal text-[var(--readback-foreground)]",
        )}
      >
        {thread.title}
      </span>
      <button
        type="button"
        data-thread-quick-action
        onClick={(e) => {
          e.stopPropagation();
          onPatchThread(thread.id, { archivedAt: isArchived ? null : Date.now() });
        }}
        className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] opacity-0 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:opacity-100 group-hover/thread:opacity-100"
        title={isArchived ? "Unarchive" : "Archive"}
        aria-label={isArchived ? `Unarchive ${thread.title}` : `Archive ${thread.title}`}
      >
        {isArchived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
      </button>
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

/** Quiet BB-style section label: no folder icon, no count badge, trailing `>` when collapsed. */
function SectionLabel({
  label,
  collapsed,
  onToggle,
  activity,
  actions,
  title,
}: {
  label: string;
  collapsed: boolean;
  onToggle: () => void;
  activity?: GroupActivity;
  actions?: ReactNode;
  title?: string;
}) {
  const showActivityDot = collapsed && activity != null && (activity.hasRunning || activity.hasUnread);
  return (
    <div className="group flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-[var(--state-hover)]">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-label={`${collapsed ? "Expand" : "Collapse"} ${label}`}
        title={title}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left"
      >
        <span className="truncate text-[12px] font-normal text-[var(--subtle-foreground)] group-hover:text-[var(--muted-foreground)]">
          {label}
        </span>
        {collapsed ? (
          <ChevronRight className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)] opacity-60" />
        ) : null}
        {showActivityDot ? (
          activity.hasRunning ? (
            <span className="ml-0.5 h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--attention)]" title="Running" aria-label="Running threads" />
          ) : (
            <span className="ml-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--primary)]" title="Unread" aria-label="Unread threads" />
          )
        ) : null}
      </button>
      {actions}
    </div>
  );
}

function FilterToggle({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs text-[var(--foreground)] transition hover:bg-[var(--state-hover)]"
    >
      <span>{label}</span>
      <span
        className={cn(
          "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition",
          checked
            ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
            : "border-[var(--border)] bg-transparent",
        )}
        aria-hidden
      >
        {checked ? <Check className="h-2.5 w-2.5" /> : null}
      </span>
    </button>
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
  onNewThreadForProject,
  onAddProject,
  onManageProjects,
  onDeleteProject,
  onOpenProviders,
  onPatchThread,
  onDeleteThread,
  onRegenerateTitle,
  theme,
  onToggleTheme,
  hideFooter = false,
  width,
}: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  projects: ProjectRecord[];
  profiles: ProfileRecord[];
  threads: ThreadRecord[];
  activeThreadId: string | null;
  onSelectThread: (id: string) => void;
  onNewThread: () => void;
  onNewThreadForProject: (projectId: string) => void;
  onAddProject: () => void;
  onManageProjects: () => void;
  onDeleteProject: (id: string) => void;
  onOpenProviders: () => void;
  onPatchThread: (id: string, patch: PatchThreadInput) => void;
  onDeleteThread: (id: string) => void;
  onRegenerateTitle: (id: string) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  /** When true, Providers + theme toggle are omitted (they live on the activity rail instead). */
  hideFooter?: boolean;
  /** Shell-controlled Module Nav Column width (overrides the default 260px). */
  width?: number;
}) {
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => new Set(readCollapsedProjectsPref()));
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  const [projectlessCollapsed, setProjectlessCollapsed] = useState(false);
  const [filters, setFilters] = useState<SidebarFilters>(DEFAULT_SIDEBAR_FILTERS);

  const grouped = useMemo(() => groupThreadsForSidebar(threads, filters), [threads, filters]);
  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);

  const toggleProject = (id: string) => {
    setCollapsedProjects((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeCollapsedProjectsPref([...next]);
      return next;
    });
  };

  const renderThreadRow = (t: ThreadRecord) => (
    <ThreadRow
      key={t.id}
      thread={t}
      profile={profileById.get(t.profileId)}
      selected={t.id === activeThreadId}
      onSelectThread={onSelectThread}
      onPatchThread={onPatchThread}
      onDeleteThread={onDeleteThread}
      onRegenerateTitle={onRegenerateTitle}
    />
  );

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
    <aside
      className="flex h-full min-h-0 min-w-0 shrink-0 flex-col bg-transparent"
      style={{ width: width ?? 260 }}
    >
      {/* Flat BB-style top row: ⊕ New thread + quiet Filter / Collapse icons */}
      <div className="flex items-center gap-1 px-2 py-2">
        <button
          type="button"
          onClick={onNewThread}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] font-medium text-[var(--foreground)] transition hover:bg-[var(--state-hover)]"
        >
          <CirclePlus className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
          <span className="truncate">New thread</span>
        </button>

        <Popover.Root>
          <Popover.Trigger
            className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] opacity-70 outline-none transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] hover:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            title="Filter threads"
            aria-label="Filter threads"
          >
            <ListFilter className="h-3.5 w-3.5" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-50">
              <Popover.Popup className="w-52 rounded-xl border border-[var(--border)] bg-[var(--popover)] p-1.5 text-[var(--foreground)] shadow-xl outline-none">
                <FilterToggle
                  label="Active"
                  checked={filters.showActive}
                  onToggle={() => setFilters((f) => toggleLifecycleFilter(f, "showActive"))}
                />
                <FilterToggle
                  label="Archived"
                  checked={filters.showArchived}
                  onToggle={() => setFilters((f) => toggleLifecycleFilter(f, "showArchived"))}
                />
                <div className="my-1 border-t border-[var(--border-seam)]" />
                <FilterToggle
                  label="Show empty projects"
                  checked={filters.showEmptyProjects}
                  onToggle={() => setFilters((f) => ({ ...f, showEmptyProjects: !f.showEmptyProjects }))}
                />
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>

        <button
          type="button"
          onClick={onToggleCollapse}
          title="Collapse sidebar"
          aria-label="Collapse sidebar"
          className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] opacity-70 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] hover:opacity-100"
        >
          <PanelLeft className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Scrollable thread list: Pinned → Threads → Projects */}
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {grouped.pinned.length > 0 ? (
          <div className="mb-3">
            <SectionLabel
              label="Pinned"
              collapsed={pinnedCollapsed}
              onToggle={() => setPinnedCollapsed((v) => !v)}
              activity={groupActivity(grouped.pinned)}
            />
            {pinnedCollapsed ? null : (
              <div className="mt-0.5 space-y-0.5">{grouped.pinned.map(renderThreadRow)}</div>
            )}
          </div>
        ) : null}

        {grouped.general.length > 0 ? (
          <div className="mb-3">
            <SectionLabel
              label="Threads"
              collapsed={projectlessCollapsed}
              onToggle={() => setProjectlessCollapsed((v) => !v)}
              activity={groupActivity(grouped.general)}
              actions={
                <button
                  type="button"
                  onClick={onNewThread}
                  title="New thread"
                  aria-label="New standalone thread"
                  className="cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] opacity-0 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <Plus className="h-3 w-3" />
                </button>
              }
            />
            {projectlessCollapsed ? null : (
              <div className="mt-0.5 space-y-0.5">{grouped.general.map(renderThreadRow)}</div>
            )}
          </div>
        ) : null}

        {projects.map((p) => {
          const projectThreads = grouped.byProject.get(p.id) ?? [];
          if (!filters.showEmptyProjects && projectThreads.length === 0) return null;
          const isCollapsed = collapsedProjects.has(p.id);
          return (
            <div key={p.id} className="mb-2.5">
              <SectionLabel
                label={p.name}
                title={p.rootPath}
                collapsed={isCollapsed}
                onToggle={() => toggleProject(p.id)}
                activity={groupActivity(projectThreads)}
                actions={
                  <>
                    <button
                      type="button"
                      className="cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] opacity-0 transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:opacity-100 group-hover:opacity-100"
                      title={`New thread in ${p.name}`}
                      aria-label={`New thread in ${p.name}`}
                      onClick={() => onNewThreadForProject(p.id)}
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      className="cursor-pointer rounded p-0.5 text-[var(--subtle-foreground)] opacity-0 transition hover:bg-[var(--surface-destructive)] hover:text-[var(--destructive-text)] focus-visible:opacity-100 group-hover:opacity-100"
                      title="Delete project"
                      aria-label={`Delete project ${p.name}`}
                      onClick={() => onDeleteProject(p.id)}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </>
                }
              />
              {isCollapsed || projectThreads.length === 0 ? null : (
                <div className="mt-0.5 space-y-0.5">{projectThreads.map(renderThreadRow)}</div>
              )}
            </div>
          );
        })}

        {projects.length === 0 && grouped.general.length === 0 && grouped.pinned.length === 0 ? (
          <div className="px-2 py-2 text-xs text-[var(--subtle-foreground)]">
            No threads yet. Click “New thread” above or add a project below.
          </div>
        ) : null}
      </div>

      {/* Quiet single-row footer */}
      <div className="flex items-center gap-0.5 border-t border-[var(--sidebar-border)] px-2 py-2">
        {hideFooter ? null : (
          <Button
            variant="ghost"
            size="sm"
            className="min-w-0 flex-1 justify-start gap-2 rounded-lg px-2 text-xs text-[var(--muted-foreground)]"
            onClick={onOpenProviders}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Providers</span>
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onAddProject}
          title="Add project"
          aria-label="Add project"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onManageProjects}
          title="Manage projects"
          aria-label="Manage projects"
        >
          <Settings2 className="h-3.5 w-3.5" />
        </Button>
        {hideFooter ? null : (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onToggleTheme}
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            aria-label="Toggle color theme"
          >
            {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </Button>
        )}
      </div>
    </aside>
  );
}
