# Workspace Top Bar & Docked Right Panel Blueprint

## Goal
Add two cohesive IDE-grade workspace surfaces while strictly reusing every existing shared component (`ThreadMenu`, `ProviderIcon`, `ContextDonut`, `GitBranchSelector`, `CopyButton`, `RichCodeBlock`, `Timeline`, `Composer`, `MODULES` registry):

1. **Minimal Workspace Top Bar** (`WorkspaceTopBar.tsx`):
   - **Left:** active thread title (truncated, double-click or menu rename) + **`⋯` options trigger** reusing the **exact existing `<ThreadMenu>`** popup (pin, read/unread, notifications, cost, rename, regenerate title, archive, delete).
   - **Right:** **"Open in App"** button (safe server-backed launcher for VS Code / Cursor / Zed / OS file manager) + **`PanelRight`** toggle button for the docked right panel.
2. **Docked Resizable Right Panel** (`RightPanel.tsx`):
   - Drag-resizable width (`320px`–`760px`, default `440px`), persisted safely in `localStorage` (`noodlecup:right-panel`).
   - Multi-tab workbench with `+ New Tab` picker supporting:
     - **`Info`** — current thread metadata (profile/model/effort, project/branch/worktree, status, context fill, session ID, quick copy/actions).
     - **`Git Diff`** — live server-backed diff viewer (`GET /api/projects/:id/git/diff`) with changed files list (`+`/`-` counts, status badge), tinted diff view, refresh, copy patch.
     - **`Terminal`** — real interactive shell session scoped to the active project `rootPath` (or scratch dir for projectless threads) streamed over the existing WebSocket server via `TerminalManager`.
     - **`Browser`** — embedded safe URL preview tab (`http://`/`https://` only, back/forward/reload/open-external, sandboxed `<iframe>`).
     - **`Parallel Chat`** — open any thread or start a brand-new parallel thread side-by-side inside the right panel reusing `Timeline` + `Composer` + `ComposerStatusBar` (zero duplicated chat UI!).
     - **Any Activity Rail Module** (`Dashboard`, `Usage`, `Git`, `Home`, future plugins) rendered directly via the **exact same `getModules()` registry**.

## Strict Project Rule: Zero Duplication & Pure Components
- Reuse `<ThreadMenu>`, `<ProviderIcon>`, `<ContextDonut>`, `<GitBranchSelector>`, `<CopyButton>`, `<Timeline>`, `<Composer>`, `<ComposerStatusBar>`, `getModules()`, `compactPath()`, `formatTokens()`.
- Extract pure logic into `src/lib/` with unit tests (`gitDiff.ts`, `rightPanelPrefs.ts`, `browserUrl.ts`).
- Zero hardcoded hex colors — strict 3-tone zinc OKLCH tokens (`950` workspace, `900` chrome, `850` borders).
- Zero shell interpolation in any server route — always `spawn(cmd, args, { cwd, windowsHide: true })`.

## 1. Domain Schemas (`packages/domain/src/schemas.ts`)
Add (keeping all existing schemas intact):
- `GitDiffFileSchema`: `{ path: string, status: "modified" | "added" | "deleted" | "renamed" | "untracked", staged: boolean, additions: number, deletions: number, patch: string }`
- `ProjectGitDiffSchema`: `{ isGitRepo: boolean, branch: string | null, files: GitDiffFile[], totalAdditions: number, totalDeletions: number, truncated: boolean }`
- `OpenInAppInputSchema`: `{ app: z.enum(["vscode", "cursor", "zed", "files"]).default("vscode") }`

## 2. Server Runtime & Endpoints
1. **Git Diff (`apps/server/src/runtime/git-info.ts` + `git-info.test.ts`):**
   - `getProjectGitDiff(rootPath: string): Promise<ProjectGitDiff>`
   - Parses `git status --porcelain` + `git diff --numstat` + `git diff HEAD` (plus untracked file previews capped safely so huge repos never blow up memory; mark `truncated: true` if total patch > 200 KB).
   - Pure helper `parseUnifiedDiff(raw)` + unit tests in `git-info.test.ts`.
2. **Open in App (`apps/server/src/runtime/open-in-app.ts` + `open-in-app.test.ts`):**
   - Data-driven `APP_COMMANDS` table (`vscode` → `code`, `cursor` → `cursor`, `zed` → `zed`, `files` → `xdg-open`/`open`/`explorer`).
   - Validates directory exists on disk, spawns detached with `stdio: "ignore"`, never uses shell. Returns `{ ok: true, app }` or typed error (`404`/`400`/`501`).
3. **Interactive Terminal (`apps/server/src/runtime/terminal-manager.ts` + `terminal-manager.test.ts`):**
   - Manages lightweight per-tab shell sessions (`node:child_process` `spawn(shell, [], { cwd, env })` — zero native addon dependency so builds stay clean on every host!).
   - Clean lifecycle: `open(id, cwd)`, `write(id, data)`, `kill(id)`, `closeAll()`.
   - Exposes `onOutput(cb)` and `onExit(cb)` listeners; strips nothing needed for plain text output, caps in-memory scrollback ring buffer (e.g. 128 KB).
   - Cleanly wired in `apps/server/src/app.ts` over the **existing `/ws` endpoint** using typed JSON messages:
     - Client → Server: `terminal_open { termId, projectId?, threadId? }`, `terminal_input { termId, data }`, `terminal_close { termId }`
     - Server → Client: `terminal_output { termId, data, stream: "stdout" | "stderr" }`, `terminal_exit { termId, code }`
   - Kills all child shells cleanly on server `close()`.
