# Bridge Error Surfacing Blueprint

**Status:** Active  
**Scope:** `@noodlecup/domain`, `@noodlecup/server`, `@noodlecup/bridges` (Pi & ACP), `@noodlecup/noodlecup-mobile` (Noodlecup Lite)  
**No DB migrations required.**

---

## 1. Problem Statement

Several failure paths silently drop errors or overwrite earlier notices instead of surfacing them to the user:

1. **Pi bridge (`packages/bridges/src/pi/index.ts`)**:
   - `PiSession.handle()` only inspected top-level `msg.error` / `msg.errorMessage` / `msg.stopReason` on `agent_end`.
   - Pi's RPC schema reports assistant failures inside:
     - `message_end.message` (`role: "assistant"`, `stopReason: "error"`, `errorMessage?: string`)
     - `agent_end.messages[]` (trailing assistant message with `stopReason: "error"` or `errorMessage`)
     - `agent_end.willRetry: true` (low-level run ended, but automatic retry/recovery will continue before `agent_settled`)
     - `auto_retry_start` (`{ attempt, maxAttempts, delayMs, errorMessage }`) and `auto_retry_end` (`{ success, attempt, finalError? }`)
     - `extension_error` (`{ extensionPath, event, error }`)
     - `message_update.assistantMessageEvent` with `type: "error"`
   - Live repros showed `401 Unauthorized` (thread `b9af6388`) and repeated aborted/timed-out requests (thread `30df281e`) ending as `status: "idle"` with `lastError: null`.
   - Non-zero Pi process exit discarded `stderr` completely.

2. **ACP bridge — shared by Antigravity & OpenCode (`packages/bridges/src/acp/client.ts`)**:
   - `AcpClient.stderrChunks` grew unboundedly and was never appended (redacted) when `ACP process exited (<code>)` rejected pending RPCs.
   - `openAcpSession()` stored a single `pendingNotice` slot, so a `session/set_model` / `session/set_config_option` failure overwrote an earlier `session/load` fallback notice.
   - `AcpSession.sendMessage()` did not inspect `result._meta?.error` when resolving `session/prompt`.

3. **Noodlecup Lite (`apps/noodlecup-mobile/src/modules/ThreadDetailView.tsx`)**:
   - Unlike Desktop Console (`Timeline.tsx`), Noodlecup Lite only displayed local RPC errors and did not render a fallback destructive banner when `thread.status === "error" && thread.lastError` is absent from the loaded timeline slice (e.g. `?lazy=1` tail paging or session-creation failures).

---

## 2. Design

### 2.1 Shared Secret Redaction (`@noodlecup/domain`)
- Extract the pure, dependency-free redaction primitives from `apps/server/src/security/redact.ts` into `packages/domain/src/redact.ts` and export them from `packages/domain/src/index.ts`:
  - `REDACTED`, `SENSITIVE_KEY_RE`, `redactSecrets`, `redactObject`, `redactError`, `RedactedError`.
- Keep HTTP-specific `safeErrorResponse` / `SafeErrorPayload` in `apps/server/src/security/redact.ts`, re-exporting the shared primitives so both `@noodlecup/server` and `@noodlecup/bridges` reuse one implementation with zero duplication.

### 2.2 Bounded Redacted Stderr Tail (`packages/bridges/src/util.ts`)
- Add `createStderrTail(opts?: { maxBytes?: number; maxLines?: number })`:
  - Keeps only the trailing `maxBytes` (default `4096`) in memory.
  - `format(maxSnippetBytes = 600): string | null` trims blank lines, keeps the last `maxLines` (default `8`), runs `redactSecrets()`, and bounds the resulting string to `maxSnippetBytes`.
- Reuse `createStderrTail()` in both `PiSession` and `AcpClient`.

### 2.3 Pi Bridge (`packages/bridges/src/pi/index.ts`)
- Pure helper `extractPiErrorMessage(obj: unknown): string | null`:
  - Checks `error` (string or `{ message }`), `errorMessage`.
  - For an assistant message (`role === "assistant"`), ignores `stopReason === "aborted"`, returns the error text when present or `"Pi turn ended with an error."` when `stopReason === "error"`.
  - For `messages[]`, scans backward for the last assistant message with an error.
- Turn state on `PiSession`:
  - `pendingTurnError: string | null`: captures assistant failure text from `message_end` or `message_update` (`assistantMessageEvent.type === "error"`) without prematurely flipping the thread to `status: "error"` while an auto-retry may still succeed.
  - `emittedTurnError: string | null`: deduplicates identical terminal error emissions within the same turn (e.g. when both `message_end` and `agent_end.messages[]` carry the same error).
  - `awaitingRetry: boolean`: set when `agent_end` arrives with `willRetry: true`.
