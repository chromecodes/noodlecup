import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PatchThreadInput, ProfileRecord, ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { Popover } from "@base-ui/react/popover";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Folder,
  FolderPlus,
  Inbox,
  ListFilter,
  MessageSquare,
  Moon,
  PanelLeft,
  Pin,
  Plus,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  type LucideIcon,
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
import { BrandMark } from "./BrandMark.js";
import { ThreadMenu } from "./ThreadMenu.js";
import { Button } from "./ui/button.js";

const countBadgeClass =
  "inline-flex shrink-0 items-center rounded bg-[var(--muted)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted-foreground)]";

/** Tiny, low-opacity harness glyph shown in the row's fixed left slot when read/idle. */
const HARNESS_ICON: Record<string, LucideIcon> = {
  pi: Cpu,
  antigravity: Sparkles,
  opencode: Terminal,
  mock: MessageSquare,
};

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
  const HarnessGlyph = profile ? HARNESS_ICON[profile.harnessId] : undefined;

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
        // The ⋯ trigger and quick actions manage themselves; don't also select the thread.
        if ((e.target as HTMLElement).closest("[data-thread-menu-trigger], [data-thread-quick-action]")) return;
        onSelectThread(thread.id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectThread(thread.id); }
      }}
      onContextMenu={(e) => { e.preventDefault(); setMenuOpen(true); }}
      className={cn(
        "group/thread flex w-full cursor-pointer items-center gap-1.5 rounded-md border border-transparent py-1.5 pl-5 pr-1.5 text-left transition",
        selected
          ? "bg-[var(--state-active)] text-[var(--foreground)]"
          : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
      )}
    >
      {/* Fixed left slot: running pulse → unread dot → subtle harness glyph. */}
      <span className="flex w-4 shrink-0 items-center justify-center" aria-hidden={!running && !unread}>
        {running ? (
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--attention)]" title="Running" aria-label="Running" />
        ) : unread ? (
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--primary)]" title="Unread" aria-label="Unread" />
        ) : HarnessGlyph ? (
          <HarnessGlyph className="h-3 w-3 text-[var(--subtle-foreground)] opacity-60" aria-label={profile?.harnessId} />
        ) : null}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[13px]",
          unread || selected ? "font-medium text-[var(--foreground)]" : "text-[var(--muted-foreground)]",
        )}
      >
        {thread.title}
      </span>
      {/* Right hover quick-actions — zero visual noise at rest. */}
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

/** Collapsible group header (Pinned / project / Threads) with collapse-safe activity dot. */
function GroupHeader({
  label,
  icon,
  count,
  collapsed,
  onToggle,
  activity,
  actions,
  title,
}: {
  label: string;
  icon: ReactNode;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  activity?: GroupActivity;
  actions?: ReactNode;
  title?: string;
}) {
  const showActivityDot = collapsed && activity != null && (activity.hasRunning || activity.hasUnread);
  return (
    <div className="group flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition hover:bg-[var(--state-hover)]">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-label={`${collapsed ? "Expand" : "Collapse"} ${label}`}
        title={title}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
      >
        {collapsed ? (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
        )}
        {icon}
        <span className="min-w-0 flex-1 truncate font-medium text-[var(--foreground)]">{label}</span>
        {showActivityDot ? (
          activity.hasRunning ? (
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--attention)]" title="Running" aria-label="Running threads" />
          ) : (
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--primary)]" title="Unread" aria-label="Unread threads" />
          )
        ) : null}
        <span className={countBadgeClass}>{count}</span>
      </button>
      {actions}
    </div>
  );
}

/** One row inside the filter popover. */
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
  onPatchThread: (id: string, patch: PatchThreadInput) => void;
  onDeleteThread: (id: string) => void;
  onRegenerateTitle: (id: string) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}) {
  // Collapsed project sections persist across sessions; Pinned/Threads groups and filters are session-local.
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

      {/* Action row: New Thread + compact filter popover. */}
      <div className="flex items-center gap-1.5 px-2.5 pb-2">
        <Button variant="secondary" size="md" className="min-w-0 flex-1 justify-start gap-2 rounded-lg" onClick={onNewThread}>
          <Plus className="h-3.5 w-3.5" />
          <span>New Thread</span>
        </Button>
        <Popover.Root>
          <Popover.Trigger
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--muted-foreground)] outline-none transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            title="Filter threads"
            aria-label="Filter threads"
          >
            <ListFilter className="h-4 w-4" />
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
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {/* 1. Pinned — dedicated top group, only when non-empty. */}
        {grouped.pinned.length > 0 ? (
          <div className="mb-2.5">
            <GroupHeader
              label="Pinned"
              icon={<Pin className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />}
              count={grouped.pinned.length}
              collapsed={pinnedCollapsed}
              onToggle={() => setPinnedCollapsed((v) => !v)}
              activity={groupActivity(grouped.pinned)}
            />
            {pinnedCollapsed ? null : (
              <div className="mt-0.5 space-y-0.5">{grouped.pinned.map(renderThreadRow)}</div>
            )}
          </div>
        ) : null}

        {/* 2. Projects divider with subtle Manage / Add icon buttons. */}
        <div className="flex items-center justify-between px-1.5 py-1.5">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--subtle-foreground)]">Projects</span>
          <div className="flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon-sm"
              className="h-6 w-6"
              onClick={onManageProjects}
              title="Manage projects"
              aria-label="Manage projects"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="h-6 w-6"
              onClick={onAddProject}
              title="Add a project from the folder browser"
              aria-label="Add project"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Every project renders as a collapsible group — all visible threads always listed. */}
        {projects.map((p) => {
          const projectThreads = grouped.byProject.get(p.id) ?? [];
          if (!filters.showEmptyProjects && projectThreads.length === 0) return null;
          const isCollapsed = collapsedProjects.has(p.id);
          return (
            <div key={p.id} className="mb-2.5">
              <GroupHeader
                label={p.name}
                title={p.rootPath}
                icon={<Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />}
                count={projectThreads.length}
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
              {isCollapsed ? null : (
                <div className="mt-0.5 space-y-0.5">
                  {projectThreads.map(renderThreadRow)}
                  {projectThreads.length === 0 ? (
                    <div className="px-2 py-1 text-xs italic text-[var(--subtle-foreground)]">No threads</div>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}

        {projects.length === 0 ? (
          <div className="px-2 py-1 text-xs text-[var(--subtle-foreground)]">
            No projects yet. Start a projectless thread below, or click “Add” to browse a project folder.
          </div>
        ) : null}

        {/* 3. Threads — projectless threads (BB's "Threads" label). */}
        {grouped.general.length > 0 ? (
          <div className="mb-2.5 mt-1">
            <GroupHeader
              label="Threads"
              icon={<Inbox className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />}
              count={grouped.general.length}
              collapsed={projectlessCollapsed}
              onToggle={() => setProjectlessCollapsed((v) => !v)}
              activity={groupActivity(grouped.general)}
            />
            {projectlessCollapsed ? null : (
              <div className="mt-0.5 space-y-0.5">{grouped.general.map(renderThreadRow)}</div>
            )}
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