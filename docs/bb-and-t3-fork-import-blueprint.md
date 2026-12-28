# BB & T3 Code Thread-Tree Fork Importer — Blueprint

Status: **Implemented & Verified on branch `t3/implement-bb-t3-code-thread-tree-fork`**  
Scope: `packages/domain`, `packages/db`, `apps/server`, `apps/console`

## 1. Goals

1. Add **bb** (`~/.bb/bb.db`) and **T3 Code** (`~/.t3/userdata/statev2.sqlite`) as first-class read-only local session sources alongside Pi, OpenCode, and Antigravity.
2. **Fork-like behavior:** Imported threads (from `bb`, `T3 Code`, and existing sources when opted in) behave like **live forked Noodlecup threads** — users can immediately send follow-up prompts, switch models, and continue work with the imported conversation seeded as handoff context (not locked as dead archive history).
3. **Full subagent tree cloning:** When importing a root thread from `bb` or `T3 Code`, recursively import all descendant subagent/child threads, preserving parent→child relationships so users can browse, inspect, or continue any subagent thread.

## 2. Verified Live External Schemas (Read-Only)

### 2.1 `bb` (`~/.bb/bb.db`, SQLite `{ readOnly: true }`)
- `threads` (130 rows: 113 roots, 17 children): `id`, `project_id`, `provider_id`, `model_override`, `reasoning_level_override`, `title`, `status`, **`parent_thread_id`**, `lifecycle_owner_thread_id`, `source_thread_id`, `origin_kind`, `created_at`, `updated_at`, `deleted_at`.
- `events` (204,380 rows): `id`, `thread_id`, `turn_id`, `sequence`, `type`, `item_id`, `item_kind`, `data`, `parent_tool_call_id`, `created_at`.
- `projects` + `project_sources`: maps `project_id` → local folder `path` and `git_remote_url`.
- **Never touched:** `~/.bb/auth.json`, `auth-secret`, `access-signing-key`, `local-access-token`, `thread-token-key`, `daemon.lock`.

### 2.2 `T3 Code` (`~/.t3/userdata/statev2.sqlite`, SQLite `{ readOnly: true }`)
- `orchestration_v2_projection_threads` (34 rows): `thread_id`, `project_id`, `title`, `default_provider`, `runtime_mode`, `interaction_mode`, `created_at`, `updated_at`, `archived_at`, `deleted_at`, `payload_json`, `provider_instance_id`, `fork_run_ids_json`.
- `orchestration_v2_projection_messages` (628 rows): `message_id`, `thread_id`, `run_id`, `node_id`, `role`, `created_at`, `updated_at`, `payload_json`, `search_text`.
- `orchestration_v2_projection_subagents` (30 rows): `subagent_id`, **`thread_id` (parent)**, `run_id`, **`child_thread_id`**, `origin`, `status`, `started_at`, `completed_at`, `provider`, `driver`, `payload_json`.
- `orchestration_v2_projection_turn_items` (6,503 rows): tool calls, reasoning, outputs, ordinals.
- `projection_projects` (4 rows): `project_id`, `title`, `workspace_root`.
- **Never touched:** `auth_sessions`, `auth_pairing_links`, `auth_connect_devices`, `~/.t3/userdata/secrets/`, `clerk/`.

## 3. Data Model & Fork Semantics

- **Zero SQL outside `packages/db/`:** All read-only queries against `bb.db` and `statev2.sqlite` live in `packages/db/src/external-session-reader.ts`.
- **Thread tree columns (additive, idempotent migration `MIGRATION_012_SQL`):**
  - `parent_thread_id TEXT NULL REFERENCES threads(id)` on `threads` (indexed) — preserves exact imported parent→child subagent hierarchy AND powers Noodlecup's subagent tree UI.
  - `fork_source_json TEXT NULL` (optional structured provenance: `{ source, externalId, originalTitle, childCount, importedAt }`).
- **True fork-like continuation:**
  - Copy normalized conversation events (`user`, `assistant`, `reasoning`, `tool_call`/`tool_result`, honest `usage` when reported — `null` otherwise) into `thread_events`, all passing `redactSecrets()`.
  - Generate and store a compact **handoff summary** via Noodlecup's existing `handoff` builder (`apps/server/src/runtime/handoff.ts`) inside `thread_sessions` / first-turn context injection — **without** setting a fake `harness_session_id` as an active provider session ID! Keep idempotency key in `fork_source_json` or a dedicated `import_key` column so the **very next user message** starts a fresh live provider session seamlessly seeded with the imported conversation context (identical to Noodlecup's native fork/model-switch handoff!).
  - Deduplication key: `import:<source>:<externalId>` — re-importing skips already-imported roots and children cleanly.
