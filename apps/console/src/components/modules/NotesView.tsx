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
  CheckSquare,
  ListTodo,
  Pin,
  PinOff,
  Plus,
  Search,
  Square,
  StickyNote,
  Tag,
  Trash2,
} from "lucide-react";
import type { ChecklistItem, NoteRecord } from "@noodlecup/domain";
import { api } from "../../api.js";
import type { ModuleContext } from "../../modules/types.js";
import {
  checklistProgress,
  filterNotes,
  noteToMarkdown,
  parseTagsInput,
  tagCounts,
  tagsToInput,
  toggleChecklistItem,
  type NoteFilter,
} from "../../lib/notes.js";
import { cn } from "../../lib/cn.js";
import { CopyButton } from "../CopyButton.js";
import { Button } from "../ui/button.js";
import { Card } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { Dialog, DialogContent } from "../ui/dialog.js";
import { Input, Textarea } from "../ui/input.js";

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
  openCaptureNonce: number;
  requestCapture: () => void;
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
  const [openCaptureNonce, setOpenCaptureNonce] = useState(0);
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

  const requestCapture = useCallback(() => {
    setFilter("all");
    setActiveTag(null);
    setOpenCaptureNonce((n) => n + 1);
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
      openCaptureNonce,
      requestCapture,
      reload,
      patchNote,
    }),
    [notes, loading, filter, activeTag, search, selectedId, openCaptureNonce, requestCapture, reload, patchNote],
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
  const { notes, filter, setFilter, activeTag, setActiveTag, requestCapture } = useNotes();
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
        <Button variant="secondary" size="sm" className="w-full justify-start" onClick={requestCapture}>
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

export function NotesNavHeaderSlot() {
  return <span className="text-[13px] font-semibold text-[var(--foreground)]">Notes</span>;
}

