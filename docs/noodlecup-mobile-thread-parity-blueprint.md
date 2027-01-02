# Noodlecup Mobile — Back Gesture, Desktop Chatbar & Thread UI Parity Blueprint

**Target app:** `apps/noodlecup-mobile` (`app.noodlecup.companion`)
**Base commit:** `main` @ `69eaf68`
**Goal:** Fix all 4 user-reported functionality/UX bugs with verified root causes and tests.

## 1. Verified Root Causes

1. **Back swipe gesture closes the app instead of going back**
   - Zero back-button / `popstate` / `OnBackPressedCallback` handling exists anywhere in `apps/noodlecup-mobile/src/` or `apps/noodlecup-mobile/android/app/src/main/java/app/noodlecup/companion/MainActivity.java`.
2. **Thread module completely broken & new thread gets stuck (LIVE verified on desktop at `:4317`)**
   - Live `GET /api/relay/status` returned **`"lastError": "Relay rate limit exceeded"`** while live `GET /api/threads` showed phone-created threads (`0428221a-...`, `6d6fe8de-...`) **did** receive replies on the host (`seq 1..4`: `user_message` → `status: running` → `assistant_delta` → `status: idle`).
   - **Root cause 2a — `relayClient.ts` does not unwrap `event-batch` or `event` frames** (`src/transport/relayClient.ts:794-802`):
     - `relay-bridge.ts:728` sends `{ type: "event-batch", events: [record, ...] }` and `relay-bridge.ts:1326` (sync replay) sends `{ type: "event", record }`.
     - `handleInnerPayload()` only reads top-level `p.threadId` and `p.seq`, so both are `undefined` for every live streamed or replayed event!
     - As a result, `ThreadDetailView.tsx`'s `e.threadId === threadId && typeof e.seq === "number"` NEVER matches, and `this.threadSeq` never advances.
   - **Root cause 2b — Infinite `subscribeThread` + `load()` RPC storm → `rate_limited`**:
     - `App.tsx:220` passes an inline `onEvent` arrow that unconditionally creates `new Set(prev)` even when `e.threadId` isn't in `pendingApprovals`, forcing `App` to re-render with a new `onEvent` reference.
     - `ThreadDetailView.tsx:81-87` lists `onEvent` and `load` in its `useEffect` deps, so every render re-runs `subscribeThread(threadId)`!
     - On top of that, `ThreadDetailView.tsx:85` calls `void load()` (2 full RPCs: `GET /api/threads` + `GET /api/threads/:id/events?afterSeq=0&limit=200`) on every event instead of merging incoming records in-memory by `seq`!
   - **Root cause 2c — Draft chat stuck UX**:
     - Draft send doesn't show immediate feedback/optimistic user message, doesn't persist `projectId` if chosen, and waits for a full reload after `onThreadCreated(id)`.
3. **Chatbar doesn't match desktop `Composer.tsx` + `ComposerStatusBar.tsx`**
   - Currently `ThreadDetailView.tsx` has a bare rounded pill `<Textarea>` + send icon instead of Noodlecup's custom raised card composer with `+` menu, model/profile selector, queue/stop/send controls, auto-height textarea, and compact status bar underneath (project · permission mode · connection dot).
4. **Thread UI doesn't replicate Noodlecup's full desktop UI**
   - Currently `src/lib/threadEvents.ts` renders raw events one-by-one (no coalescing of `assistant_delta`, no pairing of `tool_call` + `tool_result` by `toolCallId`, no collapsible BB-style `ProcessLoopBlock` `"Worked"` / shimmering `"Working…"` header with vertical hairline rail + `ThoughtBlock` + categorized `ToolRow`, no compaction/handoff/error/notice dividers, no clean `MessageActionBar`).

## 2. Architecture & Workstreams

