/**
 * Pure queue-state helpers for "steer while streaming" (blueprint §4.1.2).
 *
 * The composer queue is a plain ordered list of draft messages the user
 * builds while a turn is running. These helpers are React-free so the same
 * logic drives the local `MessageQueueBar` and (when Track A's `/queue`
 * endpoint exists) stays aligned with the server-side queue.
 */

export interface QueuedItem {
  id: string;
  text: string;
  createdAt: number;
}

let idCounter = 0;

/** Stable, collision-free local id for a queued item. */
export function nextQueueId(): string {
  idCounter += 1;
  return `q-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

/** Append a non-empty trimmed message; blank text is rejected (`null`). */
export function enqueue(
  queue: readonly QueuedItem[],
  text: string,
  id: string = nextQueueId(),
  createdAt: number = Date.now(),
): QueuedItem[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [...queue];
  return [...queue, { id, text: trimmed, createdAt }];
}

/** Remove one item by id; unknown ids leave the queue untouched. */
export function dequeue(queue: readonly QueuedItem[], id: string): QueuedItem[] {
  return queue.filter((item) => item.id !== id);
}

/** Replace an item's text (trimmed); blank edits are ignored. */
export function editQueueItem(queue: readonly QueuedItem[], id: string, text: string): QueuedItem[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [...queue];
  return queue.map((item) => (item.id === id ? { ...item, text: trimmed } : item));
}

/**
 * Move an item one slot up or down (drag-free reorder). Out-of-range or
 * unknown ids leave the queue unchanged.
 */
export function reorderQueueItem(
  queue: readonly QueuedItem[],
  id: string,
  direction: "up" | "down",
): QueuedItem[] {
  const index = queue.findIndex((item) => item.id === id);
  if (index < 0) return [...queue];
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= queue.length) return [...queue];
  const next = [...queue];
  const a = next[index]!;
  const b = next[target]!;
  next[index] = b;
  next[target] = a;
  return next;
}

/**
 * Pop the head of the queue (the next message to auto-flush when the active
 * turn completes). Returns `null` for an empty queue.
 */
export function shiftNext(queue: readonly QueuedItem[]): { item: QueuedItem; rest: QueuedItem[] } | null {
  const head = queue[0];
  if (!head) return null;
  return { item: head, rest: queue.slice(1) };
}

/** True when there is nothing queued. */
export function isEmpty(queue: readonly QueuedItem[]): boolean {
  return queue.length === 0;
}

/**
 * Merge the server's `/queue` list into the local queue view: server items
 * keep their server ids and order; local-only items (not yet synced) are
 * appended after them so nothing the user typed is lost while offline.
 * When `serverItems` is null/undefined the local queue is returned as-is.
 */
export function mergeServerQueue(
  local: readonly QueuedItem[],
  serverItems: ReadonlyArray<{ id: string; text: string }> | null | undefined,
): QueuedItem[] {
  if (serverItems === null || serverItems === undefined) return [...local];
  const merged: QueuedItem[] = serverItems.map((item, index) => ({
    id: item.id,
    text: item.text,
    createdAt: local.find((l) => l.id === item.id)?.createdAt ?? Date.now() + index,
  }));
  const serverIds = new Set(serverItems.map((item) => item.id));
  for (const item of local) {
    if (!serverIds.has(item.id)) merged.push(item);
  }
  return merged;
}