- Event semantics:
  - `agent_start`: clears `pendingTurnError` and `awaitingRetry`; sets `streaming = true`, emits `{ type: "status", status: "running" }`.
  - `message_update`: records `assistantMessageEvent.type === "error"` into `pendingTurnError` when not cancelled.
  - `message_end`: when not cancelled and `msg.message?.role === "assistant"` and `stopReason !== "aborted"`, records any error text into `pendingTurnError`.
  - `agent_end`:
    - If `this.cancelled`: resets transient state, marks `streaming = false`, resolves turn without emitting errors.
    - If `msg.willRetry === true`: keeps `turnResolvers` open, sets `awaitingRetry = true`, does NOT emit `status: "idle"` or terminal `status: "error"`.
    - Otherwise (including legacy `agent_end` with no `willRetry` and no `agent_settled`): resolves `errText = extractPiErrorMessage(msg) ?? this.pendingTurnError`. If present, emits `{ type: "error", message: redactSecrets(errText) }` (deduped via `emittedTurnError`) + `{ type: "status", status: "error" }`; else emits `{ type: "status", status: "idle" }`. Marks `streaming = false`, `awaitingRetry = false`, resolves turn, and refreshes context usage & session ID.
  - `auto_retry_start`: clears `pendingTurnError` and emits a **non-terminal** `{ type: "status", status: "running", detail }` update so `session-manager.ts` does not prematurely mark the thread as `status: "error"` while a retry is in flight.
  - `auto_retry_end`:
    - `success === true`: clears `pendingTurnError`.
    - `success === false`: emits `{ type: "error", message: redactSecrets(finalError ?? pendingTurnError ?? "Pi auto-retry failed.") }` (deduped) + `{ type: "status", status: "error" }`, clears `awaitingRetry`/`streaming`, and resolves turn.
  - `agent_settled`: if waiters are still open (e.g. after `willRetry: true`), flushes any `pendingTurnError` with `error` + `status: "error"` or emits `status: "idle"` (when not aborted/cancelled), resets state, and resolves turn.
  - `extension_error`: emits `{ type: "error", message }` with extension path/event context (redacted). Does not force turn resolution.
  - `proc.on("close", code)`: appends redacted `stderrTail.format()` when `code !== 0 && code !== null` (both to the turn `error` event and to rejected `rpcPending` errors).
  - `cancel()`: sets `cancelled = true`, clears `pendingTurnError` and `awaitingRetry`, never emits an error for `stopReason === "aborted"`.

### 2.4 ACP Bridge (`packages/bridges/src/acp/client.ts`)
- Replace unbounded `stderrChunks: string[]` with `createStderrTail()`.
- On non-zero `close(code)`, append redacted `stderrTail.format()` to the error passed to `failAll()`.
- Replace single `pendingNotice` storage with `pendingNotices: NormalizedEvent[]` and a `queueNotice(e)` method. Keep a `pendingNotice` getter/setter seam for backward compatibility (`get` returns `pendingNotices[0] ?? null`). Drain all queued notices in FIFO order when the first listener attaches in `onEvent()`.
- In `AcpSession.sendMessage()`, also check `result?._meta?.error` alongside `result?.error` / `result?.message` when determining terminal turn error; redact extracted error text. Keep `end_turn` / `cancelled` / `max_tokens` / `refusal` without error payloads resolving to `status: "idle"`.

### 2.5 Noodlecup Lite Fallback Error (`apps/noodlecup-mobile/`)
- Add pure helper `getFallbackThreadError(thread, items)` in `apps/noodlecup-mobile/src/lib/timeline.ts`:
  - Returns `thread.lastError.trim()` only when `thread.status === "error"`, `lastError` is non-empty, and no `items` entry with `kind === "error"` has the same trimmed message.
- Render `<Banner tone="destructive" role="alert">` with `<AlertTriangle>` in `apps/noodlecup-mobile/src/modules/ThreadDetailView.tsx` immediately after `<ThreadTimeline />` when `fallbackThreadError` is non-null, reusing existing theme tokens (`--surface-destructive`, `--surface-destructive-border`, `--destructive-text`).

---

## 3. Verification Plan
- Unit tests:
  - `packages/domain/src/redact.test.ts` (moved/shared checks) + existing `apps/server/src/security/redact.test.ts`.
  - `packages/bridges/src/util.test.ts`: `createStderrTail` bounding, line cap, secret redaction.
  - `packages/bridges/src/bridges.test.ts`:
    - Pi: `message_end` 401 error (no duplication if `agent_end.messages[]` repeats it); `agent_end.messages[]`-only error; `willRetry: true` waiting until final `agent_end` / `agent_settled`; `auto_retry_start` staying non-terminal `running` and `auto_retry_end` failure emitting `finalError`; `extension_error`; non-zero exit with redacted stderr tail; user `cancel()` abort emitting no error.
    - ACP: bounded redacted stderr tail on non-zero exit; `openAcpSession` queueing both `session/load` fallback notice and `session/set_model` error without overwriting; `result._meta.error` surfacing.
  - `apps/noodlecup-mobile/src/lib/timeline.test.ts`: `getFallbackThreadError` matching, dedupe, and non-error states.
- Full workspace checks:
  - `pnpm -r build`
  - `pnpm -r typecheck`
  - `pnpm test`
