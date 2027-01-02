import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, Copy, MoreVertical, Pencil, Pin, Plus, Trash2, WifiOff, X } from "lucide-react";
import type { ChecklistItem, NoteRecord } from "@noodlecup/domain";
import {
  addChecklistItem, checklistProgressOf, collectLabelChips, createDebouncedRunner, filterNotes,
  isNoteEmpty, noteColorOf, noteToMarkdown, noteTintVar, parseTagsInput, removeChecklistItem,
  sortNotes, splitPinnedOthers, tagsToInput, toggleChecklistItem,
  type DebouncedRunner, type NoteColor, type NoteFilter,
} from "@noodlecup/mobile-core";
import { Badge, BottomSheet, Button, Card, ConfirmDialog, EmptyState, ExpandableSearchHeader, Fab, IconButton, Input, ListRow, SectionLabel, SegmentedControl, SheetSelect, Skeleton, Textarea } from "../components/ui/primitives.js";
import { copyText, rpc, RpcError, errorText } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";

type SaveState = "idle" | "dirty" | "saving" | "saved" | "offline" | "error";

/** What the editor is holding — diffed against the last-saved baseline. */
interface NotePayload {
  title: string | null;
  body: string;
  kind: "text" | "checklist";
  checklistItems: ChecklistItem[];
  tags: string[];
}

function payloadOf(title: string, body: string, kind: "text" | "checklist", items: readonly ChecklistItem[], tagsInput: string): NotePayload {
  return {
    title: title.trim() || null,
    body,
    kind,
    checklistItems: kind === "checklist" ? items.map((i) => ({ ...i })) : [],
    tags: parseTagsInput(tagsInput),
  };
}

function samePayload(a: NotePayload, b: NotePayload): boolean {
  return a.title === b.title && a.body === b.body && a.kind === b.kind
    && a.tags.length === b.tags.length && a.tags.every((t, i) => t === b.tags[i])
    && a.checklistItems.length === b.checklistItems.length
    && a.checklistItems.every((it, i) => {
      const other = b.checklistItems[i];
      return other !== undefined && other.id === it.id && other.text === it.text && other.done === it.done;
    });
}

/** Quiet, honest auto-save status copy (Wireframe v3 #8). */
const SAVE_STATUS_TEXT: Record<SaveState, string> = {
  idle: "",
  dirty: "Unsaved edits",
  saving: "Saving…",
  saved: "Saved",
  offline: "Offline — queued on this device",
  error: "Save failed",
};

