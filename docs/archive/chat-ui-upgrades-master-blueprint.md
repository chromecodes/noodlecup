# Noodlecup Master Blueprint B — Chat UI Upgrades & Power-User Workbench (Grok Qwen)

**Status:** Approved for execution (Track B — **`apps/console/**` ONLY**)
**Parallel partner:** Track A (`docs/m0-and-chat-backend-master-blueprint.md`, `acp-opencode / deepseek-v4.1-flash-free`) owns `packages/**` and `apps/server/**`.

---

## 1. Strict Scope Boundary (ZERO Overlap with Track A)

### Allowed files
- `apps/console/src/**` (components, hooks, pure `lib/*.ts` helpers + colocated `*.test.ts`, `api.ts`, `index.css` if tiny additive utility needed)

### Forbidden files (owned by Track A or unrelated)
- `packages/**` (DO NOT TOUCH)
- `apps/server/**`, `apps/desktop/**`, `apps/web/**`, `apps/extension/**` (DO NOT TOUCH)
- `docs/**`, `pitch/**`, `research/**`, `README.md` (DO NOT TOUCH)
- **Important:** Do NOT edit `apps/console/src/components/modules/{NotesView,VaultView,SettingsModule}.tsx` or `ui-guide/UiGuideView.tsx` or `lib/notes.ts` (parallel paused Dispatch B `thr_uxkmkkxjba` owns those!).
- **Do NOT write `/tmp` bisect scripts.** Read the target file directly, edit cleanly, verify with vitest + typecheck + build.

---

## 2. Hard Invariants (Must Hold Everywhere)

1. **Zero hardcoded hex colors** (`grep -rnE '#[0-9a-fA-F]{3,8}\b'` over changed files must be empty). Use existing OKLCH zinc tokens (`--background`, `--surface-raised`, `--popover`, `--border`, `--border-hairline`, `--foreground`, `--muted-foreground`, `--subtle-foreground`, `--state-hover`, `--state-active`, `--ring`, `--success`, `--destructive-text`).
2. **Zero native `<select>` elements.** Always reuse `apps/console/src/components/ui/select.tsx` (Base UI `Select`).
3. **Zero duplicated logic.** Pure, React-free helpers in `apps/console/src/lib/` with thorough Vitest unit tests. Reuse `CopyButton`, `Dialog`, `Menu`, `Button`, `Input`, `exportData.ts`.
4. **Graceful degradation against Track A routes:** Track A runs in parallel, so every call to a *new* Track A endpoint (listed in §3 below) MUST handle `404`/`501`/network failure cleanly (e.g., show quiet hint, keep local fallback working, never crash or spam error toasts on mount!).

---

## 3. Shared API Contract (Implemented in Parallel by Track A)

Add clean typed helpers to `apps/console/src/api.ts` for these exact paths (matching `docs/m0-and-chat-backend-master-blueprint.md` §3):

- **Attachments:** `POST /api/threads/:id/attachments` (`{ name, mimeType, dataBase64 }`), `GET /api/threads/:id/attachments`
- **Skills & Prompts:** `GET /api/skills?projectId=`, `GET/POST/PATCH/DELETE /api/prompts`
- **Queue & Retry:** `GET/POST/DELETE /api/threads/:id/queue[/:itemId]`, `POST /api/threads/:id/messages/retry` (`{ upToSeq? }`)
- **Export:** `GET /api/threads/:id/export?format=md|json` (with client-side fallback from loaded timeline items!)
- **Project files:** `GET /api/projects/:id/files?q=&limit=100`
- **Git write:** `POST /api/projects/:id/git/stage`, `unstage`, `commit`, `push`
- **M0 read seams (optional badges/popovers):** `GET /api/threads/:id/checkpoints`, `POST /api/threads/:id/checkpoints/:turn/restore`, `GET /api/projects/:id/git/conflicts`, `GET /api/tickets?projectId=`

---

## 4. Deliverables (Build in Clean, Modular Slices)

### 4.1 Pure Helpers & Unit Tests (`apps/console/src/lib/`)
1. **`draftStore.ts` + `draftStore.test.ts`** — versioned `localStorage["noodlecup:composer-drafts"]` map keyed by `threadId` (plus `"__new__"`). Safe read/write/clear, size cap, storage-error fallback.
2. **`messageQueue.ts` + `messageQueue.test.ts`** — pure queue state helpers (enqueue, remove, reorder, shift next, edit text) so queueing works seamlessly both client-side and when synced with Track A's `/queue` endpoint.
3. **`composerPalette.ts` + `composerPalette.test.ts`** — pure trigger parser detecting active `@query` or `/query` token at cursor position (ignores email addresses & mid-word slashes), computes replacement text preserving surrounding text, filters `@file`/`@thread` and `/commands` (`/prompts`, `/skills`, `/compact`, `/reset`, `/export`, `/clear`).
4. **`threadFilter.ts` + `threadFilter.test.ts`** — pure filter/search over threads by title query, status filter (`all | pinned | unread | archived`), and provider/profile ID.
5. **`timelineSearch.ts` + `timelineSearch.test.ts`** — pure case-insensitive message matcher returning ordered hit list (`{ itemKey, matchIndex, count }`) + wrap-around next/prev index helper.
6. **`commandPalette.ts` + `commandPalette.test.ts`** — fuzzy/substring ranker over registered commands, threads, modules, and actions (`Ctrl+K`).

