# Workspace UI — Collapsible Process Loops & Bottom Status Bar Blueprint

## Goal
Update the Noodlecup chat workspace UI so that:
1. Every agent execution loop (thoughts, tool calls, resolved permission prompts between a user message and the assistant reply) lives inside **one collapsible outer block**, and **each step/turn inside the loop is also individually collapsible**.
2. The bottom status bar directly below the chat composer follows the exact left-to-right layout:
   - **Left:** Project name → Branch selector → Worktree info
   - **Right:** Permission selector (dropdown with detailed descriptions — NOT a segmented toggle) → Real-time context management donut graph (right-most element)
3. Remove the useless `Sparkles` ("star") Thoughts toggle from the status bar.

## Non-Goals
- Do NOT edit `packages/domain`, `packages/db`, `apps/server/*`, `apps/console/src/api.ts`, or `apps/console/src/components/GitBranchSelector.tsx` (owned by the parallel Git Flow agent). Keep `ComposerStatusBar` decoupled via clean props so merging the two branches is a tiny wiring step.
- Zero hardcoded hex colors — use BB OKLCH CSS variables from `theme.css` only.

## 1. Pure Loop Grouping Helper (`apps/console/src/lib/timeline.ts`)
Keep `foldTimeline(records, isRunning)` intact and unchanged so existing callers/tests continue to pass.

Add:
```ts
export type ProcessStep =
  | Extract<TimelineItem, { kind: "thinking" }>
  | Extract<TimelineItem, { kind: "tool" }>
  | Extract<TimelineItem, { kind: "permission" }>; // ONLY when decision !== undefined

export type DisplayTimelineItem =
  | Exclude<TimelineItem, { kind: "thinking" | "tool" }>
  | {
      kind: "process_loop";
      key: string;
      steps: ProcessStep[];
      streaming: boolean;
      thoughtCount: number;
      toolCount: number;
      errorCount: number;
    };

export function groupTimelineForDisplay(items: TimelineItem[]): DisplayTimelineItem[];
```

Rules:
- Consecutive `thinking`, `tool`, and **already-decided** `permission` items fold into a single `process_loop` item.
- Pending/undecided `permission` cards (`item.decision === undefined`) MUST stay top-level (never hidden inside a collapsed loop).
- `user`, `assistant`, `error`, `compaction`, and `handoff` items break any open loop and stay top-level.
- `streaming` is `true` if any step in the loop is currently streaming thinking or an unfinished tool (`!step.done`).
- `errorCount` counts tool steps with `error` set.

Add unit tests in `apps/console/src/lib/timeline.test.ts`:
- Groups thinking + multiple tools + decided permission into one `process_loop`.
- Splits loops cleanly across `assistant` and `user` messages.
- Keeps pending permission card top-level outside the loop.
- Computes `thoughtCount`, `toolCount`, `errorCount`, `streaming` accurately.
- Empty array returns `[]`.

## 2. Collapsible Outer Loop (`apps/console/src/components/ProcessLoopBlock.tsx`)
Uses existing `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent` (`ui/collapsible.tsx`).

Behavior:
- Outer block has subtle border/surface (`border-[var(--border-hairline)] bg-[var(--surface-raised)] rounded-[var(--radius)]`).
- Default open state: `userOpen ?? item.streaming` (open while actively running, collapsed once settled; user click always wins).
- Summary header shows:
  - ChevronDown / ChevronRight
  - Status icon: `Loader2` spinning (when `streaming`), `AlertTriangle` (when `errorCount > 0`), or `Check` / `ListTree` (when complete)
  - Concise summary text: e.g. `"Working… · 3 steps"` or `"Process · 2 thoughts, 4 tools"` (with error badge if `errorCount > 0`)
- Inside `CollapsibleContent`, render every step indented with a hairline left rail, keeping **each step individually collapsible**:
  - `thinking` → `<ThoughtBlock forceOpen={false} ... />` (individually collapsible)
  - `tool` → `<ToolRow ... />` (individually collapsible)
  - decided `permission` → compact collapsible row showing title + allowed/denied badge and expanding to show description

