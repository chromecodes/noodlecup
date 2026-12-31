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
  isNoteEmpty,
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
import { ChecklistEditor } from "./ChecklistEditor.js";
import { NoteColorPalette } from "./NoteColorPalette.js";
import { LabelChip, NoteLabelPicker } from "./NoteLabelPicker.js";
import { noteTintStyle } from "./NoteCard.js";
import { useFlushOnLeave } from "./useFlushOnLeave.js";

/**
 * Inline note editor matching `QuickCaptureComposer`'s exact visual language
 * and controls — rendered directly inside the note card area instead of a
 * popup modal. Guards `PATCH /api/notes/:id` with `isNoteEmpty` so clearing a
 * note never fires an HTTP 400 validation error.
 */

const AUTOSAVE_DELAY_MS = 700;
/** Portaled Base UI overlays (popovers/menus/dialogs) never count as "outside". */
const OVERLAY_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"], [role="tooltip"]';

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

export function InlineNoteEditor({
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

  const wrapperRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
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

  const isEmpty = isNoteEmpty({
    title: draft.title,
    body: draft.body,
    items: draft.items,
    kind: draft.mode,
  });

  // Tick the relative-time footer every 30s (honest, clock-based).
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const raf = requestAnimationFrame(() => titleRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, []);

  const persist = useCallback(async () => {
    const current = draftRef.current;
    // Never send an empty note to PATCH (prevents HTTP 400).
    if (
      isNoteEmpty({
        title: current.title,
        body: current.body,
        items: current.items,
        kind: current.mode,
      })
    ) {
      return;
    }
    const payload = draftToPayload(current, archivedRef.current);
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

  // Flush pending edits on unmount (note switch / parent teardown).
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

  /** Flush pending edits BEFORE closing (never drop valid work silently). */
  const close = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    runnerRef.current?.flush();
    onClose();
  }, [onClose]);

  // Escape & outside pointerdown close cleanly after flushing; ignore portaled overlays.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      if (document.querySelector(OVERLAY_SELECTOR)) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (wrapperRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(OVERLAY_SELECTOR)) return;
      close();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [close]);

  const convertMode = (): void => {
    const current = draftRef.current;
    if (current.mode === "checklist") {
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
    <div
      ref={wrapperRef}
      style={noteTintStyle(draft.color)}
      onBlur={handleBlur}
      data-notes-inline-editor=""
      className="mb-3 break-inside-avoid rounded-[var(--radius)] border border-[var(--ring)] bg-[var(--surface-raised)] p-3 shadow-md"
    >
      {/* Header: title + close */}
      <div className="flex items-start gap-2">
        <input
          ref={titleRef}
          value={draft.title}
          onChange={(e) => update({ title: e.target.value })}
          placeholder="Title"
          aria-label="Note title"
          className="min-w-0 flex-1 border-0 bg-transparent text-sm font-semibold text-[var(--foreground)] shadow-none outline-none ring-0 placeholder:text-[var(--subtle-foreground)] focus:ring-0"
        />
        <button
          type="button"
          aria-label="Close editor"
          title={isEmpty ? "Close (empty changes skipped)" : "Done (Esc)"}
          onClick={close}
          className={cn(iconBtn, "-mt-0.5 shrink-0")}
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      {/* Body: text or checklist */}
      <div className="mt-1.5">
        {draft.mode === "checklist" ? (
          <ChecklistEditor items={draft.items} onChange={(items) => update({ items })} />
        ) : (
          <textarea
            value={draft.body}
            onChange={(e) => update({ body: e.target.value })}
            placeholder="Take a note…"
            aria-label="Note body"
            spellCheck={false}
            rows={5}
            className="min-h-[120px] max-h-[50vh] w-full resize-y border-0 bg-transparent px-0 py-1 text-[13px] leading-relaxed text-[var(--foreground)] shadow-none outline-none ring-0 placeholder:text-[var(--subtle-foreground)] focus:ring-0"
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

      {/* Bottom action bar matching QuickCaptureComposer */}
      <div className="mt-2 flex flex-wrap items-center gap-0.5 border-t border-[var(--border-hairline)] pt-2">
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
        <span className="mx-0.5 h-4 w-px bg-[var(--border-hairline)]" aria-hidden />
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

        {/* Honest save state + relative edited time + Save/Done */}
        <div className="ml-auto flex items-center gap-1.5 pl-1">
          <span className="text-[10.5px] text-[var(--subtle-foreground)]" role="status" aria-live="polite">
            {isEmpty ? (
              "Note is empty"
            ) : status === "saving" ? (
              "Saving…"
            ) : status === "saved" ? (
              "Saved"
            ) : status === "error" ? (
              <span className="text-[var(--destructive-text)]">Save failed</span>
            ) : (
              relativeUpdatedLabel(note.updatedAt, now)
            )}
          </span>
          <button
            type="button"
            disabled={isEmpty}
            title={isEmpty ? "Add a title, text, or checklist item to save" : "Save changes"}
            onClick={() => void persist()}
            className="inline-flex h-7 cursor-pointer items-center rounded-md border border-[var(--border-hairline)] px-2 text-[11px] font-medium text-[var(--foreground)] transition hover:bg-[var(--state-hover)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Save
          </button>
          <button
            type="button"
            onClick={close}
            className="inline-flex h-7 cursor-pointer items-center rounded-md px-2 text-[11px] font-medium text-[var(--muted-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
