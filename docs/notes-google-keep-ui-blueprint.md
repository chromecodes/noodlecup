# Notes Module — Google Keep UI Blueprint

Status: **active** · Branch: `t3/rebuild-notes-module-ui-google-keep`
Scope: `docs/notes-google-keep-ui-blueprint.md`, `apps/console/src/components/modules/NotesView.tsx`,
`apps/console/src/components/modules/notes/*`, `apps/console/src/lib/notes.ts`,
`apps/console/src/lib/notes.test.ts`, `apps/console/src/index.css` (note-tint tokens only).
**Zero overlap** with Usage / Session-Import / Settings worktrees: no edits to `UsageView.tsx`,
`usage/**`, `packages/db/**`, `apps/server/**`, `SettingsView.tsx`.

## 1. Goal

Rebuild the Notes workspace so it feels like Google Keep: crisp, fast, scannable —
sticky toolbar with search + filter chips, an expandable quick-capture composer,
pinned/others sections in a responsive masonry grid (or crisp list), tinted note cards
with hover actions and inline checklist checkboxes, and a full Keep-style editor dialog.
Everything stays wired to the existing `/api/notes` backend (`api.listNotes` / `createNote` /
`patchNote` / `deleteNote`) and the strict 3-tone OKLCH zinc token system.

## 2. Data strategy (zero `packages/db/` changes)

`NoteRecord` already carries first-class `pinned`, `archived`, `kind`, `checklistItems`,
and `tags`. The **only** Keep-style metadata without a field is the **note color tint**.

- **Color** → stored as a tiny, lossless frontmatter block at the top of `body`:

  ```
  ---
  nc-notes: {"color":"storm"}
  ---
  ```

  Pure helpers in `apps/console/src/lib/notes.ts`:
  - `parseNoteMeta(body) → { meta, body }` — recognizes *only* a leading
    `---\nnc-notes: {json}\n---` block whose JSON parses to an object with a known
    `color` key. Anything else (plain markdown, foreign YAML frontmatter, malformed
    JSON) is returned **byte-for-byte untouched** with empty meta.
  - `serializeNoteMeta(meta, body)` — writes the block only when meta is non-empty;
    `default` color serializes to **no frontmatter at all** (plain notes stay plain).
  - Round-trip contract (tested): `parse(serialize(m, b)).body === b` and
    `parse(serialize(m, b)).meta` deep-equals `m` for every valid `m`.

- **Labels** → the existing `tags` field (server-persisted, filterable via
  `/api/notes?tag=`). Body `#hashtags` are *displayed* as label chips too
  (`noteLabels(note)` = tags ∪ hashtags, deduped) but are only editable as tags.
- **Pin / archive / checklist items** → existing fields; checklist cards render
  interactive checkboxes that patch `checklistItems` in place (no modal).

## 3. Pure helpers (`apps/console/src/lib/notes.ts`)

All existing exports keep their signatures (backwards compatibility + old tests stay green).
Additions:

| Helper | Purpose |
|---|---|
| `NOTE_COLORS`, `NoteColor`, `isNoteColor` | 8 Keep tints: `default` + 7 named |
| `parseNoteMeta` / `serializeNoteMeta` / `noteColorOf` / `withNoteColor` | lossless color frontmatter |
| `noteTintVar(color)` | maps color → `var(--note-tint-*)` CSS var (no hex anywhere) |
| `parseChecklistBody` / `checklistItemsToBody` | `- [ ] x` ⇄ `ChecklistItem[]` (lossless, keeps leftover text) |
| `addChecklistItem` / `removeChecklistItem` / `moveChecklistItem` | immutable checklist editing |
| `checklistProgressOf(items)` | `{done,total}` for arrays (existing `checklistProgress` unchanged) |
| `noteLabels(note)` / `extractHashtagLabels(text)` | labels = tags + `#hashtags` |
| `collectLabelChips(notes)` | label → count for toolbar chips (reuses `tagCounts`) |
| `filterNotes` (extended) | search understands `#label` tokens (AND with plain terms); tag match now uses `noteLabels` (superset of old `tags` match — old tests unaffected) |
| `sortNotes(notes)` | pinned first, then `updatedAt` desc |
| `splitPinnedOthers(notes)` | `{ pinned, others }` for section headers |
| `duplicateNoteInput(note)` | `CreateNoteInput` clone (unpinned, unarchived) for the Duplicate action |
| `NotesViewMode`, `parseViewMode`, `serializeViewMode` | grid/list persistence (pure; localStorage I/O stays in the component, `noodlecup:notes-view-mode`) |

`noteToMarkdown` now strips the color frontmatter before export (copy / send-to-chat /
download never leak internal metadata); plain notes export identically to before.