- **Recursive subagent cloning:**
  - Opt-in toggle (`includeSubagents`, default `true` for `bb` and `t3`): traverses `parent_thread_id` (bb) and `orchestration_v2_projection_subagents.child_thread_id` (T3) with a cycle guard (`visited: Set<string>`), imports parent first, then each child with `parentThreadId = importedParent.id`.
  - Posts a concise summary event on the parent timeline linking each cloned subagent thread so the parent view reflects the delegated work cleanly.

## 4. API & UI Integration

- Extend `SessionImportSource` with `"bb"` and `"t3"` across `types.ts`, `schema.ts`, `sessionImport.ts`, and `app.ts` (`scan.sources` drives UI pills dynamically — zero hardcoding!).
- Each discovered `bb` / `t3` root row includes real `subagentCount` (computed from the live DB) and `cwd` (from `project_sources` / `projection_projects`).
- `POST /api/sessions/import` accepts optional `{ includeSubagents?: boolean, forkMode?: boolean }` (default `true`): returns `{ imported, skipped, failed, threadIds, subagentThreadIds, failures }`.
- `ThreadImportSection` defaults status filter to `"all"` (showing live counts per status) and exposes a direct **`Sync subagents`** button on any already-imported row with `subagentCount > 0` (both on the row and inside the preview dialog), refreshing the workspace whenever `backfilledSubagents > 0`.

## 7.1 Post-Merge Fixes (Tree Branch Visibility & Subagent Refresh Loop)

1. **Subagent thread constantly refreshing:** `App.tsx` passed inline `onError` arrows into `RightPanelDeps`, changing `reportError` identity in `useThreadSession` on every parent render and re-firing the replay `useEffect` (wiping `thread`/`records` and refetching all events continuously). Fixed by holding `onError` in a ref inside `useThreadSession` (and stabilizing `App.tsx` callbacks) so the replay effect depends solely on `threadId`.
2. **Invisible tree branch lines in thread nav view:** `--border-hairline` (`oklch(0.242)`) had only `~0.03` lightness delta against `--sidebar` (`oklch(0.210)`), and `Sidebar` drew only a bare `border-l` with no L/T elbows. Added `--tree-guide: color-mix(in oklch, var(--subtle-foreground) 48%, transparent)` in `theme.css`, extracted shared `TreeGuideCells` from `SubagentTree.tsx`, and reused it in `Sidebar.tsx` with `isLast` / `ancestorContinues` connectors.
- `GET /api/sessions/import/preview?source=bb|t3&id=...` returns redacted timeline snippet + real child subagent tree list before importing.
- In **Settings → Threads → Import** (`ThreadImportSection.tsx`):
  - Dynamic source pills automatically include `BB` and `T3 Code`.
  - Rows show real subagent count chip (`+N subagents`) and toggle `"Include subagents"` + `"Fork (continue chatting)"` right in the import action bar.
- In **Sidebar**:
  - Imported subagents nest cleanly under their parent thread using `parentThreadId` (with expand/collapse toggle).

## 5. Verification Gates

1. Synthetic SQLite fixture tests in `packages/db/` (bb + T3 schemas, cycle guard, read-only file hash unchanged, zero auth table reads).
2. Parser & importer tests in `apps/server/src/runtime/session-import/` (event mapping, secret redaction, parent→child linking, idempotent re-import, handoff-seeded fork continuation on next turn!).
3. Console tests in `apps/console/src/lib/sessionImport.test.ts` (dynamic sources, subagent badge, fork options).
4. `pnpm -r build`, `pnpm -r typecheck`, `pnpm test`, static hex/select/confirm/SQL audit, live pack.

## 6. Addendum — Crash Fix, Batched Imports, Partial-Import Backfill & Subagents UI

