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

## 4. Addendum — Shutdown Status Wipe & Invisible Status/Error Notices
Live inspection of `~/.noodlecup/noodlecup.db` (`5e9373fc`, `PI782`, `18:31:30–18:31:35`) revealed three root causes:
1. **`closeAll()` wiped `status: "running"` → `"idle"` on shutdown:**
   - Killing child processes during `SessionManager.closeAll()` resolved `sendMessage()`, whose `finally` block patched `threads.status` to `"idle"` before exit — so `resumeRunningThreads()` saw zero running threads on the next launch.
   - Fix: set `shuttingDown = true` at the start of `closeAll()`, suppress teardown `"error"`/`"status"` writes in `handleEvent()`, and skip the `status: "idle"` patch in `sendMessage()`'s `finally` block while `shuttingDown` is true.
2. **Silent error swallowing in `resumeRunningThreads()`:**
   - A thrown `sendMessage` inside `resumeRunningThreads()` was caught with an empty `catch {}`.
   - Fix: append an honest `{ type: "error", message: ... }` event, patch `status: "error", lastError`, and emit `onThreadUpdated`.
3. **Invisible `status.detail` notices and missing `lastError` fallback:**
   - `NormalizedEventSchema`'s `status` variant lacked optional `detail?: string`, and `foldTimeline()` discarded every `status` event's `detail`.
   - `Timeline.tsx` did not display `activeThread.lastError` if the corresponding `error` event was outside the lazy window or absent.
   - Fix: add optional `detail` to `status` schema, emit a `notice` `TimelineItem` when `status.detail` is present, render it cleanly in `Timeline.tsx`, and render a fallback destructive `Alert` for `threadError` when not already shown by the last `error` row.

## 5. Addendum — Cold-Start `SecretStore` Hydration & System-Notice Resume Prompt
1. **Cold-start API-key error (`No API key found for nvidia`):**
   - `app.ts` backed `SessionManager`'s synchronous `resolveSecrets()` with an in-memory `secretCache` populated lazily by `resolveSecretsAsync()`. On fresh boot, `resumeRunningThreads()` ran before any HTTP route warmed the cache, so `PI782` launched with `{}` instead of its `SecretStore` key.
   - Fix: add optional `resolveSecretsAsync?: (profile: ProfileRecord) => Promise<Record<string, string>>` to `SessionManager` options, wired in `app.ts` to the existing `resolveSecretsAsync`. `getOrCreate()` awaits it when provided, eliminating cold-start missing-key failures for startup resume, schedules, and first turns alike.
2. **System-message resume prompt:**
   - Replace `AUTO_RESTART_RESUME_PROMPT` with the exact restart safety prompt.
   - Add `skipUserMessage?: boolean` to `SessionManager.sendMessage()`. `resumeRunningThreads()` persists the prompt solely as a `status` event (`detail: AUTO_RESTART_RESUME_PROMPT`), rendered as a system `notice` banner in `Timeline.tsx` instead of a user bubble.
