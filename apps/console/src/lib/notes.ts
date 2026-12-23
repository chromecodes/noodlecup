/**
 * Pure helpers for the Notes module (zero React/DOM/API).
 * Google-Keep-style notes: text + checklist kinds, tags, pin/archive.
 * Also hosts the frictionless autosave model (blueprint §1.5 / §3.3):
 * draft diffing + an injectable debounce scheduler — the editor in
 * NotesView wires these to `api.createNote` / `api.patchNote`.
 */
import type { ChecklistItem, NoteRecord, PatchNoteInput } from "@noodlecup/domain";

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
  const total = note.checklistItems.length;
  const done = note.checklistItems.filter((i) => i.done).length;
  return { done, total };
}

/** Toggle one checklist item by id, returning a new items array. */
export function toggleChecklistItem(items: readonly ChecklistItem[], itemId: string): ChecklistItem[] {
  return items.map((item) => (item.id === itemId ? { ...item, done: !item.done } : { ...item }));
}

/** Filter + search notes client-side (instant search over the loaded set). */
export function filterNotes(notes: readonly NoteRecord[], query: NoteListQuery): NoteRecord[] {
  const filter = query.filter ?? "all";
  const tag = query.tag ?? null;
  const search = (query.search ?? "").trim().toLowerCase();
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
    if (tag && !note.tags.includes(tag)) return false;
    if (search.length > 0) {
      const haystack = [
        note.title ?? "",
        note.body,
        ...note.tags,
        ...note.checklistItems.map((i) => i.text),
      ]
        .join("\n")
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
}

/** Tag → count map over a note set (for the Module Nav tag list). */
export function tagCounts(notes: readonly NoteRecord[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const note of notes) {
    for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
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

/** Markdown export of a note (Sub Actions "copy as Markdown" / send-to-chat). */
export function noteToMarkdown(note: NoteRecord): string {
  const lines: string[] = [];
  if (note.title && note.title.trim().length > 0) lines.push(`# ${note.title.trim()}`, "");
  if (note.kind === "checklist") {
    for (const item of note.checklistItems) {
      lines.push(`- [${item.done ? "x" : " "}] ${item.text}`);
    }
    if (note.body.trim().length > 0) lines.push("", note.body.trim());
  } else if (note.body.trim().length > 0) {
    lines.push(note.body.trim());
  }
  if (note.tags.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(`Tags: ${note.tags.map((t) => `#${t}`).join(" ")}`);
  }
  return lines.join("\n").trim();
}