### 6.1 Root Causes (Verified Live Crash at `22:00:56`)
1. **Unbatched per-event SQLite transactions:** `importer.ts` called `repos.threadEvents.appendImported(...)` once per normalized event outside a batch transaction. Importing `thr_py3i8kdrkf` (2,517 parent events + 85,464 raw child events across 9 subagents) executed thousands of individual `BEGIN IMMEDIATE`/`COMMIT` cycles synchronously on the Fastify event loop, spiking Electron scope memory to `638.9M` and crashing before any child thread, parent summary event, or `audit_events` row was written.
2. **Unbounded external event reads & huge tool outputs:** `readBbThreadEvents` / `readT3ThreadTurnItems` loaded every raw row and full JSON blob into JS arrays simultaneously alongside parsed output, with no per-output size cap or streaming iteration.
3. **No resume/backfill path for partial imports:** When a root thread already carried `import_key = 'import:bb:<id>'` with 0 imported children, re-importing hit `skippedAlreadyImported` and never backfilled missing descendant subagents.
4. **Visibility & large-thread renderer safety:**
   - `Timeline.tsx` rendered all display items in the DOM at once with no windowing/pagination.
   - `ThreadImportSection.tsx` did not offer a one-click jump/open button for the imported parent thread (or auto-expand its project group in the sidebar).
   - No `BlockErrorBoundary` isolated the thread workspace from a malformed imported event.
   - No in-thread Subagents UI existed beyond collapsed sidebar nesting.

### 6.2 Design & Architecture

#### A. Transactional Batched Event Insertion & Low-Memory External Readers (`packages/db`)
- **`threadEvents.appendImportedBatch(threadId, actorId, events, options?)`**: Inserts all normalized events for one thread inside a **single `BEGIN IMMEDIATE` / `COMMIT` transaction** with one prepared statement and a single `MAX(seq)` lookup. Bumps `threads.updated_at` once via `MAX(updated_at, maxCreatedAt)`. Zero WAL thrashing, atomic per thread, ~100× faster.
- **`threads.listSubagentsWithCounts(threadId)`**: Single non-N+1 query returning `{ parent: SubagentThreadSummary | null, subagents: SubagentThreadSummary[] }` where each row includes `id`, `parentThreadId`, `title`, `status`, `model`, `profileId`, `harnessId`, `updatedAt`, `eventCount`, `forkSourceJson`, and `depth` (cycle-guarded BFS across descendant rows).
- **Capped tool outputs & iterative/chunked `bb` and `t3` reads (`external-session-reader.ts`)**:
  - Export `MAX_IMPORTED_TOOL_OUTPUT_CHARS = 16_384` and `truncateWithMarker(text, max)` which appends an honest `… [truncated N chars]` marker (never silently truncates).
  - Read `bb` events and `t3` turn items using `stmt.iterate()` / bounded output extraction (dropping oversized raw JSON immediately rather than retaining full raw rows alongside parsed events).

#### B. Resumable, Non-Blocking Importer (`apps/server`)
- **`importSessions(...)`** becomes `async` (`Promise<ImportOutcome>`):
  - Persists each thread's events in one `appendImportedBatch()` call.
  - Yields to the Node event loop (`await new Promise<void>((r) => setImmediate(r))`) between child threads so HTTP/WS/Electron stay responsive.
  - **Partial-import backfill:** When `includeSubagents` is true and the root thread is *already imported*, does **not** blindly skip! Resolves child IDs from the source, backfills any missing subagent threads linked to `existingRoot.id` (or their mapped parent), and appends the parent→child summary event if not already present.
  - Records honest `backfilledSubagents` count in `ImportOutcome` and writes an `audit_events` row (`session.import`) with counts only.
  - Emits clickable thread links (`[title](noodlecup-thread://<id>)`) in parent summary events.
  - If any tool output or history was capped during import, records an honest note on the imported thread/output.
- **New endpoint:** `GET /api/threads/:id/subagents` returning `{ parent, subagents }` via `repos.threads.listSubagentsWithCounts(id)`.
- **`GET /api/threads/:id/events`:** Accepts optional `limit` query param (default preserved for compatibility; safely capped) so large threads can load cleanly without hiding imported history.

#### C. Large-Thread Safety & First-Class Subagents UI (`apps/console`)
- **Pure helpers:**
  - `apps/console/src/lib/subagents.ts` (+ `subagents.test.ts`): tree/ordered list building, status counts (`running` / `idle` / `error`), safe `forkSourceLabel`.
  - `apps/console/src/lib/timelineWindow.ts` (+ `timelineWindow.test.ts`): default window size (`200`), `sliceTimelineWindow(items, visibleCount)` returning `{ visible, remainingCount }`.
