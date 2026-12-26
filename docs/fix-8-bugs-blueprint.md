# Blueprint: Fix 8 Reported Noodlecup Bugs

This blueprint documents the exact root cause, affected files, and systematic fix for all 8 user-reported bugs prior to modifying implementation code (`AGENTS.md` Rule 1).

## Summary Matrix

| # | Bug | Root Cause | Primary Files |
|---|---|---|---|
| 1 | Version numbers (`v26.14.0`, `26.14.0`, `1.2.3`) autolinked as hyperlinks | `parseFileReference` only checked `/\.[A-Za-z0-9]{1,10}$/` — all-numeric extensions like `.0`, `.3`, `.14` pass. Also `linkifyLine` does not protect existing markdown links `[label](url)`. | `apps/console/src/lib/fileLinks.ts`, `apps/console/src/lib/fileLinks.test.ts` |
| 2 | File mentions & `file://` links should show a T3-style file icon and open in right-panel `Files` tab | `MarkdownRenderer` ignores `file://` links (routes them as `<a href="file://...">`). `FileReferenceLink` shows no file-type icon and opens a menu instead of opening the file in the right-panel `Files` tab. `RightPanel` / `FilesTab` have no `initialFilePath` / `openFileRequest` seam. | `apps/console/src/lib/fileLinks.ts`, `apps/console/src/lib/fileIcons.ts`, `apps/console/src/components/FileReferenceLink.tsx`, `apps/console/src/components/markdown/MarkdownRenderer.tsx`, `apps/console/src/components/RightPanel.tsx`, `apps/console/src/components/panel/FilesTab.tsx`, `apps/console/src/lib/rightPanelPrefs.ts`, `apps/console/src/App.tsx` |
| 3 | Flat `Files` list → real collapsible File Manager (folder + file tree, read-only viewer) | `FilesTab.tsx` renders a flat `results.map(...)` button list from `GET /api/projects/:id/files`. | `apps/console/src/lib/fileTree.ts`, `apps/console/src/lib/fileTree.test.ts`, `apps/console/src/components/panel/FilesTab.tsx` |
| 4 | Inconsistent text sizes across response + subtle opacity shade for `(parenthetical)` prose | `.md-body code` uses `0.84em`, `.md-body kbd` uses `0.82em`, `.md-body table/th/td` and `RichTable` use `0.88em`, `RichCodeBlock` diff uses `12.5px`. No prose decorator exists for parenthetical remarks. | `apps/console/src/index.css`, `apps/console/src/components/markdown/RichTable.tsx`, `apps/console/src/components/markdown/RichCodeBlock.tsx`, `apps/console/src/lib/markdownDecorators.ts`, `apps/console/src/lib/markdownDecorators.test.ts`, `apps/console/src/components/markdown/MarkdownRenderer.tsx` |
| 5 | T3-style file links + semantic green/red metric colors | `file://` markdown links render as raw underlined anchors. Metric deltas/badges (`+12.4%`, `-5.2%`, `↑`, `↓`, `PASS`, `FAIL`, `OK`, `ERROR`) render as flat monochrome text. Theme lacks `--success-text` token for readable light/dark contrast. | `apps/console/src/theme.css`, `apps/console/src/lib/markdownDecorators.ts`, `apps/console/src/lib/markdownDecorators.test.ts`, `apps/console/src/components/FileReferenceLink.tsx`, `apps/console/src/components/markdown/MarkdownRenderer.tsx` |
| 6 | Sidebar filter tabs (`All`, `Pinned`, `Unread`, `Archived`) overflow when shrinking to 180px | Filter button row in `Sidebar.tsx` has `flex items-center gap-0.5` with no `min-w-0`, no `overflow-x-auto`, and no `flex-wrap`. | `apps/console/src/components/Sidebar.tsx` |
| 7 | Model switching should prepare a context handoff sized to the target model's context window | `session-manager.ts` closes and reopens an idle session when `model`/`effort` changes, but `maybeQueueHandoff` only runs when switching `profileId` (no existing session row for `(thread, profile)`). It does NOT pass a bounded handoff sized to the target model's `knownContextWindow` when the context shrinks or exceeds the target model's budget. | `apps/server/src/runtime/context-estimate.ts`, `apps/server/src/runtime/context-estimate.test.ts`, `apps/server/src/runtime/handoff.ts`, `apps/server/src/runtime/handoff.test.ts`, `apps/server/src/runtime/session-manager.ts`, `apps/console/src/lib/models.ts` |
| 8 | Thread read/unread tracking & notifications are broken | (a) `isUnread`, `matchesStatusFilter("unread")`, `groupActivity`, and `ThreadMenu` only check `(thread.lastReadAt ?? 0) === 0` — never `updatedAt > lastReadAt`, so background threads that complete turns after creation/reading NEVER turn unread. (b) Selecting a thread in `App.tsx` does NOT mark it read (`lastReadAt: Date.now()`). (c) Server `session-manager.ts` sets `updatedAt` on status completion, and `useWorkspace.ts` polls `api.threads()` every 4s, which can overwrite optimistic read state if a stale response lands or if `handleSelectThread` didn't persist. (d) Notification effect in `App.tsx` only fires on `ws.threads` status transition from `running` → non-`running` when polled; if a thread finishes between polls or the tab is unfocused and permissions were already granted, the WS event refreshes only the active thread — non-active threads miss timely transitions or double-fire/skip when `document.hasFocus()` is false on Electron/window focus edge cases. | `apps/console/src/lib/sidebar.ts`, `apps/console/src/lib/sidebar.test.ts`, `apps/console/src/lib/threadFilter.ts`, `apps/console/src/lib/threadFilter.test.ts`, `apps/console/src/lib/notifications.ts`, `apps/console/src/lib/notifications.test.ts`, `apps/console/src/components/ThreadMenu.tsx`, `apps/console/src/state/useWorkspace.ts`, `apps/console/src/App.tsx` |

