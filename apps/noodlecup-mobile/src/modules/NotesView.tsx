import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChecklistItem, NoteRecord } from "@noodlecup/domain";
import {
  addChecklistItem, checklistProgressOf, collectLabelChips, filterNotes, isNoteEmpty,
  noteColorOf, noteToMarkdown, noteTintVar, parseTagsInput, sortNotes, splitPinnedOthers,
  toggleChecklistItem, type NoteColor, type NoteFilter,
} from "@noodlecup/mobile-core";
import { Badge, Button, Card, ConfirmDialog, EmptyState, Input, SegmentedControl, SheetSelect, Textarea } from "../components/ui/primitives.js";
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
      return;
    }
    try {
      await rpc(client, "POST", "/api/notes", payload);
      setTitle(""); setBody(""); setTags(""); setItems([]);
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
      await load();
    } catch (e) {
      if (e instanceof RpcError && e.status === 409) {
        setConflict({
          serverTitle: "The server copy changed since you opened this note.",
          mine: async () => { await doPatch(); setConflict(null); setEditingId(null); await load(); },
        });
      } else if (!connected) {
        client.enqueueOfflineAction("note-edit", { method: "PATCH", path: `/api/notes/${encodeURIComponent(note.id)}`, body: payload });
        setUnsynced((s) => new Set(s).add(note.id));
        setError("Offline — edit queued as an unsynced local draft.");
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
  };

  const cancelEdit = () => { setEditingId(null); setTitle(""); setBody(""); setTags(""); setItems([]); };

  const editor = (opts: { onSave: () => void; onCancel?: () => void; saveLabel: string; tall?: boolean }) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" aria-label="Note title" />
      <Textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder={kind === "checklist" ? "Notes (checklist items below)…" : "Write a note…"} rows={opts.tall ? 6 : 3} aria-label="Note body" />
      <SegmentedControl ariaLabel="Note type" value={kind} onChange={setKind} options={[{ value: "text", label: "Text" }, { value: "checklist", label: "Checklist" }]} />
      {kind === "checklist" ? (
        <div>
          {items.map((i) => (
            <label key={i.id} style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 44, fontSize: 16 }}>
              <input type="checkbox" checked={i.done} onChange={() => setItems(toggleChecklistItem(items, i.id))} style={{ width: 22, height: 22 }} />
              <span style={{ textDecoration: i.done ? "line-through" : "none" }}>{i.text}</span>
            </label>
          ))}
          <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
            <Input value={newItem} onChange={(e) => setNewItem(e.target.value)} placeholder="New item…" aria-label="New checklist item" />
            <Button onClick={() => { setItems(addChecklistItem(items, newItem)); setNewItem(""); }}>Add item</Button>
          </div>
        </div>
      ) : null}
      <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags, comma separated" aria-label="Tags" />
      <div style={{ display: "flex", gap: 10 }}>
        <Button variant="primary" style={{ flex: 1 }} onClick={opts.onSave}>{opts.saveLabel}</Button>
        {opts.onCancel ? <Button variant="ghost" onClick={opts.onCancel}>Cancel</Button> : null}
      </div>
    </div>
  );

  const renderNote = (note: NoteRecord) => {
    const color = noteColorOf(note);
    const progress = checklistProgressOf(note.checklistItems);
    const isEditing = editingId === note.id;
    return (
      <Card key={note.id} style={{ background: noteTintVar(color), marginBottom: 12 }}>
        {isEditing ? editor({ saveLabel: "Save changes", onCancel: cancelEdit, onSave: () => void saveEdit(note) }) : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <strong style={{ fontSize: 16 }}>{note.title ?? "Untitled"}</strong>
              <span style={{ display: "flex", gap: 6 }}>
                {unsynced.has(note.id) ? <Badge tone="warning">unsynced local draft</Badge> : null}
                {note.pinned ? <Badge tone="primary">pinned</Badge> : null}
                {note.archived ? <Badge tone="muted">archived</Badge> : null}
              </span>
            </div>
            {note.kind === "checklist" && note.checklistItems.length > 0 ? (
              <div style={{ marginTop: 8 }}>
                {note.checklistItems.map((i) => (
                  <label key={i.id} style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 44, fontSize: 16 }}>
                    <input type="checkbox" checked={i.done} onChange={() => void patch(note, { checklistItems: toggleChecklistItem(note.checklistItems, i.id) })} style={{ width: 22, height: 22 }} />
                    <span style={{ textDecoration: i.done ? "line-through" : "none" }}>{i.text}</span>
                  </label>
                ))}
                <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{progress.done}/{progress.total} done</div>
              </div>
            ) : <p style={{ margin: "8px 0", fontSize: 15, whiteSpace: "pre-wrap" }}>{note.body}</p>}
            {note.tags.length > 0 ? <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{note.tags.map((t) => `#${t}`).join(" ")}</div> : null}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
              <Button variant="ghost" onClick={() => startEdit(note)}>Edit</Button>
              <Button variant="ghost" onClick={() => void copyText(noteToMarkdown(note)).then((ok) => setError(ok ? null : "Copy failed — clipboard unavailable."))}>Copy markdown</Button>
              <Button variant="ghost" onClick={() => void patch(note, { pinned: !note.pinned })}>{note.pinned ? "Unpin" : "Pin"}</Button>
              <Button variant="ghost" onClick={() => void patch(note, { archived: !note.archived })}>{note.archived ? "Unarchive" : "Archive"}</Button>
              <Button variant="destructive" onClick={() => setDeleteId(note.id)}>Delete</Button>
            </div>
          </>
        )}
      </Card>
    );
  };

  if (!connected && !notes) return <EmptyState title="Host offline" body="Your local unsynced drafts stay on this device until reconnect." />;
  if (loading && !notes) return <EmptyState title="Loading notes…" />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <h2 style={{ margin: 0, fontSize: 20 }}>Notes</h2>
      {error ? <p role="alert" style={{ color: "var(--muted-foreground)", fontSize: 14 }}>{error}</p> : null}

      <Card>
        <div style={{ fontWeight: 700, marginBottom: 8 }}>New note</div>
        {editor({ saveLabel: connected ? "Save note" : "Queue draft offline", tall: true, onSave: () => void saveNew() })}
        {unsynced.has("new-draft") ? <div style={{ marginTop: 8 }}><Badge tone="warning">unsynced local draft</Badge></div> : null}
      </Card>

      <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search notes… (#label works too)" aria-label="Search notes" />
      <SegmentedControl ariaLabel="Note filter" value={filter} onChange={setFilter} options={[{ value: "all", label: "All" }, { value: "pinned", label: "Pinned" }, { value: "checklist", label: "Checklist" }, { value: "archived", label: "Archived" }]} />
      <SheetSelect label="Label" value={label} placeholder="All labels" options={[{ value: "", label: "All labels" }, ...chips.map((c) => ({ value: c.label, label: `${c.label} (${c.count})` }))]} onChange={(v) => setLabel(v || null)} />
      {COLORS.length > 0 ? null : null}

      {visible.length === 0 ? (
        <EmptyState title="No notes here" body="Notes matching this filter will appear here." />
      ) : (
        <>
          {pinned.length > 0 ? <section aria-label="Pinned"><h3 style={{ fontSize: 14, margin: "2px 0 8px" }}>Pinned</h3>{pinned.map(renderNote)}</section> : null}
          {others.length > 0 ? <section aria-label="Others"><h3 style={{ fontSize: 14, margin: "2px 0 8px" }}>Others</h3>{others.map(renderNote)}</section> : null}
        </>
      )}

      <ConfirmDialog open={deleteId !== null} title="Delete this note?" body="This cannot be undone and is never queued for offline replay." confirmLabel="Delete note" destructive
        onConfirm={() => { const id = deleteId; setDeleteId(null); if (id) void rpc(client, "DELETE", `/api/notes/${encodeURIComponent(id)}`).then(() => load()).catch((e) => setError(errorText(e))); }}
        onCancel={() => setDeleteId(null)} />

      {conflict ? (
        <Card style={{ borderColor: "var(--surface-warning-border)" }}>
          <strong>Conflict — the server copy changed</strong>
          <p style={{ color: "var(--muted-foreground)", fontSize: 14 }}>{conflict.serverTitle}</p>
          <div style={{ display: "flex", gap: 10 }}>
            <Button variant="primary" style={{ flex: 1 }} onClick={() => void conflict.mine()}>Keep mine</Button>
            <Button variant="ghost" style={{ flex: 1 }} onClick={() => { setConflict(null); setEditingId(null); void load(); }}>Keep server</Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