- **`Timeline.tsx`:** Windowed rendering (latest 200 display items by default) with a **`Show earlier events (N remaining)`** button at the top. Auto-expands window if search jumps to an earlier hit. Clickable `noodlecup-thread://<id>` links (and legacy `- Title (<uuid>)` cloned-subagent summary lines) navigate directly to the child thread.
- **`ThreadSubagentsPanel.tsx`:** Reusable, token-clean 3-tone OKLCH zinc component rendered right above the timeline:
  - When viewing a **parent thread with subagents**: compact collapsible **Subagents** header bar with total count, status counts/dots, and expandable cards (title, `ProviderIcon`, model, status badge, event count, one-click **Open**).
  - When viewing a **subagent thread**: clean **Back to parent: `<parent title>`** breadcrumb bar.
- **`App.tsx`:** Wraps the thread workspace (`ThreadSubagentsPanel` + `Timeline`) in `BlockErrorBoundary` keyed by `activeThreadId`. Passes `onOpenThread` into `SettingsView` → `ThreadsSection` → `ThreadImportSection`.
- **`ThreadImportSection.tsx` & `Sidebar.tsx`:** Shows `"Importing root + N subagents…"`, honest `backfilledSubagents` count in summary, and a one-click **`Open imported thread`** button that navigates to the parent thread and expands its project group in the sidebar.

## 7. Addendum — Recursive Subagent Tree UI & Right Panel `Subagents` Tab

### 7.1 Goals
1. Replace the flat 2-column card grid in `ThreadSubagentsPanel` with a real **recursive collapsible tree** (IDE/git-style hairline connector guides) shared by every subagent surface.
2. Add a **`Subagents` tab in the Right Panel** that lists all subagents of the active thread as that tree and opens any clicked subagent thread **directly inside the Right Panel** (main workspace stays on the parent thread).

### 7.2 Pure Helpers (`apps/console/src/lib/subagents.ts` + `subagents.test.ts`)
- **`buildSubagentTree(subagents): SubagentTreeNode[]`** — nodes carry `{ item, children, descendantCount, hasChildren }`. Deterministic sibling ordering by `updatedAt` ascending with insertion-index tiebreak; orphans (missing/self `parentThreadId`) render as top-level roots; cycle-guarded via a `visited` set (cycle members are promoted to top level instead of recursing forever); duplicate ids dedupe to the first occurrence.
- **`flattenVisibleSubagentTree(nodes, collapsedIds): SubagentTreeRow[]`** — depth-first flat rows `{ node, depth, isLast, ancestorContinues }` where `ancestorContinues[i]` (length === depth) says whether the ancestor at level `i` still has visible rows below this row — this drives crisp vertical/elbow connector cells with zero fragile CSS hacks. Collapsed nodes hide their whole subtree.
- **`collectSubagentTreeExpandableIds(nodes)`** — every node id that has children (for Expand all / Collapse all).
- `orderSubagentTree`, `countSubagentsByStatus`, `subagentForkSourceLabel`, `parseThreadLinkHref`, `linkifyThreadReferences` stay backwards-compatible.

### 7.3 Shared Tree Component (`apps/console/src/components/SubagentTree.tsx`)
- One reusable `<SubagentTree />` used by BOTH `ThreadSubagentsPanel` and the Right Panel `SubagentsTab`. Per-row: hairline guide cells (`bg-[var(--border-hairline)]` 1px spans driven by `ancestorContinues`), an L/T elbow (`isLast`), a chevron expand/collapse button **only** on nodes with children (`aria-expanded`), plus Expand all / Collapse all when any node has children.
- Row content is strictly data-driven from the API summary: pulsing status dot (`--success` running / `--destructive` error / `--subtle-foreground` idle), `ProviderIcon`, truncated title, mono event count, optional model + fork provenance badge. Row click selects/opens; selected row highlights with `--surface-selected`; buttons keep focus rings and keyboard semantics.
- Optional per-row **Open full view** action (promote to the main workspace) supplied by the caller.

### 7.4 `ThreadSubagentsPanel` (main view)
- Keeps the Back-to-parent breadcrumb and collapsible header (status counts), but renders the shared tree instead of cards. Row click opens the subagent inside the Right Panel `Subagents` tab via the new `onOpenInPanel` prop (falls back to `onOpenThread` when absent); the per-row full-view button still promotes it to the main workspace in one click.

