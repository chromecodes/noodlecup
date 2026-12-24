import { describe, expect, it } from "vitest";
import {
  dequeue,
  editQueueItem,
  enqueue,
  isEmpty,
  mergeServerQueue,
  nextQueueId,
  reorderQueueItem,
  shiftNext,
  type QueuedItem,
} from "./messageQueue.js";

function item(id: string, text: string): QueuedItem {
  return { id, text, createdAt: 1 };
}

describe("messageQueue", () => {
  it("enqueue appends trimmed text and rejects blanks", () => {
    const q = enqueue([], "  hello  ", "q1", 100);
    expect(q).toEqual([{ id: "q1", text: "hello", createdAt: 100 }]);
    expect(enqueue(q, "   ", "q2")).toEqual(q);
    expect(enqueue(q, "")).toEqual(q);
  });

  it("nextQueueId produces unique ids", () => {
    const ids = new Set(Array.from({ length: 50 }, () => nextQueueId()));
    expect(ids.size).toBe(50);
  });

  it("dequeue removes by id and ignores unknown ids", () => {
    const q = [item("a", "x"), item("b", "y")];
    expect(dequeue(q, "a")).toEqual([item("b", "y")]);
    expect(dequeue(q, "missing")).toEqual(q);
  });

  it("editQueueItem replaces text, ignores blank edits and unknown ids", () => {
    const q = [item("a", "x"), item("b", "y")];
    expect(editQueueItem(q, "a", "  edited ")).toEqual([item("a", "edited"), item("b", "y")]);
    expect(editQueueItem(q, "a", "   ")).toEqual(q);
    expect(editQueueItem(q, "zz", "x")).toEqual(q);
  });

  it("reorderQueueItem moves up and down, clamps at the edges", () => {
    const q = [item("a", "1"), item("b", "2"), item("c", "3")];
    expect(reorderQueueItem(q, "c", "up").map((i) => i.id)).toEqual(["a", "c", "b"]);
    expect(reorderQueueItem(q, "a", "down").map((i) => i.id)).toEqual(["b", "a", "c"]);
    expect(reorderQueueItem(q, "a", "up")).toEqual(q); // already at top
    expect(reorderQueueItem(q, "c", "down")).toEqual(q); // already at bottom
    expect(reorderQueueItem(q, "missing", "up")).toEqual(q);
  });

  it("shiftNext pops the head and leaves the rest", () => {
    const q = [item("a", "1"), item("b", "2")];
    const shifted = shiftNext(q);
    expect(shifted?.item.id).toBe("a");
    expect(shifted?.rest).toEqual([item("b", "2")]);
    expect(shiftNext([])).toBeNull();
  });

  it("isEmpty reports queue emptiness", () => {
    expect(isEmpty([])).toBe(true);
    expect(isEmpty([item("a", "x")])).toBe(false);
  });

  it("mergeServerQueue keeps server order and appends unsynced locals", () => {
    const local = [item("local-1", "typed while offline"), item("srv-1", "server item")];
    const merged = mergeServerQueue(local, [
      { id: "srv-1", text: "server item" },
      { id: "srv-2", text: "second server item" },
    ]);
    expect(merged.map((i) => i.id)).toEqual(["srv-1", "srv-2", "local-1"]);
  });

  it("mergeServerQueue returns a copy of local when the endpoint is unavailable", () => {
    const local = [item("a", "x")];
    expect(mergeServerQueue(local, null)).toEqual(local);
    expect(mergeServerQueue(local, undefined)).toEqual(local);
    expect(mergeServerQueue(local, null)).not.toBe(local);
  });

  it("mergeServerQueue preserves local createdAt for known ids", () => {
    const local = [item("srv-1", "old")];
    const merged = mergeServerQueue(local, [{ id: "srv-1", text: "new text" }]);
    expect(merged[0]?.createdAt).toBe(1);
    expect(merged[0]?.text).toBe("new text");
  });

  it("helpers never mutate the input queue", () => {
    const q = [item("a", "1"), item("b", "2")];
    const snapshot = JSON.parse(JSON.stringify(q));
    enqueue(q, "c", "c-id");
    dequeue(q, "a");
    editQueueItem(q, "a", "changed");
    reorderQueueItem(q, "a", "down");
    shiftNext(q);
    expect(q).toEqual(snapshot);
  });
});