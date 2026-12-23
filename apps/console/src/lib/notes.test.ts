import { describe, it, expect, vi } from "vitest";
import type { NoteRecord } from "@noodlecup/domain";
import {
  checklistProgress,
  createDebouncedRunner,
  draftToPatch,
  filterNotes,
  isDraftEmpty,
  noteToMarkdown,
  parseTagsInput,
  tagCounts,
  toggleChecklistItem,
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

  it("debounced runner coalesces triggers and supports flush/cancel", () => {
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
