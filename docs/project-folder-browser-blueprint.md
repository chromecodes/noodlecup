# Noodlecup — Device Folder Browser & Project Manager Blueprint

> Branch base: `feat/project-folder-browser` (branched from `refactor/console-modular-ui` `4c014a4`).
> Owner: `pi` / `nvidia/qwen/qwen4-35b-a3b`.
> Why server-backed browsing: browsers withhold absolute filesystem paths from `<input type="file" webkitdirectory>`, and Noodlecup agents require real absolute `cwd` paths on the host machine (consistent with future Electron / Tailscale remote hosts).

---

## 1. Backend API & Security Design

### Domain Schemas (`packages/domain/src/schemas.ts`)
- `PatchProjectSchema`: `{ name?: string (min 1), rootPath?: string (min 1) }`
- `FsEntrySchema`: `{ name: string, path: string, isGitRepo: boolean, isHidden: boolean }`
- `FsQuickRootSchema`: `{ label: string, path: string }`
- `FsListResponseSchema`: `{ path: string, parentPath: string | null, quickRoots: FsQuickRoot[], entries: FsEntry[] }`
- `FsMkdirSchema`: `{ parentPath: string (min 1), name: string (min 1) }`

### DB Layer (`packages/db/src/repositories.ts`)
- Add `ProjectsRepository.patch(id: string, input: PatchProjectInput): ProjectRecord | null` (zero SQL outside `packages/db`).

### Server Helper (`apps/server/src/runtime/fs-browser.ts`)
- Pure filesystem helpers returning **directories only** (never reads file contents):
  - `getQuickRoots()`: returns existing roots from `[homedir(), join(homedir(), "projects"), join(homedir(), "Projects"), join(homedir(), "Desktop"), "/"]` (deduplicated).
  - `listDirectories(targetPath?: string, showHidden = false)`:
    - Rejects NUL bytes. Resolves via `path.resolve(targetPath || homedir())`.
    - Reads entries with `readdir(resolved, { withFileTypes: true })`; filters to directories (or symlinks pointing to directories via safe `stat`), skips dotfiles unless `showHidden` is `true`, marks `isGitRepo: existsSync(join(full, ".git"))`, sorts git repos & names cleanly case-insensitively.
    - Maps `ENOENT` -> 404, `EACCES`/`EPERM` -> 403, `ENOTDIR` -> 400 cleanly.
  - `createDirectory(parentPath: string, name: string)`:
    - Validates `name` is a single safe directory name (rejects empty, `.`, `..`, `/`, `\`, NUL bytes).
    - Joins strictly inside `path.resolve(parentPath)` and runs `mkdir` (returns `{ name, path, isGitRepo: false, isHidden }`).

### Server Routes (`apps/server/src/app.ts`)
- `PATCH /api/projects/:id` — rename project or update `rootPath` (returns `409` on duplicate `rootPath`, `404` if missing).
- `GET /api/fs/list?path=...&showHidden=0|1` — browse directories on the host device.
- `POST /api/fs/mkdir` — create a new folder inside the browsed parent directory.

## 2. Console UI (`apps/console/src/`)

Reuses `@base-ui/react/dialog`, `lucide-react`, `src/components/ui/*`, and BB OKLCH tokens (`var(--popover)`, `var(--border)`, `var(--surface-raised)`, `var(--surface-selected)`, `var(--file-accent)`, etc.).

### `components/FolderBrowserDialog.tsx`
- Opens as a crisp modal dialog (`Dialog` from `ui/dialog.tsx`).
- **Top bar:** quick-root chips (`Home`, `projects`, `/`), `Up` button, clickable breadcrumb segments for the current path, toggle button for **hidden folders** (`.dotfiles`), and inline **New Folder** creator.
- **Filter bar:** quick name filter inside the current directory.
- **Directory list:** fixed-height scrollable list (`h-[280px] overflow-y-auto`):
  - Single-click selects a folder (highlights with `--surface-selected`).
  - Double-click (or clicking the right `ChevronRight` button) navigates **into** that folder.
  - Displays `Folder` icon + subtle `git` badge when `isGitRepo === true`.
  - Clean empty, loading, and permission-denied (`403`) states.
- **Footer:** displays the selected folder path, editable **Project name** input (auto-populated from folder basename when creating a project; omitted in `pickOnly` mode when changing an existing project's folder), `Cancel`, and primary `Add Project` / `Use This Folder` button.

### `components/ManageProjectsDialog.tsx`
- Opened from the Sidebar `Projects` section header (`Manage` button with `Settings2` / `SlidersHorizontal` icon, alongside `Add`).
- Lists every project with:
  - Name (inline rename + Save), `rootPath` (monospace), thread count badge.
  - **Change folder** button (opens `FolderBrowserDialog` in `pickOnly` mode and calls `PATCH /api/projects/:id`).
  - **Delete** button (confirmation showing how many threads will be removed before calling `DELETE /api/projects/:id`).
- Footer has **`+ Add Project`** button opening `FolderBrowserDialog`.

### Wiring (`Sidebar.tsx`, `App.tsx`, `api.ts`, `useWorkspace.ts`)
- Add `api.patchProject`, `api.fsList`, `api.fsMkdir` in `apps/console/src/api.ts`.
- Clicking **`Add`** in `Sidebar.tsx` (or **`Browse Folder…`** in the empty Chat onboarding screen when `projects.length === 0`, or clicking **`+ New Thread`** when `projects.length === 0`) opens **`FolderBrowserDialog`** directly — no raw path typing required!
- Keep `AddProjectForm.tsx` minimal or replace its usage cleanly with `FolderBrowserDialog` (leaving an optional path jump inside the browser for power users).
- Preserve all existing chat onboarding guarantees (if a profile is ready and first project is added, automatically create & select the first thread!).

## 3. Tests & Verification
- `apps/server/src/runtime/fs-browser.test.ts` — covers `listDirectories` (dirs only, hidden toggle, `.git` detection, missing/invalid path errors) and `createDirectory` (valid creation, rejects `..`, `/`, `\`, empty, NUL).
- `apps/server/src/server.test.ts` — covers `PATCH /api/projects/:id`, `GET /api/fs/list`, and `POST /api/fs/mkdir`.
- `packages/db/src/db.test.ts` — covers `ProjectsRepository.patch`.
- Full checks: `pnpm -r build`, `pnpm -r typecheck`, `pnpm test`.
