# Noodlecup — Topbar Removal, Thread Context Menu & Composer Status Bar Blueprint

> Branch base: `feat/topbar-removal` (branched from `refactor/console-modular-ui` `11d8ca2`).
> Owner: `acp-opencode` / `opencode/muse-ember-1.1-free` (free provider agent).
> Goal: Remove the top header bar inside the main chat view for a calmer BB-style full-height canvas, move thread actions into a left-sidebar popup menu, and place permissions + project/git branch + token/cost + context donut chart in a compact status bar **below** the chat composer.

---

## 1. Visual Target

```text
┌──────────────┬──────────────────────────────────────────────────────┐
│ Noodlecup  ◧ │                                                      │
│ [All Proj ⌄] │   (NO topbar — chat timeline runs cleanly top-down)  │
│ [+ New Thr]  │                                                      │
│              │              Hi                                      │
│ 📌 My task ⋯ │   Hi! How can I help you today?                      │
│   ● other  ⋯ │                                                      │
│              │                                                      │
│ ▸ Archived   │                                                      │
│              │  ┌────────────────────────────────────────────────┐  │
│ ⚙ Providers  │  │ Message…                                       │  │
│              │  │ [+]  [Gemini Helium ⌄]  [Thoughts]  [🎤] [↑]   │  │
│              │  └────────────────────────────────────────────────┘  │
│              │  [Ask|Auto]  📁 noodlecup  ⎇ main  ·  12.4k tok  ◔ 24% │
└──────────────┴──────────────────────────────────────────────────────┘
```

*(Note: move the `Thoughts` toggle cleanly into the Composer toolbar or status bar, and `wsState` dot subtly into the status bar right edge so zero essential controls are lost when `ThreadHeader.tsx` is removed!)*

---

## 2. Thread Row Popup Menu (Left Sidebar)

Every thread row in `Sidebar.tsx` gets a subtle hover/focus `MoreHorizontal` (`⋯`) trigger (also openable via right-click `contextmenu`!) using `@base-ui/react/menu` (`ui/menu.tsx`), with all 8 actions:

