# Noodlecup — Fresh New-Thread Start Page, Projectless Threads & Collapsible Sidebar Blueprint

> Status: **Ready to execute after `thr_tf4mubr95h` (topbar removal) merges** so `Sidebar.tsx` and `App.tsx` merge cleanly without conflicts.
> Goal: Match BB's flagship calm start flow — clicking **`+ New Thread`** opens a **fresh centered start screen** (chatbar centered, Project Selector + Git Branch Selector directly below it), allows **projectless threads** (`projectId: null`), and makes the sidebar show **all projects and threads** with per-project collapse toggles.

---

## 1. Visual Target — Fresh New-Thread Page (`components/NewThreadView.tsx`)

Clicking **`+ New Thread`** does **NOT** insert an empty `"New Thread"` row into SQLite. It switches the main view to a clean, centered start screen:

```text
┌──────────────────────────────────────────────────────────────────────┐
│                                                                      │
│                          🍜  Noodlecup                               │
│                      What are we working on?                         │
│                                                                      │
│   ┌──────────────────────────────────────────────────────────────┐   │
│   │  Message… (Enter to send, Shift+Enter for newline)           │   │
│   │  [+]  [Gemini Helium [HIGH] ⌄]                   [🎤]  [↑]   │   │
│   └──────────────────────────────────────────────────────────────┘   │
│   [ 📁 No project / noodlecup ⌄ ]   [ ⎇ main ⌄ ]   [ Ask | Auto ]   │
│                                                                      │
└──────────────────────────────────────────────────────────────────────┘
```

- **Centered vertically & horizontally** (`max-w-2xl w-full mx-auto`).
- Reuses the **exact same `<Composer>`** component (`+` attach/prompts/skills menu, custom `<ModelSelector>` with deduplicated efforts, voice input, Send button).
- **Compact selector strip directly below the chatbar:**
  1. **Project Selector pill** — `@base-ui/react/popover` listing:
     - `No project` (starts a standalone projectless thread!)
     - Searchable list of managed projects (`Folder` icon, `name`, `compactPath`).
     - Footer action: **`+ Browse Folder…`** (opens `FolderBrowserDialog`!).
  2. **Git Branch Selector pill** *(visible when a git-backed project is selected)* — `@base-ui/react/popover` listing:
     - Searchable local branches from `GET /api/projects/:id/git/branches` (marking current `HEAD` with `Check` and subtle `current` badge).
     - Option to stay on current checkout branch or select another branch (if different from `HEAD`, checks out or records `branchName` cleanly — see §3).
  3. **Permission mode toggle (`Ask | Auto`)** — sets the initial `permissionMode` for the new thread.
- **Lazy creation on Send:** only when the user hits **Send** does the app:
  1. `POST /api/threads` with `{ projectId: draftProjectId, profileId, model, effort, permissionMode, branchName, title: derivedFromFirstMessage }`.
  2. `POST /api/threads/:id/messages` with the first prompt + attachments.
  3. Select the newly created thread and transition seamlessly into the live streaming timeline!

---

## 2. Sidebar — All Projects & Threads, Collapsible (`components/Sidebar.tsx`)