Update `apps/console/src/components/Timeline.tsx` to map `groupTimelineForDisplay(items)` and render `<ProcessLoopBlock>` for `kind === "process_loop"`. (Make `expandThoughts` optional / default `false` so callers don't break.)

## 3. Permission Selector Dropdown (`apps/console/src/components/PermissionSelector.tsx`)
Replaces the `Ask | Auto` segmented toggle with a proper Base UI `Popover` selector (`@base-ui/react/popover`).

Options (data-driven array):
1. `prompt` — label **`Ask`**, icon `Shield`, description: *"Pause and ask for your approval before running shell commands, editing files, or invoking sensitive tools."*
2. `auto` — label **`Auto`**, icon `ShieldCheck`, description: *"Automatically approve tool calls without interrupting the loop. Best for trusted workspaces."*

Trigger:
- Compact pill showing icon + label (`Ask` / `Auto`) + `ChevronDown`.
Popover (`side="top"`, `align="end"`, `sideOffset={8}`, `w-[290px]`):
- Header: `Permission mode`
- Clickable option cards showing icon, label, `Check` mark when active, and the full 1–2 line description underneath.
- Clicking calls `onChange(mode)` and closes the popover.

## 4. Real-Time Context Donut Trigger (`apps/console/src/components/ContextMeter.tsx`)
Merge `<ContextDonut>` directly into `ContextMeter`'s `Popover.Trigger` button (replacing the plain `Gauge` icon with the real-time SVG donut ring):
- Right-most element in the status bar.
- Shows `<ContextDonut pct={usedPct} />` + compact `%` when `hasUsage` (or `—` when unknown).
- Keeps all existing popover capabilities intact (token bar, last compacted, confirm-gated Compact context, Start fresh context with handoff toggle).

## 5. Bottom Status Bar (`apps/console/src/components/ComposerStatusBar.tsx`)
Exact single-row layout below `<Composer>` (`mx-auto flex max-w-3xl items-center justify-between gap-3`):

- **Left group (in exact order):**
  1. **Project name** (`Folder` icon + truncated name; tooltip shows full `rootPath`; omit if projectless or show `"No project"` muted)
  2. **Branch selector slot** (`branchSlot?: ReactNode` if provided, otherwise clean read-only `GitBranch` pill showing `gitInfo.branch` when `gitInfo?.isGitRepo`)
  3. **Worktree info** (when `gitInfo?.isGitRepo`: subtle badge/label showing `worktreeLabel` prop if provided or `"main checkout"` / folder basename when `isWorktree`)
- **Right group (in exact order):**
  1. `<PermissionSelector value={thread.permissionMode} onChange={(m) => onPatch({ permissionMode: m })} />`
  2. **Right-most:** `<ContextMeter ... />` (passed in via `contextSlot?: ReactNode` so `ComposerStatusBar` stays clean and testable)
- **REMOVED:**
  - The `Sparkles` star toggle button and its `expandThoughts` / `onToggleExpandThoughts` props.
  - The redundant `Ask | Auto` segmented toggle.
  - The duplicate standalone `<ContextDonut>` (now rendered inside `ContextMeter`).
  - Keep a tiny WS warning dot only if `wsState !== "open"` (discreet, tooltip explains disconnected/reconnecting).

## 6. App Wiring (`apps/console/src/App.tsx`)
- Remove the duplicate standalone `ContextMeter` wrapper if it renders separately from the status bar.
- Pass `<ContextMeter ... />` into `ComposerStatusBar`'s `contextSlot` prop so it sits on the **right-most end** of the bar below `<Composer>`, immediately to the right of `<PermissionSelector>`.
- Remove `expandThoughts` star toggle wiring from `ComposerStatusBar` (keep `expandThoughts` state removal clean if unused).

## 7. Verification Checklist
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `pnpm test`
- Zero hardcoded hex colors in new/edited components.
- Zero edits outside owned files.
