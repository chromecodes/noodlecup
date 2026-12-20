# BB Sidebar Visual Match Blueprint

## Goal
Refine `apps/console/src/components/Sidebar.tsx` to visually match BB's actual calm, ultra-minimal sidebar (from the user's reference screenshots), removing every remaining visual box, badge, folder icon, and loud border.

## Non-Goals
- Do NOT edit `App.tsx`, `ThreadMenu.tsx`, `Composer.tsx`, `NewThreadView.tsx`, `Timeline.tsx`, `ComposerStatusBar.tsx`, `GitBranchSelector.tsx`, `theme.css`, or any backend/domain/db files.
- Keep the exact existing `Sidebar` prop signature so `App.tsx` compiles untouched.
- Zero hardcoded hex colors — use BB OKLCH tokens only.

## Exact Visual Changes (`apps/console/src/components/Sidebar.tsx`)

### 1. Top Row (flat, borderless — no filled button box)
- Replace the filled `variant="secondary"` `"New Thread"` button box with a flat, calm ghost row:
  - Left: `PlusCircle` (or `CirclePlus`, `h-4 w-4`) + `"New thread"` (`text-[13px] font-medium text-[var(--foreground)]`), full-width clickable with `hover:bg-[var(--state-hover)] rounded-lg px-2 py-1.5`.
  - Right: keep the compact `Filter` icon button (`ListFilter`) and sidebar collapse (`PanelLeft`) icon button — quiet, subtle, icon-only (`opacity-70 hover:opacity-100`).
- Remove the bulky brand logo row above it? Keep a tiny compact brand mark OR put `PanelLeft` + `ListFilter` cleanly on the top right of the single header row so **`⊕ New thread`** sits right at the top just like BB! (Keep the collapsed `w-10` rail unchanged.)

### 2. Group Headers (plain quiet labels — NO folder icons, NO count badges, NO uppercase `PROJECTS` banner)
- **Remove** the loud uppercase `PROJECTS` divider bar and move the tiny `Manage` (`Settings2`) and `Add` (`FolderPlus`) icon-only buttons cleanly into the bottom footer (next to `Providers & Accounts`) or the `Filter` popover header so the thread list itself is 100% pure!
- Every section header (`Pinned`, `Threads`, and each project name like `noodlecup`, `testsite`, `ai_portfolio`, `pvvault`) renders as a **plain, quiet `text-[12px] font-normal text-[var(--subtle-foreground)]`** row:
  - **NO leading `Folder` icon.**
  - **NO leading chevron box.**
  - **NO count badge pill** (`0`, `1`, `12` pills removed!).
  - When collapsed: show a tiny quiet right chevron `>` (`ChevronRight`, `h-3 w-3 opacity-60`) **after** the label (matching `testsite >`, `ai_portfolio >`, `Build portfolio agent >` in the reference screenshot!).
  - When collapsed AND holding active/unread threads: show one subtle dot (`bg-[var(--attention)]` or `bg-[var(--primary)]`) next to the label.
  - On **group hover only**: show subtle right-side quick icons — `+` (`Plus` to create a new thread in that project) and trash (`Trash2`). Keep the `Threads` header clean with a subtle hover compose/pencil icon (`SquarePen`) or `+`.

### 3. Section Order
1. **`Pinned`** (only when `pinned.length > 0`)
2. **`Threads`** (projectless threads, only when `general.length > 0`) — plain quiet label `"Threads"`, same style as project labels.
3. **Projects** (each project as its own plain quiet label, collapsible).
- Note: Do NOT render an italic `"No threads"` line under every empty project — keep empty projects as just the clean collapsed/quiet label line (like `testsite >` / `ai_portfolio >` in the screenshot!).

### 4. Calm Flat Thread Rows
- **No boxes, no borders, no badges:**
  - Resting row: transparent background, `text-[13px] font-normal text-[var(--readback-foreground)]` (brightens to `text-[var(--foreground)]` when active or unread), tight vertical spacing (`px-2 py-1.5 rounded-lg`).
  - Selected/active row: flat neutral rounded pill **`bg-[var(--state-active)] text-[var(--foreground)]`** — **zero border, zero blue tint!**
  - Leading `w-4` icon slot:
    - Pulsing dot when `status === "running"`.
    - Crisp tiny unread dot when unread (`(lastReadAt ?? 0) === 0`).
    - Subtle `14px` monochrome provider icon when idle/read (tiny, crisp, aligned).
  - Trailing hover actions only (`opacity-0 group-hover/thread:opacity-100`): quick Archive/Unarchive icon + existing `<ThreadMenu>` (`⋯`).
- **Indented alignment:** Group threads cleanly with subtle `space-y-0.5` directly under each group label (optional subtle `ml-2.5 border-l border-[var(--border-hairline)] pl-2` hairline guide when nested under a project or parent!).

### 5. Footer Strip
- Clean single-row footer with `border-t border-[var(--sidebar-border)]`:
  - Quiet icon-only buttons for **Add project** (`FolderPlus`) and **Manage projects** (`Settings2`), plus **Providers & Accounts** (`SlidersHorizontal`) and **Theme toggle** (`Sun`/`Moon`).

## Verification Checklist
- `pnpm --filter @noodlecup/domain build`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `pnpm vitest run apps/console/src/lib/sidebar.test.ts`
- `grep -n '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/Sidebar.tsx` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT touch `main`).
