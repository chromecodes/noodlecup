# Brainstorm & Thread MCP Bridge + Right-Panel Sketch UX — Blueprint

**Status:** Approved to execute
**Base:** `main` @ `946c812` (uncommitted Keystore plugin, default relay URL, Mobile UI rework, and relay pairing bugfix already live in the working tree — **do NOT revert or touch them**)

## 1. Goals

1. **External Thread Listen/Steer MCP** (`apps/server/src/runtime/mcp-http.ts`): let external agents (T3 Code, Claude, Codex, Pi, OpenCode) cleanly read coalesced Noodlecup thread transcripts, wait for status/event updates, and send steering messages without raw `curl` + delta-stream parsing.
2. **Brainstorm MCP Completion & Discoverability** (`apps/server/src/runtime/devtools-mcp-server.ts`): add `brainstorm_list` and `brainstorm_create` alongside the existing 4 `brainstorm_*` tools (`brainstorm_read`, `brainstorm_upsert_nodes`, `brainstorm_log_decision`, `brainstorm_propose_tasks`), sync `uiGuideHarness.ts` + tests, and make module tools discoverable to Noodlecup agents (plus disambiguate `apps/noodlecup-mobile` vs `apps/mobile` in `AGENTS.md`).
3. **Right-Panel Brainstorm Lists Project-Level Sketches** (`apps/console/src/components/panel/BrainstormTab.tsx`): show both the active thread's linked boards AND project-level boards (`projectId === activeThread.projectId`, including standalone boards with `threadId === null`), with a clean board switcher and 1-click creation.
4. **Worked Sketch Thread Opens in Right Panel** (`apps/console/src/components/modules/brainstorm/BrainstormModule.tsx`): open the sketch's linked thread **inside the Brainstorm module's right/Sub Actions panel** (reusing existing chat UI — e.g. `ParallelChatTab.tsx` or its inner shared component, zero duplication!) with a toggle between **Thread** and **Details** (and optional jump-to-full-thread button).

## 2. Protected Working-Tree Scope (Do NOT Modify)
Leave all existing uncommitted changes untouched:
- `apps/noodlecup-mobile/**`, `packages/relay-protocol/**`, `apps/relay/**`
- `apps/server/src/runtime/relay-*.ts`, `apps/server/src/runtime/mobile-auth*.ts`, `apps/server/src/security/http-guards*.ts`
- `apps/console/src/components/settings/RelayConnectCard.tsx`
- Held branches: `mobile` (`c2cf985`), `e4d1c47` (`thr_gtm3474ty8`).
- Do **not** commit, push, or expose secrets (`HTTP_MCP_TOKEN_SECRET_REF` lives strictly in `SecretStore`).

---

## 3. Workstream A — Thread Listen/Steer MCP (`apps/server/src/runtime/mcp-http.ts`)

Already exists: `list_threads`, `launch_thread`, `read_thread` (raw events), `send_message`.

### Changes
1. **Pure coalescer helper** (place in `apps/server/src/runtime/mcp-http.ts` or small pure helper imported by it, zero SQL, zero duplication — reuse if a similar coalescer already exists in `packages/domain` or `apps/server/src/runtime/handoff.ts`!):
   - `coalesceThreadEvents(events)`: merges consecutive `assistant_delta` chunks into one `assistant` turn, omits raw `thinking` spam by default (optional `includeThinking?: boolean`), summarizes `tool_call` / `tool_result` (tool name + truncated input/output preview), keeps `user_message`, `status`, `error`, and `usage` summaries, and returns `{ turns, lastSeq, eventCount }`.
2. **Update `read_thread`** (backward-compatible):
   - Add optional `compact?: boolean` (default `false` so existing raw-event callers/tests stay green) and `includeThinking?: boolean` (default `false`).
   - When `compact: true`, return `{ thread: compactThreadMeta, turns, lastSeq, eventCount, hasMore }`.
3. **Add `wait_thread`**:
   - Args: `{ threadId: string, afterSeq?: number, targetStatuses?: string[], timeoutMs?: number }` (`timeoutMs` clamped `100..55000`, default `25000`).
   - Polls `repos.threads.get` + `repos.threadEvents.listAfterSeq` at a short interval (`250 ms`) — or subscribes to an existing in-process event hook if exposed cleanly — returning as soon as either status hits `targetStatuses` (default `["idle", "completed", "failed", "interrupted", "cancelled"]`) or new events arrive past `afterSeq`, or `{ timedOut: true, thread, turns, lastSeq }` on timeout.
