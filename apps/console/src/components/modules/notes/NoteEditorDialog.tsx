import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Download,
  ListChecks,
  MessageSquarePlus,
  Pin,
  Trash2,
  X,
} from "lucide-react";
import type { ChecklistItem, NoteRecord, PatchNoteInput } from "@noodlecup/domain";
import { api } from "../../../api.js";
import type { ModuleContext } from "../../../modules/types.js";
import { relativeUpdatedLabel } from "../../../lib/providerGroups.js";
import {
  checklistItemsToBody,
  createDebouncedRunner,
  noteColorOf,
  noteLabels,
  noteToMarkdown,
  parseChecklistBody,
  parseNoteMeta,
  serializeNoteMeta,
  type DebouncedRunner,
  type NoteColor,
} from "../../../lib/notes.js";
import { cn } from "../../../lib/cn.js";
import { CopyButton } from "../../CopyButton.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { ChecklistEditor } from "./ChecklistEditor.js";
import { NoteColorPalette } from "./NoteColorPalette.js";
import { LabelChip, NoteLabelPicker } from "./NoteLabelPicker.js";
import { noteTintStyle } from "./NoteCard.js";
import { useFlushOnLeave } from "./useFlushOnLeave.js";

/**
 * Full Google-Keep-style note editor (blueprint §5): a floating dialog tinted
 * with the note's color token. Title + text/checklist modes, labels, color,
 * pin, archive, copy, download `.md`, send-to-chat (when the shell offers a
 * composer), delete — plus honest save state ("Saving… / Saved / failed")
 * and an "Edited <relative time>" footer. Debounced autosave flushes on
 * close, so edits are never silently dropped.
 */

const AUTOSAVE_DELAY_MS = 700;
type SaveStatus = "idle" | "saving" | "saved" | "error";

interface EditorDraft {
  title: string;
  color: NoteColor;
  mode: "text" | "checklist";
  body: string;
  items: ChecklistItem[];
  tags: string[];
  pinned: boolean;
}

function draftFromNote(note: NoteRecord): EditorDraft {
  const { body } = parseNoteMeta(note.body);
  return {
    title: note.title ?? "",
    color: noteColorOf(note),
    mode: note.kind === "checklist" ? "checklist" : "text",
    body,
    items: note.checklistItems.map((i) => ({ ...i })),
    tags: [...note.tags],
    pinned: note.pinned,
  };
}

function draftToPayload(draft: EditorDraft, archived: boolean): PatchNoteInput {
  if (draft.mode === "checklist") {
    return {
      title: draft.title.trim().length > 0 ? draft.title.trim() : null,
      body: serializeNoteMeta({ color: draft.color }, ""),
      kind: "checklist",
      checklistItems: draft.items.map((i) => ({ ...i })),
      tags: [...draft.tags],
      pinned: draft.pinned,
      archived,
    };
  }
  return {
    title: draft.title.trim().length > 0 ? draft.title.trim() : null,
    body: serializeNoteMeta({ color: draft.color }, draft.body),
    kind: "text",
    checklistItems: [],
    tags: [...draft.tags],
    pinned: draft.pinned,
    archived,
  };
}

/** Synthetic NoteRecord for markdown export of unsaved draft state. */
function draftAsNote(note: NoteRecord, draft: EditorDraft): NoteRecord {
  const payload = draftToPayload(draft, note.archived);
  return {
    ...note,
    title: payload.title ?? null,
    body: payload.body ?? "",
    kind: payload.kind ?? note.kind,
    checklistItems: payload.checklistItems ?? note.checklistItems,
    tags: payload.tags ?? note.tags,
    pinned: payload.pinned ?? note.pinned,
  };
}