### 7.5 Right Panel `Subagents` Tab
- `"subagents"` added to `RightPanelTabKind` (`rightPanelPrefs.ts`, round-trip covered in its test) with label `Subagents` + `GitBranch` icon in `RightPanel` (`+ New Tab` menu and tab bar). The focused subagent thread persists on the tab record as `threadId`.
- **`SubagentsTab.tsx`**: fetches `api.threadSubagents(thread.id)` (refetch on thread change + Refresh) and merges live status/`updatedAt`/provenance from `deps.threads`; tree mode (default) shows status-count chips + Refresh + `<SubagentTree />`; clicking any node switches to **in-panel thread detail**: `← Subagents` back button, title, status badge, provider icon, model, fork chip, **Open full view**, and the subagent thread rendered by **reusing `ParallelChatTab`** (it already drives live `Timeline` + `Composer` + WS streaming for any thread id through `useThreadSession` — zero duplicated chat UI). Empty states: no active thread → "Select a thread to view its subagents."; zero subagents → "No subagents for this thread.".
- `RightPanelDeps` gains optional `openThread` (promote to main workspace) and `openSubagentInPanel` (open/focus the panel Subagents tab with a given subagent loaded). The shell implements `openSubagentInPanel` by ensuring the panel is open, creating/activating the `subagents` tab, and recording the focused thread id. Timeline `noodlecup-thread://` links keep their existing main-workspace navigation (blueprint §6.2C); the new helpers are the panel-side path for tree rows and future callers.

### 7.6 `Sidebar.tsx` consistency
- Nested subagent rows: childless nodes get a chevron-sized spacer so siblings align; the per-level vertical guide (`border-[var(--border-hairline)]`) is offset (`ml-2`) to start under the chevron center, replacing the compounded per-depth padding hack. Per-node collapse/expand and the active-chain auto-expand are unchanged.

## 8. Addendum — Lossless Thread Import (Verified Data-Loss Audit & Repair)

Status: **In progress on branch `t3/fix-lossless-thread-import-bb-t3-code`**

### 8.1 Verified Root Causes of Missing Events
1. **Partial `bb` import was never repaired.** The already-imported Noodlecup thread for `bb` `thr_py3i8kdrkf` (`bea3efa7-8ad9-4a24-b7fc-10226a924f9e`) contains only 2,517 imported source events (cut off around source sequence ~7,408, max source `createdAt` `1797105776968`) plus 1 subagent-summary event. `importSessions` treated any existing root as `skippedAlreadyImported` and only backfilled missing descendants — it never compared imported history against the source or repaired a truncated root.
2. **`bb` reader dropped most event types and item kinds.**
   - `iterateBbThreadEvents` only read `client/turn/requested`, `item/completed`, `turn/completed`, `provider/error`, silently discarding `system/error`, `system/thread/interrupted`, `provider/warning`, `thread/tokenUsage/updated`, `thread/contextWindowUsage/updated`, `thread/compacted`, `system/interaction/lifecycle`, `client/turn/rejected`, `system/operation`, and all streaming item kinds.
   - `bb-parser` only mapped `agentMessage`, `reasoning`, `commandExecution`, `toolCall`, `fileChange`, `fileRead`, `search`; it dropped `imageView`, `webFetch`, `planSteps`, `delegation`, `contextCompaction`, and unknown future kinds.
   - `bb` `retained_event_outputs` overrides (full `changes` diffs and `result` payloads that the source deliberately truncated in `events.data`) were never read, so large diffs/results were permanently lost.
   - Tool inputs (`command`, `cwd`, `fileChange` changes/diffs, `fileRead` paths, `toolCall` arguments, `search` query/path) were not persisted in `tool_call` events; `fileRead`/`fileChange` produced no `tool_result`.
   - `thread/tokenUsage/updated` carries cumulative totals; dropping it lost all usage for `bb` threads.
   - Streaming delta-only items (12 items globally) have no `item/completed`; their text was lost.
3. **`T3 Code` reader/parser dropped event categories and real timestamps/IDs.**
   - `readT3ThreadTurnItems` assumed `started_at`/`completed_at` columns that do not exist in the live schema; real timestamps live in `payload_json.startedAt`/`completedAt`, and item IDs in `payload_json.id` (rows are keyed by `turn_item_id`). It also substituted `item_<rowid>` instead of the real `turn_item_id`.
   - The parser only mapped `reasoning`, `dynamic_tool`, `command_execution`, `file_change`; it dropped `user_message`, `assistant_message`, `notification`, `file_search`, `todo_list`, `checkpoint`, `subagent`, `error`, `system_notice`, `handoff`, `compaction`, `user_input_request`, `run_interrupt_request`, `run_interrupt_result`. Messages and turn items duplicated the same user/assistant/notification content and were not reconciled.
   - Tool inputs/outputs/diffs/errors for all tool-like kinds were mostly dropped.