4. **Tests** (`apps/server/src/runtime/mcp-http.test.ts` — create or extend existing tests):
   - `read_thread` raw (default) unchanged; `compact: true` merges `assistant_delta`, summarizes tool calls, omits `thinking` unless requested.
   - `wait_thread` returns immediately on terminal status, resolves on new seq, and returns honest `timedOut: true` when nothing changes.
   - Existing `list_threads`, `launch_thread`, `send_message`, and bearer auth checks stay green.
5. **T3 Code integration check**: inspect where `POST /mcp` is mounted in `apps/server/src/app.ts` and whether it is enabled by default. Do **not** print or commit the bearer token. Report the exact loopback endpoint & env/toggle status in your final summary so the parent/user can wire it via `t3_mcp_server_update` if desired.

---

## 4. Workstream B — Brainstorm MCP Polish & Discoverability

### Changes
1. **`apps/server/src/runtime/devtools-mcp-server.ts`**:
   - Add **`brainstorm_list`**:
     - Input: `{ projectId?: string, threadId?: string, q?: string }`.
     - Calls `GET /api/brainstorms?...` (via existing server HTTP client pattern used by `brainstorm_read`).
     - Returns `{ boards }` (summary metadata only — never raw scene JSON).
   - Add **`brainstorm_create`**:
     - Input: `{ title: string, projectId?: string, threadId?: string, templateId?: "blank" | "ui_shell" | "flowchart" | "sequence" }`.
     - Defaults `threadId` to caller thread (`x-noodlecup-thread-id`) and `projectId` to active project when omitted (let explicit `threadId: null` / omitted behave cleanly).
     - Calls `POST /api/brainstorms` and returns the created board summary (`id`, `title`, `projectId`, `threadId`, `version`, `updatedAt`).
   - Note: check existing server tool count expectations in `devtools-mcp-server.test.ts` and update cleanly!
2. **`apps/console/src/lib/uiGuideHarness.ts` (+ `.test.ts`)**:
   - Register `brainstorm_list` and `brainstorm_create` entries matching the exact style of lines 253–256 so the UI Guide & test suite stay strictly in sync.
3. **Discoverability**:
   - In `apps/server/src/runtime/orchestration/mcp-server.ts` (or wherever Noodlecup agents get their orchestration description/instructions — inspect first!), add a concise note that module tools like `brainstorm_*` live on the `noodlecup-devtools` MCP server (zero hardcoded hacks, just accurate documentation/tool description!).
   - In `AGENTS.md`: add one short sentence distinguishing `apps/noodlecup-mobile` (standalone E2EE companion app `app.noodlecup.companion`) from `apps/mobile` (legacy LAN/Tailscale Capacitor shell wrapping `apps/console/dist`).
   - Update `docs/brainstorm-dual-surface-blueprint.md` briefly if tool count changes (`4 → 6` brainstorm tools).

---

## 5. Workstream C — Side-Panel Brainstorm Lists Project-Level Sketches

### Current bug
`apps/console/src/components/panel/BrainstormTab.tsx` only calls `api.listBrainstorms({ threadId })`. Standalone/project-level boards (`projectId === activeThread.projectId`, `threadId === null`) and sibling boards in the same project are invisible in the Thread right panel.

### Changes (`apps/console/src/components/panel/BrainstormTab.tsx` + pure helper if helpful)
1. Fetch **both** thread-linked boards (`api.listBrainstorms({ threadId })`) and project boards (`projectId ? api.listBrainstorms({ projectId }) : null`) in parallel via `Promise.all` (deduplicate by `board.id`).
2. Group/order cleanly:
   - **Linked to this thread** first (sorted by `updatedAt DESC`).
   - **Project sketches** second (other boards in the same `projectId`, sorted by `updatedAt DESC`; clearly distinguish standalone vs linked-to-other-thread via subtle badge/label).
