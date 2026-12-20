import { useMemo, useRef, useState } from "react";
import type { ProjectRecord, ThreadRecord } from "@noodlecup/domain";
import { Popover } from "@base-ui/react/popover";
import { Check, ChevronDown, Folder, Layers, Plus, Search, Settings2 } from "lucide-react";
import { cn } from "../lib/cn.js";
import { compactPath, filterProjects, projectThreadStats } from "../lib/projects.js";

export interface ProjectSelectorProps {
  projects: ProjectRecord[];
  threads: ThreadRecord[];
  /** `null` means "All Projects". */
  selectedProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  /** Opens the add-project flow (e.g. the sidebar AddProjectForm). */
  onAddProject?: () => void;
  /** Opens project management (rendered only when provided). */
  onManageProjects?: () => void;
}

/** BB-style project picker: subtle trigger row + searchable popover list. */
export function ProjectSelector({
  projects,
  threads,
  selectedProjectId,
  onSelectProject,
  onAddProject,
  onManageProjects,
}: ProjectSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const stats = useMemo(() => projectThreadStats(projects, threads), [projects, threads]);
  const selected = selectedProjectId ? projects.find((p) => p.id === selectedProjectId) ?? null : null;
  const filtered = useMemo(() => filterProjects(projects, query), [projects, query]);
  const anyRunning = useMemo(
    () => Object.values(stats.byProject).some((s) => s.hasRunning),
    [stats],
  );

  const selectedStat = selected ? stats.byProject[selected.id] : undefined;
  const triggerCount = selected ? selectedStat?.count ?? 0 : stats.total;
  const triggerRunning = selected ? selectedStat?.hasRunning ?? false : anyRunning;

  const pick = (id: string | null) => {
    onSelectProject(id);
    setOpen(false);
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <Popover.Trigger
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[13px] transition outline-none",
          "focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
          open
            ? "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]"
            : "border-[var(--border)] bg-[var(--surface-raised)] text-[var(--foreground)] hover:bg-[var(--state-hover)]",
        )}
        aria-label="Select project"
      >
        {selected ? (
          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
        ) : (
          <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium">
          {selected ? selected.name : "All Projects"}
        </span>
        {triggerRunning ? (
          <span
            className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--attention)]"
            title="Running thread"
            aria-label="Has running thread"
          />
        ) : null}
        <span className="inline-flex shrink-0 items-center rounded bg-[var(--muted)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted-foreground)]">
          {triggerCount}
        </span>
        <ChevronDown
          className={cn("h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)] transition-transform", open && "rotate-180")}
        />
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={6}
          className="z-50 w-[var(--anchor-width)]"
        >
          <Popover.Popup
            initialFocus={searchRef}
            className="rounded-xl border border-[var(--border)] bg-[var(--popover)] p-1 text-[var(--foreground)] shadow-xl outline-none"
          >
            <div className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-recessed)] px-2 py-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search projects…"
                aria-label="Search projects"
                className="w-full bg-transparent text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)]"
              />
            </div>

            <div className="mt-1">
              <button
                type="button"
                onClick={() => pick(null)}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition",
                  selectedProjectId === null
                    ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                    : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                )}
              >
                <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                <span className="min-w-0 flex-1 truncate font-medium">All Projects</span>
                <span className="inline-flex shrink-0 items-center rounded bg-[var(--muted)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted-foreground)]">
                  {stats.total}
                </span>
                {selectedProjectId === null ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--file-accent)]" /> : null}
              </button>
            </div>

            <div className="max-h-[260px] overflow-y-auto py-0.5">
              {filtered.map((p) => {
                const stat = stats.byProject[p.id];
                const isSelected = p.id === selectedProjectId;
                return (
                  <button
                    type="button"
                    key={p.id}
                    onClick={() => pick(p.id)}
                    title={p.rootPath}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition",
                      isSelected
                        ? "bg-[var(--surface-selected)]"
                        : "hover:bg-[var(--state-hover)]",
                    )}
                  >
                    <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--foreground)]">
                        <span className="truncate">{p.name}</span>
                        {stat?.hasRunning ? (
                          <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--attention)]" title="Running thread" />
                        ) : stat?.hasError ? (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--destructive)]" title="Errored thread" />
                        ) : null}
                      </span>
                      <span className="block truncate text-[11px] text-[var(--muted-foreground)]">{compactPath(p.rootPath)}</span>
                    </span>
                    <span className="inline-flex shrink-0 items-center rounded bg-[var(--muted)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted-foreground)]">
                      {stat?.count ?? 0}
                    </span>
                    {isSelected ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--file-accent)]" /> : null}
                  </button>
                );
              })}
              {filtered.length === 0 ? (
                <div className="px-2 py-3 text-center text-xs text-[var(--subtle-foreground)]">No projects match “{query}”.</div>
              ) : null}
            </div>

            {onAddProject || onManageProjects ? (
              <div className="mt-1 border-t border-[var(--border-hairline)] pt-1">
                {onAddProject ? (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onAddProject();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span>Add project…</span>
                  </button>
                ) : null}
                {onManageProjects ? (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onManageProjects();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
                  >
                    <Settings2 className="h-3.5 w-3.5 shrink-0" />
                    <span>Manage projects…</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}