### Workstream A — Fix E2EE event unwrapping & stop RPC storm
- **`apps/noodlecup-mobile/src/transport/relayClient.ts`:**
  - In `handleInnerPayload()`:
    - When `p.type === "event-batch"` and `Array.isArray(p.events)`: unwrap each element as a thread event record (if object), extract `type`/`threadId`/`seq`, and call `this.emitEvent(...)` for each record (kind = `record.type` or `"event"`, `payload: record`, `raw: record`).
    - When `p.type === "event"` and `p.record` is an object: unwrap `record`, extract `type`/`threadId`/`seq`, and call `this.emitEvent(...)` (`payload: record`, `raw: record`).
    - Keep `resync-required` and `rpc-res` unchanged.
- **`apps/noodlecup-mobile/src/App.tsx`:**
  - Stabilize `onThreadEvent` via `useCallback` and **bail out (`return prev`)** when `prev` does not contain `e.threadId` (no spurious `new Set` allocations or re-renders!).
  - Also clear `pendingQuestions` / `errorThreadIds` safely only when actually present.
- **`apps/noodlecup-mobile/src/modules/ThreadDetailView.tsx`:**
  - Store `onEvent` in a ref (never in the subscribe `useEffect` dependency array!) so `subscribeThread(threadId)` runs **once** per `(client, threadId, connected)` when `threadId !== null && connected`.
  - When a live `RelayEvent` arrives for `threadId`:
    - If `payload` looks like a persisted `ThreadEventRecord` (`seq`, `type`, `payloadJson` or `threadId`), **merge it directly into `events` state** (deduped by `seq`, sorted ascending) and update `thread.status` immediately when `type === "status"` — **zero extra RPC per streaming delta!**
    - Only fetch incremental `GET /api/threads/:id/events?afterSeq=<lastSeq>&limit=200` on `resync-required` or reconnect, debounced/coalesced so it can never spam the relay.
    - When `status` transitions from `running` → `idle`/`error`, optionally refresh the single thread title/status once (debounced, never per token).
  - Draft chat (`threadId === null`):
    - Send `POST /api/threads` with `{ profileId, ...(projectId ? { projectId } : {}), ...(model ? { model } : {}) }`.
    - Immediately show an optimistic user bubble + sending indicator, clear draft on send success (or restore on error with visible inline error banner), call `POST /api/threads/:id/messages`, then call `onThreadCreated(created.id)` and seed `events` with the optimistic/confirmed user message so there is zero blank/stuck flash.
    - On `POST /messages` failure, surface the exact error message in the banner (never silently hang).

### Workstream B — Android Back Gesture & In-App Navigation Stack
- **`apps/noodlecup-mobile/src/lib/backNavigation.ts` (+ `backNavigation.test.ts`):**
  - Pure, React-free LIFO back-handler registry (`registerBackHandler(fn: () => boolean): () => void`, `dispatchBack(): boolean`, `attachGlobalBackBridge()` exposing `window.__noodlecupHandleBack`).
- **`apps/noodlecup-mobile/src/components/ui/primitives.tsx` (`BottomSheet`):**
  - Register a back handler while mounted so pressing/swiping back closes the topmost open sheet (`BottomSheet`, `SheetSelect`, `ConfirmDialog`) first instead of leaving the page or closing the app.
- **`apps/noodlecup-mobile/src/components/QrScannerSheet.tsx`:**
  - Register a back handler while `open` so back closes the scanner first.
- **`apps/noodlecup-mobile/src/App.tsx`:**
  - Register a fallback back handler for navigation hierarchy:
    1. If `connOpen` → close `connOpen` (`return true`)
    2. Else if `openThreadId !== null || newChat` → exit thread/draft back to previous tab (`return true`)
    3. Else if `tab !== "overview"` → switch to `"overview"` (`return true`)
    4. Else → `return false` (only then allow Android to minimize/exit the app).
  - Also attach `attachGlobalBackBridge()` once on mount and sync a browser `popstate` guard for non-native web previews.