## 4. CSS tokens (`apps/console/src/index.css` only)

New translucent OKLCH wash tokens under `:root` — `--note-tint-default` (transparent)
plus `--note-tint-coral / sunrise / sand / mint / sage / storm / dusk`. Coral/sunrise/sage/
storm derive from the semantic status tokens (`--destructive`, `--warning`, `--success`,
`--primary`) via `color-mix(... , transparent)`; sand/mint/dusk use OKLCH literals (not hex).
Because every tint is a low-alpha wash **under** `--foreground` text on a
`--surface-raised` card, contrast holds in both light and dark themes with zero
theme-specific overrides. Zero hardcoded hex in any modified file.

## 5. Component architecture

```
NotesView.tsx            — provider/state + the 8 registry-exported slots (signatures unchanged)
modules/notes/
  NotesToolbar.tsx       — sticky search (#labels-aware) + clear, grid/list toggle (persisted),
                           filter chips All/Pinned/Checklists/Archived + dynamic label chips, refresh
  QuickCaptureComposer.tsx — "Take a note…" collapsed bar → expands on focus/click;
                           title + textarea OR checklist editor; bottom bar: color palette,
                           label picker, pin, text↔checklist convert, close.
                           Escape / outside click saves non-empty notes (debounced autosave,
                           flushed on collapse — reuses createDebouncedRunner). Never loses text.
  NoteCard.tsx           — tinted card: title, body/checklist w/ inline checkboxes + progress,
                           label chips; hover/focus action cluster: pin, color palette, labels,
                           archive, Menu(Copy · Duplicate · Convert · Delete). Delete confirms
                           via Dialog — never window.confirm.
  NoteColorPalette.tsx   — Popover swatch grid (token tints + Default), shared by composer/card/dialog
  NoteLabelPicker.tsx    — Popover: toggle existing labels + add new (parseTagsInput), shared
  ChecklistEditor.tsx    — interactive items: checkbox toggle, inline text edit, Enter adds next,
                           remove, reorder (up/down), progress readout
  NoteEditorDialog.tsx   — full Keep-style Dialog tinted with the note's color: title,
                           text/checklist modes, labels, color, pin, archive, CopyButton,
                           download .md, Send to Chat (when ctx.insertComposerText), delete,
                           honest "Edited <relative>" + visible Saving/Saved/failed state
```

Shared state stays in `NotesModuleProvider` (extended context: `viewMode`,
`updateNote` that throws for local save-status UI, `applyNoteUpdate`). The old
borderless full-canvas editor is replaced by the composer + dialog; the nav
"New note" button now expands the quick-capture composer (`startComposing` semantics
kept). Nav footer keeps its exported shape but shows the quiet counts line (search
moved to the toolbar to avoid two search boxes).

## 6. Layout rules

- Grid mode: `columns-1 sm:columns-2 lg:columns-3 xl:columns-4 gap-3`, cards
  `break-inside-avoid mb-3`. List mode: single `max-w-2xl mx-auto` column.
- `PINNED` / `OTHERS` uppercase section headers render only when ≥1 visible pinned
  note (and never in the Archived filter).
- Empty states: no notes / no matches for search+filter / no archived notes — each honest.
- All icons `lucide-react`, monochrome; no native `<select>` anywhere (reuses
  `ui/select.tsx` recipe only if a real dropdown is needed — popovers cover our cases).

## 7. Verification gates

1. `pnpm vitest run apps/console/src/lib/notes.test.ts`
2. `pnpm --filter @noodlecup/console typecheck`
3. `pnpm vitest run apps/console`
4. `pnpm --filter @noodlecup/console build`
5. Static: no hex colors in modified files, no native `<select>` in `apps/console/src/`,
   no `window.confirm`.
6. Screenshot pass (grid/list, composer expanded, editor dialog, dark+light, narrow+wide)
   via preview tools when available; honest report otherwise.


## Update: Immediate Autosave on Focus-Out / Leave Events
- Shared `useFlushOnLeave(flush, enabled)` hook in `apps/console/src/components/modules/notes/useFlushOnLeave.ts` flushes pending debounced edits immediately on:
  - Container `onBlur` when focus leaves the card (`!currentTarget.contains(relatedTarget)`) — internal moves between Title / Body / Checklist / Toolbar stay untouched.
  - `window` `blur` (app switch / `Alt+Tab`)
  - `document` `visibilitychange` (`hidden`)
  - `window` `pagehide` (tab/window close)
- Wired into both `QuickCaptureComposer` (without collapsing when focus moves into a portaled color/label popover) and `NoteEditorDialog`.
