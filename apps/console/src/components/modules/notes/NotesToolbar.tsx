import { LayoutGrid, List, RefreshCw, Search, X } from "lucide-react";
import type { NoteFilter, NotesViewMode } from "../../../lib/notes.js";
import { cn } from "../../../lib/cn.js";
import { Input } from "../../ui/input.js";

/**
 * Sticky Notes toolbar (blueprint §5): `#label`-aware search with a clear
 * button, All / Pinned / Checklists / Archived filter chips plus dynamic
 * label chips, the persisted grid/list view toggle, and an honest refresh.
 */

const FILTER_CHIPS: Array<{ id: NoteFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "pinned", label: "Pinned" },
  { id: "checklist", label: "Checklists" },
  { id: "archived", label: "Archived" },
];

const chipBase =
  "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";
const chipIdle =
  "border-[var(--border-hairline)] text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]";
const chipActive =
  "border-[var(--surface-selected-border)] bg-[var(--surface-selected)] text-[var(--foreground)]";

export function NotesToolbar({
  search,
  onSearchChange,
  filter,
  onFilterChange,
  activeLabel,
  onLabelChange,
  labelChips,
  viewMode,
  onViewModeChange,
  onRefresh,
  loading,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  filter: NoteFilter;
  onFilterChange: (filter: NoteFilter) => void;
  activeLabel: string | null;
  onLabelChange: (label: string | null) => void;
  labelChips: ReadonlyArray<{ label: string; count: number }>;
  viewMode: NotesViewMode;
  onViewModeChange: (mode: NotesViewMode) => void;
  onRefresh: () => void;
  loading: boolean;
}) {
  return (
    <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--canvas)] px-4 pt-3 pb-2">
      {/* Row 1: search + view toggle + refresh */}
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 max-w-md flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--subtle-foreground)]"
            aria-hidden
          />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search notes, checklists, #labels…"
            aria-label="Search notes"
            className="h-8 w-full pr-7 pl-8 text-xs"
          />
          {search.length > 0 ? (
            <button
              type="button"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => onSearchChange("")}
              className="absolute top-1/2 right-1.5 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          ) : null}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <div
            className="flex items-center gap-0.5 rounded-md border border-[var(--border)] p-0.5"
            role="group"
            aria-label="View mode"
          >
            <button
              type="button"
              aria-label="Grid view"
              title="Grid (masonry) view"
              aria-pressed={viewMode === "grid"}
              onClick={() => onViewModeChange("grid")}
              className={cn(
                "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded transition",
                viewMode === "grid"
                  ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "text-[var(--subtle-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              aria-label="List view"
              title="List view"
              aria-pressed={viewMode === "list"}
              onClick={() => onViewModeChange("list")}
              className={cn(
                "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded transition",
                viewMode === "list"
                  ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "text-[var(--subtle-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              <List className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
          <button
            type="button"
            aria-label="Refresh notes"
            title="Refresh notes"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)] disabled:opacity-40"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden />
          </button>
        </div>
      </div>
      {/* Row 2: filter chips + dynamic label chips */}
      <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
        {FILTER_CHIPS.map((chip) => {
          const active = filter === chip.id && activeLabel === null;
          return (
            <button
              key={chip.id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                onFilterChange(chip.id);
                onLabelChange(null);
              }}
              className={cn(chipBase, active ? chipActive : chipIdle)}
            >
              {chip.label}
            </button>
          );
        })}
        {labelChips.length > 0 ? (
          <>
            <span className="mx-1 h-4 w-px shrink-0 bg-[var(--border-hairline)]" aria-hidden />
            {labelChips.map(({ label, count }) => {
              const active = activeLabel === label;
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onLabelChange(active ? null : label)}
                  className={cn(chipBase, active ? chipActive : chipIdle)}
                  title={`${count} note${count === 1 ? "" : "s"} labeled ${label}`}
                >
                  #{label}
                  {count > 1 ? <span className="text-[var(--subtle-foreground)] tabular-nums">{count}</span> : null}
                </button>
              );
            })}
          </>
        ) : null}
      </div>
    </div>
  );
}