4. **Other sources were also lossy.**
   - `Pi`: only `user`/`assistant` message text became turns; `system`, `thinking` parts (real Pi shape `{ type: 'thinking', thinking }`), `toolCall` arguments, `toolResult` errors/names, `compaction`, `custom_message`, and other real line types were dropped or collapsed.
   - `OpenCode`: only `user`/`assistant` messages were read; `system`, `compaction`, `synthetic`, `idle`, `model-switched` messages and `reasoning`/tool input/output/error parts were dropped.
   - `Antigravity`: only `USER_INPUT` and `PLANNER_RESPONSE` became events; `GENERIC`, `SYSTEM_MESSAGE`, `EPHEMERAL_MESSAGE`, `CHECKPOINT`, `CONVERSATION_HISTORY`, `LIST_DIRECTORY`, `VIEW_FILE`, `CODE_ACTION`, `GREP_SEARCH`, and `ERROR_MESSAGE` lines were dropped.
5. **Aggressive 16 KB cap and non-idempotent truncation.** `MAX_IMPORTED_TOOL_OUTPUT_CHARS = 16_384` truncated legitimate large diffs/tool outputs; `truncateWithMarker` double-truncated already-marked text (e.g. repeated re-syncs).
6. **No atomic re-sync path.** Existing imported threads had no way to compare/replace only their imported portion without touching post-import live activity or subagent summary links.

### 8.2 Design — Lossless Event Stream + Atomic Non-Destructive Repair
- **Additive optional lossless stream:** `ParsedExternalSession.events?: ParsedEvent[]` where `ParsedEvent = { event: NormalizedEvent; createdAt: number | null }`. Keep `messages` for previews/backward compatibility and existing usage-scan callers. The importer prefers `events` (chronological, one normalized event per source fact) and falls back to `messagesToEvents()` for legacy parsers.
- **Preserve all content honestly within existing domain schema:**
  - `NormalizedEventSchema` stays unchanged (zero fake schema fields, zero compaction-summary leakage in `compaction` rows). Content that has no typed field is still preserved via `tool_call.input`, `tool_result.output`/`error`, message text with explicit `[System notice]`/`[Compaction summary]` prefix where needed, and rich structured JSON in tool inputs/outputs.
  - Extend `ImportedToolCall` with optional `input?: unknown`, `error?: string`, `isError?: boolean`; keep `messages` tool shapes backwards-compatible for existing exact tests.
  - All text surfaces (`text`, thinking, message, tool `name`/`input`/`output`/`error`, notice text) pass through `redactSecrets(...)` recursively before persistence; tool-call IDs remain stable and matching.
- **Raised caps with explicit markers:** `MAX_IMPORTED_TOOL_OUTPUT_CHARS = 131_072`; `MAX_RAW_EVENT_JSON_CHARS = 262_144`. `truncateWithMarker` becomes idempotent (detects a trailing `\n… [truncated N chars]` marker and never re-marks already-truncated text). Oversized fields are capped field-by-field (preserving valid JSON) rather than dropping the whole event; retained outputs are never capped silently.
- **`bb` reader/parser:**
  - Read `retained_event_outputs` (`event_id`, `output_path`, `value`, `expires_at`) when the table exists, attaching `retainedOutputs?: Record<string, string>` to rows; parser prefers retained `changes`/`result` over truncated embedded values.
  - Include all conversation/tool/error/usage/interaction/lifecycle event types; still skip raw SDK wire noise (`provider/unhandled`), acks, and non-conversation metadata updates.
  - Map every known `item/completed` kind (`agentMessage`, `reasoning`, `commandExecution`, `toolCall`, `fileChange`, `fileRead`, `imageView`, `search`, `webFetch`, `planSteps`, `delegation`, `contextCompaction`, unknown) to faithful events; preserve command/path/arguments/diff/output/error/status.
  - Map `system/error`, `system/thread/interrupted`, `provider/error`, `provider/warning`, `client/turn/rejected` to `error`; `turn/completed` completed → `status idle`, failed → `error`; `thread/compacted` (and `contextCompaction` item) → `compaction`; `thread/tokenUsage/updated` cumulative totals → per-provider delta `usage` events (real fields only, cost omitted); `thread/contextWindowUsage/updated` → `context_usage`; `system/interaction/lifecycle` → `permission_request`/`permission_response` plus formatted user-answer `user_message` when a user question is resolved; `system/operation` → `error` for failed or `assistant_message` with `[System operation]` prefix otherwise.
  - Buffer streaming deltas (`item/reasoning/textDelta`, `item/agentMessage/delta`, `item/commandExecution/outputDelta`) as fallback content only for items that never got `item/completed` (preventing duplicate text), emitted without dropping anything.