- **Always shows all projects and threads** (never hides other projects' threads behind a single-project filter!).
- **Top controls:** brand header (`Noodlecup` + sidebar collapse button) + **`+ New Thread`** button (opens `NewThreadView`).
- **Two clear sections:**
  1. **`Threads` (No project)** *(collapsible section, shown when projectless threads exist)* — threads with `projectId === null`.
  2. **`Projects`** header (with `Manage` and `Add` buttons opening `ManageProjectsDialog` / `FolderBrowserDialog`):
     - Every project renders as a **collapsible group** with:
       - Left chevron toggle (`ChevronDown` / `ChevronRight`, persisted in `localStorage` under `noodlecup:collapsed-projects`).
       - `Folder` icon + project name + thread count badge.
       - Subtle hover `+` button (opens `NewThreadView` pre-selected to that project!).
       - Thread rows beneath (pinned first, status dot, unread dot, harness chip, `⋯` thread menu from `thr_tf4mubr95h`).
- Empty state when zero projects exist still allows starting a **projectless thread immediately** OR clicking `Add` to browse a project folder!

---

## 3. Minimal Backend & Schema Changes

### `packages/domain/src/schemas.ts`
- `ThreadSchema.projectId`: `z.string().nullable()` (was `z.string()`).
- `CreateThreadSchema.projectId`: `z.string().nullable().optional()` (defaults to `null`).
- `ThreadSchema` / `CreateThreadSchema` / `PatchThreadSchema`: add optional `branchName: z.string().nullable().optional()`.
- `ProjectGitBranchesSchema`: `{ isGitRepo: boolean, currentBranch: string | null, detached: boolean, branches: string[] }`.

### `packages/db`
- **Safe SQLite migration** inside `packages/db/src/client.ts` (zero SQL outside `packages/db`):
  - If `threads.project_id` is currently `NOT NULL` (check `PRAGMA table_info(threads)`), rebuild `threads` inside one `BEGIN IMMEDIATE` transaction with `project_id TEXT NULL REFERENCES projects(id)` and `branch_name TEXT`, preserving **100%** of existing rows and foreign keys (`PRAGMA foreign_keys = OFF` during swap, restored + verified afterward!).
  - Fresh installs create `threads` with nullable `project_id` and `branch_name` directly in `MIGRATION_001_SQL` / `schema.ts`.
- Update `ThreadsRepository`:
  - `toThread`: `projectId: r.project_id ?? null`, `branchName: r.branch_name ?? null`.
  - `create`: accepts `projectId: input.projectId ?? null`, `branchName: input.branchName ?? null`.
  - `list(projectId?)`: when `projectId === null`, returns projectless threads; when `undefined`, returns all threads.
  - `ProjectsRepository.delete(id)`: keep ordered cleanup of that project's threads (projectless threads untouched!).

### `apps/server`
- **Projectless thread `cwd` (`src/runtime/session-manager.ts`):**
  - When `thread.projectId === null`, create & use a dedicated isolated directory `join(noodlecupHome, "scratch", thread.id)` so agents never touch an unintended repository!
- **Git branches helper (`src/runtime/git-info.ts`):**
  - Add `listProjectGitBranches(rootPath)` using `git -C <rootPath> branch --format='%(refname:short)'` + `rev-parse --abbrev-ref HEAD`.
  - Expose `GET /api/projects/:id/git/branches`.
  - Optional branch validation on `POST /api/threads`: if `branchName` is provided on a git project and differs from current HEAD, verify it exists (never silently run destructive `checkout --force`; return `409` if worktree is dirty or let v5 worktrees handle isolated branch checkouts!).
  - *Clean safe v1 behavior:* record `branchName` on the thread and only switch branches with `git -C <rootPath> checkout <branch>` when explicitly requested **and** working tree has no uncommitted conflicts (returning clear `409` error otherwise).

---

## 4. Verification Criteria
- **DB tests (`packages/db/src/db.test.ts`):**
  - Upgrade path from old `NOT NULL project_id` schema preserves all existing threads & events.
  - Creating, listing, patching, and deleting a projectless thread (`projectId: null`) works with foreign keys ON.
- **Server tests (`apps/server/src/server.test.ts` & `git-info.test.ts`):**
  - Projectless thread spawns inside `<noodlecupHome>/scratch/<threadId>`.
  - `GET /api/projects/:id/git/branches` returns real local branches on a temp git repo and `{ isGitRepo: false, branches: [] }` on non-git dirs.
- **Console checks:**
  - `pnpm -r build`, `pnpm -r typecheck`, `pnpm test` all pass.
  - Headless Chrome screenshot verifying:
    1. Fresh `NewThreadView` centered chatbar + Project Selector + Git Branch Selector + `Ask | Auto` directly underneath.
    2. Sidebar listing `No project` threads + ALL projects with collapsible chevrons.
