# BB-Style Readable Process Loops Blueprint

## Goal
Transform Noodlecup's collapsible process loops (`ProcessLoopBlock.tsx`, `ThoughtBlock.tsx`, `ToolRow.tsx`) to match BB's ultra-readable, calm log format shown in the user's reference screenshot:

```
Worked for 5m 4s  ⌄
│ Explored 8 files, 1 list, 4 searches, ran 2 commands  1 error  ⌄
│   🧠 Thought
│   📄 Read bb-thread-sidebar-blueprint.md
│   📄 Read Sidebar.tsx
│   📁 Listed files in .
│   ❯_ Ran pnpm install --frozen-lockfile...
│   🔍 Searched for PatchThreadInput in packages/domain/src/*.ts  error
│ Edited 2 files  2 errors  ⌄
│   ✏️ Failed to edit nonexistent  error
```

## Non-Goals
- Do NOT edit `Sidebar.tsx`, `NewThreadView.tsx`, `Composer.tsx`, `ComposerStatusBar.tsx`, `GitBranchSelector.tsx`, `PermissionSelector.tsx`, `ContextMeter.tsx`, `Timeline.tsx`, `App.tsx`, `theme.css`, or any backend/domain/db files.
- Never fabricate durations — show duration only when start/end timestamps exist; otherwise show `"Worked"` / `"Working…"` (shimmering `.nc-shimmer-text`).
- Zero hardcoded hex colors — use BB OKLCH tokens only.

## 1. Pure Formatter & Sub-Turn Grouper (`apps/console/src/lib/processFormat.ts` + `processFormat.test.ts`)
Zero React imports. Functions:

1. `classifyTool(name: string): "read" | "list" | "search" | "command" | "edit" | "other"`
   - Matches common harness tool names case-insensitively (`read`/`read_file`/`view`, `list`/`ls`/`glob`/`find`, `grep`/`search`/`rg`, `bash`/`sh`/`run`/`run_command`/`exec`/`terminal`, `edit`/`write`/`patch`/`replace`/`create`/`delete`/`edit_file`/`write_file`).
2. `formatToolAction(item: { name: string; input?: string; error?: string; done: boolean }): { verb: string; target: string; category: ToolCategory }`
   - Parses JSON `input` safely (`try/catch`), extracting common keys (`path`/`file_path`/`Path`/`target_file`, `command`/`CommandLine`/`cmd`, `query`/`pattern`/`regex`, `dir`/`directory`).
   - Shortens file paths to **basename** (`git-flow-blueprint.md`, `Sidebar.tsx`).
   - Produces clean single-line human phrasing:
     - `read` → verb `"Read"`, target basename
     - `list` → verb `"Listed"`, target `"files in <dir>"`
     - `search` → verb `"Searched for"`, target `<pattern> in <scope>`
     - `command` → verb `"Ran"`, target truncated command (single line, max ~80 chars)
     - `edit` → verb `item.error ? "Failed to edit" : item.done ? "Edited" : "Editing"`, target basename (or `"null"` / fallback if missing)
     - `other` → verb `item.name`, target short summary
3. `summarizePhase(steps: ProcessStep[]): string`
   - Counts categories across tool steps in the phase:
     - If pure edits: `"Edited N file(s)"`
     - Otherwise: joins present counts naturally:
       `"Explored 8 files, 1 list, 4 searches, ran 2 commands"` (uses singular/plural accurately).
     - Fallback when only thoughts: `"Thought"` / `"N thoughts"`.
4. `groupStepsIntoPhases(steps: ProcessStep[]): ProcessPhase[]`
   - Groups consecutive exploration/thought steps (`read`, `list`, `search`, `command`, `thinking`, `other`) into one phase, and consecutive `edit` steps into an edit phase; resolved `permission` steps stay inside the current phase so ordering is preserved.
   - Each phase has `{ key, summary, errorCount, streaming, steps }`.
5. `formatDuration(ms: number): string`
   - `< 1000ms` → `"<1s"`, `< 60s` → `"14s"`, `< 60m` → `"5m 4s"`, `>= 60m` → `"1h 2m"`.

Write thorough unit tests in `apps/console/src/lib/processFormat.test.ts`.

## 2. Clean Calm Row Components
- **`apps/console/src/components/ThoughtBlock.tsx`:**
  - Single-line ultra-quiet trigger: `Brain` icon (`h-3.5 w-3.5 opacity-60`) + `"Thought"` (or shimmering `"Thinking…"` when streaming), **no word-count noise, no preview snippet, no card/border/bg**.
  - Clicking expands the thought prose cleanly with a subtle left guide rail.
- **`apps/console/src/components/ToolRow.tsx`:**
  - Uses `formatToolAction(item)` for the clean single-line human label:
    - Category icon (`FileText`, `Folder`, `Search`, `Terminal`, `Pencil`, `Wrench`), `h-3.5 w-3.5 shrink-0 opacity-60`
    - Verb + target (`truncate`, quiet `text-[13px] text-[var(--muted-foreground)]`, hover brightens to `--foreground`)
    - Inline muted `"error"` text **only** when `item.error` is set (`text-[var(--destructive-text)]` or muted red — NO noisy green `"done"` badges!).
    - Tiny pulsing dot **only** when `!item.done`.
  - Clicking expands the raw Input / Output / Error in clean recessed monospace blocks.
- **`apps/console/src/components/ProcessLoopBlock.tsx`:**
  - Outer header: quiet plain text, **no icons on the left, no borders, no card backgrounds**:
    - While streaming: `<span className="nc-shimmer-text text-[13px]">Working…</span>` + subtle chevron
    - When settled: `"Worked"` (or `"Worked for <dur>"` when timestamps exist) + subtle chevron `⌄`/`›`
  - Inside (with clean vertical hairline guide `ml-1.5 border-l border-[var(--border-hairline)] pl-3`):
    - Render each `ProcessPhase` from `groupStepsIntoPhases(item.steps)` as an **individually collapsible** sub-turn row:
      - Plain readable summary text (`"Explored 8 files, 1 list, 4 searches, ran 2 commands"` / `"Edited 2 files"`)
      - Inline muted `"N error(s)"` when `phase.errorCount > 0`
      - Trailing subtle chevron
      - Expanding the phase reveals each individual step (`ThoughtBlock`, `ToolRow`, decided `PermissionStepRow`) — each ALSO individually collapsible!
  - Default open states:
    - Outer loop: `userOpen ?? item.streaming` (open while running, collapsed once settled; user click always wins).
    - Inner phase: `phaseOpen ?? (phase.streaming || phase.errorCount > 0)` (open while active or if it has errors, otherwise tidy).

## 3. Verification Checklist
- `pnpm --filter @noodlecup/domain build`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `pnpm vitest run apps/console/src/lib/processFormat.test.ts apps/console/src/lib/timeline.test.ts`
- `grep -n '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/{ProcessLoopBlock,ThoughtBlock,ToolRow}.tsx apps/console/src/lib/processFormat.ts` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT touch `main`).
