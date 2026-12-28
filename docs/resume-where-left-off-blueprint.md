# Resume Where Left Off & Auto-Restart Running Threads Blueprint

Status: **Implemented**

## 1. Problems
1. **Console does not reopen where the user left off:**
   - `apps/console/src/state/useWorkspace.ts` initialized `activeThreadId` to `null` and never persisted it to `localStorage`. On reopen, it reset to `ts[0]?.id ?? null`, and `App.tsx`'s initial `resolveStartupModule(..., { hasActiveThread: false })` could redirect `"chat"` to `"home"`.
2. **Server restart strands running threads & subagents:**
   - `apps/server/src/app.ts` only called `orchestrator.resumePending()` on boot (for orchestration tickets). Normal chat threads and subagent threads whose SQLite `status` was `"running"` when the app closed remained stuck with no live harness session.

## 2. Design
### A. Restore last active thread & module (`apps/console`)
1. Add pure helper module `apps/console/src/lib/workspacePrefs.ts` (+ colocated `workspacePrefs.test.ts`):
   - `ACTIVE_THREAD_STORAGE_KEY = "noodlecup:active-thread-id"`
   - `readLastActiveThreadId(storage?)` / `writeLastActiveThreadId(id, storage?)`
   - `resolveRestoredThreadId(savedId, threads)` — keeps `savedId` if present in `threads`, otherwise falls back to `threads[0]?.id ?? null`.
2. Update `apps/console/src/state/useWorkspace.ts`:
   - Initialize `activeThreadId` from `readLastActiveThreadId()`.
   - Reconcile against live `threads` via `resolveRestoredThreadId(cur, ts)` inside `refreshAll()`.
   - Persist changes via `writeLastActiveThreadId(activeThreadId)` only after initial threads load (`hasLoadedThreadsRef`), so a transient empty list never wipes a saved ID.
   - Because `railPrefs.lastActiveModule` is already persisted by `selectModule()`, initializing `activeThreadId` from storage lets `resolveStartupModule()` reopen the exact module + thread immediately on launch.

### B. Auto-resume running threads & subagents on startup (`apps/server`)
1. Add `AUTO_RESTART_RESUME_PROMPT` and `SessionManager.resumeRunningThreads(opts?)`:
   - Scans `repos.threads.list()` for `status === "running"` (covers both top-level threads and subagent threads with `parentThreadId !== null`).
   - Orders **parents first**, then **subagents**.
   - Skips any thread with a live running session, `archivedAt != null`, or active snooze (`snoozedUntil > nowMs`).
   - If the thread's profile is missing or `needs_auth`/`error`, patches `status: "idle"` and appends an honest system status event explaining why auto-resume was skipped (never crashes or loops).
   - Otherwise appends a concise system status event (`"App restarted — auto-resuming interrupted turn."`), emits `onThreadUpdated`, and calls `sendMessage(thread.id, AUTO_RESTART_RESUME_PROMPT)` (best-effort per thread so one failure never blocks others).
2. Wire `void sessionManager.resumeRunningThreads()` into `apps/server/src/app.ts` right after `orchestrator.resumePending()`, guarded by `process.env.NODE_ENV !== "test" && !process.env.VITEST` (same convention as `ThreadLifecycleWorker`; unit tests opt in with `forceInTest: true`).

## 3. Safety & Verification
- Zero SQL outside `packages/db/`, zero migrations needed (uses existing `threads.status` and `parent_thread_id`).
- No auto-resume loop on failed profiles or archived/snoozed threads.
- Tests:
  - `apps/console/src/lib/workspacePrefs.test.ts` (storage read/write, corrupt/unavailable storage, deleted-thread fallback).
  - `apps/server/src/runtime/session-manager.test.ts` (or dedicated test in `apps/server/src/runtime/session-resume.test.ts`) verifying parent-before-subagent resume order, skipping archived/snoozed/already-live threads, and honest `idle` downgrade on `needs_auth` profiles.
- Full verification: `pnpm -r build && pnpm -r typecheck && pnpm test && pnpm --filter @noodlecup/desktop run pack`.
