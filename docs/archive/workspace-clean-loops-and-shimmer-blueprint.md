# Workspace Clean Loops & Shimmering Loader Blueprint

## Goal
Make the Noodlecup chat workspace calmer and clearer:
1. Show a **shimmering text loader** (`Working…` / `Cooking…`) whenever the API turn is triggered and progressing — both while waiting for the first event AND while a process loop is streaming.
2. Remove the **background and border** from process loops and individual turns (`Collapsible`, `ProcessLoopBlock`, `ThoughtBlock`, `ToolRow`, `PermissionStepRow`) so everything sits directly on the clean zinc-950 workspace canvas.

## Non-Goals
- Do NOT edit `Sidebar.tsx`, `NewThreadView.tsx`, `Composer.tsx`, `ComposerStatusBar.tsx`, `GitBranchSelector.tsx`, `PermissionSelector.tsx`, `ContextMeter.tsx`, `theme.css`, or any backend/domain/db files.
- Zero hardcoded hex colors — use BB OKLCH tokens only.

## 1. Shimmer CSS (`apps/console/src/index.css`)
Add a pure-CSS shimmer text utility using theme tokens (zero JS intervals, respects `prefers-reduced-motion`):
```css
@keyframes nc-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.nc-shimmer-text {
  background: linear-gradient(
    90deg,
    var(--subtle-foreground) 0%,
    var(--subtle-foreground) 38%,
    var(--foreground) 50%,
    var(--subtle-foreground) 62%,
    var(--subtle-foreground) 100%
  );
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: nc-shimmer 2.2s linear infinite;
}

@media (prefers-reduced-motion: reduce) {
  .nc-shimmer-text {
    background: none;
    color: var(--muted-foreground);
    animation: none;
  }
}
```

## 2. Clean Borderless Collapsibles (`apps/console/src/components/ui/collapsible.tsx`)
- Remove `border border-[var(--border-hairline)] bg-[var(--surface-raised)]` from `Collapsible` (keep `className` pass-through).
- Remove `border-t border-[var(--border-hairline)]` from `CollapsibleContent`.
- Keep `CollapsibleTrigger` clean with subtle `hover:bg-[var(--state-hover)]` and compact padding (`px-1.5 py-1`).

## 3. Clean Process Loop Block (`apps/console/src/components/ProcessLoopBlock.tsx`)
- Remove the outer card wrapper `rounded-[var(--radius)] border border-[var(--border-hairline)] bg-[var(--surface-raised)]`.
- Remove the `border-t border-[var(--border-hairline)]` divider between header and content.
- Keep the subtle `border-l border-[var(--border-hairline)] pl-2.5` vertical guide rail inside the expanded list so nested steps stay readable with zero box clutter.
- When `item.streaming` is `true`, apply `nc-shimmer-text` to the summary text (`Working… · N steps`).

## 4. API-Progress Shimmer Loader (`apps/console/src/components/Timeline.tsx` + `App.tsx`)
- Add optional `isRunning?: boolean` prop to `Timeline` (default `false`).
- In `App.tsx`, pass `isRunning={ws.isRunning}` to `<Timeline>`.
- In `Timeline.tsx`, compute `showWaitingLoader`:
  - `true` when `isRunning` is `true` AND the last item in `displayItems` is NOT a streaming `process_loop` AND NOT a streaming `assistant`.
- When `showWaitingLoader` is `true`, render a borderless, background-less status row at the bottom of the timeline (`role="status"`):
  - Spinning `Loader2` icon (`h-3.5 w-3.5 animate-spin text-[var(--muted-foreground)]`)
  - `<span className="nc-shimmer-text text-xs font-medium">Cooking…</span>`

## 5. Verification Checklist
- `pnpm --filter @noodlecup/domain build` (in fresh worktree before console typecheck)
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm --filter @noodlecup/console build`
- `pnpm vitest run apps/console/src/lib/timeline.test.ts`
- `grep -n '#[0-9a-fA-F]\{3,6\}' apps/console/src/components/ProcessLoopBlock.tsx apps/console/src/components/Timeline.tsx apps/console/src/components/ui/collapsible.tsx` (must be empty)
- Commit cleanly on the worktree branch (do NOT push, do NOT touch `main`).
