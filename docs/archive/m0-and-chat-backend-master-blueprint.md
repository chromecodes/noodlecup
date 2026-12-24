# Noodlecup Master Blueprint A — M0 Orchestration Core & Chat Backend (DeepSeek)

**Status:** Approved for execution (Track A — **backend / domain / db / bridges / server ONLY**)
**Parallel partner:** Track B (`docs/chat-ui-upgrades-master-blueprint.md`, `acp-grok / qwen/qwen4-35b-a3b`) owns `apps/console/**`.
**Sources:** `docs/m0-blueprint.md` (§1–§10), `research/t3code-orchestration.md`, `packages/db/src/migrations.ts` (last migration = `MIGRATION_004_SQL`).

---

## 1. Strict Scope Boundary (ZERO Overlap with Track B)

### Allowed files
- `packages/domain/src/**` (schemas, types, config defaults, event contracts)
- `packages/db/src/**` (`schema.ts`, `migrations.ts` adding `MIGRATION_005_SQL`, `client.ts`, `repositories.ts`, `db.test.ts`)
- `packages/bridges/src/**` (real token/cost usage parsing where emitted, attachment/image pass-through seam, MCP config wiring, `bridges.test.ts`)
- `apps/server/src/**` (new `src/runtime/orchestration/*`, new runtime helpers for attachments/skills/files/git-write, REST + WS routes in `app.ts`, tests)
- `pnpm-lock.yaml` (only if strictly needed; prefer zero new deps — use Node built-ins + existing deps!)

### Forbidden files (owned by Track B or unrelated)
- `apps/console/**` (DO NOT TOUCH)
- `apps/desktop/**`, `apps/web/**`, `apps/extension/**`, `packages/browser/**` (DO NOT TOUCH)
- `docs/**`, `pitch/**`, `research/**`, `README.md` (DO NOT TOUCH)
- Never push, never merge into `main`, never touch `mobile` or `e4d1c47`.

---

## 2. Hard Invariants (Must Hold Everywhere)

1. **Zero SQL outside `packages/db/`.** Drizzle table defs in `schema.ts`, idempotent `CREATE TABLE IF NOT EXISTS` in `MIGRATION_005_SQL`, synchronous `node:sqlite` prepared statements in `repositories.ts`.
2. **Never rewrite `MIGRATION_001_SQL`..`MIGRATION_004_SQL`.** Append `MIGRATION_005_SQL` and wire it into `client.ts` idempotently.
3. **Every durable entity carries `actorId`** (local default `"local-user"` when unauthenticated).
4. **Zero raw secrets in SQLite, logs, or API responses.**
5. **Honest metrics:** if a harness bridge does not emit token counts or cost, store/return `null` — **never fabricate or estimate fake usage inside `/api/threads/:id/stats`**.
6. **Git safety:** always `spawn("git", args, { cwd })` (never shell interpolation). Never `--force`, never `reset --hard`, never auto-push to remote.

---

## 3. Shared HTTP / WS Contract (Matched 1:1 by Track B)

Track B (`apps/console/**`) calls these exact routes and gracefully handles `404`/`501` until merged. **Implement every route below with Zod validation and consistent `{ statusCode, error }` errors.**

### 3.1 M0 Orchestration Routes
| Method | Path | Request / Response |
|---|---|---|
| GET | `/api/tickets?projectId=&status=` | `TicketRecord[]` |
| POST | `/api/tickets` | `{ projectId, task, type, size?, effort?, etaMinutes?, criteria?, scope?, parentTicketId?, workspaceMode? }` → `201 TicketRecord` |
| GET | `/api/tickets/:id` | `{ ticket: TicketRecord, steps: TicketStepRecord[], locks: FileLockRecord[], handovers: HandoverRecord[] }` |
| PATCH | `/api/tickets/:id` | `{ status?, outcome?, blockers?, scope?, criteria? }` → `TicketRecord` |
| POST | `/api/tickets/:id/run` | Starts/resumes the stateless orchestrator loop for this ticket (returns updated `TicketRecord`, non-blocking execution) |
| POST | `/api/tickets/:id/worktree-handoff` | Promotes ticket from `shared` → `worktree` via `worktree-handoff.ts` (`400` for non-git or doc/research ticket) |
| GET | `/api/locks?projectId=` | `FileLockRecord[]` |
| POST | `/api/locks/:id/force-release` | Releases lock + records `lock_force_released` step |
| GET | `/api/handovers?projectId=&status=` | `HandoverRecord[]` |
| POST | `/api/handovers/:id/resolve` | `{ decision: "apply" \| "reject", resolvedContent? }` → applies or rejects pending conflict |
| GET | `/api/threads/:id/checkpoints` | `CheckpointRecord[]` (`{ ref, turn, treeHash, createdAt }`) |
| POST | `/api/threads/:id/checkpoints/:turn/restore` | Restores working tree from checkpoint ref (only when no conflicting active lock; `409` if locked) |
| GET | `/api/projects/:id/git/conflicts` | `{ pairs: Array<{ threadA?: string; branchA: string; threadB?: string; branchB: string; files: string[] }> }` (via read-only `git merge-tree --write-tree`) |

