# Blueprint: Settings → Threads & Full End-to-End Runtime

## Goal

Replace the `localStorage`-only `Settings → Threads` implementation from `03c90c3` with a complete, server-backed, runtime-enforced feature across `@noodlecup/domain`, `@noodlecup/db`, `@noodlecup/server`, and `@noodlecup/console`. Every toggle, dropdown, snooze rule, auto-settle rule, usage-limit policy, clone option, fallback model, text generation model, and next-prompt suggestion genuinely works at runtime with zero stub badges.

## Constraints & Repo Rules

1. **Zero SQL outside `packages/db/`**: Executable DDL lives strictly in `MIGRATION_011_SQL` (`packages/db/src/migrations.ts`) + idempotent `ensureThreadColumns` (`packages/db/src/client.ts`), mirrored in Drizzle `packages/db/src/schema.ts`, and accessed via typed repositories in `packages/db/src/repositories.ts`.
2. **Never rewrite prior migrations**: `MIGRATION_001_SQL..010_SQL` remain untouched; `MIGRATION_011_SQL` is append-only and idempotent.
3. **UI tokens & primitives**: Strict 3-tone OKLCH zinc (`950 / 900 / 850` + soft white), zero hardcoded hex/rgb/hsl, zero native `<select>`, zero `window.confirm`.
4. **Data-driven, zero hardcoding (Rule #8)**: Model lists come from live `profiles` + `discoveries`; permission & workspace modes come from `PermissionModeSchema` / `WorkspaceModeSchema`; import source health/filters come from `scan.sources`.
5. **Honest metrics & security**:
   - Git clones use `spawn("git", ["clone", "--", url, destPath], { cwd })` (no shell interpolation).
   - Git clone URL validation permits only `https://`, `ssh://`, and SCP-style `git@host:owner/repo(.git)` URLs; strictly rejects `..`, control chars, invalid hosts, and path traversal outside the resolved base directory.
   - `suggestNextPrompt` returns `{ suggestion: null }` honestly whenever disabled, busy, missing context, or provider fails — never fabricated.
   - Never leak secrets, raw tokens, or account emails.

## Architecture

### 1. Domain Schemas (`packages/domain/src/schemas.ts`)

- `SnoozeRuleKindSchema`: `z.enum(["after_hours", "today_at", "tomorrow_at", "weekday_at"])`
- `SnoozeRuleSchema`: `{ id, kind, hours (1–168), time ("HH:MM"), weekday (0–6) }`
- `ThreadSettingsSchema`:
  - `projectStartDir: string` (default `""`)
  - `cloneIntoHostFolders: boolean` (default `false`)
  - `defaultModel: string` (default `""`, encoded `"<profileId>::<modelId>"` or `""`)
  - `fallbackModel: string` (default `""`, encoded `"<profileId>::<modelId>"` or `""`)
  - `defaultPermissionMode: PermissionModeSchema` (default `"prompt"`)
  - `defaultWorkspaceMode: WorkspaceModeSchema` (default `"shared"`)
  - `snoozeOptions: z.array(SnoozeRuleSchema).min(1)` (default 1h, 3h, tomorrow 09:00)
  - `resumeAfterUsageLimits: boolean` (default `false`)
  - `snoozeUntilLimitsReset: boolean` (default `false`)
  - `autoSettleMerged: boolean` (default `true`)
  - `autoSettleInactive: boolean` (default `false`)
  - `autoSettleInactiveDays: number` (int 1–365, default `7`)
  - `keepThreadsWithPr: boolean` (default `true`)
  - `textGenerationModel: string` (default `""`)
  - `suggestNextPrompt: boolean` (default `false`)
- `DEFAULT_THREAD_SETTINGS` exported helper constant / function.
- `ThreadSchema` / `PatchThreadSchema` / `CreateThreadSchema` additive optional fields:
  - `snoozedUntil: z.number().nullable().optional()` (`-1` sentinel = indefinitely snoozed; positive epoch ms = timed snooze; `null` = not snoozed)
  - `settledAt: z.number().nullable().optional()`
  - `autoResumeAt: z.number().nullable().optional()`
  - `autoResumeCancelled: z.boolean().optional()`
  - `workspaceMode: WorkspaceModeSchema.optional()`
- Request schemas:
  - `SnoozeThreadInputSchema`: `{ until: z.union([z.number().int().positive(), z.literal("indefinitely"), z.null()]) }`
  - `SettleThreadInputSchema`: `{ settled: z.boolean() }`
  - `CloneProjectInputSchema`: `{ url: z.string().min(1).max(2048), baseDir?: z.string().max(2048), name?: z.string().max(200) }`

### 2. Database (`packages/db/`)

- `MIGRATION_011_SQL` in `packages/db/src/migrations.ts`:
  - `CREATE TABLE IF NOT EXISTS thread_settings (id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL);`
- `THREADS_ADDED_COLUMNS` in `packages/db/src/client.ts`:
  - `snoozed_until INTEGER`
  - `settled_at INTEGER`
  - `auto_resume_at INTEGER`
  - `auto_resume_cancelled INTEGER NOT NULL DEFAULT 0`
  - `workspace_mode TEXT NOT NULL DEFAULT 'shared'`
- `MIGRATION_VERSIONS` appends `"011"`.
- Drizzle schema in `packages/db/src/schema.ts`:
  - `threadSettings` table
  - Matching additive columns on `threads`
- Repositories in `packages/db/src/repositories.ts`:
  - `ThreadSettingsRepository`: `get(): ThreadSettings`, `put(next: ThreadSettings): ThreadSettings` (singleton row `id = 'default'`).
  - `ThreadsRepository`:
    - `toThread` maps `snoozedUntil`, `settledAt`, `autoResumeAt`, `autoResumeCancelled`, `workspaceMode`.
    - `patch`: bookkeeping fields (`snoozedUntil`, `settledAt`, `autoResumeAt`, `autoResumeCancelled`, `workspaceMode`) MUST NOT bump `updatedAt`.
    - `listSnoozedDue(nowMs: number): ThreadRecord[]` (where `snoozed_until IS NOT NULL AND snoozed_until > 0 AND snoozed_until <= ?`).
    - `listAutoResumeDue(nowMs: number): ThreadRecord[]` (where `auto_resume_at IS NOT NULL AND auto_resume_at <= ? AND auto_resume_cancelled = 0`).
    - `listInactiveForAutoSettle(cutoffMs: number, excludeWithPr: boolean): ThreadRecord[]` (where `settled_at IS NULL AND status != 'running' AND updated_at <= ?`, optionally excluding thread IDs present in `pr_watches` with open/watching state).
    - `clearSettledAndSnooze(id: string): void` (clears `settled_at` and `snoozed_until` when real user/turn activity occurs).
  - `ThreadEventsRepository.append`: on real `user_message` or turn activity, auto-clears `settled_at` and `snoozed_until` on the thread.

### 3. Server API & Runtime (`apps/server/`)

#### HTTP Endpoints (`apps/server/src/app.ts`)
- `GET /api/settings/threads` → returns persisted `ThreadSettings`.
- `PUT /api/settings/threads` → validates with `ThreadSettingsSchema`, persists via `repos.threadSettings.put`, returns saved settings, broadcasts WS `settings_threads` update.
- `POST /api/projects/clone` → validates `CloneProjectInputSchema` + safe git URL parser (`apps/server/src/runtime/git-clone.ts`), computes destination path (`<baseDir>/<host>/<owner>/<repo>` when `cloneIntoHostFolders` is enabled, or `<baseDir>/<repo>` otherwise), rejects path traversal / existing target conflicts, spawns `git clone -- <url> <dest>`, creates and returns the `ProjectRecord`.
- `POST /api/threads/:id/snooze` → `{ until: number | "indefinitely" | null }` (`"indefinitely"` stores `-1`, `null` clears), broadcasts `thread_updated`.
- `POST /api/threads/:id/settle` → `{ settled: boolean }`, sets `settledAt = now` or `null`, broadcasts `thread_updated`.
- `POST /api/threads/:id/auto-resume/cancel` → sets `autoResumeAt: null, autoResumeCancelled: true`, broadcasts `thread_updated`.
- `POST /api/threads/:id/suggest-next-prompt` → checks `settings.suggestNextPrompt`, thread idle, recent turn context; uses `textGenerationModel` (or thread's active profile) via a clean lightweight helper returning `{ suggestion: string | null }` (honest `null` on disabled/busy/error).
- `POST /api/threads` → applies server `thread_settings` defaults (`defaultModel`, `defaultPermissionMode`, `defaultWorkspaceMode`) whenever omitted by caller.

#### Runtime Helpers & Workers (`apps/server/src/runtime/`)
- `git-clone.ts`: pure `parseGitCloneUrl(url)` and `resolveCloneDestination({ url, baseDir, cloneIntoHostFolders })` + `cloneRepository(...)` using `spawn("git", ["clone", "--", url, destPath])`.
- `thread-lifecycle.ts`: cohesive, unit-testable `ThreadLifecycleWorker` with injectable `now` & deps:
  - `sweepSnoozed(nowMs)`: clears due timed snoozes (`snoozedUntil > 0 && snoozedUntil <= nowMs`), broadcasts thread update.
  - `sweepAutoResume(nowMs)`: if `settings.resumeAfterUsageLimits`, clears `autoResumeAt` and calls `sessionManager.sendMessage(threadId, "Continue where you left off after the usage limit reset.")` (or records an honest system/error event if the profile is still unavailable).
  - `sweepAutoSettle(nowMs)`: if `settings.autoSettleInactive`, settles idle threads with `updatedAt <= nowMs - days * 86_400_000`, respecting `settings.keepThreadsWithPr`.
  - `onPrStateChange({ threadId, prState })`: settles linked thread when `prState === "CLOSED"`, or when `prState === "MERGED"` and `settings.autoSettleMerged` is enabled.
  - Started in `app.ts` (skipped under `NODE_ENV=test` unless forced) and stopped cleanly on server close.
- `session-manager.ts`:
  - Rate-limit / quota-exhausted detection helper (`isRateLimitError(message)`).
  - On turn error matching rate-limit/quota:
    - If `settings.fallbackModel` parses to a valid `{ profileId, modelId }` distinct from the current `(profileId, model)`, persist an honest system event, switch the thread's profile/model, and retry the failed turn once.
    - Else parse the active profile's real `quotaSnapshotJson` for a future `resetsAt` timestamp (checking top-level and window entries); if present:
      - If `settings.snoozeUntilLimitsReset`: set `snoozedUntil = resetMs`.
      - If `settings.resumeAfterUsageLimits`: set `autoResumeAt = resetMs, autoResumeCancelled: false`.
      - Emit a system event reporting the scheduled reset timestamp.
- `title-gen.ts`:
  - Export `resolveTextGenerationTarget(settings, profiles)` to parse `settings.textGenerationModel` cleanly for title generation / next-prompt suggestion, falling back honestly when unset or unavailable.
- `pr-watcher.ts`:
  - Invoke optional `onPrStateChange` callback when a PR snapshot transitions to `MERGED` or `CLOSED`.

### 4. Console UI (`apps/console/src/`)

- `api.ts`: typed client methods for `getThreadSettings`, `putThreadSettings`, `cloneProject`, `snoozeThread`, `settleThread`, `cancelAutoResume`, `suggestNextPrompt`.
- `lib/threadSettings.ts`:
  - Share domain types / defaults cleanly; add `computeClonePreviewPath(url, baseDir, cloneIntoHostFolders)` pure helper and `acceptSuggestionOnTab` helper.
  - Keep `resolveSnoozeOptions`, `formatSnoozeMenuSummary`, `buildLiveModelOptions`, `parseModelPreference`.
- `components/settings/SettingsSwitchRow.tsx`: reusable accessible switch row (no stub/pending notes).
- `components/settings/ThreadsSection.tsx`:
  - Loads from and saves directly to `GET /api/settings/threads` and `PUT /api/settings/threads` (propagating changes through workspace state callback).
  - **Zero** `"runtime hooks pending"` or `"saved preference"` stub badges — every control is live and wired end-to-end.
  - Retains the live Snooze rules editor (`after_hours`, `today_at`, `tomorrow_at`, `weekday_at`, duplicate/past warnings, `"Menu now: ..."` summary) and `ThreadImportSection`.
- `components/ThreadMenu.tsx`:
  - Real **Snooze** submenu populated dynamically from `settings.snoozeOptions` (`resolveSnoozeOptions` + `Indefinitely` + `Unsnooze` when snoozed) calling `POST /api/threads/:id/snooze`.
  - Real **Settle / Unsettle** action calling `POST /api/threads/:id/settle`.
- `components/Sidebar.tsx` + `lib/sidebar.ts`:
  - Collapsible **Snoozed** and **Settled** sections (or filter pills) so snoozed/settled threads stay accessible without cluttering active threads.
- Thread header/timeline (`App.tsx` / active thread header):
  - Displays an honest **`Auto-resume scheduled · Cancel`** pill when `thread.autoResumeAt` is set (and not cancelled), wired to `POST /api/threads/:id/auto-resume/cancel`.
- `components/FolderBrowserDialog.tsx`:
  - Real **Clone repository** tab calling `POST /api/projects/clone`, pre-filled with `settings.projectStartDir` and showing the computed ghq target path when `cloneIntoHostFolders` is enabled.
- `components/Composer.tsx`:
  - When `settings.suggestNextPrompt` is enabled and the composer is empty on an idle thread with history, calls `POST /api/threads/:id/suggest-next-prompt` and renders the returned suggestion as ghost inline text; pressing **`Tab`** accepts it directly into the input.

## Verification Plan

1. `packages/db`: tests for `MIGRATION_011_SQL` idempotency, `ThreadSettingsRepository`, bookkeeping patches preserving `updatedAt`, and auto-clearing `settledAt`/`snoozedUntil` on new activity.
2. `apps/server`: tests for `GET/PUT /api/settings/threads`, `POST /api/projects/clone` (URL validation, ghq path calculation, traversal rejection), `POST /api/threads/:id/{snooze,settle,auto-resume/cancel,suggest-next-prompt}`, `thread-lifecycle.ts` (snooze expiry, auto-resume + cancel, inactive auto-settle respecting `keepThreadsWithPr`, PR merge/close settle), and `SessionManager` fallback model + quota-limit snooze/auto-resume.
3. `apps/console`: updated `threadSettings.test.ts` and `sidebar.test.ts` covering Snooze menu options, settled/snoozed grouping, clone path preview, and `Tab` next-prompt acceptance.
4. Full suite: `pnpm -r build && pnpm -r typecheck && pnpm test`.
5. Static audit: zero hardcoded hex/rgb/hsl, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`, zero `"runtime hooks pending"` or stub badges.
6. Clean commit on worktree branch.