export function NotesView({ client, connected }: { client: RelayClient; connected: boolean }) {
  const [notes, setNotes] = useState<NoteRecord[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<NoteFilter>("all");
  const [label, setLabel] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [unsynced, setUnsynced] = useState<Set<string>>(new Set());
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [actionsId, setActionsId] = useState<string | null>(null);

  // Keep-style auto-save editor state (Wireframe v3 #8).
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");
  const [kind, setKind] = useState<"text" | "checklist">("text");
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [newItem, setNewItem] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [conflict, setConflict] = useState<{ mine: () => Promise<void>; serverTitle: string } | null>(null);
  const baselineRef = useRef<NotePayload | null>(null);

  const load = useCallback(async () => {
    if (!connected) return;
    setLoading(true); setError(null);
    try {
      const all = await rpc<NoteRecord[]>(client, "GET", "/api/notes");
      setNotes(Array.isArray(all) ? all : []);
    } catch (e) { setError(errorText(e)); }
    finally { setLoading(false); }
  }, [client, connected]);

  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => sortNotes(filterNotes(notes ?? [], { filter, tag: label, search })), [notes, filter, label, search]);
  const { pinned, others } = useMemo(() => splitPinnedOthers(visible), [visible]);
  const chips = useMemo(() => collectLabelChips(notes ?? []), [notes]);

  // --- auto-save core: debounced ~600 ms, flush on close, lazy create --------

  const persistDraft = async (): Promise<void> => {
    if (!editorOpen) return;
    const payload = payloadOf(title, body, kind, items, tags);
    const baseline = baselineRef.current;
    if (baseline && samePayload(payload, baseline)) {
      setSaveState((s) => (s === "saving" || s === "error" ? s : "saved"));
      return;
    }
    // Lazy create: an empty open/close cycle must never produce a junk row.
    if (isNoteEmpty({ title: payload.title, body: payload.body, items: payload.checklistItems, kind: payload.kind })) return;
    const existingId = editingId ?? createdId;
    if (existingId === null) {
      if (!connected) {
        client.enqueueOfflineAction("note-draft", { method: "POST", path: "/api/notes", body: payload });
        setUnsynced((s) => new Set(s).add("new-draft"));
        setSaveState("offline");
        return;
      }
      setSaveState("saving");
      try {
        const created = await rpc<NoteRecord>(client, "POST", "/api/notes", {
          title: payload.title, body: payload.body, kind: payload.kind,
          checklistItems: payload.checklistItems, tags: payload.tags,
        });
        setCreatedId(created.id);
        baselineRef.current = payload;
        setSaveState("saved");
        void load();
      } catch (e) { setSaveState("error"); setError(errorText(e)); }
      return;
    }
    if (!connected) {
      client.enqueueOfflineAction("note-edit", { method: "PATCH", path: `/api/notes/${encodeURIComponent(existingId)}`, body: payload });
      setUnsynced((s) => new Set(s).add(existingId));
      setSaveState("offline");
      return;
    }
    setSaveState("saving");
    const doPatch = () => rpc(client, "PATCH", `/api/notes/${encodeURIComponent(existingId)}`, {
      title: payload.title, body: payload.body, kind: payload.kind,
      checklistItems: payload.checklistItems, tags: payload.tags,
    });
    try {
      await doPatch();
      baselineRef.current = payload;
      setSaveState("saved");
      void load();
    } catch (e) {
      if (e instanceof RpcError && e.status === 409) {
        setSaveState("idle");
        setConflict({
          serverTitle: "The server copy changed since you opened this note.",
          mine: async () => {
            try {
              await doPatch();
              baselineRef.current = payload;
              setConflict(null);
              setSaveState("saved");
              setEditorOpen(false);
              setEditingId(null); setCreatedId(null);
              baselineRef.current = null;
              await load();
            } catch { setSaveState("error"); }
          },
        });
      } else setSaveState("error");
    }
  };

  // Latest-persist ref: the debounced runner outlives renders, so it always
  // calls the freshest closure instead of a stale one.
  const persistRef = useRef<() => void>(() => {});
  persistRef.current = () => { void persistDraft(); };
  const runnerRef = useRef<DebouncedRunner | null>(null);
  if (!runnerRef.current) runnerRef.current = createDebouncedRunner(600, () => persistRef.current());

  const markDirty = () => {
    setSaveState((s) => (s === "saving" ? s : "dirty"));
    runnerRef.current?.trigger();
  };

  const openNewEditor = () => {
    setEditingId(null); setCreatedId(null);
    setTitle(""); setBody(""); setTags(""); setKind("text"); setItems([]); setNewItem("");
    baselineRef.current = null;
    setSaveState("idle"); setConflict(null);
    setEditorOpen(true);
  };

  const startEdit = (note: NoteRecord) => {
    setEditingId(note.id); setCreatedId(null);
    setTitle(note.title ?? "");
    setBody(note.body);
    setTags(tagsToInput(note.tags));
    setKind(note.kind);
    setItems(note.checklistItems.map((i) => ({ ...i })));
    setNewItem("");
    baselineRef.current = payloadOf(note.title ?? "", note.body, note.kind, note.checklistItems, tagsToInput(note.tags));
    setSaveState("idle"); setConflict(null);
    setEditorOpen(true);
  };

  const closeEditor = () => {
    // Flush-on-close: run any pending debounced save right now (it continues
    // in the background and the list refreshes when it lands).
    runnerRef.current?.flush();
    setEditorOpen(false);
    setEditingId(null); setCreatedId(null);
    baselineRef.current = null;
    setSaveState("idle"); setConflict(null);
  };

  const addItem = () => {
    setItems((prev) => addChecklistItem(prev, newItem));
    setNewItem("");
    markDirty();
  };

  const toggleItem = (id: string) => {
    setItems((prev) => toggleChecklistItem(prev, id));
    markDirty();
  };

  const removeItem = (id: string) => {
    setItems((prev) => removeChecklistItem(prev, id));
    markDirty();
  };

  const patch = async (note: NoteRecord, patchBody: Record<string, unknown>) => {
    try { await rpc(client, "PATCH", `/api/notes/${encodeURIComponent(note.id)}`, patchBody); await load(); }
    catch (e) { setError(errorText(e)); }
  };

  if (!connected && !notes) return <EmptyState icon={<WifiOff size={30} aria-hidden />} title="Host offline" body="Your local unsynced drafts stay on this device until reconnect." />;
  if (loading && !notes) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }} aria-label="Loading notes" role="status">
        <Skeleton h={40} />
        <Skeleton h={110} /><Skeleton h={90} /><Skeleton h={110} />
      </div>
    );
  }

  // Decision 7: Keep-style tinted preview card — title, pinned indicator, inline checklist
  // toggles (real PATCH), clamped body, tag chips; actions live in a 44px overflow sheet.
  const renderNote = (note: NoteRecord) => {
    const color = noteColorOf(note);
    const progress = checklistProgressOf(note.checklistItems);
    return (
      <Card key={note.id} style={{ background: noteTintVar(color), padding: 12 }}>
        <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
          <strong style={{ fontSize: 15, lineHeight: 1.3, flex: 1, minWidth: 0, wordBreak: "break-word" }}>{note.title ?? "Untitled"}</strong>
          {note.pinned ? <Pin size={14} aria-label="Pinned" style={{ color: "var(--primary)", flexShrink: 0, marginTop: 2 }} /> : null}
          <IconButton
            label="Note actions"
            size={44}
            style={{ margin: "-12px -12px -12px 0" }}
            onClick={() => setActionsId(note.id)}
          >
            <MoreVertical size={16} aria-hidden />
          </IconButton>
        </div>
        {unsynced.has(note.id) || note.archived ? (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
            {unsynced.has(note.id) ? <Badge tone="warning">unsynced local draft</Badge> : null}
            {note.archived ? <Badge tone="muted">archived</Badge> : null}
          </div>
        ) : null}
        {note.kind === "checklist" && note.checklistItems.length > 0 ? (
          <div style={{ marginTop: 6 }}>
            {note.checklistItems.slice(0, 4).map((i) => (
              <label key={i.id} style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 36, fontSize: 14 }}>
                <input type="checkbox" checked={i.done} onChange={() => void patch(note, { checklistItems: toggleChecklistItem(note.checklistItems, i.id) })} style={{ width: 18, height: 18, accentColor: "var(--primary)", flexShrink: 0 }} />
                <span style={{ textDecoration: i.done ? "line-through" : "none", color: i.done ? "var(--muted-foreground)" : "var(--foreground)", wordBreak: "break-word" }}>{i.text}</span>
              </label>
            ))}
            <Badge tone="muted" className="tnum" style={{ marginTop: 4 }}>
              {progress.done}/{progress.total} done{note.checklistItems.length > 4 ? ` · ${note.checklistItems.length - 4} more in editor` : ""}
            </Badge>
          </div>
        ) : note.body ? (
          <p style={{
            margin: "6px 0 0", fontSize: 13.5, lineHeight: 1.5, color: "var(--muted-foreground)", whiteSpace: "pre-wrap", wordBreak: "break-word",
            display: "-webkit-box", WebkitLineClamp: 4, WebkitBoxOrient: "vertical", overflow: "hidden",
          }}>{note.body}</p>
        ) : null}
        {note.tags.length > 0 ? (
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 8 }}>
            {note.tags.map((t) => <Badge key={t} tone="muted">#{t}</Badge>)}
          </div>
        ) : null}
      </Card>
    );
  };

  const editorTagPills = parseTagsInput(tags);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0, overflowX: "hidden" }}>
      {/* Decision 2+6: expanding search icon with #label hint, no "+ New" in the header */}
      <ExpandableSearchHeader title="Notes" search={search} onSearch={setSearch} placeholder="Search notes… (#label works too)" ariaLabel="Search notes" />
      {error ? <p role="alert" style={{ color: "var(--muted-foreground)", fontSize: 14, margin: 0, lineHeight: 1.45 }}>{error}</p> : null}

      <SegmentedControl ariaLabel="Note filter" value={filter} onChange={setFilter} options={[{ value: "all", label: "All" }, { value: "pinned", label: "Pinned" }, { value: "checklist", label: "Checklist" }, { value: "archived", label: "Archived" }]} />
      <SheetSelect label="Label" value={label} placeholder="All labels" options={[{ value: "", label: "All labels" }, ...chips.map((c) => ({ value: c.label, label: `${c.label} (${c.count})` }))]} onChange={(v) => setLabel(v || null)} />

      {visible.length === 0 ? (
        <Card><EmptyState title="No notes here" body="Notes matching this filter will appear here. Tap the + button to write one." /></Card>
      ) : (
        <>
          {/* Decision 7: Keep-style responsive 2-column grid (single column < 360px) */}
          {pinned.length > 0 ? <section aria-label="Pinned"><SectionLabel>Pinned</SectionLabel><div className="nc-notes-grid">{pinned.map(renderNote)}</div></section> : null}
          {others.length > 0 ? <section aria-label="Others"><SectionLabel>Others</SectionLabel><div className="nc-notes-grid">{others.map(renderNote)}</div></section> : null}
        </>
      )}

      {/* Decision 6 + Wireframe v3 #7: single bottom-right FAB — opens the Keep-style editor */}
      <Fab label="New note" onClick={openNewEditor} />

      {actionsId !== null ? (
        <BottomSheet title="Note actions" onClose={() => setActionsId(null)}>
          {(() => {
            const note = (notes ?? []).find((n) => n.id === actionsId);
            if (!note) return <EmptyState title="Note unavailable" body="This note no longer exists on the host." />;
            return (
              <div>
                <ListRow title="Edit" leading={<Pencil size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />} onClick={() => { setActionsId(null); startEdit(note); }} />
                <ListRow title="Copy as markdown" leading={<Copy size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />} onClick={() => { setActionsId(null); void copyText(noteToMarkdown(note)).then((ok) => setError(ok ? null : "Copy failed — clipboard unavailable.")); }} />
                <ListRow title={note.pinned ? "Unpin" : "Pin"} leading={<Pin size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />} onClick={() => { setActionsId(null); void patch(note, { pinned: !note.pinned }); }} />
                <ListRow title={note.archived ? "Unarchive" : "Archive"} leading={<Archive size={17} aria-hidden style={{ color: "var(--subtle-foreground)" }} />} onClick={() => { setActionsId(null); void patch(note, { archived: !note.archived }); }} />
                <ListRow title={<span style={{ color: "var(--destructive-text)" }}>Delete</span>} leading={<Trash2 size={17} aria-hidden style={{ color: "var(--destructive-text)" }} />} onClick={() => { setActionsId(null); setDeleteId(note.id); }} />
              </div>
            );
          })()}
        </BottomSheet>
      ) : null}

      {editorOpen ? (
        <BottomSheet
          title={editingId ? "Edit note" : "New note"}
          onClose={closeEditor}
          maxHeight="96dvh"
        >
          <div style={{ display: "flex", flexDirection: "column", minHeight: "56dvh" }}>
            {/* Quiet auto-save status — no save button anywhere. */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, minHeight: 20, marginBottom: 6 }}>
              <span role="status" aria-live="polite" style={{
                fontSize: 12, fontWeight: saveState === "saving" ? 700 : 500,
                color: saveState === "error" ? "var(--destructive-text)" : saveState === "offline" ? "var(--warning-text)" : "var(--subtle-foreground)",
              }}>
                {SAVE_STATUS_TEXT[saveState]}
              </span>
              {editingId !== null && unsynced.has(editingId) ? <Badge tone="warning">unsynced local draft</Badge> : null}
              {editingId === null && createdId === null && unsynced.has("new-draft") ? <Badge tone="warning">unsynced local draft</Badge> : null}
            </div>
            {conflict ? (
              <Card style={{ border: "1px solid var(--surface-warning-border)", background: "var(--surface-warning)", marginBottom: 10, padding: 12 }}>
                <strong style={{ color: "var(--warning-text)", fontSize: 14.5 }}>Conflict — the server copy changed</strong>
                <p style={{ color: "var(--muted-foreground)", fontSize: 13.5, margin: "6px 0 10px" }}>{conflict.serverTitle}</p>
                <div style={{ display: "flex", gap: 10 }}>
                  <Button variant="primary" style={{ flex: 1, minHeight: 44 }} onClick={() => void conflict.mine()}>Keep mine</Button>
                  <Button variant="secondary" style={{ flex: 1, minHeight: 44 }} onClick={() => { setConflict(null); setEditingId(null); setCreatedId(null); baselineRef.current = null; setEditorOpen(false); setSaveState("idle"); void load(); }}>Keep server</Button>
                </div>
              </Card>
            ) : null}
            <Input
              value={title}
              onChange={(e) => { setTitle(e.target.value); markDirty(); }}
              placeholder="Title"
              aria-label="Note title"
              style={{ fontSize: 18, fontWeight: 700, background: "transparent", border: "none", padding: "4px 0" }}
            />
            <Textarea
              value={body}
              onChange={(e) => { setBody(e.target.value); markDirty(); }}
              placeholder={kind === "checklist" ? "Notes (checklist items below)…" : "Write a note…"}
              rows={5}
              aria-label="Note body"
              style={{ background: "transparent", border: "none", padding: "4px 0", minHeight: 110, fontSize: 15, lineHeight: 1.5 }}
            />
            <SegmentedControl ariaLabel="Note type" value={kind} onChange={(v) => { setKind(v); markDirty(); }} options={[{ value: "text", label: "Text" }, { value: "checklist", label: "Checklist" }]} />
            {kind === "checklist" ? (
              <div style={{ marginTop: 4 }}>
                {items.map((i) => (
                  <div key={i.id} style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 44, borderTop: "1px solid var(--border-hairline)" }}>
                    <input
                      type="checkbox" checked={i.done}
                      onChange={() => toggleItem(i.id)}
                      aria-label={`Toggle ${i.text || "list item"}`}
                      style={{ width: 20, height: 20, accentColor: "var(--primary)", flexShrink: 0 }}
                    />
                    <span style={{
                      flex: 1, minWidth: 0, fontSize: 15.5, wordBreak: "break-word",
                      textDecoration: i.done ? "line-through" : "none",
                      color: i.done ? "var(--muted-foreground)" : "var(--foreground)",
                    }}>{i.text}</span>
                    <IconButton label={`Remove ${i.text || "list item"}`} size={38} onClick={() => removeItem(i.id)}>
                      <X size={15} aria-hidden style={{ color: "var(--subtle-foreground)" }} />
                    </IconButton>
                  </div>
                ))}
                <div style={{ display: "flex", gap: 8, alignItems: "center", borderTop: items.length > 0 ? "none" : "1px solid var(--border-hairline)", paddingTop: 4 }}>
                  <IconButton label="Add list item" size={38} disabled={!newItem.trim()} onClick={addItem}>
                    <Plus size={17} aria-hidden style={{ color: newItem.trim() ? "var(--primary)" : "var(--subtle-foreground)" }} />
                  </IconButton>
                  <Input
                    value={newItem}
                    onChange={(e) => setNewItem(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && newItem.trim()) addItem(); }}
                    placeholder="List item"
                    aria-label="New checklist item"
                    style={{ background: "transparent", border: "none", padding: "4px 0", flex: 1 }}
                  />
                </div>
              </div>
            ) : null}
            <Input
              value={tags}
              onChange={(e) => { setTags(e.target.value); markDirty(); }}
              placeholder="Tags, comma separated"
              aria-label="Tags"
              style={{ fontSize: 14, background: "transparent", border: "none", padding: "4px 0", marginTop: 4 }}
            />
            {editorTagPills.length > 0 ? (
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 2 }}>
                {editorTagPills.map((t) => <Badge key={t} tone="muted">#{t}</Badge>)}
              </div>
            ) : null}
          </div>
        </BottomSheet>
      ) : null}

      <ConfirmDialog open={deleteId !== null} title="Delete this note?" body="This cannot be undone and is never queued for offline replay." confirmLabel="Delete note" destructive
        onConfirm={() => { const id = deleteId; setDeleteId(null); if (id) void rpc(client, "DELETE", `/api/notes/${encodeURIComponent(id)}`).then(() => load()).catch((e) => setError(errorText(e))); }}
        onCancel={() => setDeleteId(null)} />
    </div>
  );
}
