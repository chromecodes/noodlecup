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
import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  Pin,
  PinOff,
  Plus,
  Search,
  StickyNote,
  Tag,
  Trash2,
} from "lucide-react";
import type { NoteRecord } from "@noodlecup/domain";
import { api } from "../../api.js";
import type { ModuleContext } from "../../modules/types.js";
import {
  checklistProgress,
  createDebouncedRunner,
  draftToPatch,
  filterNotes,
  isDraftEmpty,
  noteToMarkdown,
  tagCounts,
  toggleChecklistItem,
  type DebouncedRunner,
  type NoteDraft,
  type NoteFilter,
} from "../../lib/notes.js";
import { cn } from "../../lib/cn.js";
import { CopyButton } from "../CopyButton.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { Dialog, DialogContent } from "../ui/dialog.js";
import { Input } from "../ui/input.js";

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
  /** True while the borderless canvas composes a brand-new note. */
  composing: boolean;
  /** Open the canvas for a brand-new note (auto-saves from the first keystroke). */
  startComposing: () => void;
  /** Leave the canvas back to the note grid (pending edits flush first). */
  stopComposing: () => void;
  reload: () => Promise<void>;
  patchNote: (id: string, patch: Parameters<typeof api.patchNote>[1]) => Promise<void>;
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
  const onErrorRef = useRef(ctx.onError);
  onErrorRef.current = ctx.onError;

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

  const patchNote = useCallback(
    async (id: string, patch: Parameters<typeof api.patchNote>[1]) => {
      try {
        const updated = await api.patchNote(id, patch);
        setNotes((cur) => cur.map((n) => (n.id === id ? updated : n)));
      } catch (e) {
        onErrorRef.current?.(errText(e));
      }
    },
    [],
  );

  const startComposing = useCallback(() => {
    setFilter("all");
    setActiveTag(null);
    setSelectedId(null);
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
      startComposing,
      stopComposing,
      reload,
      patchNote,
    }),
    [notes, loading, filter, activeTag, search, selectedId, composing, startComposing, stopComposing, reload, patchNote],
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
  const tags = useMemo(() => tagCounts(notes.filter((n) => !n.archived)), [notes]);
  const countFor = (f: NoteFilter): number =>
    f === "archived"
      ? notes.filter((n) => n.archived).length
      : f === "pinned"
        ? notes.filter((n) => n.pinned && !n.archived).length
        : f === "checklist"
          ? notes.filter((n) => n.kind === "checklist" && !n.archived).length
          : notes.filter((n) => !n.archived).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pt-3 pb-2">
        <Button variant="secondary" size="sm" className="w-full justify-start" onClick={startComposing}>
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
              <span className="text-[11px] text-[var(--subtle-foreground)] tabular-nums">{countFor(f.id)}</span>
            </button>
          );
        })}
      </nav>
      <div className="px-5 pt-1 pb-1.5 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
        Tags
      </div>
      <div className="flex-1 space-y-0.5 overflow-y-auto px-2.5 pb-3">
        {tags.length === 0 ? (
          <p className="px-2.5 py-1 text-xs text-[var(--subtle-foreground)]">No tags yet.</p>
        ) : (
          tags.map(({ tag, count }) => {
            const selected = activeTag === tag;
            return (
              <button
                key={tag}
                type="button"
                aria-current={selected ? "page" : undefined}
                onClick={() => setActiveTag(selected ? null : tag)}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  selected
                    ? "bg-[var(--surface-selected)] text-[var(--foreground)]"
                    : "text-[var(--muted-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Tag className="h-3 w-3 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
                  <span className="truncate">{tag}</span>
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
 * Notes-only rule (blueprint §1.4): the note search lives in the Module Nav
 * Column Footer Bar — out of the Workspace area, above the note count.
 */
export function NotesNavFooterSlot() {
  const { notes, search, setSearch } = useNotes();
  const active = notes.filter((n) => !n.archived).length;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <Search className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter notes…"
          aria-label="Filter notes"
          className="h-6 min-w-0 flex-1 border-transparent bg-transparent px-1 text-xs shadow-none"
        />
      </div>
      <span className="block truncate text-[11px] text-[var(--subtle-foreground)]">
        {active} active note{active === 1 ? "" : "s"}
        {notes.some((n) => n.archived) ? ` · ${notes.filter((n) => n.archived).length} archived` : ""}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Module Workspace Column
// ---------------------------------------------------------------------------

/** Universal rule (blueprint §1.4): module title on the left of the Module
 * Workspace Column header (search lives in the Module Nav Column footer). */
export function NotesWorkspaceHeaderSlot() {
  return (
    <div className="flex w-full items-center gap-2 px-3 py-1">
      <span className="truncate text-[13px] font-semibold text-[var(--foreground)]">Notes</span>
    </div>
  );
}

const AUTOSAVE_DELAY_MS = 700;

/**
 * The frictionless note canvas (blueprint §1.5 / §3.3): borderless title on
 * top, borderless full-height writing surface below, zero Save/Close chrome,
 * zero focus rings or overlays. Edits auto-save silently — debounced on
 * change, flushed on blur, on note switch (keyed remount), and on unmount.
 * Escape (or the quiet back arrow) returns to the note grid.
 */
function NoteEditor({
  note,
  ctx,
  onExit,
}: {
  note: NoteRecord | null;
  ctx: ModuleContext;
  onExit: () => void;
}) {
  const { patchNote, reload } = useNotes();
  const [draft, setDraft] = useState<NoteDraft>(() => ({
    title: note?.title ?? "",
    body: note?.body ?? "",
  }));
  const draftRef = useRef(draft);
  const noteIdRef = useRef<string | null>(note?.id ?? null);
  const savedRef = useRef({ title: note?.title ?? null, body: note?.body ?? "" });
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const patchRef = useRef(patchNote);
  patchRef.current = patchNote;
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  const persist = useCallback(async () => {
    const current = draftRef.current;
    if (isDraftEmpty(current)) return; // never persist a blank draft
    const patch = draftToPatch(current, savedRef.current);
    if (!patch) return; // nothing changed since the last silent save
    try {
      if (noteIdRef.current === null) {
        const created = await api.createNote({
          title: patch.title ?? null,
          body: patch.body ?? "",
          kind: "text",
          tags: [],
        });
        noteIdRef.current = created.id;
        savedRef.current = { title: patch.title ?? null, body: patch.body ?? "" };
        void reloadRef.current();
      } else {
        await patchRef.current(noteIdRef.current, patch);
        savedRef.current = { title: patch.title ?? null, body: patch.body ?? "" };
      }
    } catch (e) {
      ctxRef.current.onError?.(errText(e));
    }
  }, []);

  const runnerRef = useRef<DebouncedRunner | null>(null);
  if (runnerRef.current === null) {
    runnerRef.current = createDebouncedRunner(AUTOSAVE_DELAY_MS, () => void persist());
  }

  // Flush on unmount — covers Escape/back (exit), note switching (the editor
  // is keyed by note id, so switching remounts and flushes the previous note).
  useEffect(() => {
    const runner = runnerRef.current;
    return () => runner?.flush();
  }, []);

  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (note === null) titleRef.current?.focus(); // brand-new note: cursor straight in the title
  }, [note]);

  const update = (patch: Partial<NoteDraft>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    runnerRef.current?.trigger();
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onBlur={() => runnerRef.current?.flush()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onExit();
        }
      }}
    >
      {/* Non-selectable chrome: title row sits directly above the body. */}
      <div className="flex shrink-0 select-none items-center gap-1 px-4 pt-3">
        <button
          type="button"
          aria-label="Back to all notes"
          title="Back to all notes (Esc)"
          onClick={onExit}
          className="-ml-1.5 inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </button>
        <input
          ref={titleRef}
          value={draft.title}
          onChange={(e) => update({ title: e.target.value })}
          placeholder="Title"
          aria-label="Note title"
          className="min-w-0 flex-1 border-0 bg-transparent text-lg font-semibold tracking-tight text-[var(--foreground)] shadow-none outline-none ring-0 placeholder:text-[var(--subtle-foreground)] focus:ring-0 focus-visible:ring-0"
        />
      </div>
      {/* Full-space writing surface: no bordered box, no focus overlay. */}
      <textarea
        value={draft.body}
        onChange={(e) => update({ body: e.target.value })}
        placeholder="Take a note…"
        aria-label="Note body"
        spellCheck={false}
        className="min-h-0 w-full flex-1 resize-none border-0 bg-transparent px-4 py-3 text-sm leading-relaxed text-[var(--foreground)] shadow-none outline-none ring-0 placeholder:text-[var(--subtle-foreground)] focus:ring-0 focus-visible:ring-0"
      />
    </div>
  );
}

function NoteCard({
  note,
  onSelect,
  onPatch,
  onDeleteRequest,
}: {
  note: NoteRecord;
  onSelect: () => void;
  onPatch: (patch: Parameters<typeof api.patchNote>[1]) => void;
  onDeleteRequest: () => void;
}) {
  const progress = checklistProgress(note);
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  const actionBtn =
    "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]";

  return (
    <Card
      onClick={onSelect}
      className="group cursor-pointer p-3 shadow-sm transition hover:bg-[var(--state-hover)]"
    >
      {note.title ? (
        <h3 className="mb-1 truncate text-sm font-semibold text-[var(--foreground)]">{note.title}</h3>
      ) : null}
      {note.kind === "checklist" ? (
        <div className="space-y-1">
          {note.checklistItems.map((item) => (
            <label
              key={item.id}
              className="flex cursor-pointer items-start gap-2 text-[13px]"
              onClick={stop}
            >
              <input
                type="checkbox"
                checked={item.done}
                onChange={() => onPatch({ checklistItems: toggleChecklistItem(note.checklistItems, item.id) })}
                className="mt-0.5 accent-[var(--primary)]"
                aria-label={item.text}
              />
              <span className={cn(item.done ? "text-[var(--subtle-foreground)] line-through" : "text-[var(--foreground)]")}>
                {item.text}
              </span>
            </label>
          ))}
          {progress.total > 0 ? (
            <p className="pt-0.5 text-[11px] text-[var(--subtle-foreground)]">
              {progress.done}/{progress.total} done
            </p>
          ) : null}
        </div>
      ) : note.body ? (
        <p className="line-clamp-6 text-[13px] leading-relaxed whitespace-pre-wrap text-[var(--foreground)]">
          {note.body}
        </p>
      ) : null}
      {note.tags.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {note.tags.map((tag) => (
            <Badge key={tag} variant="muted">
              {tag}
            </Badge>
          ))}
        </div>
      ) : null}
      <div
        className="mt-2 flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100"
        onClick={stop}
      >
        <button
          type="button"
          className={actionBtn}
          title={note.pinned ? "Unpin" : "Pin"}
          aria-label={note.pinned ? "Unpin note" : "Pin note"}
          aria-pressed={note.pinned}
          onClick={() => onPatch({ pinned: !note.pinned })}
        >
          {note.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          className={actionBtn}
          title={note.archived ? "Unarchive" : "Archive"}
          aria-label={note.archived ? "Unarchive note" : "Archive note"}
          onClick={() => onPatch({ archived: !note.archived })}
        >
          {note.archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
        </button>
        <span onClick={stop}>
          <CopyButton text={noteToMarkdown(note)} label="Copy as Markdown" />
        </span>
        <button
          type="button"
          className={cn(actionBtn, "hover:bg-[var(--surface-destructive)] hover:text-[var(--destructive-text)]")}
          title="Delete"
          aria-label="Delete note"
          onClick={onDeleteRequest}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </Card>
  );
}

export function NotesWorkspaceSlot({ ctx }: { ctx: ModuleContext }) {
  const {
    notes,
    loading,
    filter,
    activeTag,
    search,
    selectedId,
    setSelectedId,
    composing,
    stopComposing,
    reload,
    patchNote,
  } = useNotes();
  const [pendingDelete, setPendingDelete] = useState<NoteRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const visible = useMemo(
    () => filterNotes(notes, { filter, tag: activeTag, search }),
    [notes, filter, activeTag, search],
  );
  const pinned = visible.filter((n) => n.pinned && !n.archived && filter !== "archived");
  const others = visible.filter((n) => !(n.pinned && !n.archived && filter !== "archived"));

  const activeNote = composing ? null : (notes.find((n) => n.id === selectedId) ?? null);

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

  // Frictionless canvas: composing a new note or editing the active note.
  if (composing || activeNote) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <NoteEditor
          key={activeNote?.id ?? "new-note"}
          note={activeNote}
          ctx={ctx}
          onExit={() => {
            stopComposing();
            setSelectedId(null);
          }}
        />
      </div>
    );
  }

  const renderCard = (note: NoteRecord) => (
    <NoteCard
      key={note.id}
      note={note}
      onSelect={() => setSelectedId(note.id)}
      onPatch={(patch) => void patchNote(note.id, patch)}
      onDeleteRequest={() => setPendingDelete(note)}
    />
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-4 py-4">
        {loading ? (
          <p className="px-1 py-6 text-sm text-[var(--muted-foreground)]">Loading notes…</p>
        ) : visible.length === 0 ? (
          <p className="px-1 py-6 text-sm text-[var(--muted-foreground)]">
            {search || activeTag
              ? "No notes match."
              : filter === "archived"
                ? "No archived notes."
                : "No notes yet — create one with “New note” in the Module Nav Column."}
          </p>
        ) : (
          <>
            {pinned.length > 0 ? (
              <section aria-label="Pinned notes">
                <h2 className="mb-2 px-1 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
                  Pinned
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{pinned.map(renderCard)}</div>
              </section>
            ) : null}
            {others.length > 0 ? (
              <section aria-label={filter === "archived" ? "Archived notes" : "Other notes"} className={cn(pinned.length > 0 && "mt-5")}>
                {pinned.length > 0 ? (
                  <h2 className="mb-2 px-1 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
                    Others
                  </h2>
                ) : null}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{others.map(renderCard)}</div>
              </section>
            ) : null}
          </>
        )}
      </div>
      <Dialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <DialogContent title="Delete note?" onClose={() => setPendingDelete(null)} className="max-w-sm">
          <p className="text-sm text-[var(--muted-foreground)]">
            Delete “{pendingDelete?.title || "Untitled note"}” permanently? This cannot be undone.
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
  const progress = checklistProgress(note);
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
          <dt>Tags</dt>
          <dd className="text-[var(--foreground)]">{note.tags.length > 0 ? note.tags.join(", ") : "—"}</dd>
        </div>
      </dl>
      {note.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {note.tags.map((tag) => (
            <Badge key={tag} variant="muted">
              {tag}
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
          “Send to Chat” inserts the note text into the active thread composer and opens Chat.
        </p>
      </div>
    </div>
  );
}

export function NotesSubActionsHeaderSlot() {
  return <span className="text-[13px] font-semibold text-[var(--foreground)]">Note Details</span>;
}