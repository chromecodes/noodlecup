# Old Session Importer — Blueprint

Scan, preview, and safely import existing local chat/coding sessions from **Pi**,
**OpenCode**, and **Antigravity** into Noodlecup threads (`threads` +
`thread_events`). Read-only against every external store, 100% idempotent,
zero secret leakage.

## 1. Verified on-disk formats (inspected read-only on this host)

### 1.1 Pi — `~/.pi/agent/sessions/<encoded-cwd>/*.jsonl`

- One JSONL file per session; filename `<ISO-timestamp>_<sessionId>.jsonl`.
- Line types observed: `session` (header: `{ type, version, id, timestamp, cwd }`),
  `model_change` (`{ provider, modelId }`), `thinking_level_change`, and
  `message` (`{ id, parentId, timestamp, message }`).
- `message` roles observed: `user`, `assistant`, `toolResult`, `system`.
  - Content parts: `{ type: "text" | "thinking" | "toolCall" | ... }`.
  - Assistant messages carry `provider`, `model` (string), `stopReason`,
    `responseId`, and **real** `usage`:
    `{ input, output, cacheRead, cacheWrite, reasoning, totalTokens,
       cost: { input, output, cacheRead, cacheWrite, total } }`.
- Timestamps are ISO-8601 strings → convert to epoch ms; `null` when absent.
- Session id: header `id` field (fallback: filename stem after the timestamp).

### 1.2 OpenCode — `~/.local/share/opencode/opencode.db` (SQLite, ~127 MB)

Schema (verified via read-only `sqlite_master` dump):

- `session_v2(id PK, project_id, directory, title, version, cost REAL,
  tokens_input, tokens_output, tokens_reasoning, tokens_cache_read,
  tokens_cache_write, model, time_created, time_updated, ...)` — 76 rows on
  this host. Time columns are epoch **milliseconds**.
- `session_message(id PK, session_id, type, seq, time_created, time_updated,
  data JSON)` — `type ∈ { user, assistant, idle, model-switched, system,
  synthetic }`.
  - `user` data: `{ time, text, files, agents }`.
  - `assistant` data: `{ time:{created,firstToken,streamed,completed}, agent,
    model:{id,providerID,variant}, content:[], finish, cost,
    tokens:{input,output,reasoning,cache:{read,write}} }`.
- `session_part(message_id, ordinal, session_id, type, call_id, time_created,
  time_updated, data JSON)` — `type ∈ { reasoning, text, tool }`;
  tool parts: `{ type, id, name, executed, state, time }`.

Only `session_v2`, `session_message`, `session_part` are read. Everything is
opened with `node:sqlite` `DatabaseSync(path, { readOnly: true })` after an
`existsSync` guard — no writes, no WAL changes, no schema mutation. Schema
differences (missing tables/columns) degrade to an honest empty result, never
a crash.

### 1.3 Antigravity — `transcript.jsonl`

Locations scanned (both, plus any future `antigravity-acp` mirrors):

- `~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl`
- `~/.t3/userdata/providers/antigravity/*/antigravity-acp/brain/<uuid>/.system_generated/logs/transcript.jsonl`

Line shape (verified):

```
{ step_index, source, type, status, created_at (ISO), content (string),
  model?, input_tokens?, cache_read_tokens?, output_tokens? }
```

Observed types: `USER_INPUT` (content wrapped in `<USER_REQUEST>` tags plus
an `<ADDITIONAL_METADATA>` block — the wrapper is stripped, metadata kept out
of titles), `PLANNER_RESPONSE` (assistant text + real token counts). Unknown
`type` values are skipped gracefully (never crash on `truncated_fields` or
malformed lines — bad lines are skipped, counted, and reported honestly).

`~/.gemini/antigravity-cli/conversations/*.db` holds CLI conversations in
SQLite; deliberately **out of scope** for this importer (honest scope note,
no half-supported source).

## 2. Deduplication strategy (zero migrations)

- Deterministic import key per external session: `import:<source>:<externalId>`
  (e.g. `import:pi:019fb032-...`, `import:opencode:ses_...`,
  `import:antigravity:<brain-uuid>`).
- Stored in the existing `threads.harness_session_id` column (no schema
  change). Scan marks `alreadyImported: true` when a thread with that key
  exists; import re-checks inside the same transaction path and **skips**
  (idempotent re-import).
- Additionally upsert `thread_sessions (thread_id, profile_id,
  harness_session_id)` for the target profile so resume-compat seams see the
  mapping. The `import:` prefix makes the value obviously non-resumable —
  bridges never mistake it for a live session id.
- New repository methods (minimal, localized in `packages/db`):
  `ThreadsRepository.findByHarnessSessionId(key)` and
  `ThreadsRepository.createImported({...})` which inserts with real source
  `createdAt`/`updatedAt` and `lastReadAt = updatedAt` (imported history must
  not raise unread badges).

## 3. Safety & security invariants

1. **Read-only externals:** Pi/Antigravity files opened `r` only; OpenCode DB
   opened `{ readOnly: true }`. No file in `~/.pi`, `~/.local/share/opencode`,
   or `~/.gemini` is ever written, deleted, or WAL-modified by this feature.
2. **Never touch credential stores:** `auth.json`, `mcp-auth.json`,
   `credentials`, `account*`, `kv`, `env_secret` tables and similar are never
   opened, queried, or copied.
3. **Secret redaction:** every imported text (user/assistant/thinking/tool
   output) passes through `redactSecrets()` from
   `apps/server/src/security/redact.ts` before persistence. Audit-log entries
   carry counts only — never message bodies.
