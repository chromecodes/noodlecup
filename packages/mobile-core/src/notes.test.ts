import { describe, it, expect, vi } from "vitest";
import type { NoteRecord } from "@noodlecup/domain";
import {
  NOTE_COLORS,
  addChecklistItem,
  checklistItemsToBody,
  checklistProgress,
  checklistProgressOf,
  collectLabelChips,
  convertNoteToChecklist,
  convertNoteToText,
  createDebouncedRunner,
  duplicateNoteInput,
  draftToPatch,
  extractHashtagLabels,
  filterNotes,
  isDraftEmpty,
  isNoteColor,
  isNoteEmpty,
  moveChecklistItem,
  newChecklistItemId,
  noteColorOf,
  noteLabels,
  noteToMarkdown,
  noteTintVar,
  parseChecklistBody,
  parseNoteMeta,
  parseTagsInput,
  parseViewMode,
  removeChecklistItem,
  renameChecklistItem,
  serializeNoteMeta,
  serializeViewMode,
  sortNotes,
  splitPinnedOthers,
  tagCounts,
  toggleChecklistItem,
  withNoteColor,
} from "./notes.js";

function note(partial: Partial<NoteRecord>): NoteRecord {
  return {
    id: "n1",
    actorId: "local-user",
    title: null,
    body: "",
    kind: "text",
    checklistItems: [],
    pinned: false,
    archived: false,
    tags: [],
    projectId: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...partial,
  };
}

describe("notes helpers", () => {
  it("parses tag input (dedupes, strips #)", () => {
    expect(parseTagsInput("#home, work  home #ideas")).toEqual(["home", "work", "ideas"]);
    expect(parseTagsInput("")).toEqual([]);
  });

  it("toggles checklist items immutably and counts progress", () => {
    const items = [
      { id: "a", text: "one", done: false },
      { id: "b", text: "two", done: true },
    ];
    const next = toggleChecklistItem(items, "a");
    expect(next[0]?.done).toBe(true);
    expect(items[0]?.done).toBe(false);
    expect(checklistProgress({ checklistItems: next })).toEqual({ done: 2, total: 2 });
  });

  it("filters by pinned/checklist/archived/tag/search", () => {
    const notes = [
      note({ id: "1", title: "Groceries", body: "milk", tags: ["home"] }),
      note({ id: "2", kind: "checklist", pinned: true, checklistItems: [{ id: "c", text: "pack", done: false }] }),
      note({ id: "3", title: "Old", archived: true }),
    ];
    expect(filterNotes(notes, {}).map((n) => n.id)).toEqual(["1", "2"]);
    expect(filterNotes(notes, { filter: "pinned" }).map((n) => n.id)).toEqual(["2"]);
    expect(filterNotes(notes, { filter: "checklist" }).map((n) => n.id)).toEqual(["2"]);
    expect(filterNotes(notes, { filter: "archived" }).map((n) => n.id)).toEqual(["3"]);
    expect(filterNotes(notes, { tag: "home" }).map((n) => n.id)).toEqual(["1"]);
    expect(filterNotes(notes, { search: "PACK" }).map((n) => n.id)).toEqual(["2"]);
    expect(filterNotes(notes, { search: "milk" }).map((n) => n.id)).toEqual(["1"]);
  });

  it("counts tags and exports markdown", () => {
    const notes = [
      note({ id: "1", tags: ["home", "work"] }),
      note({ id: "2", tags: ["home"] }),
    ];
    expect(tagCounts(notes)).toEqual([
      { tag: "home", count: 2 },
      { tag: "work", count: 1 },
    ]);
    expect(
      noteToMarkdown(
        note({
          title: "Trip",
          kind: "checklist",
          checklistItems: [
            { id: "a", text: "pack", done: true },
            { id: "b", text: "fly", done: false },
          ],
          tags: ["travel"],
        }),
      ),
    ).toBe("# Trip\n\n- [x] pack\n- [ ] fly\n\nTags: #travel");
  });
});

