# Blueprint: Settings → Threads & Redesigned Session/Thread Import

## Goal

Add a dedicated **Settings → Threads** section (`ThreadsSection.tsx`) organizing thread/project/snooze/usage-limit/auto-settle/text-generation preferences in one validated client store, and move + completely redesign the local Session/Thread Importer into that section with auto-scan, dynamic source health, smart filtering/sorting/grouping, read-only redacted preview, truncation honesty, and per-item failure reporting.

## Constraints & Repo Rules

1. **Zero SQL outside `packages/db/`** and zero new DB migrations — all client preferences persist through one validated `localStorage` module (`apps/console/src/lib/threadSettings.ts`).
2. **Strict 3-tone OKLCH zinc** — zero hardcoded hex/rgb/hsl colors, zero native `<select>` (reuse `apps/console/src/components/ui/select.tsx`), monochrome `lucide-react` icons, official `ProviderIcon` logos.
3. **Data-driven, zero hardcoding (Rule #8)**:
   - Model dropdowns are populated dynamically from live `profiles` + `discoveries` (`ProfileDiscovery.models`).
   - Permission modes come directly from `PermissionModeSchema.options` (`"prompt" | "auto"`).
   - Workspace modes come directly from `WorkspaceModeSchema.options` (`"shared" | "worktree"`).
   - Import source health bars and filter pills are derived dynamically from `scan.sources` keys returned by the server.
4. **Honest runtime status**: Every preference card clearly distinguishes **actively wired defaults** (`Add project starts in`, new-thread `Model`, new-thread `Permissions`) from **saved preferences** awaiting server/runtime hooks (`Clone into host folders`, `Fallback model`, `Workspace`, `Usage limits`, `Auto-settle`, `Text generation`).
5. **Read-only & secret-safe importer**:
   - External stores remain strictly read-only.
   - New preview endpoint (`GET /api/sessions/import/preview?source=...&id=...`) re-resolves `{ source, id }` inside allowlisted roots with explicit `resolve()` path containment checks, caps returned snippet size, and runs every text surface through `redactSecrets`.
   - Zero message bodies or secrets in audit logs or error messages.

## Architecture

### 1. Pure Client Settings Module (`apps/console/src/lib/threadSettings.ts`)

Storage key: `noodlecup:thread-settings` (JSON, versioned, corrupt-storage safe with fallback to defaults).

Schema / shape:
- **New projects**:
  - `projectStartDir: string` (default `""`; empty means `"~/"`)
  - `cloneIntoHostFolders: boolean` (default `false`)
- **New threads**:
  - `defaultModel: string` (default `""`; encoded as `""` for auto/profile default, or `"<profileId>::<modelId>"` when picked from live discovered models)
  - `fallbackModel: string` (default `""`; `""` = None)
  - `defaultPermissionMode: PermissionMode` (default `"prompt"`, validated against `PermissionModeSchema`)
  - `defaultWorkspaceMode: WorkspaceMode` (default `"shared"`, validated against `WorkspaceModeSchema`)
- **Snooze**:
  - `snoozeOptions: SnoozeRule[]` (default: 1h, 3h, tomorrow 09:00):
    - `{ id, kind: "after_hours", hours: number }` (clamped integer 1–168)
    - `{ id, kind: "today_at", time: "HH:MM" }`
    - `{ id, kind: "tomorrow_at", time: "HH:MM" }`
    - `{ id, kind: "weekday_at", weekday: 0..6, time: "HH:MM" }`
  - Pure scheduler & validator (`resolveSnoozeOptions(rules, now)`):
    - Computes exact `triggerAt` timestamp (or `null` when `"today_at"` has already passed).
    - Formats concise labels (`"In 1 hour"`, `"In 3 hours"`, `"Tomorrow"`, `"Mon 09:00"`, `"22:18"`).
    - Sorts options soonest-first (past-today items sort last for inspection).
    - Flags duplicate resolved timestamps (minute granularity) with `"Same time as an option above"`.
    - Flags past `"today_at"` entries with `"Passed for today"`.
    - Builds summary line: `"Menu now: <active labels> · Indefinitely"`.
- **Usage limits**:
  - `resumeAfterUsageLimits: boolean` (default `false`)
  - `snoozeUntilLimitsReset: boolean` (default `false`)
- **Auto-settle**:
  - `autoSettleMerged: boolean` (default `true`)
  - `autoSettleInactive: boolean` (default `false`)
  - `autoSettleInactiveDays: number` (default `7`, clamped integer 1–365)
  - `keepThreadsWithPr: boolean` (default `true`)
- **Text generation**:
  - `textGenerationModel: string` (default `""`; `""` = Auto / default)
  - `suggestNextPrompt: boolean` (default `false`)

Colocated unit tests in `apps/console/src/lib/threadSettings.test.ts`.

### 2. Server Session Importer Enhancements (`apps/server/src/runtime/session-import/*` + `apps/server/src/app.ts`)

- `types.ts`:
  - Add `truncated?: boolean` on `SourceScanStatus` (set `true` when discovery finds more than `limit`).
  - Add `SessionPreviewResult` type for read-only redacted preview metadata + snippet messages.
- `schema.ts`:
  - Add `SessionImportPreviewQuerySchema` (`{ source: z.enum(IMPORT_SOURCES), id: z.string().min(1).max(512) }`).
- `importer.ts`:
  - Add explicit `resolve()` root containment check for Antigravity transcript paths (matching Pi).
  - Detect `truncated: true` honestly by requesting `limit + 1` per source and slicing to `limit`.
  - Add `previewLocalSession({ source, id, roots, maxMessages, maxChars })`:
    - Re-resolves `{ source, id }` inside allowlisted roots.
    - Returns metadata (`id`, `source`, `title`, `subtitle`, `model`, `createdAt`, `updatedAt`, `messageCount`, `alreadyImported`) + capped, `redactSecrets`-scrubbed message snippets (user/assistant role, redacted text snippet, timestamp, tool count).
- `app.ts`:
  - Include `failures: result.failures` in `POST /api/sessions/import` response (fixes swallowed per-item errors!).
  - Add `GET /api/sessions/import/preview` returning `400` on invalid query, `404` when session id is not found inside allowlisted roots, `200` with redacted preview.
- Tests in `apps/server/src/runtime/session-import/importer.test.ts`:
  - Redaction in preview snippets.
  - Path-traversal / unknown-id rejection (`null` return).
  - `truncated: true` detection when `limit` is smaller than available sessions.

### 3. Console Session Import Helpers & Redesigned UI

- `apps/console/src/lib/sessionImport.ts` (+ expanded `sessionImport.test.ts`):
  - Update response types (`truncated?`, `failures?`, `SessionPreviewResponse`).
  - Add dynamic `sourceKeysFromScan(scan)` and `sourceLabel(source)` helpers.
  - Expand filtering with `status: "unimported" | "all" | "imported"`.
  - Add `sortSessions(rows, sort)` (`"newest" | "oldest" | "most_messages"`).
  - Add `groupSessions(rows, groupBy)` (`"none" | "folder" | "date"`) with `folderBasename(cwd)` helper.
  - Add `matchProjectForSessions(selectedRows, projects)` to auto-suggest a target project when unambiguous.
  - Add `formatImportSummary(result)` + `formatFailureReason(failure)` helpers.
  - Add `formatSourceHealth(status)` including truncation warning (`"200+ (truncated)"`).
- Reusable switch row component:
  - `apps/console/src/components/settings/SettingsSwitchRow.tsx` (accessible `role="switch"` row used across `ThreadsSection` cards — zero duplicated switch markup).
- `apps/console/src/components/settings/threads/ThreadImportSection.tsx`:
  - Auto-scans on mount with explicit Refresh button.
  - Dynamic source health bar from `scan.sources`.
  - Source filter pills (dynamic from `scan.sources`), status filter (`Unimported` default / `All` / `Imported`), search input, sort `Select`, group `Select`.
  - Clean grouped list with checkboxes, title, `ProviderIcon` + source badge, model, message count, folder basename, relative/formatted time, `Imported` badge, and click-to-preview button opening a read-only `Dialog` with metadata + redacted transcript snippets.
  - Bulk action bar: `Select all visible`, `Clear`, selected count, target Project `Select` (auto-matching by cwd when unambiguous), target Profile `Select`, `Import selected (N)` button, progress state, and rich post-import summary with exact per-item failure list + one-click refresh into threads.
- Remove `<SessionImportCard />` from `GeneralSection.tsx` and delete superseded `apps/console/src/components/settings/SessionImportCard.tsx`.

### 4. Settings → Threads Registration & Safe Wiring

- Register `"threads"` in `apps/console/src/components/settings/sections.ts` (placed right after `"general"`).
- Render `<ThreadsSection />` in `apps/console/src/components/settings/SettingsView.tsx` passing `profiles`, `discoveries`, `onDataChanged`, and `openThread`.
- Export `ThreadsSection` from `apps/console/src/components/settings/index.ts`.
- Wire the clean, low-risk defaults in `apps/console/src/App.tsx`:
  - `startNewThread`: apply `defaultPermissionMode` and `defaultModel` (if set and matching a live profile/model or explicit value) when initializing `NewThreadDraft`.
  - `FolderBrowserDialog` ("Add Project"): pass `initialPath={readThreadSettings().projectStartDir.trim() || undefined}`.

## Verification Plan

1. Unit tests: `threadSettings.test.ts`, expanded `sessionImport.test.ts`, expanded `importer.test.ts`.
2. Build & typecheck: `pnpm -r build && pnpm -r typecheck`.
3. Tests: `pnpm vitest run apps/console apps/server`.
4. Static audit grep over all touched/created files: zero hex/rgb/hsl colors, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`.
5. Clean commit on worktree branch.