### 3.2 Chat P0/P1/P2 Backend Routes
| Method | Path | Request / Response |
|---|---|---|
| POST | `/api/threads/:id/attachments` | JSON `{ name, mimeType, dataBase64 }` (max 10 MB, allowlist image/*, text/*, application/pdf, application/json) → `201 { id, name, mimeType, size, kind: "image" \| "file", url: "/api/threads/:id/attachments/<id>" }` |
| GET | `/api/threads/:id/attachments` | `AttachmentRecord[]` |
| GET | `/api/threads/:id/attachments/:attId` | Streams stored file with safe `Content-Type` + `X-Content-Type-Options: nosniff` (traversal-safe) |
| GET | `/api/threads/:id/stats` | Aggregates **real** persisted `usage` events from `thread_events` (null fields remain `null` if none emitted — zero fabrication!) |
| GET | `/api/skills?projectId=` | Scans `<projectRoot>/{.agents,.claude,.pi,.opencode}/skills/**/SKILL.md` + `~/.agents/skills/**/SKILL.md` (read-only, parses YAML frontmatter `name`, `description`, `path`, skips unreadable/symlink escape) → `SkillRecord[]` |
| GET | `/api/prompts` | `SavedPromptRecord[]` |
| POST | `/api/prompts` | `{ title, content }` → `201 SavedPromptRecord` |
| PATCH | `/api/prompts/:id` | `{ title?, content? }` → `SavedPromptRecord` |
| DELETE | `/api/prompts/:id` | `204` |
| GET | `/api/threads/:id/queue` | `QueuedMessageRecord[]` |
| POST | `/api/threads/:id/queue` | `{ text, attachmentIds? }` → `201 QueuedMessageRecord` |
| DELETE | `/api/threads/:id/queue/:itemId` | `204` |
| POST | `/api/threads/:id/messages/retry` | `{ upToSeq? }` → re-dispatches the last failed user turn (clean `409` if thread busy) |
| GET | `/api/threads/:id/export?format=md\|json` | Downloads clean transcript with `Content-Disposition: attachment` |
| GET | `/api/projects/:id/files?q=&limit=100` | Bounded relative file path index (respects skip list: `.git`, `node_modules`, `dist`, `release`, `.next`; returns `{ files: string[], truncated: boolean }`) |
| POST | `/api/projects/:id/git/stage` | `{ paths?: string[]; all?: boolean }` → updated `GitStatus` |
| POST | `/api/projects/:id/git/unstage` | `{ paths?: string[]; all?: boolean }` → updated `GitStatus` |
| POST | `/api/projects/:id/git/commit` | `{ message: string }` (non-empty trimmed, rejects if nothing staged with `400`) → `{ hash, message, status }` |
| POST | `/api/projects/:id/git/push` | `{ remote?: string; branch?: string }` (plain `git push`, **NO `--force`**; returns `{ ok, remote, branch, output }` or `409`/`502` with clear message) |

### 3.3 Additional `/ws` Server → Client Events
- `{ type: "ticket_updated", ticket }`
- `{ type: "lock_updated", projectId, locks }`
- `{ type: "handover_updated", handover }`
- `{ type: "conflicts_updated", projectId, pairs }`
- `{ type: "git_diff_changed", projectId }` (debounced after turn tool edits / writes)
- `{ type: "queue_updated", threadId, items }`

---

## 4. Database Schema — `MIGRATION_005_SQL` (`packages/db`)

Add Drizzle tables in `schema.ts`, SQL in `migrations.ts`, wire in `client.ts`, and add synchronous typed methods in `repositories.ts`:

1. **`tickets`** (permanent): `id PK`, `project_id`, `thread_id NULL`, `parent_ticket_id NULL`, `actor_id`, `task`, `type`, `size NULL`, `effort NULL`, `eta_minutes NULL`, `status` (`open|in_progress|verifying|blocked|done|failed`), `outcome NULL`, `criteria_json`, `scope NULL`, `blockers NULL`, `workspace_mode` (`shared|worktree`), `branch_name NULL`, `worktree_path NULL`, `attempt_count`, `lease_holder_id NULL`, `lease_expires_at NULL`, `created_at`, `updated_at`.
2. **`ticket_steps`** (permanent, append-only): `id PK`, `ticket_id FK`, `seq`, `actor_id`, `role`, `kind`, `summary`, `payload_json`, `created_at`, `UNIQUE(ticket_id, seq)`.
3. **`file_locks`** (crash-durable, deleted on release): `id PK`, `project_id`, `ticket_id FK`, `rel_path`, `holder_profile_id`, `base_blob_hash NULL`, `handover_ref NULL`, `lease_expires_at`, `acquired_at`, `updated_at`, `UNIQUE(project_id, rel_path)`.
4. **`handovers`** (crash-durable while pending): `id PK`, `project_id`, `ticket_id FK`, `rel_path`, `base_blob_hash NULL`, `handover_ref NULL`, `temp_content`, `merged_content NULL`, `status` (`pending|applied|conflict|rejected`), `conflict_summary NULL`, `actor_id`, `created_at`, `resolved_at NULL`.
5. **`prompts`** (saved reusable prompts): `id PK`, `actor_id`, `title`, `content`, `created_at`, `updated_at`.
6. **`thread_attachments`** (metadata only; bytes on disk under `<NOODLECUP_HOME>/attachments/<threadId>/`): `id PK`, `thread_id FK`, `actor_id`, `name`, `mime_type`, `size`, `kind`, `storage_name`, `created_at`.
7. **`thread_queue`** (persisted follow-up messages while streaming): `id PK`, `thread_id FK`, `actor_id`, `text`, `attachment_ids_json`, `position`, `created_at`.

Include unit tests in `packages/db/src/db.test.ts`: atomic `file_locks` acquire/conflict, monotonic `ticket_steps.seq`, lease expiry lookup, `handovers` lifecycle, `prompts` CRUD, `thread_attachments` & `thread_queue` CRUD.

---

## 5. `apps/server/src/runtime/orchestration/` Architecture

Build clean, cohesive, single-responsibility modules (each with colocated `*.test.ts` using temp git repos & deterministic mocks — zero flakes!):

1. **`config.ts`** — `OrchestrationConfig` defaults (never hardcoded):
   - `leaseHeartbeatMs: 15_000`, `leaseMissedBeatsLimit: 2` (30s TTL)
   - `verificationMaxAttempts: 3`
   - `worktreePromoteOnHandovers: 3`, `worktreePromoteOnTouchedFiles: 8`
   - `handoverPruneAfterDays: 7`
   - `checkpointsEnabled: true`, `checkpointsKeepPerThread: 20`, `checkpointsMaxAgeDays: 14`
   - `conflictRadarEnabled: true`, `conflictRadarDebounceMs: 1500`
2. **`switch-engine.ts`** — atomic row-lock acquire/release/check via `repos.fileLocks`; captures base blob via `git hash-object -w` and pins `refs/noodlecup/handovers/<handoverId>` so `git gc` never drops an in-flight base; enforces single-lock-per-ticket rule to eliminate circular-wait deadlocks.
3. **`handover-engine.ts`** — writes contended temp copy, runs `git merge-file -p <ours> <base> <theirs>` (pure 3-way merge), applies automatically on exit code `0`, records `status: "conflict"` with conflict markers on exit code `> 0` (**never silent overwrite**), cleans up pinned handover ref on resolve.
4. **`diff-guard.ts`** — captures SHA-256 baseline hash map of workspace files before a turn; after turn completes, compares against disk, quarantines any uncoordinated modification to a locked file into a `handovers` row, and restores the locked file cleanly.
5. **`lease-watchdog.ts`** — interval timer (`15s` default) sweeping expired `file_locks` and `tickets` leases; force-releases expired locks, records `lease_timeout` in `ticket_steps`, marks ticket `blocked` (**never silent reassign**). Clean `stop()` for server shutdown.
6. **`checkpoint-service.ts`** — captures non-destructive turn snapshot trees under `refs/noodlecup/checkpoints/<threadId>/turn/<n>` (using a temp index file `GIT_INDEX_FILE` so the user's real index is never touched!), never pushes, lists checkpoints, restores cleanly, and prunes past `keepPerThread` / `maxAgeDays`.
7. **`worktree-handoff.ts`** — atomic `shared → worktree` escalation: rejects non-git / `docs` / `research` tickets; runs plain `git worktree add -b <branch> <path> HEAD`; copies ticket's scoped changes; releases its `file_locks`; updates `tickets.workspaceMode = "worktree"`, `branchName`, `worktreePath`.
8. **`conflict-radar.ts`** — read-only `git merge-tree --write-tree <refA> <refB>` across active worktrees/branches in a project, parses conflicting file paths cleanly, never modifies disk or index, debounced emit over WS `conflicts_updated`.
9. **`mcp-server.ts`** — standalone stdio MCP server entry exposing:
   - `lock_read`, `lock_acquire`, `lock_edit_temp`, `lock_release`
   - `delegate_task` (`task`, `profileId?`, `model?`, `projectId?`, `workspaceMode?`, `parentTicketId?`, `wait?`) — clean isolated prompt, explicit `projectId`/`workspaceMode` (avoids T3 Code's early inheritance pitfall!)
   - `worktree_handoff` (`ticketId`, `branchName?`)
   Uses JSON-RPC stdio cleanly without any extra heavyweight dependency.
10. **`orchestrator-loop.ts`** — stateless 1st-order loop driven strictly from `tickets` + `ticket_steps`:
    - `open` → create `plan` step → acquire/dispatch → `verifying` (run optional test command) → pass = `done` / fail = increment `attemptCount` and bounce up to `verificationMaxAttempts` (3), else `blocked` (human escalation).
    - `resumePending()` recovers cleanly after process restart using DB state alone.

---

## 6. Chat Backend Runtime Modules (`apps/server/src/runtime/`)

1. **`attachment-store.ts`** (+ test) — base64 decode, size cap (`10 MB`), MIME allowlist, CSPRNG filename under `<NOODLECUP_HOME>/attachments/<threadId>/`, realpath traversal guard, safe read/delete (also delete on thread deletion!). When sending a message with `attachmentIds`, append exact local file path + summary (and pass image metadata on `HarnessBridge` seam where supported) so agents can actually read uploaded files/images!
2. **`skill-scanner.ts`** (+ test) — scans allowlisted skill roots (`<projectRoot>/{.agents,.claude,.pi,.opencode}/skills`, `~/.agents/skills`), reads `SKILL.md` YAML frontmatter (`name`, `description`), guards against symlink escapes, skips missing dirs gracefully.
3. **`project-files.ts`** (+ test) — fast bounded directory walk (respects skip list, caps at `2000` indexed files, case-insensitive substring/fuzzy match for `?q=`).
4. **`git-info.ts`** (extend existing — **do NOT break existing tests!**) — add `stagePaths`, `unstagePaths`, `commitStaged`, `pushBranch` using safe `spawn("git", args, { cwd })`, NO `--force`.
5. **Bridge real usage seam (`packages/bridges`)** — inspect `pi`, `antigravity`, and `opencode` event parsing: whenever a bridge actually emits real `inputTokens`/`outputTokens`/`costUsd`, emit a typed `usage` thread event so `GET /api/threads/:id/stats` aggregates real numbers! Where a bridge emits nothing, emit nothing (stats stay `null`).

---

## 7. Verification Criteria (Mandatory Before Commit)

1. `pnpm -r build && pnpm -r typecheck && pnpm test` — ALL packages green, zero regressions!
2. Deterministic integration tests covering ALL 5 M0 daemon tests + §10 addendum tests:
   - Contended edit → temp-copy handover → clean `git merge-file` 3-way merge
   - Overlapping line conflict → surfaced conflict markers, zero silent overwrite
   - Rogue direct edit bypassing MCP → `diff-guard` quarantines & restores
   - Lease expiry → force-release + `lease_timeout` step + ticket `blocked`
   - Server/loop restart mid-ticket → full resume from SQLite
   - `checkpoint-service` creates hidden `refs/noodlecup/checkpoints/...`, leaves `refs/heads` & index untouched, prunes to `keepPerThread`
   - `worktree-handoff` promotes dirty shared-checkout ticket and releases `file_locks`
   - `conflict-radar` detects sibling-worktree overlap via `git merge-tree --write-tree` without touching disk
   - Attachment upload/download traversal guard + MIME/size rejection
   - Skill scanner parses valid `SKILL.md` frontmatter & blocks symlink escape
   - Git stage/unstage/commit/push tests on temp git repo (no `--force`)
   - Real `usage` aggregation returns real sums when emitted and `null` when absent
3. `git grep -n "SELECT \|INSERT \|UPDATE \|DELETE " -- ':!packages/db/**' ':!*.test.ts' ':!*.md' ':!apps/console/**'` → zero SQL outside `packages/db/`.
4. Clean commit on worktree branch (`git status --short` empty). Do NOT push or merge.