describe("frictionless autosave helpers", () => {
  it("detects empty drafts (blank title and body)", () => {
    expect(isDraftEmpty({ title: "", body: "" })).toBe(true);
    expect(isDraftEmpty({ title: "   ", body: "\n\t" })).toBe(true);
    expect(isDraftEmpty({ title: "hi", body: "" })).toBe(false);
    expect(isDraftEmpty({ title: "", body: "x" })).toBe(false);
  });

  it("diffs a draft against the baseline, normalizing blank titles to null", () => {
    const baseline = { title: "Trip", body: "pack light" };
    expect(draftToPatch({ title: "Trip", body: "pack light" }, baseline)).toBeNull();
    expect(draftToPatch({ title: " Trip ", body: "pack light" }, baseline)).toBeNull();
    expect(draftToPatch({ title: "Trip!", body: "pack light" }, baseline)).toEqual({ title: "Trip!" });
    expect(draftToPatch({ title: "Trip", body: "pack light " }, baseline)).toEqual({ body: "pack light " });
    expect(draftToPatch({ title: "   ", body: "" }, baseline)).toEqual({ title: null, body: "" });
    expect(draftToPatch({ title: "", body: "x" }, { title: null, body: "" })).toEqual({ body: "x" });
  });

  it("debounced runner coalesces triggers and supports flush/cancel (existing contract)", () => {
    vi.useFakeTimers();
    try {
      let runs = 0;
      const runner = createDebouncedRunner(500, () => {
        runs += 1;
      });
      runner.trigger();
      runner.trigger();
      runner.trigger();
      expect(runner.pending).toBe(true);
      vi.advanceTimersByTime(499);
      expect(runs).toBe(0);
      vi.advanceTimersByTime(1);
      expect(runs).toBe(1);
      expect(runner.pending).toBe(false);

      runner.trigger();
      runner.flush();
      expect(runs).toBe(2);
      expect(runner.pending).toBe(false);
      runner.flush(); // nothing pending → no-op
      expect(runs).toBe(2);

      runner.trigger();
      runner.cancel();
      vi.advanceTimersByTime(5_000);
      expect(runs).toBe(2);
      expect(runner.pending).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// Keep UI blueprint: colors, frontmatter, checklists, labels, sort, view mode
// ---------------------------------------------------------------------------

describe("Keep color tints + lossless frontmatter metadata", () => {
  it("exposes exactly the eight documented tints and validates them", () => {
    expect(NOTE_COLORS).toEqual(["default", "coral", "sunrise", "sand", "mint", "sage", "storm", "dusk"]);
    expect(isNoteColor("storm")).toBe(true);
    expect(isNoteColor("default")).toBe(true);
    expect(isNoteColor("chartreuse")).toBe(false);
    expect(isNoteColor(7)).toBe(false);
    expect(noteTintVar("storm")).toBe("var(--note-tint-storm)");
    expect(noteTintVar("default")).toBe("var(--note-tint-default)");
  });

  it("leaves plain markdown byte-for-byte untouched", () => {
    const plain = "Just a note.\n\nWith paragraphs.";
    expect(parseNoteMeta(plain)).toEqual({ meta: {}, body: plain });
    expect(serializeNoteMeta({}, plain)).toBe(plain);
    expect(serializeNoteMeta({ color: "default" }, plain)).toBe(plain);
  });

  it("round-trips every non-default color losslessly", () => {
    for (const color of NOTE_COLORS) {
      const body = "content stays intact";
      const serialized = serializeNoteMeta({ color }, body);
      const parsed = parseNoteMeta(serialized);
      expect(parsed.meta.color).toBe(color === "default" ? undefined : color);
      expect(parsed.body).toBe(body);
      // Re-serializing the parsed meta is stable (idempotent).
      expect(serializeNoteMeta(parsed.meta, parsed.body)).toBe(serialized);
    }
  });

  it("never consumes foreign frontmatter, malformed JSON, or unknown colors", () => {
    const yaml = "---\ntitle: someone else's frontmatter\n---\nreal body";
    expect(parseNoteMeta(yaml)).toEqual({ meta: {}, body: yaml });
    const malformed = "---\nnc-notes: {oops not json}\n---\nbody";
    expect(parseNoteMeta(malformed)).toEqual({ meta: {}, body: malformed });
    const unknown = '---\nnc-notes: {"color":"chartreuse"}\n---\nbody';
    expect(parseNoteMeta(unknown)).toEqual({ meta: {}, body: unknown });
    const array = "---\nnc-notes: [1,2]\n---\nbody";
    expect(parseNoteMeta(array)).toEqual({ meta: {}, body: array });
  });

  it("reads and swaps a note's color through withNoteColor", () => {
    expect(noteColorOf(note({ body: "plain" }))).toBe("default");
    const tinted = withNoteColor("plain", "coral");
    expect(noteColorOf(note({ body: tinted }))).toBe("coral");
    const reTinted = withNoteColor(tinted, "dusk");
    expect(noteColorOf(note({ body: reTinted }))).toBe("dusk");
    expect(parseNoteMeta(reTinted).body).toBe("plain");
    const cleared = withNoteColor(reTinted, "default");
    expect(cleared).toBe("plain");
    expect(noteColorOf(note({ body: cleared }))).toBe("default");
  });

  it("strips color frontmatter from markdown exports", () => {
    const tinted = withNoteColor("buy milk #home", "storm");
    expect(noteToMarkdown(note({ title: "Errands", body: tinted, tags: ["home"] }))).toBe(
      "# Errands\n\nbuy milk #home\n\nTags: #home",
    );
  });
});

describe("checklist editing helpers", () => {
  it("parses task lines out of a body (semantic-lossless)", () => {
    const { items, rest } = parseChecklistBody("intro\n- [ ] pack\n- [x] fly\noutro");
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ text: "pack", done: false });
    expect(items[1]).toMatchObject({ text: "fly", done: true });
    expect(rest).toBe("intro\noutro");
    expect(parseChecklistBody("no tasks here").items).toEqual([]);
  });

  it("serializes items back to task lines and keeps leftover text", () => {
    const items = [
      { id: "a", text: "pack", done: true },
      { id: "b", text: "fly", done: false },
    ];
    expect(checklistItemsToBody(items)).toBe("- [x] pack\n- [ ] fly");
    expect(checklistItemsToBody(items, "notes")).toBe("- [x] pack\n- [ ] fly\nnotes");
    expect(checklistItemsToBody([], "only text")).toBe("only text");
  });

  it("adds, renames, removes, and reorders immutably", () => {
    const base = [
      { id: "a", text: "one", done: false },
      { id: "b", text: "two", done: false },
    ];
    const added = addChecklistItem(base, " three ", "c");
    expect(added).toHaveLength(3);
    expect(added[2]).toEqual({ id: "c", text: "three", done: false });
    expect(base).toHaveLength(2); // immutable
    expect(addChecklistItem(base, "   ")).toHaveLength(2); // blank is a no-op

    expect(renameChecklistItem(base, "a", "uno")[0]?.text).toBe("uno");
    expect(removeChecklistItem(base, "a").map((i) => i.id)).toEqual(["b"]);

    const moved = moveChecklistItem(base, 0, 1);
    expect(moved.map((i) => i.id)).toEqual(["b", "a"]);
    expect(moveChecklistItem(base, 1, 0).map((i) => i.id)).toEqual(["b", "a"]);
    expect(moveChecklistItem(base, 0, 0).map((i) => i.id)).toEqual(["a", "b"]);
    expect(moveChecklistItem(base, 9, 0)).toHaveLength(2); // out of range: copy unchanged
    expect(newChecklistItemId()).not.toBe(newChecklistItemId());
  });

  it("reports progress for notes and bare arrays identically", () => {
    const items = [
      { id: "a", text: "one", done: true },
      { id: "b", text: "two", done: false },
    ];
    expect(checklistProgressOf(items)).toEqual({ done: 1, total: 2 });
    expect(checklistProgress(note({ checklistItems: items }))).toEqual({ done: 1, total: 2 });
  });
});

describe("labels (tags + hashtags)", () => {
  it("extracts deduped hashtags from free text", () => {
    expect(extractHashtagLabels("ship #launch today #Launch tomorrow #")).toEqual(["launch"]);
    expect(extractHashtagLabels("no tags here")).toEqual([]);
  });

  it("merges tags and body hashtags without duplication", () => {
    const labeled = note({ tags: ["home"], body: "milk #home #errands" });
    expect(noteLabels(labeled)).toEqual(["home", "errands"]);
  });

  it("collects label chips busiest-first", () => {
    const notes = [
      note({ id: "1", tags: ["home"], body: "#work" }),
      note({ id: "2", tags: ["home"] }),
      note({ id: "3", tags: ["work"] }),
    ];
    expect(collectLabelChips(notes)).toEqual([
      { label: "home", count: 2 },
      { label: "work", count: 2 },
    ]);
    expect(tagCounts(notes.map((n) => ({ tags: n.tags })))).toEqual([
      { tag: "home", count: 2 },
      { tag: "work", count: 1 },
    ]);
  });
});

describe("Keep filtering, sorting, and sections", () => {
  const notes = [
    note({ id: "1", title: "Groceries", body: "milk and eggs", tags: ["home"], updatedAt: 3000 }),
    note({
      id: "2",
      title: "Launch",
      kind: "checklist",
      pinned: true,
      updatedAt: 1000,
      checklistItems: [{ id: "c", text: "ship #launch", done: false }],
    }),
    note({ id: "3", title: "Old", archived: true, updatedAt: 500 }),
  ];

  it("searches plain terms and #label tokens (AND semantics)", () => {
    expect(filterNotes(notes, { search: "MILK eggs" }).map((n) => n.id)).toEqual(["1"]);
    expect(filterNotes(notes, { search: "#home" }).map((n) => n.id)).toEqual(["1"]);
    expect(filterNotes(notes, { search: "#launch" }).map((n) => n.id)).toEqual(["2"]);
    expect(filterNotes(notes, { search: "ship #home" })).toHaveLength(0); // AND across kinds
    expect(filterNotes(notes, { search: "milk #home" }).map((n) => n.id)).toEqual(["1"]);
  });

  it("matches tag filters against tags AND body hashtags", () => {
    expect(filterNotes(notes, { tag: "home" }).map((n) => n.id)).toEqual(["1"]);
    expect(filterNotes(notes, { tag: "launch" }).map((n) => n.id)).toEqual(["2"]);
    expect(filterNotes(notes, { tag: "HOME" }).map((n) => n.id)).toEqual(["1"]); // case-insensitive
  });

  it("sorts pinned-first then most-recently-updated", () => {
    expect(sortNotes(notes).map((n) => n.id)).toEqual(["2", "1", "3"]);
  });

  it("splits pinned vs others for section headers", () => {
    const { pinned, others } = splitPinnedOthers(sortNotes(notes));
    expect(pinned.map((n) => n.id)).toEqual(["2"]);
    expect(others.map((n) => n.id)).toEqual(["1", "3"]);
  });

  it("converts text ↔ checklist losslessly", () => {
    const textNote = note({ id: "t", body: "ideas\n- [ ] try\n- [x] shipped\nnotes" });
    const toChecklist = convertNoteToChecklist(textNote);
    expect(toChecklist.kind).toBe("checklist");
    expect(toChecklist.checklistItems).toHaveLength(2);
    expect(toChecklist.body).toBe("ideas\nnotes");
    const asChecklist = note({ ...textNote, ...toChecklist });
    const backToText = convertNoteToText(asChecklist);
    expect(backToText.kind).toBe("text");
    expect(backToText.checklistItems).toEqual([]);
    expect(backToText.body).toContain("- [ ] try");
    expect(backToText.body).toContain("- [x] shipped");
    expect(backToText.body).toContain("ideas");
    expect(backToText.body).toContain("notes");
  });

  it("builds a duplicate payload that is fresh (unpinned, unarchived)", () => {
    const source = note({ id: "s", title: "Copy me", pinned: true, archived: true, tags: ["a"] });
    const input = duplicateNoteInput(source);
    expect(input.title).toBe("Copy me");
    expect(input.pinned).toBe(false);
    expect(input.archived).toBe(false);
    expect(input.tags).toEqual(["a"]);
    expect(input.tags).not.toBe(source.tags); // cloned, never aliased
  });
});

describe("view mode persistence", () => {
  it("defaults to grid and round-trips list", () => {
    expect(parseViewMode(null)).toBe("grid");
    expect(parseViewMode("garbage")).toBe("grid");
    expect(parseViewMode("list")).toBe("list");
    expect(serializeViewMode("list")).toBe("list");
    expect(parseViewMode(serializeViewMode("grid"))).toBe("grid");
  });
});

describe("isNoteEmpty", () => {
  it("treats blank text notes and color-frontmatter-only notes as empty", () => {
    expect(isNoteEmpty({ title: "", body: "", kind: "text" })).toBe(true);
    expect(isNoteEmpty({ title: "   ", body: "\n\t  ", kind: "text" })).toBe(true);
    expect(isNoteEmpty({ title: null, body: serializeNoteMeta({ color: "mint" }, "   "), kind: "text" })).toBe(true);
  });

  it("treats notes with a title or body text as non-empty", () => {
    expect(isNoteEmpty({ title: "Title only", body: "", kind: "text" })).toBe(false);
    expect(isNoteEmpty({ title: "", body: "hello", kind: "text" })).toBe(false);
    expect(isNoteEmpty({ title: "", body: serializeNoteMeta({ color: "coral" }, "body"), kind: "text" })).toBe(false);
  });

  it("checks checklist item text for checklist notes", () => {
    expect(isNoteEmpty({ title: "", body: "", items: [{ text: "   " }], kind: "checklist" })).toBe(true);
    expect(isNoteEmpty({ title: "", body: "", items: [{ text: "buy milk" }], kind: "checklist" })).toBe(false);
    expect(isNoteEmpty({ title: "Groceries", body: "", items: [], kind: "checklist" })).toBe(false);
  });
});