- **`apps/noodlecup-mobile/android/app/src/main/java/app/noodlecup/companion/MainActivity.java`:**
  - Register an `OnBackPressedCallback(true)` via `getOnBackPressedDispatcher().addCallback(this, ...)` (works with Android 13–15 edge swipe gesture AND 3-button back, zero new npm deps).
  - On back, evaluate `window.__noodlecupHandleBack ? window.__noodlecupHandleBack() : false` on Capacitor's WebView: if result is `"true"`, stay in app; otherwise call `moveTaskToBack(true)` (clean minimize instead of killing the activity, or disable callback & call `dispatchBack`). Wait: checking `window.__noodlecupHandleBack` handles all sheets/threads/tabs cleanly in one round-trip!
  - Note: in `AndroidManifest.xml`, keep existing attributes (do NOT enable `android:enableOnBackInvokedCallback="true"` unless using `OnBackInvokedCallback` directly; standard `OnBackPressedCallback` works reliably on Android 10–15).

### Workstream C — Mobile-Optimized Desktop Custom Chatbar (`MobileComposer.tsx`)
- **`apps/noodlecup-mobile/src/components/MobileComposer.tsx`:**
  - Replicate the desktop `Composer.tsx` + `ComposerStatusBar.tsx` structure, strictly using 3-tone OKLCH tokens (zero hex, zero native `<select>`, zero `window.confirm`, zero input focus outlines):
    - Outer rounded-2xl card (`border: 1px solid var(--border)`, `background: var(--surface-raised)`, responsive padding, `minWidth: 0`, full width with `maxWidth: 768px` centered on tablets/landscape).
    - Auto-growing `<textarea>` (`rows` / `scrollHeight` clamped smoothly between `40px` and `160px`, adapts dynamically to viewport width/height changes and soft keyboard). Enter sends on hardware keyboards (Shift+Enter newline); mobile soft keyboard uses Enter for newline and dedicated Send button.
    - Bottom controls row inside card (`flexWrap` safe for narrow `<360px` screens, `40–44px` touch targets):
      - Left: `+` menu icon button (opens `BottomSheet` with real host actions: Attach text note/snippet or View thread info/prompts — honest, no dead buttons!) + **Model / Profile pill** (`ModelSelector`-style button showing active profile name + model, opening a `BottomSheet` listing real `/api/profiles` and discovered/default models).
      - Right: when running → **Queue** button (`ListPlus`, calls real allowlisted `POST /api/threads/:id/queue`) when draft non-empty + **Stop** square button (`POST /api/threads/:id/cancel`); when idle → **ArrowUp** send button (primary circular/rounded-xl matching desktop `Composer.tsx`).
  - **`MobileComposerStatusBar`** directly beneath the card (matching desktop `ComposerStatusBar.tsx`, compact single row with `minWidth: 0` + truncation):
    - Left: Project selector pill (tappable on draft threads to pick any host project from `/api/projects`, or `"No project"` — read-only display on existing threads since `PATCH /api/threads/:id` is not yet on the relay allowlist).
    - Right: Permission mode badge/readback (`thread.permissionMode ?? "prompt"`) + tiny connection indicator dot when disconnected/reconnecting.

### Workstream D — Full Desktop Thread UI Parity (`timeline.ts` + `ThreadTimeline.tsx`)
- **`apps/noodlecup-mobile/src/lib/timeline.ts` (+ `timeline.test.ts`):**
  - Pure, React-free port of Noodlecup desktop's `foldTimeline` + `groupTimelineForDisplay` + `formatToolAction` (from `apps/console/src/lib/timeline.ts` & `processFormat.ts`):
    - Coalesce consecutive `assistant_delta` into a single streaming `assistant` item (deduping trailing `assistant_message`).
    - Coalesce consecutive `thinking` chunks into a single `thinking` item.
    - Pair `tool_call` and `tool_result` by `toolCallId` (preserving input, output, error, done state).
    - Group consecutive `thinking` / `tool` / resolved `permission` items into a `process_loop` block with `thoughtCount`, `toolCount`, `errorCount`, `streaming`, `durationMs`.
    - Preserve `user`, `permission` (pending stays top-level actionable!), `error`, `compaction`, `handoff`, `notice`, and `html_artifact` items.
    - Categorize tools (`read`, `list`, `search`, `command`, `edit`, `other`) with natural verbs + truncated targets for single-line `ToolRow`.
    - Helper `mergeThreadEvents(existing, incoming)` (dedupe by `seq`, sort ascending) and `relayEventToThreadEventRecord(ev)` (defensive converter from unwrapped relay event payload to `ThreadEventRecord`).