export function NotesNavFooterSlot() {
  const { notes } = useNotes();
  const active = notes.filter((n) => !n.archived).length;
  return (
    <span>
      {active} active note{active === 1 ? "" : "s"}
      {notes.some((n) => n.archived) ? ` · ${notes.filter((n) => n.archived).length} archived` : ""}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Module Workspace Column
// ---------------------------------------------------------------------------

export function NotesWorkspaceHeaderSlot() {
  const { search, setSearch } = useNotes();
  return (
    <div className="flex w-full items-center gap-2 px-3 py-1">
      <Search className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
      <Input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Filter notes…"
        aria-label="Filter notes"
        className="h-7 max-w-md border-transparent bg-transparent px-1 shadow-none"
      />
    </div>
  );
}

function newChecklistDraft(): ChecklistItem[] {
  return [{ id: `item-${Math.random().toString(36).slice(2, 9)}`, text: "", done: false }];
}

function QuickCapture({ ctx }: { ctx: ModuleContext }) {
  const { reload, openCaptureNonce } = useNotes();
  const [expanded, setExpanded] = useState(false);
  const [kind, setKind] = useState<"text" | "checklist">("text");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [items, setItems] = useState<ChecklistItem[]>(newChecklistDraft);
  const [tagsInput, setTagsInput] = useState("");
  const [saving, setSaving] = useState(false);
  const seenNonce = useRef(openCaptureNonce);

  useEffect(() => {
    if (openCaptureNonce !== seenNonce.current) {
      seenNonce.current = openCaptureNonce;
      setExpanded(true);
    }
  }, [openCaptureNonce]);

  const reset = () => {
    setTitle("");
    setBody("");
    setItems(newChecklistDraft());
    setTagsInput("");
    setKind("text");
    setExpanded(false);
  };

  const save = async () => {
    const cleanItems = items.filter((i) => i.text.trim().length > 0);
    const hasContent =
      title.trim().length > 0 || body.trim().length > 0 || cleanItems.length > 0;
    if (!hasContent) {
      reset();
      return;
    }
    setSaving(true);
    try {
      await api.createNote({
        title: title.trim() || null,
        body: kind === "text" ? body : "",
        kind,
        checklistItems: kind === "checklist" ? cleanItems : [],
        tags: parseTagsInput(tagsInput),
      });
      reset();
      await reload();
    } catch (e) {
      ctx.onError?.(errText(e));
    } finally {
      setSaving(false);
    }
  };

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="flex w-full max-w-xl cursor-text items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-2.5 text-left text-sm text-[var(--subtle-foreground)] shadow-sm transition hover:bg-[var(--state-hover)]"
      >
        <StickyNote className="h-4 w-4 shrink-0" aria-hidden />
        <span>Take a note…</span>
      </button>
    );
  }

  return (
    <Card className="w-full max-w-xl p-3 shadow-sm">
      <Input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && kind === "text") void save();
        }}
        placeholder="Title"
        aria-label="Note title"
        className="mb-1 border-transparent bg-transparent px-1 text-[15px] font-semibold shadow-none"
      />
      {kind === "text" ? (
        <Textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Take a note…"
          aria-label="Note body"
          rows={4}
          className="resize-y border-transparent bg-transparent px-1 shadow-none"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save();
          }}
        />
      ) : (
        <div className="space-y-1 px-1 py-1">
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-2">
              <Square className="h-3.5 w-3.5 shrink-0 text-[var(--subtle-foreground)]" aria-hidden />
              <input
                value={item.text}
                onChange={(e) =>
                  setItems((cur) => cur.map((i) => (i.id === item.id ? { ...i, text: e.target.value } : i)))
                }
                placeholder="List item"
                aria-label="Checklist item"
                className="min-w-0 flex-1 bg-transparent text-sm text-[var(--foreground)] outline-none placeholder:text-[var(--subtle-foreground)]"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    setItems((cur) => [...cur, { id: `item-${Math.random().toString(36).slice(2, 9)}`, text: "", done: false }]);
                  }
                }}
              />
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setKind((k) => (k === "text" ? "checklist" : "text"))}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
          aria-pressed={kind === "checklist"}
        >
          {kind === "checklist" ? <CheckSquare className="h-3.5 w-3.5" /> : <ListTodo className="h-3.5 w-3.5" />}
          <span>{kind === "checklist" ? "Checklist" : "Text"}</span>
        </button>
        <Input
          value={tagsInput}
          onChange={(e) => setTagsInput(e.target.value)}
          placeholder="Tags (comma separated)"
          aria-label="Note tags"
          className="h-7 min-w-[160px] flex-1 px-2 text-xs"
        />
        <Button variant="ghost" size="sm" onClick={reset}>
          Close
        </Button>
        <Button variant="default" size="sm" disabled={saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </Card>
  );
}

