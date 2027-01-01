import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, Copy, Pencil, Pin, Plus, Search, Trash2, WifiOff } from "lucide-react";
import type { ChecklistItem, NoteRecord } from "@noodlecup/domain";
import {
  addChecklistItem, checklistProgressOf, collectLabelChips, filterNotes, isNoteEmpty,
  noteColorOf, noteToMarkdown, noteTintVar, parseTagsInput, sortNotes, splitPinnedOthers,
  toggleChecklistItem, type NoteColor, type NoteFilter,
} from "@noodlecup/mobile-core";
import { Badge, BottomSheet, Button, Card, ConfirmDialog, EmptyState, Input, SectionLabel, SegmentedControl, SheetSelect, Skeleton, Textarea } from "../components/ui/primitives.js";
import { copyText, rpc, RpcError, errorText } from "../lib/rpc.js";
import type { RelayClient } from "../transport/relayClient.js";

const COLORS: NoteColor[] = ["default", "coral", "sunrise", "sand", "mint", "sage", "storm", "dusk"];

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

  const renderNote = (note: NoteRecord) => {
    const color = noteColorOf(note);
    const progress = checklistProgressOf(note.checklistItems);
    return (
      <Card key={note.id} style={{ background: noteTintVar(color), marginBottom: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
          <strong style={{ fontSize: 16, lineHeight: 1.3 }}>{note.title ?? "Untitled"}</strong>
          <span style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {unsynced.has(note.id) ? <Badge tone="warning">unsynced local draft</Badge> : null}
            {note.pinned ? <Badge tone="primary">pinned</Badge> : null}
            {note.archived ? <Badge tone="muted">archived</Badge> : null}
          </span>
        </div>
        {note.kind === "checklist" && note.checklistItems.length > 0 ? (
          <div style={{ marginTop: 6 }}>
            {note.checklistItems.slice(0, 4).map((i) => (
              <label key={i.id} style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 40, fontSize: 15 }}>
                <input type="checkbox" checked={i.done} onChange={() => void patch(note, { checklistItems: toggleChecklistItem(note.checklistItems, i.id) })} style={{ width: 20, height: 20, accentColor: "var(--primary)", flexShrink: 0 }} />
                <span style={{ textDecoration: i.done ? "line-through" : "none", color: i.done ? "var(--muted-foreground)" : "var(--foreground)" }}>{i.text}</span>
              </label>
            ))}
            <div className="tnum" style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 4 }}>
              {progress.done}/{progress.total} done{note.checklistItems.length > 4 ? ` · ${note.checklistItems.length - 4} more in editor` : ""}
            </div>
          </div>
        ) : note.body ? (
          <p style={{
            margin: "8px 0 0", fontSize: 14.5, lineHeight: 1.5, color: "var(--muted-foreground)", whiteSpace: "pre-wrap",
            display: "-webkit-box", WebkitLineClamp: 4, WebkitBoxOrient: "vertical", overflow: "hidden",
          }}>{note.body}</p>
        ) : null}
        {note.tags.length > 0 ? (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
            {note.tags.map((t) => <Badge key={t} tone="muted">#{t}</Badge>)}
          </div>
        ) : null}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 12 }}>
          <Button variant="ghost" style={{ minHeight: 40, padding: "8px 10px", fontSize: 13.5 }} onClick={() => startEdit(note)}><Pencil size={14} aria-hidden /> Edit</Button>
          <Button variant="ghost" style={{ minHeight: 40, padding: "8px 10px", fontSize: 13.5 }} onClick={() => void copyText(noteToMarkdown(note)).then((ok) => setError(ok ? null : "Copy failed — clipboard unavailable."))}><Copy size={14} aria-hidden /> Copy</Button>
          <Button variant="ghost" style={{ minHeight: 40, padding: "8px 10px", fontSize: 13.5 }} onClick={() => void patch(note, { pinned: !note.pinned })}><Pin size={14} aria-hidden /> {note.pinned ? "Unpin" : "Pin"}</Button>
          <Button variant="ghost" style={{ minHeight: 40, padding: "8px 10px", fontSize: 13.5 }} onClick={() => void patch(note, { archived: !note.archived })}><Archive size={14} aria-hidden /> {note.archived ? "Unarchive" : "Archive"}</Button>
          <Button variant="destructive" style={{ minHeight: 40, padding: "8px 10px", fontSize: 13.5, background: "transparent" }} onClick={() => setDeleteId(note.id)}><Trash2 size={14} aria-hidden /> Delete</Button>
        </div>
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
      <h2 style={{ margin: 0, fontSize: 20, letterSpacing: "-0.01em" }}>Notes</h2>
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

      <div style={{ position: "relative" }}>
        <Search size={16} aria-hidden style={{ position: "absolute", left: 13, top: "50%", transform: "translateY(-50%)", color: "var(--subtle-foreground)", pointerEvents: "none" }} />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search notes… (#label works too)" aria-label="Search notes" style={{ paddingLeft: 38, borderRadius: 999 }} />
      </div>
      <SegmentedControl ariaLabel="Note filter" value={filter} onChange={setFilter} options={[{ value: "all", label: "All" }, { value: "pinned", label: "Pinned" }, { value: "checklist", label: "Checklist" }, { value: "archived", label: "Archived" }]} />
      <SheetSelect label="Label" value={label} placeholder="All labels" options={[{ value: "", label: "All labels" }, ...chips.map((c) => ({ value: c.label, label: `${c.label} (${c.count})` }))]} onChange={(v) => setLabel(v || null)} />

      {visible.length === 0 ? (
        <Card><EmptyState title="No notes here" body="Notes matching this filter will appear here. Tap the + button to write one." /></Card>
      ) : (
        <>
          {pinned.length > 0 ? <section aria-label="Pinned"><SectionLabel>Pinned</SectionLabel>{pinned.map(renderNote)}</section> : null}
          {others.length > 0 ? <section aria-label="Others"><SectionLabel>Others</SectionLabel>{others.map(renderNote)}</section> : null}
        </>
      )}

      {/* floating New-note action (thumb zone, above the nav bar) */}
      <button
        type="button"
        aria-label="New note"
        className="nc-press"
        onClick={() => { resetEditor(); setEditorOpen(true); }}
        style={{
          position: "fixed", right: 18, bottom: "calc(88px + env(safe-area-inset-bottom))", zIndex: 40,
          width: 54, height: 54, borderRadius: 999, border: "none", cursor: "pointer",
          background: "var(--primary)", color: "var(--primary-foreground)",
          display: "inline-flex", alignItems: "center", justifyContent: "center", boxShadow: "var(--shadow-float)",
        }}
      >
        <Plus size={24} aria-hidden />
      </button>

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