4. **Honest metrics:** `usage` events are emitted ONLY when the source carried
   real token/cost numbers; everything missing stays `null`. No fabricated
   timestamps, token counts, or costs anywhere (AGENTS.md Rule 5).
5. **Path containment:** HTTP callers only pass `{ source, id }`. The server
   re-resolves the id inside the allowlisted source roots
   (`~/.pi/agent/sessions`, the OpenCode db path, the two Antigravity brain
   roots) and rejects anything that escapes them (including `..`, absolute
   paths, symlinks out of the root).
6. **Zero SQL outside `packages/db/`:** the OpenCode SQLite reader and the two
   new thread repository methods live in `packages/db`; the importer engine
   only calls repository methods.

## 4. API contracts

### `GET /api/sessions/import/scan?source=all|pi|opencode|antigravity&limit=200`

```json
{
  "sources": {
    "pi":          { "available": true,  "root": "~/.pi/agent/sessions", "sessionCount": 37, "error": null },
    "opencode":    { "available": true,  "root": "~/.local/share/opencode/opencode.db", "sessionCount": 76, "error": null },
    "antigravity": { "available": false, "root": null, "sessionCount": 0, "error": null }
  },
  "sessions": [
    { "source": "pi", "id": "…", "title": "…", "subtitle": "cwd or directory",
      "model": "…"|null, "createdAt": 1722…|null, "updatedAt": 1722…|null,
      "messageCount": 12, "alreadyImported": false }
  ]
}
```

Missing directories/DBs return `{ available: false, sessions: [] }` — the scan
never throws.

### `POST /api/sessions/import`

Body (Zod-validated): `{ items: Array<{ source: "pi"|"opencode"|"antigravity"; id: string }>, projectId?: string|null, profileId?: string|null }`.

Response: `{ imported: number, skippedAlreadyImported: number, failed: number, threadIds: string[] }`.

Rules: unknown `(source, id)` pairs → `failed`; already-imported →
`skippedAlreadyImported`; `profileId` defaults to the first existing profile
(projectless threads are allowed, matching `CreateThreadSchema`); imported
threads get `status: "idle"`, `permissionMode: "prompt"`, real source
timestamps, `lastReadAt = updatedAt`, and title from the source (first user
message, truncated) or the harness-native title. Audit action
`session.import` records per-source counts only.

## 5. Server layout

```
apps/server/src/runtime/session-import/
  types.ts                  # ImportSource, DiscoveredSession, ImportedMessage, ImportResult, scan types
  schema.ts                 # Zod: SessionImportScanQuerySchema, SessionImportInputSchema
  pi-parser.ts              # parsePiSessionFile + scanPiSessions
  opencode-parser.ts        # adapts packages/db read-only reader
  antigravity-parser.ts     # parseAntigravityTranscriptFile + scan
  importer.ts               # scanLocalSessions + importSessions (orchestration, dedupe, redaction)
  *.test.ts                 # synthetic fixtures only
packages/db/src/external-session-reader.ts   # ALL OpenCode SQLite access
packages/db/src/external-session-reader.test.ts
```

Event mapping into `thread_events` (existing `NormalizedEvent` union — no new
event types): `user_message`, `thinking`, `assistant_message`, `tool_call` +
`tool_result`, and `usage` (only with real numbers). Events are appended with
real source timestamps as `created_at` via a dedicated import append path so
timeline ordering matches history.

## 6. Console UI

- `apps/console/src/lib/sessionImport.ts` — pure helpers (filter by source +
  search, select-unimported, clear, summary formatting, source labels) with
  colocated `sessionImport.test.ts`.
- `apps/console/src/components/settings/SessionImportCard.tsx` — embedded in
  `GeneralSection` (cleanest existing section; no `SettingsView`
  restructuring, no `UsageView`/`NotesView` overlap):
  - "Scan local sessions" button; honest per-source badges
    (`Pi · 37 sessions` / `Not found`).
  - Source filter pills (All/Pi/OpenCode/Antigravity), search input,
    checkbox list with Select-all-unimported / Clear; imported rows show a
    subtle "Imported" badge and a disabled checkbox.
  - Target `Project` and `Profile` via the shared `Select` primitive
    (never native `<select>`).
  - "Import selected (N)" → result `Alert`: `Imported X · Skipped Y · Failed Z`
    plus a "Refresh threads" action (`onDataChanged` seam passed from
    SettingsView, optional prop).
  - Tokens only: existing `--muted/--border/--surface-*` vars, `Button`,
    `Badge`, `Alert`, `Card`, `Input`; `lucide-react` monochrome icons.
- `apps/console/src/api.ts` — two additive methods (`scanSessionImports`,
  `importSessions`) reusing the existing `req` helper.

## 7. Tests (synthetic fixtures only — zero private data)

- `pi-parser.test.ts` — header/model/message lines, usage passthrough,
  malformed-line skipping, toolCall/toolResult pairing.
- `antigravity-parser.test.ts` — USER_INPUT tag stripping, token honesty,
  unknown types skipped, broken JSONL lines skipped.
- `external-session-reader.test.ts` — temp SQLite fixture (created with a
  separate writable connection, then read `readOnly`): happy path, missing
  file, schema mismatch, message+part extraction.
- `importer.test.ts` — full scan across fake roots, import, idempotent
  re-import skips, `lastReadAt` set, secret redaction, unknown-id rejection,
  path-escape rejection.
- `sessionImport.test.ts` — filtering/selection/formatting helpers.

## 8. Verification gates

`pnpm -r build`, `pnpm -r typecheck`, `pnpm test`, console build, and static
checks (no hex colors, no native `<select>`, no SQL outside `packages/db`, no
secrets in committed files). Clean commit on the worktree branch.