### 4.2 Composer Upgrades (`Composer.tsx`, `ComposerDialogs.tsx`, new `ComposerPalette.tsx`, `MessageQueueBar.tsx`)
1. **Per-thread draft persistence** wired to `draftStore.ts` (saves on change debounced, restores on thread switch/reload, clears cleanly on send).
2. **Queue / steer while streaming:** when a turn is active, pressing `Enter` (or clicking `Queue`) adds to `MessageQueueBar` above the composer instead of being blocked; users can edit, delete, or click `Send now` (cancel + send). Auto-flushes next queued item when the active turn completes!
3. **`@file` / `@thread` & `/slash` autocomplete popover** anchored above the composer (`ArrowUp`/`ArrowDown`/`Enter`/`Tab`/`Escape`). Feeds `/skills` from `api.listSkills()` merged with `BUILTIN_SKILLS` fallback; feeds `@file` from `api.projectFiles()` (gracefully showing threads-only if endpoint unavailable!).
4. **Real image & binary attachment UX:** drag-and-drop overlay onto `Composer`, clipboard image paste (`onPaste`), thumbnail previews for images, wires `fileToDraftAttachment` → `api.uploadAttachment()` when supported, falling back honestly to inline-text / local preview note if backend returns 404.
5. **Saved Prompts:** sync `SavedPromptsDialog` with `api.listPrompts()` / `create` / `delete` when available, falling back seamlessly to existing `localStorage` prompts.

### 4.3 Sidebar Thread Search & Filters (`Sidebar.tsx`)
- Add a clean compact search input + filter strip (`All · Pinned · Unread · Archived`) in the Sidebar without breaking its `h-10` top bar alignment or collapsible Pinned/Projects sections.
- Empty-search state shows *"No matching threads"* with a `Clear filter` button.

### 4.4 Timeline UX Upgrades (`Timeline.tsx`, `MessageActionBar.tsx`, new `TimelineSearchBar.tsx`)
1. **In-thread search bar (`Ctrl+F` when focus is inside chat workspace, `Escape` closes):** match count (`2 / 7`), `Prev` / `Next`, scrolls smoothly to matching message and highlights subtly with zinc tokens.
2. **Floating Jump-to-Bottom button:** appears whenever scrolled up `> 160px` from bottom; shows subtle *"New output"* pulse while streaming.
3. **User message actions:** keep existing `Copy` button below user messages, add quiet **Edit & resend** button (loads text back into composer or forks/resends cleanly).
4. **Failed turn Retry button:** when the last turn ended in error, show a crisp **Retry** button calling `onRetry` (falls back to re-sending last user message if `/retry` endpoint returns 404).
5. **Optional M0 status slots:** compact read-only **Conflict Radar badge** (shows *"Conflicts with N branches"* popover when `conflicts.length > 0`; renders nothing when empty/404) and **Checkpoints popover** in `InfoTab` / `WorkspaceTopBar` (gracefully hidden when absent).
6. **Thread export** (`Markdown` / `JSON`) wired into `ThreadMenu.tsx` (uses `api.exportThread()` or client-side fallback from `exportData.ts`!).

### 4.5 GitDiffTab Write Actions (`panel/GitDiffTab.tsx`)
- Add clean **Stage / Unstage** toggle per file + `Stage all` / `Unstage all`.
- Add compact **Commit message input + Commit button** (disabled when empty or nothing staged) and **Push button** (never `--force`; shows real git output/errors cleanly).
- Hide/disable write controls gracefully with a quiet note if the server returns `404`/`501` (before Track A merges).
- Re-fetch automatically when WS emits `git_diff_changed` for the active project!

### 4.6 Global `Ctrl+K` Command Palette (`components/CommandPalette.tsx`, wired in `App.tsx`)
- Keyboard-first modal (`Ctrl/Cmd+K` toggles, `Escape` closes, `ArrowUp`/`ArrowDown`/`Enter`):
  - Jump to any thread
  - Switch module (`Chat`, `Notes`, `Vault`, `UI Guide`, `Settings`)
  - Actions: *New thread*, *Toggle Module Nav (`Ctrl+B`)*, *Toggle Sub Actions (`Ctrl+J`)*, *Toggle theme*, *Search in thread*, *Export current thread*, *Open Git Diff / Terminal / Browser*

### 4.7 Notifications (`lib/notifications.ts` + test, wired in `App.tsx`)
- Honor `ThreadMenu`'s existing `notificationLevel` (`inherit | all | input-only | muted`) using the browser `Notification` API (only requesting permission on explicit user toggle/click, never spamming on load) when a background thread completes or needs permission input.

---

## 5. Verification Criteria (Mandatory Before Commit)

1. `pnpm --filter @noodlecup/console typecheck` → exits 0
2. `pnpm --filter @noodlecup/console build` → exits 0 (only pre-existing chunk-size warning allowed)
3. `pnpm vitest run apps/console` → ALL tests green (including 7 new helper test files!)
4. Hardcoded hex grep over all changed/new console files → **zero matches**
5. Native `<select` grep over `apps/console/src/` → **zero matches**
6. Clean commit on worktree branch (`git status --short` empty). Do NOT push or merge.
