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
