# BB & T3 Code Thread-Tree Fork Importer — Blueprint

Status: **Planned (waiting for `Settings → Threads` runtime merge to avoid file overlap)**  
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
