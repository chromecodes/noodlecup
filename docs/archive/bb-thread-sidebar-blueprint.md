# BB-Style Thread Sidebar Blueprint

## Goal
Rebuild `apps/console/src/components/Sidebar.tsx` to match **BB's exact thread-list concept and visual hierarchy** (per BB's documented `thread-list` spec), replacing the current noisy, cluttered sidebar layout with a calm, high-density sidebar.

## Non-Goals
- Do NOT edit `packages/domain`, `packages/db`, `apps/server/*`, `apps/console/src/App.tsx`, `ComposerStatusBar.tsx`, `Timeline.tsx`, `ProcessLoopBlock.tsx`, `PermissionSelector.tsx`, `ContextMeter.tsx`, `GitBranchSelector.tsx`, or `theme.css`.
- Do NOT remove any existing `Sidebar` prop (keep the exact public prop signature so `App.tsx` compiles untouched).
- Zero hardcoded hex colors — use BB OKLCH tokens from `theme.css` only.

## 1. Pure Sidebar Grouping & Sorting Helper (`apps/console/src/lib/sidebar.ts`)
Create a small pure helper module (zero React imports) + unit tests in `apps/console/src/lib/sidebar.test.ts`:

```ts
export interface SidebarFilters {
  showActive: boolean;     // default true
  showArchived: boolean;   // default false
  showEmptyProjects: boolean; // default true
}

export interface GroupedThreads {
  pinned: ThreadRecord[];
  general: ThreadRecord[]; // projectId === null, NOT pinned
  byProject: Map<string, ThreadRecord[]>; // projectId -> threads (NOT pinned)
}
```

Rules (mirroring BB's `thread-list` behavior):
1. **Filter lifecycle first:** keep active (`archivedAt == null`) if `showActive`, archived (`archivedAt != null`) if `showArchived`.
2. **Dedicated `Pinned` group at the top:** any thread with `pinnedAt != null` moves into `pinned` (never duplicated inside `general` or `byProject`!).
3. **General `Threads` group:** unpinned threads with `projectId === null`.
4. **Per-project groups:** unpinned threads grouped by `projectId`.
5. **Sort order inside every group:**
   - Active/running threads (`status === "running"`) first (newest `createdAt` desc).
   - Then inactive threads by `updatedAt` desc.
6. **`groupActivity(threads)` helper:** returns `{ hasRunning: boolean; hasUnread: boolean }` so collapsed group headers retain activity dots without expanding.

## 2. Visual Hierarchy & Layout (`apps/console/src/components/Sidebar.tsx`)

### Top Header & Compact Controls
- Brand row: `<BrandMark /> Noodlecup` + collapse sidebar button (`PanelLeft`).
- Action row: compact **New Thread** button + **Filter** popover (`@base-ui/react/popover` with `SlidersHorizontal` or `ListFilter` icon):
  - Toggle **Active** / **Archived** (at least one must stay on)
  - Toggle **Show empty projects**
- Keep **Manage projects** and **Add project** accessible cleanly as subtle icon buttons (`Settings2`, `FolderPlus`) on the `PROJECTS` group divider row instead of bulky text buttons.

### Section Order (exact BB concept)
1. **Pinned** (rendered only when `pinned.length > 0`, collapsible with chevron + `Pin` icon + header count when collapsed).
2. **Projects** (each project is a collapsible group header):
   - Chevron + `Folder` icon + truncated project name
   - When collapsed: subtle activity dot (`bg-[var(--attention)]` if running, `bg-[var(--primary)]` if unread) + count badge
   - On hover: crisp **`+`** (new thread in project) and trash/delete icon
   - If `showEmptyProjects` is `false` and the project has 0 visible threads, omit it.
   - Empty expanded projects show a single calm italic/muted `"No threads"` line.
3. **Threads** (projectless threads — renamed from `"No project"` to match BB's `"Threads"` label; collapsible, rendered when `general.length > 0`).

### Calm BB-Style Thread Row
- **NO bulky text badges** like `PI` / `AGY` / `OC` crowding every row!
- Left slot (fixed `w-4` aligned column):
  - If `status === "running"` → pulsing subtle dot (`bg-[var(--attention)]`)
  - Else if unread (`(lastReadAt ?? 0) === 0`) → crisp `bg-[var(--primary)]` unread dot
  - Else → tiny subtle provider icon (`Cpu` / `Sparkles` / `Terminal` / `MessageSquare`, low opacity `text-[var(--subtle-foreground)]`) so every row aligns cleanly!
- Middle slot:
  - Thread title (`flex-1 truncate text-[13px]`), `font-medium text-[var(--foreground)]` when unread or selected, `text-[var(--muted-foreground)]` when read.
  - Inline rename input preserved exactly.
- Right slot (hover quick-actions, zero visual noise at rest):
  - **Quick Archive / Unarchive** icon button (`Archive` / `ArchiveRestore`), hidden until row hover (`opacity-0 group-hover/thread:opacity-100`).
  - Existing **`<ThreadMenu>`** (`⋯` trigger + right-click context menu).
- Selected row styling:
  - Clean subtle surface `bg-[var(--state-active)] text-[var(--foreground)]` with transparent border (NO loud blue rectangle border!).
- Indentation:
  - Thread rows inside collapsible groups use `pl-5 pr-1.5 py-1.5` so titles align visually under the group header name.

### Footer
- Unchanged: `Providers & Accounts` button + theme toggle (`Sun` / `Moon`).

## 3. Verification Checklist
- `pnpm --filter @noodlecup/domain build` (needed in fresh worktree before console typecheck)
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `pnpm test`
- `grep -n '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/Sidebar.tsx apps/console/src/lib/sidebar.ts` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT touch `main`).
