# Noodlecup — Modular Console UI & `shadcn/ui` (Base UI) Blueprint

> Branch: `refactor/console-modular-ui` (branched from `main` `d196f0a`).
> Goal: Break the monolithic `apps/console/src/App.tsx` into cohesive, agent-friendly feature-slice modules (~80–240 lines each), pure unit-tested helpers in `src/lib/`, and copy-owned `shadcn/ui`-pattern primitives built on **`@base-ui/react`** + **`lucide-react`**, bound directly to our BB OKLCH CSS tokens (`src/theme.css`).

---

## 1. Architecture Rules (Token-Efficient & Merge-Safe)

- **Target file size:** 80–250 lines per module. Every feature surface lives in one readable file with zero barrel `index.ts` chains.
- **No styling lock-in:** `src/components/ui/*` uses `@base-ui/react` headless primitives + `class-variance-authority` + `cn()` (`clsx` + `tailwind-merge`) wired directly to BB CSS custom properties (`--canvas`, `--ink`, `--primary`, `--sidebar`, `--border-hairline`, `--surface-raised`, `--surface-recessed`, `--surface-scrim`, `--attention`, `--success`, `--destructive`, etc.).
- **Pure logic separated:** timeline folding, formatting, and preference storage live in `src/lib/` with zero React imports and Vitest unit tests.
- **Preserve 100% of existing behavior:**
  - `23ff01c` chat onboarding (missing-profile vs missing-project flows, inline `AddProjectForm`, auto-start first thread, visible error banners in every view).
  - `02718a9` BB OKLCH theme tokens, light/dark toggle, live-expanded thought stream with `Thoughts` header toggle.
  - `4151ad4` safe `DELETE /api/profiles/:id` (`409` confirmation + `?cascade=true`).
  - `d196f0a` isolated Antigravity login/ACP flow (`loginExit` handling, auto-discover on exit `0`, `result.error`, `Start over` / `Retry sign-in`).

---

## 2. Target Directory Layout (`apps/console/src/`)

```text
apps/console/src/
├── App.tsx                       # Shell layout, view switcher, global banner (~140 lines)
├── api.ts                        # HTTP/WS client & ApiError (unchanged)
├── theme.css                     # BB OKLCH light/dark token ramp (+ shadcn aliases)
├── index.css                     # Tailwind v4 + markdown + scrollbar styles
├── main.tsx                      # Entry point (unchanged)
├── lib/
│   ├── cn.ts                     # clsx + tailwind-merge helper
│   ├── format.ts                 # quotaBadge, harnessShortLabel, wordCount, previewText, parseQuota
│   ├── prefs.ts                  # localStorage read/write for theme & expandThoughts
│   ├── timeline.ts               # pure fold() + TimelineItem types (unit-tested)
│   └── lib.test.ts               # Vitest tests for timeline fold & format helpers
├── state/
│   └── useWorkspace.ts           # projects/profiles/threads/events/discoveries + WS replay hook
└── components/
    ├── BrandMark.tsx             # Custom Noodlecup SVG logo (1 file)
    ├── ui/                       # Copy-owned shadcn/Base UI primitives
    │   ├── button.tsx            # CVA variants (default, secondary, outline, ghost, destructive, success)
    │   ├── badge.tsx             # Status/harness/quota pill badges
    │   ├── card.tsx              # Surface card container
    │   ├── collapsible.tsx       # @base-ui/react/collapsible wrapper
    │   ├── dialog.tsx            # @base-ui/react/dialog wrapper
    │   ├── input.tsx             # Styled input & textarea
    │   └── alert.tsx             # Info/warning/destructive inline banners
    ├── StatusDot.tsx             # Shared running/error/idle dot
    ├── AddProjectForm.tsx        # Self-contained project creation form
    ├── Sidebar.tsx               # 260px rail, New Thread, projects/threads, footer nav + theme toggle
    ├── ThreadHeader.tsx          # Frosted top bar: title, profile/model pickers, Ask/Auto, Thoughts, WS dot
    ├── ThoughtBlock.tsx          # Live-expanded streaming thoughts + compact settled disclosure
    ├── ToolRow.tsx               # Collapsible tool-call row with Input/Output/Error panes
    ├── Timeline.tsx              # Centered reading column + Markdown/CodeBlock + PermissionCard
    ├── Composer.tsx              # Rounded floating prompt composer + Send/Stop icon button
    ├── ProvidersView.tsx         # Harness cards, profile rows, DefaultModelEditor, cascade delete
    └── AddAccountWizard.tsx      # 5-step OAuth / API-key wizard (preserves d196f0a loginExit flow)
```

---

## 3. Token Mapping (`src/theme.css`)

Keep BB's `--canvas` / `--ink` OKLCH `color-mix` ramp as the single source of truth. Add zero duplicate hex literals in components — every UI primitive reads semantic variables (`var(--primary)`, `var(--surface-raised)`, `var(--border-hairline)`, `var(--destructive-text)`, etc.).

---

## 4. Verification Plan

1. **Unit tests:** `apps/console/src/lib/lib.test.ts` (testing `fold()` thought resets around tools, streaming vs settled tail state, permission pairing, error handling, `format.ts` helpers).
2. **Full workspace checks:** `pnpm -r build`, `pnpm -r typecheck`, `pnpm test`.
3. **Visual check:** restart live server + console, capture headless Chrome screenshots of **dark mode**, **light mode**, and **Providers & Accounts**, and visually inspect them with `read_file`.
4. **Code hygiene check:** verify `App.tsx` is concise (~120–170 lines) and remove superseded `apps/console/src/icons.tsx` (replaced by `lucide-react` + `BrandMark.tsx`).