3. Selection behavior:
   - Keep the currently selected board if still present after refresh.
   - Otherwise auto-select the most recently updated **thread-linked** board if one exists; if none are linked to the thread but project sketches exist, show the clean **board picker** (listing the project sketches + 1-click **New Quick Sketch** templates!) so the user immediately sees and can open any project sketch with 1 click.
4. Add a compact **board switcher** in the panel header/footer (reusing `apps/console/src/components/ui/select.tsx` or a clean custom dropdown/popover — **zero native `<select>`!**) so users can jump between thread-linked boards, project sketches, and `+ New Sketch` at any time.
5. Check `apps/console/src/components/RightPanel.tsx` around line 349 to confirm `projectId` and `projectName` are actually passed to `<BrainstormTab />` (wire them if missing!).
6. Pure helper (e.g. `partitionBrainstormBoards(threadBoards, projectBoards, threadId)` in `apps/console/src/lib/brainstormUi.ts`) with colocated Vitest unit tests in `apps/console/src/lib/brainstormUi.test.ts`.

---

## 6. Workstream D — Worked Sketch Thread Opens in Right Panel

### Current behavior
In `apps/console/src/components/modules/brainstorm/BrainstormModule.tsx`:
- `BrainstormSubActionsSlot` (the right/Sub Actions panel of the Brainstorm module) only displays board metadata + an `"Open linked thread"` button that calls `mod.openThread(board.threadId!)`, navigating **away** from the Brainstorm canvas.
- `<BrainstormSurface variant="full" onOpenThread={mod.openThread} />` also navigates away.

### Changes (`apps/console/src/components/modules/brainstorm/BrainstormModule.tsx` + `BrainstormModuleContext.tsx` + inspect `ParallelChatTab.tsx` / `ThreadView`)
1. Inspect `apps/console/src/components/panel/ParallelChatTab.tsx` and `apps/console/src/modules/registry.tsx` (lines 310–330) to see how threads render inside a right/side panel **without duplicating chat UI**.
2. Update `BrainstormSubActionsSlot` (the Brainstorm module's right panel) to support **two clean compact tabs**:
   - **Thread** (default when `board.threadId` is non-null, or shows a calm `"No linked thread"` state with a 1-click button to start/link a thread if the project/profile context allows — reuse existing API helpers!): renders the **worked sketch's thread directly inside the right panel** using the existing shared panel chat component (e.g. `ParallelChatTab` or extracted shared component — zero duplicated message list/composer!). Includes a subtle `"Open full thread"` icon button (`mod.openThread(board.threadId)`) for users who explicitly want to switch modules.
   - **Details**: keeps the existing board metadata (`MetaRow`s), linked-thread jump button, and two-step Delete `Dialog`.
3. Update `onOpenThread` passed to `<BrainstormSurface variant="full" />` inside `BrainstormWorkspaceSlot`: switch the right panel to the **Thread** tab (opening that `threadId` in-panel) instead of navigating away from the canvas. Keep `mod.openThread` available as `"Open full thread"` inside the Thread tab header and Details tab.
4. Respect strict 3-tone OKLCH zinc tokens, **zero hardcoded hex colors**, **zero native `<select>`**, **zero `window.confirm`**, monochrome `lucide-react` icons only.
5. Check `apps/console/src/components/modules/brainstorm/BrainstormModuleContext.tsx` to ensure `RightPanel` / `SubActions` slot visibility is cleanly handled when switching tabs or opening a thread (e.g. `activePanelTab: "thread" | "details"` + `panelThreadId: string | null`).

---

## 7. Verification Plan
Run and report exact outputs:
1. Static audits on changed UI files: zero hex colors, zero native `<select>`, zero `window.confirm`/`window.alert`.
2. `pnpm --filter @noodlecup/server build && pnpm --filter @noodlecup/console build`
3. `pnpm --filter @noodlecup/server typecheck && pnpm --filter @noodlecup/console typecheck`
4. `pnpm exec vitest run apps/server/src/runtime/mcp-http.test.ts apps/server/src/runtime/devtools-mcp-server.test.ts apps/console/src/lib/brainstormUi.test.ts apps/console/src/lib/uiGuideHarness.test.ts` (adjust exact paths if filenames differ; report actual counts).
5. `git status -sb` + `git diff --stat` (confirm protected mobile/relay files were NOT modified).
6. Do NOT commit, push, or repack desktop until parent/user confirms.