- **`T3 Code` reader/parser:**
  - Reader selects real `turn_item_id` and `type`, falls back to payload `id`/`type`, and parses timestamps from real columns when present or payload `startedAt`/`completedAt`/`updatedAt`.
  - Emit chronological events from turn items (ordinal order preserved) covering every real type; reconcile `orchestration_v2_projection_messages` against `user_message`/`assistant_message`/`notification` items by payload `messageId` or encoded `turn-item:message:` id so each content appears once, emitting only unmatched message rows as fallback.
  - Preserve tool inputs/outputs/diffs/errors/statuses; `reasoning` → `thinking`; `compaction` → `compaction` + preserved summary text where needed; `handoff` → `handoff`; `error`/`system_notice` → `error`; `subagent`/`todo_list`/`checkpoint`/`user_input_request`/`run_interrupt_*` → tool call/result pairs preserving payloads.
- **`Pi`, `OpenCode`, `Antigravity` parsers:** emit chronological event streams covering messages, thinking, tool calls (with arguments), tool results (with output/error), real usage, compaction/system/custom/tool/error line types while preserving existing `messages` outputs and usage-scan behavior exactly.
- **Atomic repair/re-sync (`packages/db` + importer):**
  - Export deterministic fingerprint helper over `{ createdAt, event }` plus `ThreadEventsRepository.fingerprintImportedEvents(threadId, cutoff)` (streaming SQL rows) and `replaceImportedEvents(threadId, actorId, importedEvents, preservedRows)` in one `BEGIN IMMEDIATE`/`COMMIT`.
  - On re-import of an existing thread, parse fresh lossless events, compute the expected imported batch, and compare against the existing imported portion (excluding post-import live events with `created_at > importedAt` and excluding the importer's `Cloned`/`Backfilled N subagent threads…` summary events). If the fingerprint differs, atomically replace only the imported portion: renumber `seq` from 1 with all fresh imported events first, then append preserved rows (live post-import events + subagent summary links) with their original `actor_id`, `type`, `payload_json`, `created_at`; preserve thread `id`, `parentThreadId`, `forkSourceJson`, project/profile, and links. Re-sync is idempotent: after repair, the next import reports zero repairs.
  - New honest `ImportOutcome` fields `repairedImports` and `repairedEvents`, surfaced through `POST /api/sessions/import` response/audit and optional console summary/refresh.
- **No migrations, zero SQL outside `packages/db/`, zero changes to theme/prefs/settings UI primitives.**

### 8.3 Verification Gates
1. Synthetic fixture tests in `packages/db/src/external-session-reader.test.ts`: raised cap + idempotent marker (fixture exceeds new raw cap), `retained_event_outputs` read, real T3 schema columns/IDs/payload timestamps, SHA-256 read-only checks unchanged, atomic replace/fingerprint behavior.
2. Parser tests for `bb`, `t3`, `pi`, `antigravity`, plus OpenCode coverage and `importer.test.ts`: every real type mapped, counts/order/caps/redaction, partial-thread repair without touching post-import live events or subagent summary links, idempotent re-import.
3. Read-only dry-run against real `~/.bb/bb.db` (`thr_py3i8kdrkf`) comparing before/after per-type counts (never mutating `~/.noodlecup/noodlecup.db`); source SHA-256 unchanged.
4. `pnpm -r build`, `pnpm -r typecheck`, `pnpm test` all green; static audit for hardcoded colors, native `<select>`, `window.confirm`, SQL outside `packages/db/`; commit cleanly on branch `t3/fix-lossless-thread-import-bb-t3-code`.

## 9. Addendum — Non-Blocking Subagent Sync & Adaptive Lazy Response/Loop Loading

### Root Causes Diagnosed (Live Read-Only Inspection)
1. **Sync subagents stalls the event loop:** On `thr_py3i8kdrkf` (7,373 raw events + 9 subagents totaling 92,837 raw events), `repairExistingThread()` ran `loadParsed()`, `buildImportedBatch()` (synchronous `redactNormalizedEvent()` loop), `fingerprintImportedEvents()`, and `replaceImportedEvents()` without yielding for the root and every already-imported child. `replaceImportedEvents()` also recomputed the fresh batch SHA-256 fingerprint twice, `scanLocalSessions()` scanned 419 sessions synchronously, and repeated **Sync subagents** clicks could run overlapping imports.
2. **Full-history eager load spikes renderer memory:** `useWorkspace` and `useThreadSession` loaded `GET /api/threads/:id/events?afterSeq=0` (1,000+ raw events, multi-MB on imported subagents such as `33566eb4` at 9.5 MB / 3,640 events) into JS memory and folded everything at once, driving the desktop renderer to ~587 MB RAM and sustained CPU usage even though `Timeline` only displayed the latest 200 items.

### Design
- **Non-blocking, deduplicated `importSessions` & `scanLocalSessionsAsync`:**
  - `packages/db/src/repositories.ts`: `replaceImportedEvents()` accepts optional `precomputedFreshFingerprint?: string`.
  - `apps/server/src/runtime/session-import/importer.ts`: `buildImportedBatchAsync()` yields every 250 events; `repairExistingThread()` is async with yields before `loadParsed`, redaction, and DB compare/replace; yields before root load and every child; `scanLocalSessionsAsync()` yields between Pi/Antigravity files (every 10 files) and sources.
  - `apps/server/src/app.ts`: `GET /api/sessions/import/scan` awaits `scanLocalSessionsAsync()`; `POST /api/sessions/import` guards against duplicate concurrent runs per `{source}:{id}` (`409 Conflict`).
  - `apps/console/src/components/settings/threads/ThreadImportSection.tsx`: per-row `syncingKey` prevents duplicate clicks and skips unnecessary full re-scan when nothing changed (`imported === 0 && backfilledSubagents === 0 && repairedImports === 0`).
- **Adaptive backward-cursor lazy loading (`packages/db`, `apps/server`, `apps/console`):**
  - `threadEvents.listTailByResponses(threadId, opts)` walks backward from `beforeSeq` in indexed 64-row chunks (`WHERE thread_id=? AND seq<? ORDER BY seq DESC LIMIT 64`). Targets up to `maxResponses = 3` latest responses within `maxBytes = 512 KB` and `maxEvents = 240`. When a single response exceeds budget, switches to `mode: "single_loop"` and stops cleanly at a tool/thinking loop boundary (always guaranteeing ≥1 event of forward progress). Returns ascending `events`, `hasMore`, `oldestSeq`, `newestSeq`, `totalCount`, `loadedResponses`, `loadedBytes`, and `mode`.
  - `GET /api/threads/:id/events`: unchanged raw array when `lazy` is absent; returns `ThreadEventsPage` when `lazy=1` is passed.
  - `api.eventsPage()`, `lib/timelineWindow.ts` (`mergeOlderEventPage`, `formatLazyContextNotice`), `useThreadSession.ts`, `useWorkspace.ts`, `Timeline.tsx`, and `ParallelChatTab.tsx`: initial load fetches ≤3 latest responses (or 1 loop if too large), steps `maxResponses: 1` when in `single_loop` mode, preserves live WS append via `lastSeqRef`, and leaves `App.tsx` untouched for zero overlap with parallel icon-themes work.

## 10. Addendum — Scroll-Driven Earlier History Loading (No Load Button)

### Changes
- Removed the manual **"Load earlier responses"** and **"Show earlier events"** buttons from `apps/console/src/components/Timeline.tsx`.
- Added pure helpers in `apps/console/src/lib/timelineWindow.ts` (+ unit tests):
  - `shouldAutoLoadEarlier(...)`: triggers `"local"` (expand `windowSize` when `hiddenCount > 0`) or `"server"` (call `onLoadEarlier()` when `hasMoreEarlier`) after initial scroll completes and the user scrolls near the top (`scrollTop <= 160px`), guarding against duplicate in-flight loads.
  - `computePrependScrollTop(...)`: preserves viewport scroll anchor across prepended history (`nextScrollHeight - prevScrollHeight + prevScrollTop`).
- `Timeline.tsx` triggers auto-load on `onScroll` (overflowing threads) and upward `onWheel` at the top edge (handles short initial pages gracefully), anchors scroll position inside `useLayoutEffect`, and renders only a quiet loading spinner while fetching (zero buttons).