## Detailed Design

### Bug 1 — Reject version numbers & protect markdown links in `fileLinks.ts`
- Tighten `parseFileReference(raw)`:
  - Reject bare numeric / semver-like tokens where the extension is purely numeric (e.g., `v26.14.0`, `26.14.0`, `1.2.3`, `0.1`, `3.14.159`). Require the extension to contain at least one ASCII letter (`/\.[A-Za-z][A-Za-z0-9]{0,9}$/` or known alphanumeric extensions with a letter such as `.ts`, `.md`, `.mp4`, `.h264` — Wait: `.mp4` has letters; reject purely numeric extensions `^\d+$`).
  - Also reject dotted numeric-only stems with optional leading `v`/`V` (e.g. `v26.14.0`, `V1.0.0-rc1` with no directory separator and no recognized file extension).
- Update `linkifyLine(line)`:
  - Protect existing markdown links `[label](url)` alongside inline code spans `` `...` `` so we never double-wrap or corrupt `[retrieval-eval-summary.md](file:///...)` or `[docs](https://...)`.
- Add helper `parseFileUri(href, projectRootPath?)`:
  - Safely parses `file:///abs/path/to/file.ext` (handles URL decoding, optional `#L12` or `:12` line suffix).
  - If `projectRootPath` is provided and the path is inside `projectRootPath`, returns `{ path: relativePath, absolutePath, insideProject: true, raw, line, column, name }`.
  - Otherwise returns `{ path: absolutePath, absolutePath, insideProject: false, raw, line, column, name }` (so UI opens in IDE fallback or shows full path cleanly).

