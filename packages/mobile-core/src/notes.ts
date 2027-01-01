/**
 * Pure helpers for the Notes module (zero React/DOM/API).
 * Google-Keep-style notes: text + checklist kinds, tags, pin/archive,
 * Keep color tints (lossless frontmatter), labels (tags + #hashtags),
 * masonry filter/sort helpers, and view-mode persistence parsing.
 * Also hosts the frictionless autosave model (blueprint §1.5 / §3.3):
 * draft diffing + an injectable debounce scheduler — the editor in
 * NotesView wires these to `api.createNote` / `api.patchNote`.
 *
 * Keep-UI blueprint: docs/notes-google-keep-ui-blueprint.md
 * Extracted verbatim from `apps/console/src/lib/notes.ts` (console re-export
 * shim lands post-merge; see package README).
 */
import type { ChecklistItem, CreateNoteInput, NoteRecord, PatchNoteInput } from "@noodlecup/domain";

export type NoteFilter = "all" | "pinned" | "checklist" | "archived";

export interface NoteListQuery {
  filter?: NoteFilter;
  tag?: string | null;
  search?: string;
}

/** Parse a comma/space separated tag input string into a deduped tag list. */
export function parseTagsInput(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input.split(/[,\s]+/)) {
    const tag = raw.trim().replace(/^#+/, "");
    if (tag.length === 0 || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

export function tagsToInput(tags: readonly string[]): string {
  return tags.join(", ");
}

/** Checklist completion counts for progress readouts. */
export function checklistProgress(note: Pick<NoteRecord, "checklistItems">): { done: number; total: number } {
  return checklistProgressOf(note.checklistItems);
}

/** Checklist completion counts for a bare items array (progress readouts). */
export function checklistProgressOf(items: readonly ChecklistItem[]): { done: number; total: number } {
  const total = items.length;
  const done = items.filter((i) => i.done).length;
  return { done, total };
}

/** Toggle one checklist item by id, returning a new items array. */
export function toggleChecklistItem(items: readonly ChecklistItem[], itemId: string): ChecklistItem[] {
  return items.map((item) => (item.id === itemId ? { ...item, done: !item.done } : { ...item }));
}

// ---------------------------------------------------------------------------
// Checklist editing (composer + editor dialog + card inline checkboxes)
// ---------------------------------------------------------------------------

/** Fresh unique id for a newly created checklist item. */
export function newChecklistItemId(): string {
  return `cl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Append one item (trimmed; blank text is a no-op copy). */
export function addChecklistItem(
  items: readonly ChecklistItem[],
  text: string,
  id: string = newChecklistItemId(),
): ChecklistItem[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return items.map((i) => ({ ...i }));
  return [...items.map((i) => ({ ...i })), { id, text: trimmed, done: false }];
}

/** Drop one item by id. */
export function removeChecklistItem(items: readonly ChecklistItem[], itemId: string): ChecklistItem[] {
  return items.filter((i) => i.id !== itemId).map((i) => ({ ...i }));
}

/** Replace one item's text (inline editing). */
export function renameChecklistItem(
  items: readonly ChecklistItem[],
  itemId: string,
  text: string,
): ChecklistItem[] {
  return items.map((i) => (i.id === itemId ? { ...i, text } : { ...i }));
}

/** Reorder items (drag-free up/down reordering); out-of-range indices are clamped. */
export function moveChecklistItem(
  items: readonly ChecklistItem[],
  from: number,
  to: number,
): ChecklistItem[] {
  if (from === to || from < 0 || from >= items.length) return items.map((i) => ({ ...i }));
  const next = items.map((i) => ({ ...i }));
  const [moved] = next.splice(from, 1);
  if (!moved) return next;
  next.splice(Math.min(Math.max(to, 0), next.length), 0, moved);
  return next;
}

const CHECKLIST_LINE_RE = /^(\s*)-\s\[([ xX])\]\s?(.*)$/;

/** Deterministic, collision-free-enough id for parsed checklist lines. */
function parsedItemId(index: number, text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return `cl-${index}-${(hash >>> 0).toString(36)}`;
}

/**
 * Parse `- [ ] item` / `- [x] item` lines out of a body (semantic-lossless:
 * every character ends up either in `items` or in `rest`; checklist lines are
 * hoisted to the top of `rest`-relative order by design of the conversion).
 */
export function parseChecklistBody(body: string): { items: ChecklistItem[]; rest: string } {
  const items: ChecklistItem[] = [];
  const restLines: string[] = [];
  for (const line of body.split("\n")) {
    const match = CHECKLIST_LINE_RE.exec(line);
    if (match) {
      items.push({
        id: parsedItemId(items.length, match[3] ?? ""),
        text: match[3] ?? "",
        done: (match[2] ?? " ").toLowerCase() === "x",
      });
    } else {
      restLines.push(line);
    }
  }
  return { items, rest: restLines.join("\n") };
}

/** Serialize checklist items back to markdown task lines (plus leftover text). */
export function checklistItemsToBody(items: readonly ChecklistItem[], rest = ""): string {
  const lines = items.map((i) => `- [${i.done ? "x" : " "}] ${i.text}`);
  const checklist = lines.join("\n");
  if (rest.trim().length === 0) return checklist;
  return checklist.length > 0 ? `${checklist}\n${rest}` : rest;
}

// ---------------------------------------------------------------------------
// Keep color tints (lossless frontmatter metadata — zero db/schema changes)
// ---------------------------------------------------------------------------

/** The eight Keep-style note tints (see --note-tint-* tokens in index.css). */
export const NOTE_COLORS = ["default", "coral", "sunrise", "sand", "mint", "sage", "storm", "dusk"] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export function isNoteColor(value: unknown): value is NoteColor {
  return typeof value === "string" && (NOTE_COLORS as readonly string[]).includes(value);
}

/** CSS variable carrying a note's translucent tint wash (theme-aware, zero hex). */
export function noteTintVar(color: NoteColor): string {
  return `var(--note-tint-${color})`;
}

/** Keep-UI metadata stored in (and only in) a tiny leading frontmatter block. */
export interface NoteMeta {
  color?: NoteColor;
}

const NOTE_META_RE = /^---\nnc-notes: ([^\n]*)\n---\n?/;

/**
 * Parse the optional `---\nnc-notes: {json}\n---` leading block. Only a
 * well-formed block with a known `color` is consumed; plain markdown, foreign
 * frontmatter, and malformed JSON come back byte-for-byte untouched.
 */
export function parseNoteMeta(body: string): { meta: NoteMeta; body: string } {
  const match = NOTE_META_RE.exec(body);
  if (!match) return { meta: {}, body };
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1] ?? "");
  } catch {
    return { meta: {}, body };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { meta: {}, body };
  }
  const color = (parsed as { color?: unknown }).color;
  if (!isNoteColor(color)) return { meta: {}, body };
  return { meta: { color }, body: body.slice(match[0].length) };
}

/**
 * Write meta back as frontmatter. `default` (or empty) meta writes NOTHING,
 * so plain notes never grow metadata they didn't ask for.
 */
export function serializeNoteMeta(meta: NoteMeta, body: string): string {
  const color = meta.color;
  if (!color || color === "default") return body;
  return `---\nnc-notes: ${JSON.stringify({ color })}\n---\n${body}`;
}

/** The note's Keep tint ("default" when no frontmatter / unknown color). */
export function noteColorOf(note: Pick<NoteRecord, "body">): NoteColor {
  return parseNoteMeta(note.body).meta.color ?? "default";
}

/** Return `body` with its color frontmatter replaced by `color` (lossless rest). */
export function withNoteColor(body: string, color: NoteColor): string {
  const { body: rest } = parseNoteMeta(body);
  return serializeNoteMeta({ color }, rest);
}

// ---------------------------------------------------------------------------
// Labels (tags + body #hashtags) & label chips
// ---------------------------------------------------------------------------

const HASHTAG_RE = /(^|\s)#([^\s#]{1,80})/g;

/** Extract `#hashtag` labels from free text (deduped, case-insensitive). */
export function extractHashtagLabels(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(HASHTAG_RE)) {
    const label = (match[2] ?? "").trim();
    if (label.length === 0) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

/** A note's labels: explicit tags first, then hashtags from the body and
 * checklist item text (deduped, case-insensitive). */
export function noteLabels(
  note: Pick<NoteRecord, "body" | "tags"> & { checklistItems?: readonly ChecklistItem[] },
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (label: string): void => {
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(label);
  };
  for (const tag of note.tags) push(tag);
  for (const tag of extractHashtagLabels(note.body)) push(tag);
  for (const item of note.checklistItems ?? []) {
    for (const tag of extractHashtagLabels(item.text)) push(tag);
  }
  return out;
}

/** Filter + search notes client-side (instant search over the loaded set).
 * Search understands `#label` tokens (match labels) ANDed with plain terms
 * (substring match over title, body sans keep-metadata, labels, checklist
 * text). Tag matching uses `noteLabels` (tags ∪ hashtags — a superset of the
 * old tags-only match). */
export function filterNotes(notes: readonly NoteRecord[], query: NoteListQuery): NoteRecord[] {
  const filter = query.filter ?? "all";
  const tag = query.tag ?? null;
  const terms = (query.search ?? "").trim().split(/\s+/).filter((t) => t.length > 0);
  const isLabelToken = (t: string): boolean => t.length > 1 && t.startsWith("#");
  const labelTerms = terms.filter(isLabelToken).map((t) => t.slice(1).toLowerCase());
  const textTerms = terms.filter((t) => !isLabelToken(t)).map((t) => t.toLowerCase());
  return notes.filter((note) => {
    if (filter === "archived") {
      if (!note.archived) return false;
    } else if (note.archived) {
      return false;
    }
    if (filter === "pinned" && !note.pinned && !note.archived) {
      // Pinned filter shows pinned notes (already excludes archived above).
      if (!note.pinned) return false;
    }
    if (filter === "checklist" && note.kind !== "checklist") return false;
    if (tag) {
      const key = tag.toLowerCase();
      if (!noteLabels(note).some((l) => l.toLowerCase() === key)) return false;
    }
    if (textTerms.length > 0) {
      const { body } = parseNoteMeta(note.body);
      const haystack = [
        note.title ?? "",
        body,
        ...noteLabels(note),
        ...note.checklistItems.map((i) => i.text),
      ]
        .join("\n")
        .toLowerCase();
      if (!textTerms.every((t) => haystack.includes(t))) return false;
    }
    if (labelTerms.length > 0) {
      const labels = noteLabels(note).map((l) => l.toLowerCase());
      if (!labelTerms.every((t) => labels.includes(t))) return false;
    }
    return true;
  });
}

/** Tag → count map over a note set (for the Module Nav tag list + label chips). */
export function tagCounts(
  notes: ReadonlyArray<Pick<NoteRecord, "tags">>,
): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const note of notes) {
    for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Label chips for the toolbar: labels (tags + hashtags) → counts, busiest first. */
export function collectLabelChips(notes: readonly NoteRecord[]): Array<{ label: string; count: number }> {
  return tagCounts(notes.map((note) => ({ tags: noteLabels(note) }))).map(({ tag, count }) => ({
    label: tag,
    count,
  }));
}

/** Keep ordering: pinned (non-archived) first, then most recently updated. */
export function sortNotes(notes: readonly NoteRecord[]): NoteRecord[] {
  return [...notes].sort((a, b) => {
    const ap = a.pinned && !a.archived ? 1 : 0;
    const bp = b.pinned && !b.archived ? 1 : 0;
    if (ap !== bp) return bp - ap;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
    return (a.title ?? "").localeCompare(b.title ?? "");
  });
}

/** Split a sorted note set into the PINNED / OTHERS masonry sections. */
export function splitPinnedOthers(notes: readonly NoteRecord[]): { pinned: NoteRecord[]; others: NoteRecord[] } {
  const pinned: NoteRecord[] = [];
  const others: NoteRecord[] = [];
  for (const note of notes) {
    if (note.pinned && !note.archived) pinned.push(note);
    else others.push(note);
  }
  return { pinned, others };
}

/**
 * Text → checklist conversion patch: `- [ ]` lines become items, any leftover
 * text stays in `body` (semantic-lossless; checklist lines hoist to the top).
 */
export function convertNoteToChecklist(note: NoteRecord): PatchNoteInput {
  const { body } = parseNoteMeta(note.body);
  const { items, rest } = parseChecklistBody(body);
  return {
    kind: "checklist",
    checklistItems: items,
    // Checklist notes keep only the leftover text in `body` (items live in
    // `checklistItems`), so no task lines are duplicated into the body.
    body: rest.trim(),
  };
}

/** Checklist → text conversion patch: items become markdown task lines. */
export function convertNoteToText(note: NoteRecord): PatchNoteInput {
  const { body } = parseNoteMeta(note.body);
  return {
    kind: "text",
    checklistItems: [],
    body: checklistItemsToBody(note.checklistItems, body.trim()),
  };
}

/** Create-note payload cloning a note for the Duplicate action (fresh pin/archive). */
export function duplicateNoteInput(note: NoteRecord): CreateNoteInput {
  return {
    title: note.title,
    body: note.body,
    kind: note.kind,
    checklistItems: note.checklistItems.map((i) => ({ ...i })),
    tags: [...note.tags],
    pinned: false,
    archived: false,
  };
}

// ---------------------------------------------------------------------------
// View mode persistence (pure parsing; localStorage I/O lives in the component)
// ---------------------------------------------------------------------------

export type NotesViewMode = "grid" | "list";
export const NOTES_VIEW_MODE_KEY = "noodlecup:notes-view-mode";

/** Anything other than an explicit "list" reads as the default grid masonry. */
export function parseViewMode(raw: string | null | undefined): NotesViewMode {
  return raw === "list" ? "list" : "grid";
}

export function serializeViewMode(mode: NotesViewMode): string {
  return mode;
}

// ---------------------------------------------------------------------------
// Frictionless autosave (blueprint §1.5 / §3.3)
// ---------------------------------------------------------------------------

/** In-memory state of the borderless note canvas. */
export interface NoteDraft {
  title: string;
  body: string;
}

/** Fields a draft can persist (a blank title normalizes to `null`). */
export type NoteDraftPatch = Partial<Pick<PatchNoteInput, "title" | "body">>;

/** Last-saved snapshot a draft is diffed against. */
export interface NoteDraftBaseline {
  title: string | null;
  body: string;
}

/** True when the draft holds no user content (blank title and body). */
export function isDraftEmpty(draft: NoteDraft): boolean {
  return draft.title.trim().length === 0 && draft.body.trim().length === 0;
}

/**
 * True when a note (text or checklist) has no meaningful user content —
 * strips Keep color frontmatter before checking body whitespace so a tinted
 * empty note is never sent to `POST /api/notes` or `PATCH /api/notes/:id`
 * (prevents HTTP 400 validation errors).
 */
export function isNoteEmpty(input: {
  title?: string | null;
  body?: string | null;
  items?: ReadonlyArray<Pick<ChecklistItem, "text">>;
  kind?: "text" | "checklist";
}): boolean {
  const titleEmpty = (input.title ?? "").trim().length === 0;
  if (!titleEmpty) return false;
  const kind = input.kind ?? "text";
  if (kind === "checklist") {
    const hasItemText = (input.items ?? []).some((item) => item.text.trim().length > 0);
    if (hasItemText) return false;
  }
  const { body: stripped } = parseNoteMeta(input.body ?? "");
  return stripped.trim().length === 0;
}

/**
 * Normalize the draft (trim title; blank → `null`) and diff it against the
 * last-saved baseline. Returns `null` when nothing changed so the caller can
 * skip the API call entirely; otherwise only the changed fields are returned.
 */
export function draftToPatch(
  draft: NoteDraft,
  baseline: NoteDraftBaseline,
): NoteDraftPatch | null {
  const title = draft.title.trim().length > 0 ? draft.title.trim() : null;
  const patch: NoteDraftPatch = {};
  if (title !== baseline.title) patch.title = title;
  if (draft.body !== baseline.body) patch.body = draft.body;
  return Object.keys(patch).length > 0 ? patch : null;
}

export interface DebouncedRunner {
  /** (Re)start the countdown to `run` (called on every draft change). */
  trigger(): void;
  /** Run a pending invocation immediately (blur / note switch / unmount). */
  flush(): void;
  /** Drop a pending invocation without running it. */
  cancel(): void;
  /** True while an invocation is scheduled. */
  readonly pending: boolean;
}

/**
 * Debounce scheduler with injectable timer functions, so tests can drive it
 * with fake timers without touching real time. `trigger` restarts the
 * countdown; `flush` runs pending work right away; `cancel` drops it.
 */
export function createDebouncedRunner(
  delayMs: number,
  run: () => void,
  setTimer: (callback: () => void, ms: number) => unknown = (cb, ms) => setTimeout(cb, ms),
  clearTimer: (handle: unknown) => void = (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
): DebouncedRunner {
  let handle: unknown = null;
  let scheduled = false;
  return {
    trigger() {
      if (scheduled) clearTimer(handle);
      scheduled = true;
      handle = setTimer(() => {
        scheduled = false;
        run();
      }, delayMs);
    },
    flush() {
      if (!scheduled) return;
      clearTimer(handle);
      scheduled = false;
      run();
    },
    cancel() {
      if (!scheduled) return;
      clearTimer(handle);
      scheduled = false;
    },
    get pending() {
      return scheduled;
    },
  };
}

/** Markdown export of a note (copy / send-to-chat / download). Keep color
 * frontmatter is stripped — exports never leak internal UI metadata. */
export function noteToMarkdown(note: NoteRecord): string {
  const { body } = parseNoteMeta(note.body);
  const lines: string[] = [];
  if (note.title && note.title.trim().length > 0) lines.push(`# ${note.title.trim()}`, "");
  if (note.kind === "checklist") {
    for (const item of note.checklistItems) {
      lines.push(`- [${item.done ? "x" : " "}] ${item.text}`);
    }
    if (body.trim().length > 0) lines.push("", body.trim());
  } else if (body.trim().length > 0) {
    lines.push(body.trim());
  }
  if (note.tags.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(`Tags: ${note.tags.map((t) => `#${t}`).join(" ")}`);
  }
  return lines.join("\n").trim();
}
