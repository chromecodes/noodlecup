# Strict 3-Tone Zinc Theme Blueprint

## Goal
Replace the current ad-hoc neutral ramp in `apps/console/src/theme.css` with a disciplined **3-tone surface palette** in both dark and light modes, using softer white lower variations instead of harsh `#ffffff`.

## Non-Goals
- Do NOT edit any `.tsx` components (parallel agents own `GitBranchSelector.tsx`, `Timeline.tsx`, `ProcessLoopBlock.tsx`, `PermissionSelector.tsx`, `ContextMeter.tsx`, `ComposerStatusBar.tsx`, and `App.tsx`).
- Do NOT change semantic accent colors (`--primary`, `--destructive`, `--warning`, `--success`, `--attention`, `--file-accent`) except keeping `--primary-foreground` / `--destructive-foreground` clean and legible.
- Do NOT remove any existing CSS variable name — every component relies on them.

## 1. Dark Mode (`.dark`) — Exact 3 Neutral Colors
1. **Workspace (darker tone) — Zinc 950 (`oklch(0.141 0.005 285.823)` / `#09090b`)**
   - `--canvas: oklch(0.141 0.005 285.823);`
   - `--background: oklch(0.141 0.005 285.823);`
2. **All Other Surfaces — Zinc 900 (`oklch(0.210 0.006 285.885)` / `#18181b`)**
   - `--sidebar`
   - `--card`
   - `--popover`
   - `--secondary`
   - `--accent`
   - `--muted`
   - `--surface-raised`
   - `--surface-recessed`
   - `--sidebar-accent`
   - `--surface-scrim: color-mix(in oklch, oklch(0.141 0.005 285.823) 88%, transparent);`
3. **All Borders — Zinc 850 (`oklch(0.242 0.006 286.0)` / `#202023`, midpoint between zinc-900 and zinc-800)**
   - `--border`
   - `--border-hairline`
   - `--border-seam`
   - `--sidebar-border`
   - `--input`
4. **White lower variations (text/ink & interaction states)**
   - `--ink: oklch(0.92 0.003 286);` (soft white — NOT harsh `#ffffff`)
   - `--foreground: var(--ink);`
   - `--sidebar-foreground: var(--ink);`
   - `--muted-foreground: oklch(0.72 0.004 286);`
   - `--subtle-foreground: oklch(0.58 0.004 286);`
   - `--readback-foreground: oklch(0.66 0.004 286);`
   - `--state-hover: color-mix(in oklch, var(--ink) 6%, transparent);`
   - `--state-active: color-mix(in oklch, var(--ink) 10%, transparent);`

## 2. Light Mode (`:root, .light`) — Mirrored 3-Tone Lower-White Palette
1. **Workspace (slightly darker tone) — Soft Off-White / Zinc 100 (`oklch(0.967 0.001 286.375)`)**
   - `--canvas`
   - `--background`
2. **All Other Surfaces — Lower White Variation / Zinc 50 (`oklch(0.985 0.001 286.375)`)**
   - `--sidebar`, `--card`, `--popover`, `--secondary`, `--accent`, `--muted`, `--surface-raised`, `--surface-recessed`, `--sidebar-accent`
3. **All Borders — Soft Neutral / Zinc 200 (`oklch(0.915 0.004 286.32)`)**
   - `--border`, `--border-hairline`, `--border-seam`, `--sidebar-border`, `--input`
4. **Ink & lower-white foregrounds**
   - `--ink: oklch(0.21 0.006 285.885);` (soft dark zinc)
   - `--primary-foreground: oklch(0.98 0.001 286);`
   - `--destructive-foreground: oklch(0.98 0.001 286);`
   - `--muted-foreground`, `--subtle-foreground`, `--readback-foreground` derived from `--ink` + `--canvas` via `color-mix(in oklch, ...)`.

## 3. Strict Verification Checklist
- Confirm only `apps/console/src/theme.css` is modified.
- Confirm every existing `--*` token name is still defined.
- Run `pnpm --filter @noodlecup/console build` and `pnpm --filter @noodlecup/console typecheck`.
- Commit cleanly on the worktree branch (do NOT push, do NOT touch `main`).
