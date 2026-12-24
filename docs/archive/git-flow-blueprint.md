# Git Flow & Branch Selector Blueprint

## Goal
Give Noodlecup a complete, safe, read/write git interface for every project root and expose a compact, BB-style `GitBranchSelector` popover usable directly in the workspace status bar and new-thread page.

## Non-Goals
- No force-push, reset --hard, rebase, merge, or destructive git operations.
- No shell interpolation (always `spawn("git", args, { cwd, windowsHide: true })`).
- No edits to `Timeline.tsx`, `ComposerStatusBar.tsx`, `PermissionSelector.tsx`, `ContextMeter.tsx`, `ProcessLoopBlock.tsx`, or `App.tsx` (owned by the parallel Workspace UI agent).

## 1. Domain Contracts (`packages/domain/src/schemas.ts`)
Add (without removing existing `ProjectGitInfoSchema` or `ProjectGitBranchesSchema`):

- `GitStatusSchema`:
  - `isGitRepo: boolean`
  - `branch: string | null` (branch name, or short SHA when `detached`)
  - `detached: boolean`
  - `dirty: boolean`
  - `changedCount: number`
  - `ahead: number`
  - `behind: number`
  - `isWorktree: boolean`
  - `worktreePath: string | null` (absolute path of current working tree when `isGitRepo`)
  - `worktreeLabel: string | null` (short display label, e.g. directory basename or `"main"` for primary checkout)
  - `branches: string[]`
- `GitCheckoutInputSchema`: `{ branch: string (min 1) }`
- `GitCreateBranchInputSchema`: `{ name: string (min 1), checkout?: boolean (default true) }`

Export inferred types: `GitStatus`, `GitCheckoutInput`, `GitCreateBranchInput`.

## 2. Server Git Runtime (`apps/server/src/runtime/git-info.ts`)
Reuse the existing `runGit(args, cwd)` helper (no shell, 5s timeout). Add:

1. `validateBranchName(name: string): string | null`
   - Reject empty, leading `-`, `..`, spaces, control chars, trailing `/`, `.lock`.
   - Use `git check-ref-format --branch <name>` as final authority when needed.
2. `getGitStatus(rootPath: string): Promise<GitStatus>`
   - Non-git / missing / empty path → `{ isGitRepo: false, branch: null, detached: false, dirty: false, changedCount: 0, ahead: 0, behind: 0, isWorktree: false, worktreePath: null, worktreeLabel: null, branches: [] }`.
   - Branch & detached HEAD via `rev-parse --abbrev-ref HEAD` (and `--short HEAD` if `HEAD`).
   - Local branches via `branch --format=%(refname:short)`.
   - Dirty state & `changedCount` via `status --porcelain` (count non-empty lines).
   - Ahead/behind via `rev-list --left-right --count HEAD...@{u}` (returns `0, 0` gracefully when no upstream is configured).
   - Worktree detection:
     - Compare `rev-parse --git-dir` and `rev-parse --git-common-dir` (resolved against `rootPath`). If they differ, `isWorktree = true`.
     - `worktreePath = rev-parse --show-toplevel`.
     - `worktreeLabel`: `basename(worktreePath)` when `isWorktree`, else `"main checkout"` (or null if non-git).
3. `createBranch(rootPath: string, name: string, checkout = true): Promise<CheckoutResult>`
   - Validate name first.
   - If `checkout`: run `git checkout -b <name>`.
   - Else: run `git branch <name>`.
   - Return `{ ok: true }` or `{ ok: false, error: firstStderrLine }`.

Add comprehensive unit tests in `apps/server/src/runtime/git-info.test.ts`:
- Normal repo status (clean, branch, branches list, `isWorktree: false`).
- Dirty repo status (`dirty: true`, `changedCount > 0`).
- Detached HEAD status.
- Real linked git worktree (`git worktree add ...`) → verifies `isWorktree: true`, `worktreePath`, `worktreeLabel`.
- `createBranch` creates and checks out (and rejects invalid names / duplicates).
- Non-git / missing directory returns clean `isGitRepo: false`.

## 3. Server HTTP Routes (`apps/server/src/app.ts`)
Add beside existing `/api/projects/:id/git` routes:
- `GET /api/projects/:id/git/status` → `200 GitStatus` (404 if project missing).
- `POST /api/projects/:id/git/checkout` → validates `GitCheckoutInputSchema`:
  - 404 if project missing.
  - 409 `{ error: "Working tree has uncommitted changes. Commit or stash before switching branches." }` if `!await isCleanWorkingTree(project.rootPath)`.
  - Calls `checkoutBranch(project.rootPath, body.branch)`. Returns 400 on failure, 200 with fresh `getGitStatus(project.rootPath)` on success.
- `POST /api/projects/:id/git/branches` → validates `GitCreateBranchInputSchema`:
  - 404 if project missing.
  - Calls `createBranch(project.rootPath, body.name, body.checkout ?? true)`. Returns 400 on failure, 201 with fresh `getGitStatus(project.rootPath)` on success.

Add integration tests in `apps/server/src/server.test.ts` covering status, create branch, checkout, dirty-tree 409, and 404.

## 4. Console API Client (`apps/console/src/api.ts`)
Add:
- `projectGitStatus: (projectId: string) => req<GitStatus>("GET", ...)`
- `checkoutProjectBranch: (projectId: string, branch: string) => req<GitStatus>("POST", ..., { branch })`
- `createProjectBranch: (projectId: string, name: string, checkout = true) => req<GitStatus>("POST", ..., { name, checkout })`

## 5. `GitBranchSelector` Component (`apps/console/src/components/GitBranchSelector.tsx`)
Self-contained Base UI `Popover` (`@base-ui/react/popover`, OKLCH tokens only — zero hardcoded hex):

Props:
```ts
export interface GitBranchSelectorProps {
  projectId: string | null;
  status: GitStatus | null;
  loading?: boolean;
  disabled?: boolean;
  onStatusChange: (next: GitStatus) => void;
  onError?: (message: string) => void;
}
```

Behavior:
- Renders `null` when `!projectId` or `!status?.isGitRepo`.
- Trigger: compact button with `GitBranch` icon, branch name (or short SHA if detached, max-w truncate, font-mono), optional dirty indicator dot (`bg-[var(--warning)]`), optional `↑n ↓m` ahead/behind hint, and tiny `ChevronDown`.
- Popover (`side="top"`, `align="start"`, `sideOffset={8}`, `w-[260px]`):
  - Search input (`Filter branches…`)
  - Scrollable list (`max-h-[200px] overflow-y-auto`) of local branches with `Check` on active branch; clicking calls `api.checkoutProjectBranch` and updates `onStatusChange`.
  - If `status.dirty`, show subtle warning callout explaining checkout requires a clean working tree.
  - Inline error message if checkout/create fails.
  - Bottom section: `+ Create branch` input + button calling `api.createProjectBranch(projectId, name, true)`.

## 6. Verification Checklist
- `pnpm --filter @noodlecup/domain build`
- `pnpm --filter @noodlecup/server build`
- `pnpm -r typecheck`
- `pnpm test`
- Zero hardcoded hex colors in `GitBranchSelector.tsx`.
- Zero edits outside owned files.
