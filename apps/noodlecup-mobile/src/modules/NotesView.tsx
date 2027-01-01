import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, Copy, MoreVertical, Pencil, Pin, Trash2, WifiOff } from "lucide-react";
import type { ChecklistItem, NoteRecord } from "@noodlecup/domain";
import {
  addChecklistItem, checklistProgressOf, collectLabelChips, filterNotes, isNoteEmpty,
  noteColorOf, noteToMarkdown, noteTintVar, parseTagsInput, sortNotes, splitPinnedOthers,
  toggleChecklistItem, type NoteColor, type NoteFilter,
} from "@noodlecup/mobile-core";
import { Badge, BottomSheet, Button, Card, ConfirmDialog, EmptyState, ExpandableSearchHeader, Fab, IconButton, Input, ListRow, SectionLabel, SegmentedControl, SheetSelect, Skeleton, Textarea } from "../components/ui/primitives.js";
import { copyText, rpc, RpcError, errorText } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";

export function NotesView({ client, connected }: { client: RelayClient; connected: boolean }) {
  const [notes, setNotes] = useState<NoteRecord[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<NoteFilter>("all");
  const [label, setLabel] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");
  const [kind, setKind] = useState<"text" | "checklist">("text");
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [newItem, setNewItem] = useState("");
  const [unsynced, setUnsynced] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [actionsId, setActionsId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ mine: () => Promise<void>; serverTitle: string } | null>(null);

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

  const buildPayload = () => ({
    title: title.trim() || null,
    body,
    kind,
    checklistItems: kind === "checklist" ? items : undefined,
    tags: parseTagsInput(tags),
  });

  const resetEditor = () => { setEditingId(null); setTitle(""); setBody(""); setTags(""); setItems([]); };

  const saveNew = async () => {
    const payload = buildPayload();
    if (isNoteEmpty({ title: payload.title, body: payload.body, items: payload.checklistItems, kind })) {
      setError("Note is empty — add a title, some text, or a checklist item first.");
      return;
    }
    if (!connected) {
      client.enqueueOfflineAction("note-draft", { method: "POST", path: "/api/notes", body: payload });
      setUnsynced((s) => new Set(s).add("new-draft"));
      setError("You are offline — this draft is queued locally and will sync on reconnect.");
      setEditorOpen(false);
      resetEditor();
      return;
    }
    try {
      await rpc(client, "POST", "/api/notes", payload);
      resetEditor();
      setEditorOpen(false);
      await load();
    } catch (e) { setError(errorText(e)); }
  };

  const saveEdit = async (note: NoteRecord) => {
    const payload = buildPayload();
    if (isNoteEmpty({ title: payload.title, body: payload.body, items: payload.checklistItems, kind })) {
      setError("Note is empty — cancelling keeps your saved note unchanged.");
      return;
    }
    const doPatch = () => rpc(client, "PATCH", `/api/notes/${encodeURIComponent(note.id)}`, payload);
    try {
      await doPatch();
      setEditingId(null);
      setEditorOpen(false);
      resetEditor();
      await load();
    } catch (e) {
      if (e instanceof RpcError && e.status === 409) {
        setConflict({
          serverTitle: "The server copy changed since you opened this note.",
          mine: async () => { await doPatch(); setConflict(null); setEditingId(null); setEditorOpen(false); await load(); },
        });
      } else if (!connected) {
        client.enqueueOfflineAction("note-edit", { method: "PATCH", path: `/api/notes/${encodeURIComponent(note.id)}`, body: payload });
        setUnsynced((s) => new Set(s).add(note.id));
        setError("Offline — edit queued as an unsynced local draft.");
        setEditorOpen(false);
        resetEditor();
      } else setError(errorText(e));
    }
  };

  const patch = async (note: NoteRecord, patchBody: Record<string, unknown>) => {
    try { await rpc(client, "PATCH", `/api/notes/${encodeURIComponent(note.id)}`, patchBody); await load(); }
    catch (e) { setError(errorText(e)); }
  };

  const startEdit = (note: NoteRecord) => {
    setEditingId(note.id);
    setTitle(note.title ?? "");
    setBody(note.body);
    setTags(note.tags.join(", "));
    setKind(note.kind);
    setItems(note.checklistItems.map((i) => ({ ...i })));
    setEditorOpen(true);
  };

  const cancelEdit = () => { resetEditor(); setEditorOpen(false); };

  const editor = () => (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" aria-label="Note title" style={{ fontSize: 17, fontWeight: 600 }} />
      <Textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder={kind === "checklist" ? "Notes (checklist items below)…" : "Write a note…"} rows={6} aria-label="Note body" />
      <SegmentedControl ariaLabel="Note type" value={kind} onChange={setKind} options={[{ value: "text", label: "Text" }, { value: "checklist", label: "Checklist" }]} />
      {kind === "checklist" ? (
        <div>
          <div style={{ display: "flex", gap: 8 }}>
            <Input value={newItem} onChange={(e) => setNewItem(e.target.value)} placeholder="New item…" aria-label="New checklist item" />
            <Button style={{ flexShrink: 0 }} onClick={() => { setItems(addChecklistItem(items, newItem)); setNewItem(""); }}>Add</Button>
          </div>
          {items.length > 0 ? (
            <div style={{ marginTop: 6 }}>
              {items.map((i) => (
                <label key={i.id} style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 44, fontSize: 16, borderTop: "1px solid var(--border-hairline)" }}>
                  <input type="checkbox" checked={i.done} onChange={() => setItems(toggleChecklistItem(items, i.id))} style={{ width: 20, height: 20, accentColor: "var(--primary)", flexShrink: 0 }} />
                  <span style={{ textDecoration: i.done ? "line-through" : "none", color: i.done ? "var(--muted-foreground)" : "var(--foreground)" }}>{i.text}</span>
                </label>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags, comma separated" aria-label="Tags" />
    </div>
  );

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

  if (!connected && !notes) return <EmptyState icon={<WifiOff size={30} aria-hidden />} title="Host offline" body="Your local unsynced drafts stay on this device until reconnect." />;
  if (loading && !notes) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }} aria-label="Loading notes" role="status">
        <Skeleton h={40} />
        <Skeleton h={110} /><Skeleton h={90} /><Skeleton h={110} />
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Decision 2+6: expanding search icon with #label hint, no "+ New" in the header */}
      <ExpandableSearchHeader title="Notes" search={search} onSearch={setSearch} placeholder="Search notes… (#label works too)" ariaLabel="Search notes" />
      {error ? <p role="alert" style={{ color: "var(--muted-foreground)", fontSize: 14, margin: 0, lineHeight: 1.45 }}>{error}</p> : null}
      {conflict ? (
        <Card style={{ border: "1px solid var(--surface-warning-border)", background: "var(--surface-warning)" }}>
          <strong style={{ color: "var(--warning-text)" }}>Conflict — the server copy changed</strong>
          <p style={{ color: "var(--muted-foreground)", fontSize: 14, margin: "6px 0 10px" }}>{conflict.serverTitle}</p>
          <div style={{ display: "flex", gap: 10 }}>
            <Button variant="primary" style={{ flex: 1 }} onClick={() => void conflict.mine()}>Keep mine</Button>
            <Button variant="secondary" style={{ flex: 1 }} onClick={() => { setConflict(null); setEditingId(null); setEditorOpen(false); void load(); }}>Keep server</Button>
          </div>
        </Card>
      ) : null}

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

      {/* Decision 6: single bottom-right FAB — the only create entry on Notes */}
      <Fab label="New note" onClick={() => { resetEditor(); setEditorOpen(true); }} />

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
          onClose={cancelEdit}
          footer={
            <div style={{ display: "flex", gap: 10 }}>
              <Button variant="secondary" style={{ flex: 1 }} onClick={cancelEdit}>Cancel</Button>
              <Button
                variant="primary" style={{ flex: 1.6 }}
                onClick={() => { if (editingId) { const note = (notes ?? []).find((n) => n.id === editingId); if (note) void saveEdit(note); } else void saveNew(); }}
              >
                {editingId ? "Save changes" : connected ? "Save note" : "Queue draft offline"}
              </Button>
            </div>
          }
        >
          {editor()}
          {unsynced.has("new-draft") && !editingId ? <div style={{ marginTop: 10 }}><Badge tone="warning">unsynced local draft</Badge></div> : null}
        </BottomSheet>
      ) : null}

      <ConfirmDialog open={deleteId !== null} title="Delete this note?" body="This cannot be undone and is never queued for offline replay." confirmLabel="Delete note" destructive
        onConfirm={() => { const id = deleteId; setDeleteId(null); if (id) void rpc(client, "DELETE", `/api/notes/${encodeURIComponent(id)}`).then(() => load()).catch((e) => setError(errorText(e))); }}
        onCancel={() => setDeleteId(null)} />
    </div>
  );
}