export function NoteEditorDialog({
  note,
  ctx,
  onClose,
  onUpdated,
  onDeleteRequest,
  labelSuggestions,
}: {
  note: NoteRecord;
  ctx: ModuleContext;
  onClose: () => void;
  onUpdated: (note: NoteRecord) => void;
  onDeleteRequest: () => void;
  labelSuggestions: ReadonlyArray<{ label: string; count: number }>;
}) {
  const [draft, setDraft] = useState<EditorDraft>(() => draftFromNote(note));
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [now, setNow] = useState(() => Date.now());

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const archivedRef = useRef(note.archived);
  const baselineJsonRef = useRef<string>(JSON.stringify(draftToPayload(draft, note.archived)));
  const closedRef = useRef(false);
  const mountedRef = useRef(true);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  // Tick the relative-time footer every 30s (honest, clock-based).
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const persist = useCallback(async () => {
    const payload = draftToPayload(draftRef.current, archivedRef.current);
    const json = JSON.stringify(payload);
    if (json === baselineJsonRef.current) return; // nothing changed
    baselineJsonRef.current = json;
    if (mountedRef.current) setStatus("saving");
    try {
      const updated = await api.patchNote(note.id, payload);
      onUpdatedRef.current(updated);
      if (mountedRef.current) setStatus("saved");
    } catch (e) {
      baselineJsonRef.current = ""; // allow retry on next change
      if (mountedRef.current) setStatus("error");
      ctxRef.current.onError?.(e instanceof Error ? e.message : String(e));
    }
  }, [note.id]);

  const runnerRef = useRef<DebouncedRunner | null>(null);
  if (runnerRef.current === null) {
    runnerRef.current = createDebouncedRunner(AUTOSAVE_DELAY_MS, () => void persist());
  }

  // Flush pending edits on unmount (note switch / parent teardown) — declared
  // AFTER `runnerRef` is initialized so cleanup never captures `null`.
  useEffect(() => {
    mountedRef.current = true;
    const runner = runnerRef.current;
    return () => {
      mountedRef.current = false;
      runner?.flush();
    };
  }, []);

  const flushNow = useCallback(() => runnerRef.current?.flush(), []);
  const handleBlur = useFlushOnLeave(flushNow, true);

  const update = (patch: Partial<EditorDraft>): void => {
    setDraft((cur) => {
      const next = { ...cur, ...patch };
      draftRef.current = next;
      return next;
    });
    runnerRef.current?.trigger();
  };

  /** Flush pending edits BEFORE closing (never drop work silently). */
  const close = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    runnerRef.current?.flush();
    onClose();
  }, [onClose]);

  const convertMode = (): void => {
    const current = draftRef.current;
    if (current.mode === "checklist") {
      // checklist → text: task lines become body markdown (lossless).
      update({ mode: "text", body: checklistItemsToBody(current.items, current.body.trim()) });
    } else {
      const { items, rest } = parseChecklistBody(current.body);
      update({
        mode: "checklist",
        items: items.length > 0 ? items : current.items,
        body: rest,
      });
    }
  };

  const downloadMarkdown = (): void => {
    const markdown = noteToMarkdown(draftAsNote(note, draftRef.current));
    const slug =
      (draftRef.current.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60)) ||
      "note";
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${slug}.md`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const sendToChat = (): void => {
    ctxRef.current.insertComposerText?.(noteToMarkdown(draftAsNote(note, draftRef.current)));
    if (ctxRef.current.activeThreadId) ctxRef.current.openThread(ctxRef.current.activeThreadId);
  };

  const iconBtn =
    "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]";
  const labels = noteLabels({
    body: draft.body,
    tags: draft.tags,
    checklistItems: draft.mode === "checklist" ? draft.items : [],
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-w-lg" onClose={close}>
        <div
          style={noteTintStyle(draft.color)}
          onBlur={handleBlur}
          className="-m-5 rounded-2xl bg-transparent p-5"
          data-notes-editor=""
        >
          {/* Header: title + close */}
          <div className="flex items-start gap-2">
            <input
              value={draft.title}
              onChange={(e) => update({ title: e.target.value })}
              placeholder="Title"
              aria-label="Note title"
              className="min-w-0 flex-1 border-0 bg-transparent text-base font-semibold tracking-tight text-[var(--foreground)] shadow-none outline-none ring-0 placeholder:text-[var(--subtle-foreground)] focus:ring-0"
            />
            <button
              type="button"
              aria-label="Close editor"
              title="Close (saves automatically)"
              onClick={close}
              className={cn(iconBtn, "-mt-0.5 shrink-0")}
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>

          {/* Body: text or checklist */}
          <div className="mt-2 min-h-24">
            {draft.mode === "checklist" ? (
              <ChecklistEditor items={draft.items} onChange={(items) => update({ items })} />
            ) : (
              <textarea
                value={draft.body}
                onChange={(e) => update({ body: e.target.value })}
                placeholder="Take a note…"
                aria-label="Note body"
                spellCheck={false}
                className="max-h-[50vh] min-h-32 w-full resize-none border-0 bg-transparent text-[13px] leading-relaxed text-[var(--foreground)] shadow-none outline-none ring-0 placeholder:text-[var(--subtle-foreground)] focus:ring-0"
              />
            )}
          </div>

          {/* Current labels */}
          {labels.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1">
              {labels.map((label) => (
                <LabelChip key={label} label={label} />
              ))}
            </div>
          ) : null}

          {/* Action bar */}
          <div className="mt-3 flex flex-wrap items-center gap-0.5 border-t border-[var(--border-hairline)] pt-2">
            <NoteColorPalette color={draft.color} onChange={(color) => update({ color })} />
            <NoteLabelPicker
              labels={draft.tags}
              suggestions={labelSuggestions}
              onChange={(tags) => update({ tags })}
            />
            <button
              type="button"
              className={cn(iconBtn, draft.pinned && "text-[var(--foreground)]")}
              aria-label={draft.pinned ? "Unpin note" : "Pin note"}
              title={draft.pinned ? "Unpin note" : "Pin note"}
              aria-pressed={draft.pinned}
              onClick={() => update({ pinned: !draft.pinned })}
            >
              <Pin className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              className={iconBtn}
              aria-label={draft.mode === "checklist" ? "Convert to text" : "Convert to checklist"}
              title={draft.mode === "checklist" ? "Convert to text" : "Convert to checklist"}
              onClick={convertMode}
            >
              <ListChecks className="h-3.5 w-3.5" aria-hidden />
            </button>
            <span className="mx-1 h-4 w-px bg-[var(--border-hairline)]" aria-hidden />
            <CopyButton text={() => noteToMarkdown(draftAsNote(note, draftRef.current))} label="Copy as Markdown" />
            <button
              type="button"
              className={iconBtn}
              aria-label="Download as Markdown"
              title="Download .md"
              onClick={downloadMarkdown}
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
            </button>
            {ctx.insertComposerText ? (
              <button
                type="button"
                className={iconBtn}
                aria-label="Send to Chat"
                title="Send to Chat composer"
                onClick={sendToChat}
              >
                <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : null}
            <button
              type="button"
              className={iconBtn}
              aria-label={note.archived ? "Unarchive note" : "Archive note"}
              title={note.archived ? "Unarchive note" : "Archive note"}
              onClick={() => {
                archivedRef.current = !note.archived;
                void persist();
              }}
            >
              {note.archived ? (
                <ArchiveRestore className="h-3.5 w-3.5" aria-hidden />
              ) : (
                <Archive className="h-3.5 w-3.5" aria-hidden />
              )}
            </button>
            <button
              type="button"
              className={cn(iconBtn, "hover:bg-[var(--surface-destructive)] hover:text-[var(--destructive-text)]")}
              aria-label="Delete note"
              title="Delete note"
              onClick={onDeleteRequest}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </button>
            {/* Honest save state + relative edited time. */}
            <span className="ml-auto pl-2 text-[11px] text-[var(--subtle-foreground)]" role="status">
              {status === "saving" ? (
                "Saving…"
              ) : status === "saved" ? (
                "Saved"
              ) : status === "error" ? (
                <span className="text-[var(--destructive-text)]">Save failed — retrying on next edit</span>
              ) : (
                `Edited ${relativeUpdatedLabel(note.updatedAt, now)}`
              )}
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