4. **HTTP Routes (`apps/server/src/app.ts` + `server.test.ts`):**
   - `GET /api/projects/:id/git/diff` → `200 ProjectGitDiff` (404 if missing).
   - `POST /api/projects/:id/open-in` → validates `OpenInAppInputSchema`, launches external app (404 if project missing, 501 if binary unavailable).

## 3. Pure Console Helpers (`apps/console/src/lib/`)
- **`rightPanelPrefs.ts` (+ `rightPanelPrefs.test.ts`):**
  - `RightPanelTab`: `{ id: string, kind: "info" | "diff" | "terminal" | "browser" | "chat" | "module", title: string, moduleId?: string, threadId?: string, url?: string }`
  - `RightPanelState`: `{ open: boolean, width: number (clamped 320..760), activeTabId: string | null, tabs: RightPanelTab[] }`
  - Safe `localStorage` load/save under `noodlecup:right-panel`, plus pure helpers `addPanelTab`, `closePanelTab`, `updatePanelTab`, `clampPanelWidth`.
- **`browserUrl.ts` (+ `browserUrl.test.ts`):**
  - `normalizePreviewUrl(raw: string): { ok: true, url: string } | { ok: false, error: string }` — allows `http://` and `https://` only, auto-prepends `https://` for bare hosts like `localhost:3000` (uses `http://` for `localhost`/`127.0.0.1`/LAN IP), rejects `javascript:` / `data:` / `file:`.

## 4. Console Components (`apps/console/src/components/`)
1. **`WorkspaceTopBar.tsx`:**
   - Clean `h-11 shrink-0` bar (`bg-[var(--background)] border-b border-[var(--border-hairline)]`):
     - **Left:** active thread title (truncated, double-click inline rename) + `<ThreadMenu>` (`⋯` trigger, controlled `open`, reusing all 8 existing actions).
     - **Right:** compact **"Open in App"** dropdown (`VS Code`, `Cursor`, `Zed`, `File Manager` calling `api.openProjectInApp`) + **`PanelRight`** toggle button (`aria-pressed={rightPanelOpen}`, tooltip `"Toggle right panel (Ctrl+J)"`).
2. **`RightPanel.tsx`:**
   - Left drag-resize handle (`cursor-col-resize`, updates width live, persists on pointerup).
   - Compact tab bar (`h-10`, horizontal scroll, icon + title + `×` close) + **`+` New Tab menu** listing:
     - `Info`, `Git Diff`, `Terminal`, `Browser`, `Parallel Chat`
     - Divider → `Modules` section populated dynamically from `getModules()` (excluding duplicates of active rail-only chrome!).
   - Renders the active tab cleanly inside `flex-1 min-h-0 overflow-hidden`.
3. **Panel Tabs (`apps/console/src/components/panel/`):**
   - `InfoTab.tsx` — thread/profile/model/project/branch/worktree/context/session details + copy IDs via `<CopyButton>`.
   - `GitDiffTab.tsx` — file list sidebar/accordion + diff patch view (tinting `+`/`-`/`@@` with OKLCH `color-mix`), refresh + `<CopyButton>` for patch.
   - `TerminalTab.tsx` — connects over `wsUrl()`, sends `terminal_open`/`terminal_input`/`terminal_close`, monospace output scrollback, input bar + `Enter`, quick `Ctrl+C` / `Clear` / `Restart` buttons.
   - `BrowserTab.tsx` — URL bar, Reload, Open external, sandboxed `<iframe>` (`sandbox="allow-scripts allow-same-origin allow-forms allow-popups"`), calm note for sites blocking framing.
   - `ParallelChatTab.tsx` — thread picker (`Select` existing thread or `+ New parallel thread`), mounts a **self-contained secondary thread controller** (`useThreadSession(threadId)` extracted cleanly from `useWorkspace` or minimal dedicated hook reusing `api.events`/`wsUrl`/`foldTimeline`) rendering existing `<Timeline>` + `<Composer>`!
   - `ModuleTab`: simply renders `getModule(tab.moduleId)?.render(moduleContext)` — zero duplication!

## 5. `App.tsx` Wiring & Shortcuts
- Inside the right workspace column of the 3-pane shell:
  - Top: `<WorkspaceTopBar>` (shown when in `chat` with an active thread — keeps `Home`/`Dashboard`/`Usage`/`Git` clean).
  - Below: horizontal flex row splitting the **active module view (`flex-1 min-w-0`)** and the docked **`<RightPanel>`** (when `rightPanel.open` is true).
- Keyboard shortcut: **`Ctrl/Cmd + J`** toggles the right panel (matches VS Code/IDE muscle memory).
- Expose `api.projectGitDiff(id)` and `api.openProjectInApp(id, app)` in `apps/console/src/api.ts`.

## 6. Verification Checklist
- `pnpm -r build`
- `pnpm -r typecheck`
- `pnpm test` (including new `git-info`, `open-in-app`, `terminal-manager`, `server`, `rightPanelPrefs`, `browserUrl` tests)
- `grep -rn '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/{WorkspaceTopBar,RightPanel}.tsx apps/console/src/components/panel apps/console/src/lib/{rightPanelPrefs,browserUrl}.ts` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT merge into `main`).
