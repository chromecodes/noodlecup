/**
 * Pure `sinceSeq` resume helpers (blueprint §2.5): the application sequence
 * space is the host's persisted `thread_events.seq`; the transport `frameSeq`
 * space lives inside `E2eeSession` and is kept strictly separate.
 *
 * Also contains the offline outbound queue: idempotent actions may be
 * auto-replayed after a reconnect; destructive/non-idempotent actions are
 * *never* auto-replayed — they either fail to enqueue or wait for explicit
 * re-confirmation.
 */

export interface ResumeCursorInput {
  /** Last event seq the client holds for the thread (0 = nothing). */
  clientLastSeq: number;
  /** Oldest event seq retained on the host (≥ hostLatestSeq when empty). */
  hostOldestSeq: number;
  /** Newest event seq on the host (0 = thread has no events). */
  hostLatestSeq: number;
}

export type ResumeDecision =
  | { verdict: "up-to-date"; clientLastSeq: number; hostLatestSeq: number }
  | { verdict: "replay"; fromSeq: number; toSeq: number; count: number }
  | {
      verdict: "resync-required";
      reason: "gap" | "ahead-of-host";
      clientLastSeq: number;
      hostOldestSeq: number;
      hostLatestSeq: number;
    };

function assertSeq(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
  }
}

/**
 * Decide how a reconnecting client should catch up:
 *  - "up-to-date"       — client already holds hostLatestSeq.
 *  - "replay"           — contiguous range [clientLastSeq+1 … hostLatestSeq]
 *                         is still retained host-side.
 *  - "resync-required"  — "gap": client is behind the retention window
 *                         (events were trimmed); "ahead-of-host": client is
 *                         ahead of the host (host DB trimmed/rolled back).
 */
export function evaluateResumeCursor(input: ResumeCursorInput): ResumeDecision {
  const { clientLastSeq, hostOldestSeq, hostLatestSeq } = input;
  assertSeq("clientLastSeq", clientLastSeq);
  assertSeq("hostOldestSeq", hostOldestSeq);
  assertSeq("hostLatestSeq", hostLatestSeq);
  if (hostOldestSeq > hostLatestSeq) {
    throw new RangeError(
      `hostOldestSeq (${hostOldestSeq}) must be ≤ hostLatestSeq (${hostLatestSeq})`,
    );
  }
  if (clientLastSeq === hostLatestSeq) {
    return { verdict: "up-to-date", clientLastSeq, hostLatestSeq };
  }
  if (clientLastSeq > hostLatestSeq) {
    return {
      verdict: "resync-required",
      reason: "ahead-of-host",
      clientLastSeq,
      hostOldestSeq,
      hostLatestSeq,
    };
  }
  // clientLastSeq < hostLatestSeq from here.
  if (hostOldestSeq > 0 && clientLastSeq < hostOldestSeq - 1) {
    return {
      verdict: "resync-required",
      reason: "gap",
      clientLastSeq,
      hostOldestSeq,
      hostLatestSeq,
    };
  }
  const fromSeq = clientLastSeq + 1;
  const toSeq = hostLatestSeq;
  return { verdict: "replay", fromSeq, toSeq, count: toSeq - fromSeq + 1 };
}

// ---------------------------------------------------------------------------
// Offline outbound queue (idempotent actions only)
// ---------------------------------------------------------------------------

/** Actions that are safe to auto-replay after a reconnect (§2.5). */
export const IDEMPOTENT_ACTION_KINDS: ReadonlySet<string> = new Set([
  "note-draft",
  "note-edit",
]);

/**
 * Destructive / non-idempotent actions that must never be auto-replayed:
 * a stale approval or a repeated delete is worse than a dropped action.
 */
export const NON_IDEMPOTENT_ACTION_KINDS: ReadonlySet<string> = new Set([
  "permission-decision",
  "thread-delete",
  "thread-cancel",
]);

export type ActionReplayClass = "idempotent" | "non-idempotent" | "unknown";

/**
 * Classify an action kind. Unknown kinds are reported as "unknown" and are
 * treated as non-idempotent everywhere (safe default: never auto-replay
 * what we cannot prove idempotent).
 */
