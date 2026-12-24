# Noodlecup — BB-Style Custom Project Selector Blueprint

> Branch base: `feat/project-selector` (branched from `refactor/console-modular-ui` `4c014a4`).
> Owner: `pi` / `nvidia/qwen/qwen4-35b-a3b`.
> Goal: Add a crisp, BB-style custom Project Selector popover inside the Sidebar so switching, filtering, and managing projects feels fast and calm.

---

## 1. Visual Structure

```text
Trigger (in Sidebar, directly under brand header):
┌─────────────────────────────────────────────┐
│ 📁  noodlecup                    (3)   ⌄   │
└─────────────────────────────────────────────┘

Popover (opens below trigger via @base-ui/react/popover):
┌─────────────────────────────────────────────┐
│ 🔍  Search projects…                        │
├─────────────────────────────────────────────┤
│ ⊞  All Projects                      (7)    │
├─────────────────────────────────────────────┤
│ 📁  noodlecup           ●  (3)        ✓     │
│     ~/projects/.../noodlecup                │
│ 📁  testsite               (4)              │
│     ~/testsite                              │
├─────────────────────────────────────────────┤
│ +  Add project…                             │
│ ⚙  Manage projects…                         │
└─────────────────────────────────────────────┘
```

- **Trigger button:** clean BB-style full-width bordered/subtle surface row showing `Folder` (or `Layers` when `All Projects`), selected project name, compact thread count badge, subtle running dot if any thread inside is running, and `ChevronDown`.
- **Search input:** filters projects case-insensitively by `name` or `rootPath`.
- **`All Projects` row:** clears the filter (`selectedProjectId = null`) and shows total thread count.
- **Project rows:** `Folder` icon, bold `name`, muted truncated `rootPath` (shortened cleanly via `compactPath()`), running dot if any thread in that project is `running`, thread count pill, and `Check` mark on the active selection.
- **Footer actions:**
  - `+ Add project…` → calls `onAddProject()` (connects directly to `FolderBrowserDialog` after merge).
  - `Manage projects…` → calls `onManageProjects()` (connects directly to `ManageProjectsDialog` after merge).
- **Sidebar list behavior:**
  - When a specific project is selected: display **that project's threads** cleanly focused (no redundant outer group header), and clicking **`+ New Thread`** creates the thread inside the selected project!
  - When `All Projects` is selected: display projects grouped with their threads (current behavior).
  - Persist `selectedProjectId` in `localStorage` (`noodlecup:selected-project`, falling back cleanly to `null` if the saved project was deleted).

## 2. Clean Module Scope (Conflict-Safe with Parallel Workers)

- `apps/console/src/lib/projects.ts` — pure helpers: `filterProjects(projects, query)`, `projectThreadStats(projects, threads)`, `compactPath(rootPath, maxLen?)`, `readSelectedProjectPref()`, `writeSelectedProjectPref(id)`.
- `apps/console/src/lib/projects.test.ts` — Vitest unit tests covering filtering, thread counts & running/error status rollup, and path compaction.
- `apps/console/src/components/ProjectSelector.tsx` — self-contained component using `@base-ui/react/popover` **directly** (do NOT create/edit `ui/popover.tsx` because `thr_v8dnftmpbm` owns it!).
- Minimal wiring in `apps/console/src/components/Sidebar.tsx` and `apps/console/src/App.tsx`:
  - Add optional `selectedProjectId`, `onSelectProject`, `onManageProjects` props on `Sidebar.tsx` (gracefully defaulting so merge with `thr_vr8imumv8d` stays trivial).
  - Do NOT touch `Composer.tsx`, `ThreadHeader.tsx`, `useWorkspace.ts`, `packages/db`, or `apps/server`.

## 3. Verification
- `pnpm --filter @noodlecup/console typecheck && pnpm --filter @noodlecup/console build && pnpm test`.
- No hardcoded hex colors — use BB OKLCH variables (`var(--popover)`, `var(--border)`, `var(--surface-raised)`, `var(--surface-selected)`, `var(--surface-selected-border)`, `var(--muted-foreground)`, `var(--subtle-foreground)`, `var(--attention)`, `var(--ring)`).
