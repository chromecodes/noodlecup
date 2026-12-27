import type { CSSProperties } from "react";
import {
  Archive,
  ArchiveRestore,
  Copy,
  CopyPlus,
  ListChecks,
  MoreVertical,
  Pin,
  Trash2,
} from "lucide-react";
import type { NoteRecord, PatchNoteInput } from "@noodlecup/domain";
import {
  convertNoteToChecklist,
  convertNoteToText,
  noteColorOf,
  noteLabels,
  noteToMarkdown,
  noteTintVar,
  parseNoteMeta,
  toggleChecklistItem,
  withNoteColor,
  type NoteColor,
} from "../../../lib/notes.js";
import { copyToClipboard } from "../../../lib/clipboard.js";
import { cn } from "../../../lib/cn.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../ui/menu.js";
import { NoteColorPalette } from "./NoteColorPalette.js";
import { LabelChip, NoteLabelPicker } from "./NoteLabelPicker.js";

/**
 * Translucent Keep tint layered OVER the card's `--surface-raised`
 * background (gradient trick keeps `default` = untouched surface).
 * Shared with the editor dialog so tints render identically everywhere.
 */
export function noteTintStyle(color: NoteColor): CSSProperties {
  const tint = noteTintVar(color);
  return { backgroundImage: `linear-gradient(${tint}, ${tint})` };
}

/**
 * Google-Keep-style note card (blueprint §5): tint wash, title, body or
 * interactive checklist (inline checkboxes save on click — no modal),
 * label chips, and a hover/focus action cluster (pin, color, labels,
 * archive, menu with copy / duplicate / convert / delete).
 */
export function NoteCard({
  note,
  onOpen,
  onPatch,
  onDuplicate,
  onDeleteRequest,
  labelSuggestions,
}: {
  note: NoteRecord;
  onOpen: () => void;
  onPatch: (patch: PatchNoteInput) => void;
  onDuplicate: () => void;
  onDeleteRequest: () => void;
  labelSuggestions: ReadonlyArray<{ label: string; count: number }>;
}) {
  const color = noteColorOf(note);
  const { body } = parseNoteMeta(note.body);
  const labels = noteLabels(note);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const actionBtn =
    "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--subtle-foreground)] transition hover:bg-[var(--state-hover)] hover:text-[var(--foreground)]";

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={note.title ? `Open note ${note.title}` : "Open untitled note"}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      style={noteTintStyle(color)}
      className={cn(
        "group relative mb-3 break-inside-avoid cursor-pointer rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3 shadow-sm outline-none transition",
        "hover:border-[var(--border)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
      )}
    >
      {/* Pinned indicator (fades while the hover cluster is visible). */}
      {note.pinned && !note.archived ? (
        <Pin
          className="absolute top-2.5 right-2.5 h-3.5 w-3.5 text-[var(--subtle-foreground)] transition group-hover:opacity-0"
          aria-hidden
        />
      ) : null}

      {note.title ? (
        <h3 className="mb-1 line-clamp-2 pr-6 text-sm font-semibold text-[var(--foreground)]">{note.title}</h3>
      ) : null}

      {note.kind === "checklist" ? (
        note.checklistItems.length > 0 ? (
          <div className="space-y-1" onClick={stop}>
            {note.checklistItems.map((item) => (
              <label key={item.id} className="flex cursor-pointer items-start gap-2 text-[13px]">
                <input
                  type="checkbox"
                  checked={item.done}
                  onChange={() => onPatch({ checklistItems: toggleChecklistItem(note.checklistItems, item.id) })}
                  aria-label={item.text}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--primary)]"
                />
                <span
                  className={cn(
                    item.done ? "text-[var(--subtle-foreground)] line-through" : "text-[var(--foreground)]",
                  )}
                >
                  {item.text}
                </span>
              </label>
            ))}
            <p className="pt-0.5 text-[11px] text-[var(--subtle-foreground)] tabular-nums">
              {note.checklistItems.filter((i) => i.done).length}/{note.checklistItems.length} done
            </p>
          </div>
        ) : (
          <p className="text-[13px] text-[var(--subtle-foreground)] italic">Empty checklist — open to add items.</p>
        )
      ) : body.trim().length > 0 ? (
        <p className="line-clamp-8 text-[13px] leading-relaxed whitespace-pre-wrap text-[var(--foreground)]">
          {body}
        </p>
      ) : !note.title ? (
        <p className="text-[13px] text-[var(--subtle-foreground)] italic">Empty note</p>
      ) : null}

      {labels.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {labels.map((label) => (
            <LabelChip key={label} label={label} />
          ))}
        </div>
      ) : null}

      {/* Hover / focus-within action cluster (Keep-style). */}
      <div
        className="absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-md bg-[color-mix(in_oklch,var(--surface-raised)_88%,transparent)] opacity-0 shadow-sm backdrop-blur-xs transition group-hover:opacity-100 group-focus-within:opacity-100"
        onClick={stop}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className={cn(actionBtn, note.pinned && "text-[var(--foreground)]")}
          title={note.pinned ? "Unpin" : "Pin"}
          aria-label={note.pinned ? "Unpin note" : "Pin note"}
          aria-pressed={note.pinned}
          onClick={() => onPatch({ pinned: !note.pinned })}
        >
          <Pin className="h-3.5 w-3.5" aria-hidden />
        </button>
        <NoteColorPalette
          color={color}
          onChange={(next) => {
            if (next !== color) onPatch({ body: withNoteColor(note.body, next) });
          }}
        />
        <NoteLabelPicker
          labels={note.tags}
          suggestions={labelSuggestions}
          onChange={(next) => onPatch({ tags: next })}
        />
        <button
          type="button"
          className={actionBtn}
          title={note.archived ? "Unarchive" : "Archive"}
          aria-label={note.archived ? "Unarchive note" : "Archive note"}
          onClick={() => onPatch({ archived: !note.archived })}
        >
          {note.archived ? (
            <ArchiveRestore className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <Archive className="h-3.5 w-3.5" aria-hidden />
          )}
        </button>
        <Menu>
          <MenuTrigger aria-label="More note actions" title="More actions" className={actionBtn}>
            <MoreVertical className="h-3.5 w-3.5" aria-hidden />
          </MenuTrigger>
          <MenuContent side="bottom" align="end" className="min-w-[180px]">
            <MenuItem onClick={() => void copyToClipboard(noteToMarkdown(note))}>
              <Copy className="h-3.5 w-3.5" aria-hidden />
              Copy as Markdown
            </MenuItem>
            <MenuItem onClick={onDuplicate}>
              <CopyPlus className="h-3.5 w-3.5" aria-hidden />
              Duplicate
            </MenuItem>
            <MenuItem
              onClick={() =>
                onPatch(note.kind === "checklist" ? convertNoteToText(note) : convertNoteToChecklist(note))
              }
            >
              <ListChecks className="h-3.5 w-3.5" aria-hidden />
              {note.kind === "checklist" ? "Convert to text" : "Convert to checklist"}
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              className="text-[var(--destructive-text)] data-[highlighted]:bg-[var(--surface-destructive)]"
              onClick={onDeleteRequest}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              Delete note
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
    </div>
  );
}
