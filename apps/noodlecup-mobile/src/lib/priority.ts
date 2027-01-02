import type { ThreadRecord } from "@noodlecup/domain";

/** Why a thread sits on the unified Priority surface (Overview-inline per Wireframe v3). */
export type PriorityReason = "approval" | "question" | "error";

/** Badge tone per reason — pure data so Overview renders it without duplicating maps. */
export const PRIORITY_REASON_BADGE: Record<PriorityReason, "warning" | "primary" | "destructive"> = {
  approval: "warning", question: "primary", error: "destructive",
};

export interface PriorityThreadItem { thread: ThreadRecord; reason: PriorityReason }

/**
 * Unified action-needed surface: permission approvals, pending questions, and
 * failed threads (never archived). Pure + deterministic: one reason per thread
 * with approval > question > error precedence, newest activity first. Unknown
 * ids (thread record not loaded yet) are skipped honestly — nothing invented.
 */
export function collectPriorityThreads(
  threads: readonly ThreadRecord[],
  approvalIds?: ReadonlySet<string>,
  questionIds?: ReadonlySet<string>,
  errorIds?: ReadonlySet<string>,
): PriorityThreadItem[] {
  const byId = new Map(threads.map((t) => [t.id, t] as const));
  const items: PriorityThreadItem[] = [];
  const seen = new Set<string>();
  const push = (id: string, reason: PriorityReason) => {
    if (seen.has(id)) return;
    const t = byId.get(id);
    if (!t || t.archivedAt != null) return;
    seen.add(id);
    items.push({ thread: t, reason });
  };
  for (const id of approvalIds ?? []) push(id, "approval");
  for (const id of questionIds ?? []) push(id, "question");
  if (errorIds) {
    for (const id of errorIds) push(id, "error");
  } else {
    for (const t of threads) if (t.status === "error") push(t.id, "error");
  }
  return items.sort((a, b) => b.thread.updatedAt - a.thread.updatedAt);
}