- **`apps/noodlecup-mobile/src/components/ThreadTimeline.tsx`:**
  - Replicate Noodlecup desktop `Timeline.tsx` + `ProcessLoopBlock.tsx` + `ToolRow.tsx` + `MessageActionBar.tsx` in pure inline-style / `theme.css` OKLCH tokens:
    - **User message:** right-aligned bubble matching desktop style (`max-width: 85%`, `var(--surface-selected)`, `1px solid var(--surface-selected-border)`).
    - **ProcessLoopBlock:** borderless collapsible header (`Worked · N tools` / shimmering `Working…` with `.nc-shimmer-text` utility in `theme.css`), thin vertical hairline rail (`border-left: 1px solid var(--border-hairline)`), collapsible `ThoughtBlock` and single-line `ToolRow` with monochrome `lucide-react` category icons, running pulse dot, error label, and expandable monospace input/output/error.
    - **Assistant message:** full-width flat markdown (`react-markdown` + `remark-gfm`, styled code blocks with Copy button, horizontal-scrolling tables) + quiet **`MessageActionBar`** (`Copy` · `1–5 Star rating` · `Listen/Stop TTS` · `Fork from here`).
    - **Pending Permission card:** warning-tinted card with `Approve` (`POST /permissions/:reqId` `allow`), `Accept all` (`POST /permissions/all` `allow`), and `Deny` (`deny`).
    - **Compaction / Handoff / Error / Notice rows:** hairline-centered status dividers matching desktop `Timeline.tsx:216-270`.
- **`apps/noodlecup-mobile/src/theme.css`:**
  - Add `.nc-shimmer-text` (reduced-motion safe) and refine `.nc-markdown` / code block styles + responsive height/width layout helpers (`100dvh` + soft keyboard friendly).
- **`apps/noodlecup-mobile/src/modules/ThreadDetailView.tsx`:**
  - Replace raw event loop with `<ThreadTimeline />` + `<MobileComposer />`.
  - Keep existing compact top bar (`Back` · thread title & live status dot · `Stop` when running · overflow menu for Fork/Listen/Info).
  - Keep non-hijacking auto-scroll + floating frosted `Jump to latest` pill.
  - Keep `ThreadDetailView` hooks strictly above early returns!

## 3. Non-Goals & Guardrails
- Do **NOT** modify `apps/server/`, `apps/relay/`, `apps/console/`, `packages/`, or `android/.../KeystoreStorage*.java` (keep `relay-bridge.ts` allowlist strictly untouched).
- Zero hardcoded hex/rgb/hsl colors, zero native `<select>`, zero `window.confirm` / `window.alert`.
- Do NOT commit, push, or install onto the phone — leave edits cleanly in the working tree for orchestrator verification, gate, push, desktop repack, and Nord install.
- All React hooks strictly before early returns.

## 4. Verification Plan
1. Static audit on `apps/noodlecup-mobile/src` & `index.html` (0 hex, 0 `<select`, 0 `window.(confirm|alert)`).
2. `pnpm --filter @noodlecup/noodlecup-mobile typecheck`
3. `pnpm --filter @noodlecup/noodlecup-mobile build`
4. `pnpm exec vitest run apps/noodlecup-mobile` (including new tests in `relayClient.test.ts`, `timeline.test.ts`, `backNavigation.test.ts`).
5. `pnpm --filter @noodlecup/noodlecup-mobile run build:android` (verifies `MainActivity.java` compiles cleanly with Capacitor + AndroidX `OnBackPressedCallback`!).
6. Report exact outputs, `git status -sb`, and `git diff --stat`.