function NoteCard({
  note,
  selected,
  onSelect,
  onEdit,
  onPatch,
  onDeleteRequest,
}: {
  note: NoteRecord;
  selected: boolean;
  onSelect: () => void;
  onEdit: () => void;
  onPatch: (patch: Parameters<typeof api.patchNote>[1]) => void;
  onDeleteRequest: () => void;
}) {
  const progress = checklistProgress(note);
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  const actionBtn =
    "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]";

  return (
    <Card
      onClick={() => {
        onSelect();
        onEdit();
      }}
      className={cn(
        "group cursor-pointer p-3 shadow-sm transition hover:bg-[var(--state-hover)]",
        selected && "ring-2 ring-[var(--ring)]",
      )}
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

function NoteEditDialog({
  note,
  onClose,
  onPatch,
}: {
  note: NoteRecord | null;
  onClose: () => void;
  onPatch: (id: string, patch: Parameters<typeof api.patchNote>[1]) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [tagsInput, setTagsInput] = useState("");

  useEffect(() => {
    if (note) {
      setTitle(note.title ?? "");
      setBody(note.body);
      setItems(note.checklistItems.length > 0 ? note.checklistItems : newChecklistDraft());
      setTagsInput(tagsToInput(note.tags));
    }
  }, [note]);

  const save = async () => {
    if (!note) return;
    await onPatch(note.id, {
      title: title.trim() || null,
      body: note.kind === "text" ? body : note.body,
      checklistItems: note.kind === "checklist" ? items.filter((i) => i.text.trim().length > 0) : note.checklistItems,
      tags: parseTagsInput(tagsInput),
    });
    onClose();
  };

  return (
    <Dialog open={note !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent title={note?.title || "Edit note"} onClose={onClose} className="max-w-lg">
        {note ? (
          <div className="flex flex-col gap-3">
            <Input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title"
              aria-label="Note title"
              className="text-[15px] font-semibold"
            />
            {note.kind === "checklist" ? (
              <div className="space-y-1.5">
                {items.map((item) => (
                  <div key={item.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={item.done}
                      onChange={() =>
                        setItems((cur) => toggleChecklistItem(cur, item.id))
                      }
                      className="accent-[var(--primary)]"
                      aria-label={`Done: ${item.text}`}
                    />
                    <input
                      value={item.text}
                      onChange={(e) =>
                        setItems((cur) => cur.map((i) => (i.id === item.id ? { ...i, text: e.target.value } : i)))
                      }
                      placeholder="List item"
                      aria-label="Checklist item"
                      className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-sm outline-none"
                    />
                    <button
                      type="button"
                      className="cursor-pointer rounded p-1 text-[var(--subtle-foreground)] hover:bg-[var(--state-hover)] hover:text-[var(--destructive-text)]"
                      aria-label="Remove item"
                      onClick={() => setItems((cur) => cur.filter((i) => i.id !== item.id))}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setItems((cur) => [...cur, { id: `item-${Math.random().toString(36).slice(2, 9)}`, text: "", done: false }])
                  }
                >
                  <Plus className="h-3.5 w-3.5" /> Add item
                </Button>
              </div>
            ) : (
              <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={8} aria-label="Note body" placeholder="Take a note…" />
            )}
            <Input
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="Tags (comma separated)"
              aria-label="Note tags"
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button variant="default" size="sm" onClick={() => void save()}>
                Save
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function NotesWorkspaceSlot({ ctx }: { ctx: ModuleContext }) {
  const { notes, loading, filter, activeTag, search, selectedId, setSelectedId, reload, patchNote } = useNotes();
  const [editing, setEditing] = useState<NoteRecord | null>(null);
  const [pendingDelete, setPendingDelete] = useState<NoteRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const visible = useMemo(
    () => filterNotes(notes, { filter, tag: activeTag, search }),
    [notes, filter, activeTag, search],
  );
  const pinned = visible.filter((n) => n.pinned && !n.archived && filter !== "archived");
  const others = visible.filter((n) => !(n.pinned && !n.archived && filter !== "archived"));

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

  const renderCard = (note: NoteRecord) => (
    <NoteCard
      key={note.id}
      note={note}
      selected={note.id === selectedId}
      onSelect={() => setSelectedId(note.id)}
      onEdit={() => setEditing(note)}
      onPatch={(patch) => void patchNote(note.id, patch)}
      onDeleteRequest={() => setPendingDelete(note)}
    />
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-4 py-4">
        <QuickCapture ctx={ctx} />
        {loading ? (
          <p className="px-1 py-6 text-sm text-[var(--muted-foreground)]">Loading notes…</p>
        ) : visible.length === 0 ? (
          <p className="px-1 py-6 text-sm text-[var(--muted-foreground)]">
            {search || activeTag ? "No notes match." : filter === "archived" ? "No archived notes." : "No notes yet — take a note above."}
          </p>
        ) : (
          <>
            {pinned.length > 0 ? (
              <section aria-label="Pinned notes" className="mt-5">
                <h2 className="mb-2 px-1 text-[11px] font-semibold tracking-wider text-[var(--subtle-foreground)] uppercase">
                  Pinned
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{pinned.map(renderCard)}</div>
              </section>
            ) : null}
            {others.length > 0 ? (
              <section aria-label={filter === "archived" ? "Archived notes" : "Other notes"} className="mt-5">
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
      <NoteEditDialog note={editing} onClose={() => setEditing(null)} onPatch={patchNote} />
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