### Bug 2 — File-type icons + open in right-panel `Files` tab
- Create `apps/console/src/lib/fileIcons.ts` (pure mapping from filename/extension → semantic icon category: `markdown`, `code`, `config`, `data`, `image`, `style`, `shell`, `text`, `file`).
- Create a small reusable monochrome `FileTypeIcon` component (in `apps/console/src/components/FileReferenceLink.tsx` or `FileTypeIcon.tsx`) using `lucide-react` icons only.
- Update `FileReferenceLink`:
  - Renders T3-style compact pill/inline link with `FileTypeIcon` + clean basename (for `file://` links, full path in `title` tooltip) or original raw path (for inline `src/app.ts:42`).
  - Primary click calls `onOpenFile(reference)` (opens right-panel **Files** tab directly to that file read-only).
  - For files outside the project root (or when user clicks the subtle secondary menu / "Open in IDE"), falls back cleanly to `onOpenInApp(app, reference)`.
- Wire `RightPanel` / `rightPanelPrefs`:
  - Add optional `filePath?: string` to `RightPanelTab` (or a `fileOpenRequest: { path: string; token: number } | null` prop on `RightPanelDeps`) so clicking any file link in a thread opens (or focuses) the `Files` tab and immediately selects + loads that file in the File Manager viewer. Using a `fileOpenRequest` with monotonic token guarantees clicking the same file again re-opens/focuses it reliably without polluting persisted tab state with transient requests.
- Update `MarkdownRenderer`:
  - Pass `projectRootPath` and `onOpenFileInPanel` (optional) so `file://` links AND `noodlecup-file://` links both render with `FileReferenceLink` and open in the Files tab.

### Bug 3 — Real File Manager (Folder + File Tree) in `FilesTab.tsx`
- Create `apps/console/src/lib/fileTree.ts` + `apps/console/src/lib/fileTree.test.ts`:
  - `buildFileTree(entries: ProjectFileEntry[]): FileTreeNode[]` — builds nested folder/file hierarchy, folders first, alphabetical case-insensitive sort at every level.
  - `filterFileTree(nodes, query)` — case-insensitive match on name or path, preserving matching ancestor folders automatically.
  - `ancestorFolders(filePath: string): string[]` — returns all parent folder paths so opening a deep file from chat auto-expands its ancestor folders.
  - `flattenVisibleTree(nodes, expanded: ReadonlySet<string>)` — flat render list with `depth` for accessible, crisp tree rendering.
- Upgrade `FilesTab.tsx`:
  - Load project file listing from `api.projectFiles(projectId, "", 500)` (normalized via `normalizeProjectFilesResponse`).
  - Render collapsible folder/file tree with `ChevronRight`/`ChevronDown`, `Folder`/`FolderOpen`, and `FileTypeIcon`.
  - Support a search input that filters the tree (auto-expanding matching folders) and a compact toggle button to collapse/expand the tree pane in narrow right-panel widths so the code viewer always stays readable.
  - Keep read-only line-numbered viewer, Copy, Snippet, Open in IDE, and calm 403 secret-file banner intact.
  - Accept optional `openFileRequest?: { path: string; token: number } | null` to auto-select a file, expand its ancestor folders, and fetch its contents.

### Bug 4 — Consistent typography & subtle opacity shade for `(parenthetical)` prose
- In `apps/console/src/index.css`:
  - Set `.md-body code`, `.md-body kbd`, `.md-body table`, `.md-body th`, `.md-body td` to `font-size: 1em` so body text, tables, CSV code blocks, lists, blockquotes, and inline prose share the exact same font size — ONLY headings (`h1`–`h6`) differ in size.
  - Add `.md-paren` class (`opacity: 0.65`) for parenthetical prose remarks `(like this one)`.
- In `RichTable.tsx` and `RichCodeBlock.tsx`:
  - Remove hardcoded `text-[0.88em]` and `text-[12.5px]` overrides so they inherit `.md-body` font size seamlessly.
