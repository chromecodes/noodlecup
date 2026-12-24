# Home Page UI Polish Blueprint

## Goal
Clean up three visual issues on the Noodlecup fresh home page (`NewThreadView.tsx`) and shared `Composer.tsx`:
1. **Remove the floating horizontal border above the chat bar** (`border-t border-[var(--border-hairline)]` on `Composer.tsx`).
2. **Fix the selector sizes** in `NewThreadView.tsx` so the project selector and git branch selector have compact, stable fixed widths instead of stretching or jumping when switching projects/branches.
3. **Replace the `Ask | Auto` segmented permission toggle** in `NewThreadView.tsx` with the existing `<PermissionSelector>` dropdown (reusing the component with full descriptions).

## Non-Goals
- Do NOT edit `Sidebar.tsx`, `lib/sidebar.ts`, `App.tsx`, `ComposerStatusBar.tsx`, `GitBranchSelector.tsx`, `PermissionSelector.tsx`, `Timeline.tsx`, `theme.css`, or any backend/domain/db files.
- Zero hardcoded hex colors — use BB OKLCH tokens only.

## 1. `apps/console/src/components/Composer.tsx`
- On the outer wrapper `<div>`, remove `border-t border-[var(--border-hairline)]` so it reads:
  `className="bg-[var(--canvas)] px-4 py-3"`
- Everything else in `Composer.tsx` stays unchanged.

## 2. `apps/console/src/components/NewThreadView.tsx`
- **Compact fixed-size selector triggers:**
  - Change `pillClass` to a fixed, compact width (e.g. `w-[172px] justify-between` for the project trigger and `w-[152px] justify-between` for the branch trigger, both `h-8 shrink-0` with inner `flex min-w-0 items-center gap-1.5` + `truncate`).
  - Remove the inline `compactPath(selectedProject.rootPath)` text from the **closed** project trigger button (keep the full `rootPath` on the `title` tooltip and inside the popover list rows where it belongs!).
- **Replace permission toggle with `<PermissionSelector>`:**
  - Import `PermissionSelector` from `./PermissionSelector.js`.
  - Replace the entire `Ask | Auto` segmented toggle `<div>` (with `role="group"`) with:
    ```tsx
    <div className="ml-auto shrink-0">
      <PermissionSelector
        value={draft.permissionMode}
        onChange={(permissionMode) => onDraftChange({ permissionMode })}
      />
    </div>
    ```

## 3. Verification Checklist
- `pnpm --filter @noodlecup/domain build` (in fresh worktree before console typecheck)
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `grep -n '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/NewThreadView.tsx apps/console/src/components/Composer.tsx` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT touch `main`).
