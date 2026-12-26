# Fix: Thread Navigation Hopping, Read/Unread State & Notification Regressions

## 1. Root Cause Analysis

### Primary bug: `ThreadsRepository.patch()` unconditionally overwrites `updatedAt = now()`
In [`packages/db/src/repositories.ts`](../packages/db/src/repositories.ts), `ThreadsRepository.patch()` previously executed:

```ts
const next = { ...cur, ...clean, updatedAt: now() } as ThreadRecord;
```

When commit `5d5ca2b` updated `isUnread(thread)` to `lastReadAt === 0 || updatedAt > lastReadAt`, this unconditional `updatedAt = now()` caused three compounding regressions:

1. **Sidebar hopping on click:** Selecting an unread thread sent `PATCH /api/threads/:id { lastReadAt: target }`. The server wrote `updated_at = now()` milliseconds later, causing `sortSidebarGroup()` (which sorts by `updatedAt DESC`) to jump the thread straight to #1.
2. **Infinite unread loop:** Because the server persisted `last_read_at = clientTimestamp` alongside `updated_at = serverNow()` where `serverNow() > clientTimestamp`, `updatedAt > lastReadAt` remained `true` forever. Clicking the thread again issued another `PATCH` and re-hopped it to #1.
3. **Metadata mutations reorder the sidebar:** Pin/unpin, archive/unarchive, mark-as-unread, notification-level changes, title/config updates, and `harnessSessionId` bookkeeping all bumped `updatedAt` and reordered unrelated threads.

### Secondary bugs uncovered during audit
1. **No deterministic tie-breaker:** Neither `ThreadsRepository.list()` nor `sortSidebarGroup()` broke ties on `updatedAt` (or `createdAt` for running threads), allowing unstable ordering when timestamps collide.
2. **Clock-skew vulnerability on read state:** `threads.patch()` accepted `lastReadAt > 0` verbatim without clamping it against `updatedAt`. A client clock even 1ms behind the server could leave a freshly-read thread unread.
3. **Optimistic-read race & rollback gaps in `useWorkspace.ts`:**
   - `reconcileThreads` did not account for genuinely new background activity (`incoming.updatedAt > pendingTarget`) arriving while a read `PATCH` was in flight, which could temporarily mask new unread activity.
   - `patchThread` unconditionally deleted `pendingReadRef.current` on completion (potentially clobbering a newer in-flight intent) and did not roll back optimistic `lastReadAt` on `PATCH` failure.
4. **No focused-tab recovery for threads that finished while unfocused:** When an active thread completed while the window lacked focus, it notified and stayed unread; refocusing the window did not mark it read.
5. **Same-millisecond turn completion:** A fast turn completing within the same millisecond as thread creation or previous `lastReadAt` could fail to satisfy `updatedAt > lastReadAt`.

## 2. Field Classification (`PatchThreadInput`)

| Field | Category | Bumps `updatedAt`? | Notes |
|---|---|---|---|
| `status` | Activity / turn-state | **Yes** (when changed) | Drives unread detection on turn transitions; bumped to `Math.max(now(), cur.updatedAt + 1)` when changed so fast turns still advance strictly past `lastReadAt`. |
| `lastError` | Activity / turn-state | **Yes** (when changed) | Records real turn errors and surfaces unread state. |
| `lastReadAt` | Read state | **No** | `0`/`null` stores explicit unread (`0`). Positive values clamp to `Math.max(rawRead, next.updatedAt)`. |
| `pinnedAt` | Sidebar metadata | **No** | Ordering is handled by `pinned_at IS NULL` in SQL and `pinned` group in UI. |
| `archivedAt` | Sidebar metadata | **No** | Lifecycle filter state only. |
| `notificationLevel` | Preference metadata | **No** | Controls notification routing only. |
| `harnessSessionId` | Bookkeeping | **No** | Internal native session mapping. |
| `title` | Config / metadata | **No** | Renaming should not hop a thread or mark it unread. |
| `profileId` | Config / metadata | **No** | Harness selection change without a new turn. |
| `model` | Config / metadata | **No** | Model selection change without a new turn. |
| `effort` | Config / metadata | **No** | Reasoning effort change without a new turn. |
| `branchName` | Config / metadata | **No** | Git branch metadata without a new turn. |
| `permissionMode` | Config / metadata | **No** | Permission mode config without a new turn. |

`ThreadEventsRepository.append()` continues to advance `threads.updated_at` on every persisted event using `MAX(updated_at, ts)` inside the existing transaction.

## 3. Invariants

1. **Read-state clock-skew invariant (server):** On `threads.patch(id, input)`:
   - If `input.lastReadAt === 0 || input.lastReadAt === null` → `next.lastReadAt = 0`, `updatedAt` unchanged.
   - If `typeof input.lastReadAt === "number" && input.lastReadAt > 0` → `next.lastReadAt = Math.max(input.lastReadAt, next.updatedAt)`.
   - Computed *after* `next.updatedAt` so even a combined `{ status, lastReadAt }` patch preserves `next.updatedAt <= next.lastReadAt`.
2. **Deterministic ordering (DB + Console):**
   - DB `list()`: `ORDER BY pinned_at IS NULL, updated_at DESC, created_at DESC, id ASC`.
   - DB `listByProfile()`: `ORDER BY updated_at DESC, created_at DESC, id ASC`.
   - Console `sortSidebarGroup()`: running first (`createdAt DESC, id ASC`), then non-running (`updatedAt DESC, createdAt DESC, id ASC`).
3. **Pure client state-flow helpers (`apps/console/src/lib/threadReadState.ts`):**
   - `computeReadTarget(updatedAt, now)`
   - `shouldMarkReadOnSelect(thread)` (reuses `isUnread`)
   - `reconcileThreadsWithPending(incoming, pending)`
   - `resolvePendingOnPatchSuccess(pending, threadId, sentTarget)`
   - `resolvePendingOnPatchError(pending, threadId, sentTarget)`
   - `evaluateThreadTransitions(...)` (reuses `shouldNotifyForTransition` from `notifications.ts`)
4. **No duplicate/redundant PATCHes:** Selecting an already-read thread issues zero `PATCH` requests. Clicking an unread thread issues one `PATCH`, flips read immediately, stays read across stale 4s polls and reloads, and remains at its exact sidebar index.

## 4. Files to Change

- `packages/db/src/repositories.ts` — field-classified `threads.patch()`, clock-skew clamp, monotonic `updated_at` in `threadEvents.append()`, deterministic `ORDER BY` tie-breakers.
- `apps/console/src/lib/sidebar.ts` — deterministic tie-breakers in `sortSidebarGroup()`.
- `apps/console/src/lib/threadReadState.ts` (new) — pure optimistic-read, reconciliation, and transition-notification helpers.
- `apps/console/src/state/useWorkspace.ts` — wire `threadReadState.ts`, rollback optimistic `lastReadAt` on patch error.
- `apps/console/src/App.tsx` — wire `shouldMarkReadOnSelect` and `evaluateThreadTransitions`, add window `focus` handler to mark an unread active thread read without hopping.
- Tests:
  - `packages/db/src/db.test.ts`
  - `apps/server/src/server.test.ts`
  - `apps/console/src/lib/threadReadState.test.ts` (new)
  - `apps/console/src/lib/sidebar.test.ts`
  - `apps/console/src/lib/threadFilter.test.ts`
  - `apps/console/src/lib/notifications.test.ts`
