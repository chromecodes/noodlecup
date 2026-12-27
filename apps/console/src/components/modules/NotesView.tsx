import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Plus, StickyNote, Tag } from "lucide-react";
import type { NoteRecord, PatchNoteInput } from "@noodlecup/domain";
import { api } from "../../api.js";
import type { ModuleContext } from "../../modules/types.js";
import {
  NOTES_VIEW_MODE_KEY,
  collectLabelChips,
  duplicateNoteInput,
  filterNotes,
  noteColorOf,
  noteLabels,
  noteToMarkdown,
  parseViewMode,
  serializeViewMode,
  sortNotes,
  splitPinnedOthers,
  type NoteFilter,
  type NotesViewMode,
} from "../../lib/notes.js";
import { cn } from "../../lib/cn.js";
import { CopyButton } from "../CopyButton.js";
import { Button } from "../ui/button.js";
import { Badge } from "../ui/badge.js";
import { Dialog, DialogContent } from "../ui/dialog.js";
import { NotesToolbar } from "./notes/NotesToolbar.js";
import { QuickCaptureComposer, type ComposerMode } from "./notes/QuickCaptureComposer.js";
import { NoteCard } from "./notes/NoteCard.js";
import { NoteEditorDialog } from "./notes/NoteEditorDialog.js";

interface NotesModuleState {
  notes: NoteRecord[];
  loading: boolean;
  filter: NoteFilter;
  setFilter: (f: NoteFilter) => void;
  activeTag: string | null;
  setActiveTag: (t: string | null) => void;
  search: string;
  setSearch: (s: string) => void;
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  /** True while the quick-capture composer is expanded. */
  composing: boolean;
  /** Mode the composer expands in (text or checklist). */
  composerMode: ComposerMode;
  setComposerMode: (mode: ComposerMode) => void;
  /** Open (and expand) the quick-capture composer for a brand-new note. */
  startComposing: (mode?: ComposerMode) => void;
  /** Collapse the composer back to the "Take a note…" bar (pending edits flush first). */
  stopComposing: () => void;
  /** Persisted grid/list view mode (localStorage). */
  viewMode: NotesViewMode;
  setViewMode: (mode: NotesViewMode) => void;
  reload: () => Promise<void>;
  /** Fire-and-forget patch (errors surface via the module error sink). */
  patchNote: (id: string, patch: Parameters<typeof api.patchNote>[1]) => Promise<void>;
  /** Patch that throws, for callers tracking their own save status. */
  updateNote: (id: string, patch: Parameters<typeof api.patchNote>[1]) => Promise<NoteRecord>;
  /** Upsert a server-confirmed note into the local list. */
  applyNoteUpdate: (note: NoteRecord) => void;
}

const NotesContext = createContext<NotesModuleState | null>(null);

