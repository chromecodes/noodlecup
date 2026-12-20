# Noodlecup — Context Management Blueprint

> Status: **Planned (ready for execution when approved — do not overlap with active UI workers).**
> Grounded in: BB's proven context architecture (`compaction_update`, `supportsManualCompaction`, `fuel-bb` context meter, capability-gated controls) + Noodlecup's multi-profile/multi-harness design.

---

## 1. Core Principle

**Never build a shadow LLM history engine that fights the CLI harness.**
- Each CLI harness (`pi`, `agy`, `opencode`) owns the **live prompt context**.
- Noodlecup's SQLite `thread_events` remains **append-only** and serves 3 exact roles:
  1. UI timeline & WebSocket `afterSeq` replay.
  2. Audit trail & future v5/Teleport seams.
  3. Source of truth for **cross-harness handoff summaries** when switching providers/profiles mid-thread or recovering from a lost CLI session.

---

## 2. Two v1 Gaps This Blueprint Fixes First

1. **Stale `harnessSessionId` on profile/harness switch:** switching a thread from e.g. `agy` → `pi` currently leaves `threads.harnessSessionId` pointing at the old harness's session ID, passing an incompatible ID into `pi --session`.
2. **Pi session ID not persisted:** `PiSession` returns `opts.resumeSessionId ?? null`, so a brand-new Pi session never saves its session ID back to SQLite — idle sweep (10 min) or server restart silently drops Pi's context.

---

## 3. Domain Contract Additions (`packages/domain`)

### A. Harness Capabilities (`bridge.ts`)
Add explicit capability flags on `HarnessBridge` so the UI **never** renders fake buttons:
```ts
export interface HarnessCapabilities {
  manualCompaction: boolean;  // pi: true, antigravity: true, opencode: true, mock: true
  contextUsage: boolean;      // true if harness emits context window fill
  fork: boolean;              // probed or declared per harness
  editMessage: boolean;       // pi: true (via RPC), ACP: false initially
}
```
Expose `capabilities` in `GET /api/harnesses`.

### B. Normalized Events (`events.ts`)
Add two event variants to `NormalizedEvent`:
```ts
z.object({
  type: z.literal("compaction"),
  compactionId: z.string().optional(),
  status: z.enum(["started", "in_progress", "completed", "failed", "cancelled"]),
  error: z.string().optional(),
}),
z.object({
  type: z.literal("context_usage"),
  usedTokens: z.number().nonnegative(),
  limitTokens: z.number().positive(),
  usedPct: z.number().min(0).max(100),
}),
```
*Rule (learned from BB):* never dump raw `compaction_summary_chunk` prose into the main timeline — emit one calm lifecycle row (`Compacting context…` → `Context compacted` / `Compaction failed`).

### C. Session Methods (`bridge.ts`)
Optional methods on `HarnessSession`:
- `compact?(): Promise<void>` — triggers native compaction (`/compact` or RPC compact command).
- `onSessionIdChange?(cb: (id: string) => void): () => void` — lets `PiSession` (or ACP) report a newly assigned session ID back to `SessionManager`.

---

## 4. Database Schema Additions (`packages/db` — Next Versioned Migration)

Zero SQL outside `packages/db`. After `schema_migrations` lands from the `mobile` branch, add:

```text
thread_sessions (per-(thread, profile) native session mapping)
├── thread_id: text NOT NULL REFERENCES threads(id)
├── profile_id: text NOT NULL REFERENCES profiles(id)
├── harness_session_id: text NOT NULL
├── context_used_tokens: integer
├── context_limit_tokens: integer
├── context_used_pct: real
├── last_compacted_at: integer
├── updated_at: integer NOT NULL
└── PRIMARY KEY (thread_id, profile_id)
```

- Preserves `threads.harness_session_id` temporarily as a read fallback during migration; new writes go strictly to `thread_sessions` keyed by `(thread_id, profile_id)`.
- Deleting a thread or profile deletes its matching `thread_sessions` rows inside the same transaction.

---

## 5. Bridge Implementations (`packages/bridges`)

1. **Shared ACP Client (`src/acp/client.ts`):**
   - Advertise `clientCapabilities.session.compaction: {}` in `initialize`.
   - Map standard `compaction_update` session updates **and** vendor extensions (`opencode/compaction` inside `_meta`, `_<ns>/compaction` notifications) into `{ type: "compaction", ... }`.
   - Ignore `compaction_summary_chunk` bodies to keep the timeline clean.
   - Surface `context_usage` if emitted in `session/update` usage metadata.
   - Add `compact()` calling `session/prompt` with `"/compact"` (or agent-advertised compaction method) only when `capabilities.manualCompaction === true`.
   - When `session/load` fails and falls back to `session/new`, emit a clear non-fatal notice/error event so the UI tells the user context started fresh (no silent drop!).