export function classifyActionKind(kind: string): ActionReplayClass {
  if (IDEMPOTENT_ACTION_KINDS.has(kind)) return "idempotent";
  if (NON_IDEMPOTENT_ACTION_KINDS.has(kind)) return "non-idempotent";
  return "unknown";
}

export interface OutboundActionInput {
  id: string;
  kind: string;
  payload: unknown;
  /** Caller-supplied timestamp (pure module: no hidden clock). */
  enqueuedAt?: number;
}

export interface QueuedAction {
  id: string;
  kind: string;
  payload: unknown;
  enqueuedAt: number;
  /** True only for actions stored via `enqueueReconfirm()`. */
  requiresReconfirm: boolean;
}

export class NonIdempotentActionError extends Error {
  readonly kind: string;

  constructor(kind: string) {
    super(
      `action kind "${kind}" is not idempotent and must never be auto-replayed; ` +
        "use enqueueReconfirm() if the user re-confirms",
    );
    this.name = "NonIdempotentActionError";
    this.kind = kind;
  }
}

export interface FlushSummary {
  /** Actions the handler acknowledged (removed from the queue). */
  flushed: number;
  /** Actions the handler rejected (kept for the next flush). */
  kept: number;
  /** Actions waiting for explicit user re-confirmation. */
  reconfirmRequired: number;
}

export type FlushHandler = (action: QueuedAction) => boolean | Promise<boolean>;

/**
 * FIFO outbound queue with idempotency classification. `enqueue()` *rejects*
 * non-idempotent and unknown kinds outright; `enqueueReconfirm()` stores
 * them flagged, and flagged actions are never handed to `flush()`.
 */
export class OutboundQueue {
  private queue: QueuedAction[] = [];

  get size(): number {
    return this.queue.length;
  }

  /** Enqueue an idempotent action. Throws on anything else. */
  enqueue(input: OutboundActionInput): QueuedAction {
    if (classifyActionKind(input.kind) !== "idempotent") {
      throw new NonIdempotentActionError(input.kind);
    }
    const action: QueuedAction = {
      id: input.id,
      kind: input.kind,
      payload: input.payload,
      enqueuedAt: input.enqueuedAt ?? 0,
      requiresReconfirm: false,
    };
    this.queue.push(action);
    return action;
  }

  /**
   * Store a destructive action that the user explicitly re-confirmed in the
   * UI. It is queued with `requiresReconfirm: true` and skipped by `flush()`.
   */
  enqueueReconfirm(input: OutboundActionInput): QueuedAction {
    const action: QueuedAction = {
      id: input.id,
      kind: input.kind,
      payload: input.payload,
      enqueuedAt: input.enqueuedAt ?? 0,
      requiresReconfirm: true,
    };
    this.queue.push(action);
    return action;
  }

  /**
   * Hand every un-flagged action to the handler in FIFO order; a `true`
   * return acknowledges (removes) it, `false` keeps it. Reconfirm-flagged
   * actions are never passed to the handler.
   */
  async flush(handler: FlushHandler): Promise<FlushSummary> {
    let flushed = 0;
    let kept = 0;
    const remaining: QueuedAction[] = [];
    for (const action of this.queue) {
      if (action.requiresReconfirm) {
        remaining.push(action);
        continue;
      }
      const ack = await handler(action);
      if (ack) {
        flushed += 1;
      } else {
        remaining.push(action);
        kept += 1;
      }
    }
    this.queue = remaining;
    return { flushed, kept, reconfirmRequired: this.reconfirmPending().length };
  }

  /** Snapshot copies — mutating them never mutates the queued actions. */
  pending(): QueuedAction[] {
    return this.queue.filter((a) => !a.requiresReconfirm).map((a) => ({ ...a }));
  }

  reconfirmPending(): QueuedAction[] {
    return this.queue.filter((a) => a.requiresReconfirm).map((a) => ({ ...a }));
  }

  remove(id: string): boolean {
    const index = this.queue.findIndex((a) => a.id === id);
    if (index < 0) return false;
    this.queue.splice(index, 1);
    return true;
  }

  clear(): void {
    this.queue = [];
  }
}