function useNotes(): NotesModuleState {
  const ctx = useContext(NotesContext);
  if (!ctx) throw new Error("Notes slots must render inside NotesModuleProvider");
  return ctx;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function NotesModuleProvider({ children, ctx }: { children: ReactNode; ctx: ModuleContext }) {
  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<NoteFilter>("all");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [composerMode, setComposerMode] = useState<ComposerMode>("text");
  const [viewMode, setViewModeState] = useState<NotesViewMode>(() => {
    try {
      return parseViewMode(localStorage.getItem(NOTES_VIEW_MODE_KEY));
    } catch {
      return "grid";
    }
  });
  const onErrorRef = useRef(ctx.onError);
  onErrorRef.current = ctx.onError;

  const setViewMode = useCallback((mode: NotesViewMode) => {
    setViewModeState(mode);
    try {
      localStorage.setItem(NOTES_VIEW_MODE_KEY, serializeViewMode(mode));
    } catch {
      /* storage errors are non-fatal */
    }
  }, []);

  const reload = useCallback(async () => {
    try {
      const all = await api.listNotes({ archived: "all" });
      setNotes(all);
    } catch (e) {
      onErrorRef.current?.(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const applyNoteUpdate = useCallback((note: NoteRecord) => {
    setNotes((cur) => {
      const idx = cur.findIndex((n) => n.id === note.id);
      if (idx === -1) return [...cur, note];
      const next = [...cur];
      next[idx] = note;
      return next;
    });
  }, []);

  const updateNote = useCallback(
    async (id: string, patch: Parameters<typeof api.patchNote>[1]) => {
      const updated = await api.patchNote(id, patch);
      applyNoteUpdate(updated);
      return updated;
    },
    [applyNoteUpdate],
  );

  const patchNote = useCallback(
    async (id: string, patch: Parameters<typeof api.patchNote>[1]) => {
      try {
        await updateNote(id, patch);
      } catch (e) {
        onErrorRef.current?.(errText(e));
      }
    },
    [updateNote],
  );

  const startComposing = useCallback((mode: ComposerMode = "text") => {
    setFilter("all");
    setActiveTag(null);
    setSelectedId(null);
    setComposerMode(mode);
    setComposing(true);
  }, []);

  const stopComposing = useCallback(() => {
    setComposing(false);
  }, []);

  const value = useMemo<NotesModuleState>(
    () => ({
      notes,
      loading,
      filter,
      setFilter,
      activeTag,
      setActiveTag,
      search,
      setSearch,
      selectedId,
      setSelectedId,
      composing,
      composerMode,
      setComposerMode,
      startComposing,
      stopComposing,
      viewMode,
      setViewMode,
      reload,
      patchNote,
      updateNote,
      applyNoteUpdate,
    }),
    [
      notes,
      loading,
      filter,
      activeTag,
      search,
      selectedId,
      composing,
      composerMode,
      setComposerMode,
      startComposing,
      stopComposing,
      viewMode,
      setViewMode,
      reload,
      patchNote,
      updateNote,
      applyNoteUpdate,
    ],
  );

  return <NotesContext.Provider value={value}>{children}</NotesContext.Provider>;
}

// ---------------------------------------------------------------------------
// Module Nav Column
// ---------------------------------------------------------------------------

const NAV_FILTERS: Array<{ id: NoteFilter; label: string }> = [
  { id: "all", label: "All Notes" },
  { id: "pinned", label: "Pinned" },
  { id: "checklist", label: "Checklist" },
  { id: "archived", label: "Archive" },
];

export function NotesNavSlot() {
  const { notes, filter, setFilter, activeTag, setActiveTag, startComposing } = useNotes();
  const labelChips = useMemo(() => collectLabelChips(notes.filter((n) => !n.archived)), [notes]);
  const counts = useMemo(
    () => ({
      archived: notes.filter((n) => n.archived).length,
      pinned: notes.filter((n) => n.pinned && !n.archived).length,
      checklist: notes.filter((n) => n.kind === "checklist" && !n.archived).length,
      all: notes.filter((n) => !n.archived).length,
    }),
    [notes],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pt-3 pb-2">
        <Button variant="secondary" size="sm" className="w-full justify-start" onClick={() => startComposing("text")}>
          <Plus className="h-3.5 w-3.5" aria-hidden />
          <span>New note</span>
        </Button>
      </div>
      <nav aria-label="Note filters" className="space-y-0.5 px-2.5 pb-3">
        {NAV_FILTERS.map((f) => {
          const selected = filter === f.id && activeTag === null;
          return (
            <button
              key={f.id}
              type="button"
              aria-current={selected ? "page" : undefined}
              onClick={() => {
                setFilter(f.id);
                setActiveTag(null);
              }}
              className={cn(
                "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                selected
                  ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
              )}
            >
              <span>{f.label}</span>
              <span className="text-[11px] text-[var(--subtle-foreground)] tabular-nums">{counts[f.id]}</span>
            </button>
          );
        })}
      </nav>
      <div className="px-5 pt-1 pb-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
        Labels
      </div>
      <div className="flex-1 space-y-0.5 overflow-y-auto px-2.5 pb-3">
        {labelChips.length === 0 ? (
          <p className="px-2.5 py-1 text-xs text-[var(--subtle-foreground)]">No labels yet.</p>
        ) : (
          labelChips.map(({ label, count }) => {
            const selected = activeTag === label;
            return (
              <button
                key={label}
                type="button"
                aria-current={selected ? "page" : undefined}
                onClick={() => setActiveTag(selected ? null : label)}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  selected
                    ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                    : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Tag className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
                  <span className="truncate">{label}</span>
                </span>
                <span className="text-[11px] text-[var(--subtle-foreground)] tabular-nums">{count}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

/**
 * Universal rule (blueprint §1.4): the module title no longer sits in the
 * Module Nav Column header — it lives on the Module Workspace Column header.
 * The Nav header slot stays empty & calm.
 */
export function NotesNavHeaderSlot() {
  return null;
}

/**
 * Notes-only rule (Keep blueprint §5): search moved to the workspace toolbar;
 * the Nav footer keeps its exported shape with a quiet counts line.
 */
export function NotesNavFooterSlot() {
  const { notes } = useNotes();
  const active = notes.filter((n) => !n.archived).length;
  const archived = notes.filter((n) => n.archived).length;
  return (
    <div className="space-y-1">
      <span className="flex items-center gap-1.5 text-[11px] text-[var(--subtle-foreground)]">
        <StickyNote className="h-3 w-3 shrink-0" aria-hidden />
        <span className="truncate">
          {active} active note{active === 1 ? "" : "s"}
          {archived > 0 ? ` · ${archived} archived` : ""}
        </span>
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Module Workspace Column
// ---------------------------------------------------------------------------

/** Universal rule (blueprint §1.4): module title on the left of the Module
 * Workspace Column header (search lives in the workspace toolbar). */
export function NotesWorkspaceHeaderSlot() {
  return (
    <div className="flex w-full items-center gap-2 px-3 py-1">
      <span className="truncate text-[13px] font-semibold text-[var(--foreground)]">Notes</span>
    </div>
  );
}

export function NotesWorkspaceSlot({ ctx }: { ctx: ModuleContext }) {
  const {
    notes,
    loading,
    filter,
    setFilter,
    activeTag,
    setActiveTag,
    search,
    setSearch,
    selectedId,
    setSelectedId,
    composing,
    composerMode,
    setComposerMode,
    startComposing,
    stopComposing,
    viewMode,
    setViewMode,
    reload,
    patchNote,
    applyNoteUpdate,
  } = useNotes();
  const [pendingDelete, setPendingDelete] = useState<NoteRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const labelChips = useMemo(() => collectLabelChips(notes.filter((n) => !n.archived)), [notes]);
  const visible = useMemo(
    () => sortNotes(filterNotes(notes, { filter, tag: activeTag, search })),
    [notes, filter, activeTag, search],
  );
  const { pinned, others } = useMemo(() => splitPinnedOthers(visible), [visible]);
  const showPinnedSection = filter !== "archived" && pinned.length > 0;

  const selectedNote = composing ? null : (notes.find((n) => n.id === selectedId) ?? null);

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await api.deleteNote(pendingDelete.id);
      setPendingDelete(null);
      if (selectedId === pendingDelete.id) setSelectedId(null);
      await reload();
    } catch (e) {
      ctx.onError?.(errText(e));
    } finally {
      setDeleting(false);
    }
  };

  const duplicateNote = async (note: NoteRecord): Promise<void> => {
    try {
      const created = await api.createNote(duplicateNoteInput(note));
      applyNoteUpdate(created);
    } catch (e) {
      ctx.onError?.(errText(e));
    }
  };

  const renderCard = (note: NoteRecord) => (
    <NoteCard
      key={note.id}
      note={note}
      onOpen={() => setSelectedId(note.id)}
      onPatch={(patch: PatchNoteInput) => void patchNote(note.id, patch)}
      onDuplicate={() => void duplicateNote(note)}
      onDeleteRequest={() => setPendingDelete(note)}
      labelSuggestions={labelChips}
    />
  );

  const renderSection = (list: NoteRecord[]) =>
    viewMode === "grid" ? (
      <div className="columns-1 gap-3 sm:columns-2 lg:columns-3 xl:columns-4">{list.map(renderCard)}</div>
    ) : (
      <div className="space-y-0">{list.map(renderCard)}</div>
    );

  const emptyMessage =
    search.trim().length > 0 || activeTag !== null
      ? "No notes match your search or filter."
      : filter === "archived"
        ? "No archived notes."
        : filter === "pinned"
          ? "No pinned notes yet — pin one from a card's hover actions."
          : filter === "checklist"
            ? "No checklist notes yet — create one with “New checklist” above."
            : "No notes yet — capture one with “Take a note…” above.";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <NotesToolbar
        search={search}
        onSearchChange={setSearch}
        filter={filter}
        onFilterChange={setFilter}
        activeLabel={activeTag}
        onLabelChange={setActiveTag}
        labelChips={labelChips}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        onRefresh={() => void reload()}
        loading={loading}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={cn("mx-auto w-full px-4 py-4", viewMode === "list" ? "max-w-2xl" : "max-w-6xl")}>
          <QuickCaptureComposer
            expanded={composing}
            mode={composerMode}
            onModeChange={setComposerMode}
            onExpand={startComposing}
            onCollapse={stopComposing}
            onError={(message) => ctx.onError?.(message)}
            onNoteSaved={applyNoteUpdate}
            labelSuggestions={labelChips}
          />
          {loading ? (
            <p className="px-1 py-6 text-sm text-[var(--muted-foreground)]">Loading notes…</p>
          ) : visible.length === 0 ? (
            <p className="px-1 py-6 text-sm text-[var(--muted-foreground)]">{emptyMessage}</p>
          ) : (
            <>
              {showPinnedSection ? (
                <section aria-label="Pinned notes" className="mb-4">
                  <h2 className="mb-2 px-1 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
                    Pinned
                  </h2>
                  {renderSection(pinned)}
                </section>
              ) : null}
              {others.length > 0 ? (
                <section aria-label={filter === "archived" ? "Archived notes" : "Other notes"}>
                  {showPinnedSection ? (
                    <h2 className="mb-2 px-1 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
                      Others
                    </h2>
                  ) : null}
                  {renderSection(others)}
                </section>
              ) : null}
            </>
          )}
        </div>
      </div>
      {selectedNote ? (
        <NoteEditorDialog
          key={selectedNote.id}
          note={selectedNote}
          ctx={ctx}
          onClose={() => setSelectedId(null)}
          onUpdated={applyNoteUpdate}
          onDeleteRequest={() => setPendingDelete(selectedNote)}
          labelSuggestions={labelChips}
        />
      ) : null}
      <Dialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <DialogContent title="Delete note?" onClose={() => setPendingDelete(null)} className="max-w-sm">
          <p className="text-sm text-[var(--muted-foreground)]">
            Delete "{pendingDelete?.title || "Untitled note"}" permanently? This cannot be undone.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPendingDelete(null)}>
              Cancel
            </Button>
            <Button variant="destructiveSolid" size="sm" disabled={deleting} onClick={() => void confirmDelete()}>
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Module Sub Actions Column
// ---------------------------------------------------------------------------

export function NotesSubActionsSlot({ ctx }: { ctx: ModuleContext }) {
  const { notes, selectedId } = useNotes();
  const note = notes.find((n) => n.id === selectedId) ?? null;

  if (!note) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-start gap-2 p-4">
        <StickyNote className="h-5 w-5 text-[var(--subtle-foreground)]" aria-hidden />
        <p className="text-sm font-medium text-[var(--foreground)]">Note Details</p>
        <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
          Select a note to see its details, export it as Markdown, or send it to Chat. Press
          Ctrl/Cmd+J to collapse this Module Sub Actions Column.
        </p>
      </div>
    );
  }

  const markdown = noteToMarkdown(note);
  const progress = {
    done: note.checklistItems.filter((i) => i.done).length,
    total: note.checklistItems.length,
  };
  const color = noteColorOf(note);
  const labels = noteLabels(note);
  const sendToChat = () => {
    ctx.insertComposerText?.(markdown);
    if (ctx.activeThreadId) ctx.openThread(ctx.activeThreadId);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div>
        <h3 className="text-sm font-semibold text-[var(--foreground)]">{note.title || "Untitled note"}</h3>
        <p className="mt-0.5 text-[11px] text-[var(--subtle-foreground)]">
          {note.kind === "checklist" ? `Checklist · ${progress.done}/${progress.total} done` : "Text note"}
          {color !== "default" ? ` · ${color[0]?.toUpperCase()}${color.slice(1)}` : ""}
          {note.pinned ? " · Pinned" : ""}
          {note.archived ? " · Archived" : ""}
        </p>
      </div>
      <dl className="space-y-1 text-[11px] text-[var(--muted-foreground)]">
        <div className="flex justify-between gap-2">
          <dt>Created</dt>
          <dd className="text-[var(--foreground)]">{new Date(note.createdAt).toLocaleString()}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Updated</dt>
          <dd className="text-[var(--foreground)]">{new Date(note.updatedAt).toLocaleString()}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Labels</dt>
          <dd className="text-[var(--foreground)]">{labels.length > 0 ? labels.join(", ") : "—"}</dd>
        </div>
      </dl>
      {labels.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {labels.map((label) => (
            <Badge key={label} variant="muted">
              #{label}
            </Badge>
          ))}
        </div>
      ) : null}
      <div className="rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-recessed)] p-3">
        <p className="mb-2 text-[11px] font-medium text-[var(--foreground)]">Export</p>
        <pre className="max-h-48 overflow-auto text-[11px] whitespace-pre-wrap text-[var(--muted-foreground)]">
          {markdown || "—"}
        </pre>
        <div className="mt-2 flex flex-wrap gap-2">
          <CopyButton text={markdown} label="Copy as Markdown" showLabel />
          <Button variant="secondary" size="xs" onClick={sendToChat}>
            Send to Chat
          </Button>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-[var(--subtle-foreground)]">
          "Send to Chat" inserts the note text into the active thread composer and opens Chat.
        </p>
      </div>
    </div>
  );
}

export function NotesSubActionsHeaderSlot() {
  return <span className="text-[13px] font-semibold text-[var(--foreground)]">Note Details</span>;
}