1. **Pin / Unpin** — toggles `pinnedAt` (unix ms or `null`); pinned threads sort first with a tiny `Pin` icon.
2. **Mark as unread / read** — toggles `lastReadAt` (`0` vs `Date.now()`); unread threads show a crisp accent dot + bold title.
3. **Notification** — submenu/inline selector: `Inherit` | `All` | `Input only` | `Muted` (`notificationLevel`). *(Matches `mobile` branch enum identically!)*
4. **Cost** — read-only info row showing real reported cost / token usage for the thread (e.g., `$0.04 · 12.4k tok`, or `Cost: — (not reported)` honestly when the harness doesn't emit cost — never fabricate dollars!).
5. **Rename** — opens compact inline input or small Base UI dialog to rename the thread (`PATCH /api/threads/:id`).
6. **Regenerate name** — calls `POST /api/threads/:id/regenerate-title` (derives a crisp 3–7 word title from the first user message in `thread_events`, updating `threads.title`).
7. **Archive / Unarchive** — toggles `archivedAt`; archived threads move under a collapsible `Archived (N)` section in the sidebar.
8. **Delete** — confirmation prompt before calling `DELETE /api/threads/:id` (clears `activeThreadId` cleanly if active).

---

## 3. Bottom Status Bar (`components/ComposerStatusBar.tsx`)

Single sleek hairline row directly **below** the chat composer box (`px-1 pt-1.5 text-[11px] text-[var(--muted-foreground)]`), horizontally compact and responsive:

- **Permission toggle (`Ask | Auto`)** — segmented control wired to `PATCH /api/threads/:id` `{ permissionMode }`.
- **Project name** — `Folder` icon + `activeProject.name` (tooltip shows full `rootPath`).
- **Project git branch** — `GitBranch` icon + live branch from `GET /api/projects/:id/git` (hidden gracefully if not a git repo; shows short commit SHA if detached HEAD).
- **Token usage & cost** — subtle readout (`12.4k tok` / `$0.04` when reported, or `— tok` when not yet reported by harness).
- **Context window donut chart (`components/ContextDonut.tsx`)** — crisp tiny inline SVG ring (`15px × 15px`, zero chart-lib bloat!) shifting color `--muted-foreground` -> `--warning-text` (>=75%) -> `--destructive-text` (>=90%), showing tooltip/title with exact percent & token fraction (`—` when unknown).
- **Right edge:** subtle `wsState` connection dot (`open` green / `connecting` / `closed` amber) + tiny `Thoughts` toggle icon button (moved from removed topbar).

---

## 4. Minimal Backend & Schema Additions (Merge-Safe with `mobile` & `context`)

### `packages/domain`
- Extend `ThreadSchema` & `PatchThreadSchema` with optional nullable fields using **exact names matching `mobile` branch**:
  - `pinnedAt?: number | null`
  - `archivedAt?: number | null`
  - `lastReadAt?: number` (default `0`)
  - `notificationLevel?: "inherit" | "all" | "input-only" | "muted"` (default `"inherit"`)
- Add `ProjectGitInfoSchema`: `{ isGitRepo: boolean, branch: string | null, detached: boolean }`.
- Add `ThreadStatsSchema`: `{ inputTokens: number | null, outputTokens: number | null, costUsd: number | null, contextUsedPct: number | null, contextUsedTokens: number | null, contextLimitTokens: number | null }`.

### `packages/db`
- Add idempotent `ALTER TABLE` guard inside `packages/db/src/client.ts` (checking `PRAGMA table_info(threads)`) for `pinned_at`, `archived_at`, `last_read_at`, `notification_level` so it merges smoothly alongside `mobile`'s Migration 002 without clashing!
- Update `toThread` / `create` / `patch` in `repositories.ts`, sorting pinned threads first and filtering or returning archived cleanly.
- Zero SQL outside `packages/db`.

### `apps/server`
- `apps/server/src/runtime/git-info.ts` (+ `git-info.test.ts`): read-only `getProjectGitInfo(rootPath)` running `git -C <rootPath> rev-parse --abbrev-ref HEAD` (and `--short HEAD` if detached), returning `{ isGitRepo: false, branch: null, detached: false }` gracefully on non-git dirs or missing `git`.
- `apps/server/src/runtime/title-gen.ts` (+ unit test): pure `deriveThreadTitle(events)` creating a clean, readable 3–7 word title from the first `user_message` (stripping markdown fences/URLs, max 60 chars, fallback `"New Thread"`).
- Routes in `apps/server/src/app.ts`:
  - `GET /api/projects/:id/git`
  - `POST /api/threads/:id/regenerate-title`
  - `GET /api/threads/:id/stats` (returns real `null` fields honestly when harness doesn't emit token/cost data — never fabricates values!).

---

## 5. Parallel-Work Boundary & Merge Safety
- **Do NOT** edit `ModelSelector.tsx`, `lib/models.ts`, `FolderBrowserDialog.tsx`, `ManageProjectsDialog.tsx`, `ProjectSelector.tsx`, or `ui/popover.tsx`.
- Keep edits to `Composer.tsx` strictly minimal (pass `Thoughts` toggle or render `<ComposerStatusBar>` directly beneath it in `App.tsx`).
- Delete `ThreadHeader.tsx` only after verifying every control (`title`, `permissionMode`, `Thoughts`, `project`, `wsState`) is relocated cleanly.

## 6. Verification Criteria
- `pnpm -r build`, `pnpm -r typecheck`, `pnpm test` all pass cleanly.
- Unit tests cover: `deriveThreadTitle`, `getProjectGitInfo` (temp git repo + non-git dir), DB `pinnedAt`/`archivedAt`/`lastReadAt`/`notificationLevel` round-trip, server `/api/projects/:id/git` + `/api/threads/:id/regenerate-title` + `/api/threads/:id/stats`.
- Headless Chrome screenshot check verifying **no topbar**, clean thread `⋯` menu, and bottom status bar below the composer.