- Create `apps/console/src/lib/markdownDecorators.ts` + `markdownDecorators.test.ts`:
  - Pure tokenizer `decorateProseText(text: string): DecoratedSegment[]` that splits ONLY plain prose text nodes (never code blocks, inline code, links, or URLs) into:
    - `paren` segments: balanced parenthetical text `(like this)` (excluding empty `()` or single-letter markers if desired; clean balanced matching).
    - `metric-up` / `metric-down` segments (Bug 5).
    - `text` segments: untouched text.
- In `MarkdownRenderer.tsx`:
  - Apply `decorateProseText` to text children inside prose containers (`p`, `li`, `td`, `th`, `blockquote`) while leaving `code`, `pre`, `a`, and math untouched.

### Bug 5 — Semantic metric colors (CSS tokens only)
- In `apps/console/src/theme.css`:
  - Add `--success-text: #15803d;` (light) and `--success-text: #4ade80;` (dark) alongside existing `--destructive-text` and `--warning-text`.
- In `apps/console/src/lib/markdownDecorators.ts`:
  - Decorate only unambiguous semantic metric/status tokens:
    - Positive (`text-[var(--success-text)]`): `↑`, signed positive percentages/deltas like `+12.4%`, `+5`, `+0.03` (bounded word boundary, not inside URLs/versions/dates), and standalone uppercase status tokens `PASS`, `PASSED`, `OK`.
    - Negative (`text-[var(--destructive-text)]`): `↓`, signed negative percentages/deltas like `-5.2%`, `-3`, `-0.04` (only when clearly a delta — not hyphenated words like `read-only` or dates `2026-12-26`), and standalone uppercase status tokens `FAIL`, `FAILED`, `ERROR`.
  - Keep it conservative and readable: zero decoration on dates, versions, IDs, or ordinary hyphenated prose.

### Bug 6 — Sidebar filter tabs overflow fix
- In `apps/console/src/components/Sidebar.tsx`:
  - Give the search/filter container `min-w-0`.
  - Give the `THREAD_STATUS_FILTERS` strip `min-w-0 flex-wrap items-center gap-0.5 overflow-x-auto` (actually `flex flex-wrap items-center gap-0.5` ensures all 4 tabs stay visible without clipping or horizontal scrollbar at 180px, AND never overflow outside the sidebar border at any width 180px–420px; each button gets `shrink-0 whitespace-nowrap`).

### Bug 7 — Model-switch context handoff sized to target model's context window
- In `apps/server/src/runtime/context-estimate.ts`:
  - Add pure helper `computeHandoffBudget(opts: { fromModel?: string | null; toModel?: string | null; estimatedTokens: number; defaultMaxChars?: number }): { needsHandoff: boolean; maxChars: number; maxTurns: number; perMessageChars: number; targetLimitTokens: number | null; reason: string | null }`:
    - Uses `knownContextWindow(toModel)` (never fabricates a limit; `null` stays `null`).
    - When `targetLimitTokens !== null`: allocates a safe bounded handoff budget (e.g. 25% of target context window in chars, clamped between `1_500` and `24_000` chars assuming ~4 chars/token) so a smaller target model gets a tighter, proportionally sized summary.
    - Triggers `needsHandoff = true` when switching models on a thread that already has history AND either:
      - `targetLimitTokens !== null && estimatedTokens > targetLimitTokens * 0.8` (context exceeds safe budget for target model), OR
      - `fromLimitTokens !== null && targetLimitTokens !== null && targetLimitTokens < fromLimitTokens` (downgrading to a smaller context window model).
    - When `targetLimitTokens === null`, stays honest (`targetLimitTokens: null`, uses the safe default `maxChars: 6000` if a handoff is already needed for cross-profile switch).