2. **Pi Bridge (`src/pi/index.ts`):**
   - Capture Pi's real session ID from RPC session metadata / `get_state` response and invoke `onSessionIdChange(id)` so `SessionManager` persists it immediately.
   - Map RPC usage/context stats (when present) to `context_usage`.
   - Implement `compact()` via Pi's native RPC `compact` command.
3. **Antigravity Bridge (`src/antigravity/index.ts`):**
   - Inherits ACP `compaction_update` + `/compact` + fallback notice automatically.
4. **OpenCode Bridge (`src/opencode/index.ts`):**
   - Inherits ACP `opencode/compaction` + `/compact` + fallback notice automatically.
5. **Mock Bridge (`src/mock/index.ts`):**
   - Supports simulated `context_usage` updates and `compact()` lifecycle (`started` → `completed`, dropping `usedPct`) for deterministic server & UI tests.

---

## 6. Server Runtime & API (`apps/server`)

### Session Manager (`src/runtime/session-manager.ts`)
- Look up `resumeSessionId` from `thread_sessions` using `(thread.id, profile.id)` — **never** pass another profile's/harness's session ID.
- Persist `context_usage` snapshots onto `thread_sessions` (throttled; do NOT spam `thread_events` on every single token!).
- **Cross-harness handoff builder (`buildHandoffPrompt`):**
  - When a thread switches from profile A → profile B and `(thread.id, profileB.id)` has **no** existing `thread_sessions` row, yet `thread_events` already has prior turns:
  - Synthesize a bounded handoff header (configurable cap, e.g. max `6_000` chars: recent user/assistant turns + tool names/outcomes, **never** raw secrets or giant tool outputs) and prepend it once to the first message sent on profile B (recording a subtle `system` / `handoff` note in the timeline).
- **Safe mid-turn settings change:**
  - If `model`, `effort`, `permissionMode`, or `profileId` changes while a turn is active, do not corrupt the running tool call; reject `compact` with `409` while `live.running === true`.

### REST Endpoints
- `POST /api/threads/:id/compact` — returns `409` if thread is running or `400` if active harness has `manualCompaction: false`; otherwise invokes `session.compact()` and records lifecycle events.
- `POST /api/threads/:id/reset-context` — deletes the active `(thread.id, profile.id)` row from `thread_sessions` and closes the live session (keeps UI history in `thread_events` intact; optional `{ withHandoff: true }` flag seeds the next turn with a bounded summary).
- `GET /api/threads/:id/context` — returns `{ profileId, harnessSessionId, usedTokens, limitTokens, usedPct, lastCompactedAt, capabilities }`.

---

## 7. Console UI (`apps/console` — Modular, BB-Style)

- **`components/ContextMeter.tsx`** (compact pill in Composer footer or sidebar status bar):
  - Displays `Context 24%` (with subtle ring/bar shifting `--muted-foreground` → `--warning-text` at ≥75% → `--destructive-text` at ≥90%).
  - Clicking opens a small `@base-ui/react/popover` showing:
    - Token count (`usedTokens / limitTokens`) when available.
    - Last compacted timestamp.
    - **`Compact context`** button (hidden if `!capabilities.manualCompaction`, disabled while `isRunning`, asks confirmation before running).
    - **`Start fresh context`** button (resets session while preserving UI chat history, with toggle to include a handoff summary).
- **`components/Timeline.tsx`:**
  - Render `compaction` events as one calm hairline status row (`Compacting context…` / `Context compacted` / `Compaction failed: <reason>`).
- **Cross-harness switch hint:**
  - When the user switches a thread to a different profile with existing chat history and no prior session for that profile, show a subtle non-blocking banner: `"Switched to <profile.name> — next message will include a compact handoff summary."`

---

## 8. Phased Execution Plan (Ready to Dispatch to `pi` / `qwen4-35b`)

- **Phase 0:** `packages/domain` capabilities + `compaction`/`context_usage` events; `packages/db` `thread_sessions` migration + repo + unit tests.
- **Phase 1:** `packages/bridges` ACP compaction/fallback notice, Pi session ID capture + `compact()`, mock bridge simulation + unit tests.
- **Phase 2:** `apps/server` `(thread, profile)` session lookup, `buildHandoffPrompt`, `/compact`, `/reset-context`, `/context` endpoints + integration tests (verify zero cross-harness ID leak, `409` compact-while-running, handoff bounded size).
- **Phase 3:** `apps/console` `ContextMeter.tsx` + calm `compaction` timeline row + switch handoff notice + Vitest helper tests + build/typecheck/visual check.