- In `apps/server/src/runtime/session-manager.ts`:
  - Track `lastModel` (or compare `existing.model` / `thread.model`) on model change in `getOrCreate`:
    - Before closing an existing idle session due to a model change (`previousModel !== thread.model`), compute `computeHandoffBudget` using persisted events.
    - If `needsHandoff` is true, queue `live.pendingHandoff = buildHandoffPrompt(history, { maxChars, maxTurns, perMessageChars })` and emit a `handoff` timeline event with `profileName: "${profile.name} (${thread.model})"` (reusing the existing `handoff` event shape — zero schema change required).

### Bug 8 — Thread read/unread tracking & notifications
- **Canonical unread semantics** (pure helper in `apps/console/src/lib/sidebar.ts` and reused by `threadFilter.ts` and `ThreadMenu.tsx`):
  ```ts
  export function isUnread(thread: ThreadRecord): boolean {
    const readAt = thread.lastReadAt ?? 0;
    if (readAt === 0) return true;
    return thread.updatedAt > readAt;
  }
  ```
  - Wait: check existing unit tests in `sidebar.test.ts` and `threadFilter.test.ts`!
    - In `sidebar.test.ts`, helper `thread()` sets `createdAt: 0, updatedAt: 0`. If `lastReadAt: 5`, `0 > 5` is `false` (read). If `lastReadAt: undefined`/`0`, returns `true` (unread).
    - In `threadFilter.test.ts`, helper `thread()` sets `lastReadAt: 1, updatedAt: 1`. If `lastReadAt: 4`, `1 > 4` is `false` (read). If `lastReadAt: 0`, returns `true` (unread).
    - When a thread runs and finishes at `t = 1000` while the user last read it at `t = 500`, `updatedAt (1000) > lastReadAt (500)` → **automatically unread**!
    - When the user clicks/views that thread (or marks as read), we persist `lastReadAt: Math.max(Date.now(), thread.updatedAt)` → `updatedAt > lastReadAt` becomes `false` (read)!
    - When the user clicks "Mark as unread", we persist `lastReadAt: 0` → `isUnread` becomes `true`!
- **Mark read on open & active-thread protection (`useWorkspace.ts` + `App.tsx`)**:
  - In `App.tsx`: when `handleSelectThread(id)` opens a thread (or when the active thread transitions from `running` to idle/error while the user IS actively viewing it with `document.hasFocus()`), call `ws.markThreadRead(id)` (which optimistically sets `lastReadAt` locally and persists via `PATCH /api/threads/:id`).
  - In `useWorkspace.ts`: track a `pendingReadRef = new Map<string, number>()` mapping `threadId → targetLastReadAt` so a background 4s `api.threads()` poll response that started before the `PATCH` completed cannot overwrite an optimistic read/unread state with a stale `lastReadAt`! Clear the entry once the server returns `lastReadAt >= target` (or for explicit mark-unread `0`, once server returns `0`).
- **Notifications (`App.tsx` + `notifications.ts`)**:
  - Track `lastNotifiedTurnRef` (keyed by `${thread.id}:${thread.updatedAt}:${thread.status}`) so the same completed turn never double-notifies across polls.
  - Seed initial `threadStatusRef` on the first load without firing spurious notifications for already-idle threads.
  - Fire notifications cleanly when a thread transitions `running` → `idle`/`error` AND either `t.id !== ws.activeThreadId` OR `!document.hasFocus()`.
  - Also export a pure helper `shouldNotifyForTransition(prevStatus, nextThread, activeThreadId, isWindowFocused)` in `notifications.ts` with comprehensive unit tests.
  - Note: in `ThreadMenu.tsx`, `isUnread` should reuse `isUnread(thread)` from `lib/sidebar.ts` (zero duplication).

## Non-Goals / Constraints
- Zero SQL outside `packages/db/` (no schema migration required — existing `last_read_at`, `updated_at`, `thread_sessions`, and `handoff` events cover everything cleanly).
- Zero hardcoded hex colors in modified/new TS/TSX files (CSS tokens in `theme.css` only).
- Zero native `<select>`.
- All pure helpers colocated with `*.test.ts`.
