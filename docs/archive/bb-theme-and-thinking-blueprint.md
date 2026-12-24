# Noodlecup — BB-Style Theme, Icons & Live Thought Stream Blueprint

> Branch: `feat/bb-theme-thinking` (branched from `v2-fixes` `f62e2aa`).
> Reference: BB theme authoring token model (`--canvas`, `--ink`, OKLCH `color-mix` neutral ramp, semantic status hues, frosted `--surface-scrim` header, Inter + monospace stack).

---

## 1. Visual System (`apps/console/src/theme.css`)

Replaces hardcoded Tailwind `zinc-*` / `#0b0e14` colors with semantic CSS custom properties derived from two anchors (`--canvas` and `--ink`) using `color-mix(in oklch, ...)`, mirroring BB's default neutral dark & light modes:

- **Modes:** `:root, .light` and `.dark` (default `dark`, toggleable in sidebar footer and persisted in `localStorage` under `noodlecup:theme`).
- **Dark anchors:** `--canvas: #141416`, `--ink: #ececef`, `--primary: #6e9df5`, `--primary-foreground: #0c1220`.
- **Light anchors:** `--canvas: #ffffff`, `--ink: #17171a`, `--primary: #2563eb`, `--primary-foreground: #ffffff`.
- **Derived surfaces:** `--sidebar`, `--secondary`, `--accent`, `--muted`, `--border`, `--border-hairline`, `--border-seam`, `--input`, `--surface-recessed`, `--surface-raised`, `--surface-scrim` (frosted header), `--state-hover`, `--state-active`, `--surface-selected`, `--surface-selected-border`.
- **Text tiers:** `--foreground`, `--muted-foreground` (70%), `--subtle-foreground` (58%), `--readback-foreground` (64% — used for settled thinking/machinery).
- **Semantic status:** `--attention` (amber dot / running / needs approval), `--success` (emerald / connected / idle), `--warning` / `--warning-text`, `--destructive` / `--destructive-text`, `--file-accent`.
- **Typography:** Inter (`--font-sans`) fallback to system sans; JetBrains Mono / SF Mono / Menlo (`--font-mono`) for code, tool IO, and cwd pills.

## 2. Monochrome Icon System (`apps/console/src/icons.tsx`)

Replaces all chrome emojis (`🍜`, `🔧`, `📁`, `⚠`, `‹`, `›`, `▸`, `▾`, `×`) with clean, uniform 1.5px-stroke Lucide-style inline SVG icons (`currentColor`, `aria-hidden="true"`):
- `BrandMark`, `PanelLeft`, `Plus`, `Folder`, `Trash`, `Sliders`, `Sun`, `Moon`, `Sparkles`, `Wrench`, `ShieldAlert`, `AlertTriangle`, `Check`, `X`, `ChevronRight`, `ChevronDown`, `ArrowUp`, `Square`, `Copy`, `RefreshCw`, `MessageSquare`.
- Zero new npm icon dependencies required (zero bundle bloat, instant theming via `currentColor`).

## 3. Live Thought Stream (End-to-End Fix)

### Backend (`apps/server/src/runtime/session-manager.ts`)
- Previously `assistant_delta` was coalesced over `250ms` (`deltaBuffer` + `deltaTimer`), while every `thinking` chunk wrote its own SQLite row and WS frame.
- Add matching `thinkingBuffer` + `thinkingTimer` with `flushThinking()` called on non-thinking events, cancel, close, and turn end (`finally`) — keeping order exact (`flushThinking()` before flushing/emitting `assistant_delta`, `tool_call`, `status`, or `error`!).

### Frontend (`apps/console/src/App.tsx`)
- **Fix `fold()` ordering bug:** reset `lastThinking = null` on `assistant_delta`, `assistant_message`, `tool_call`, `tool_result`, `permission_request`, `error`, and `user_message` so post-tool reasoning never concatenates into an earlier thought block.
- **Track streaming state on thinking items:** mark a thinking block `streaming: true` when it is still the tail item of an active running turn (and no subsequent assistant/tool step has arrived).
- **Display UX:**
  - While `streaming === true`: **expanded live by default** with subtle left accent bar, pulsing `Sparkles` icon, `"Thinking…"`, muted `--readback-foreground` typography, and gentle scroll region (`max-h-72 overflow-y-auto`).
  - Once settled: cleanly collapses into a compact one-line BB-style `Thought` disclosure showing a preview snippet + char/word count (and clicking expands/collapses anytime).
  - Add a subtle `"Show thoughts"` toggle in the header (defaults **on** — shows settled blocks compactly and active thoughts live expanded; toggling off hides settled noise? Actually even simpler & cleaner: keep a crisp **"Expand all thoughts"** toggle persisted in `localStorage` so users who want every thought permanently expanded can leave it on with one click!).

## 4. Layout Polish (`apps/console/src/App.tsx`)
- Quiet 260px left rail (`--sidebar`, `--border-seam`), crisp active-row selection (`--surface-selected` + `--surface-selected-border`).
- Sticky frosted header (`bg-[var(--surface-scrim)] backdrop-blur-md border-b border-[var(--border-hairline)]`) with clean pickers and segmented `Ask | Auto` control.
- Centered calm reading column (`max-w-3xl mx-auto`) with user pill bubble, clean markdown prose, BB-style recessed code blocks with copy icon, compact tool-call cards, and rounded floating composer with icon `ArrowUp` / `Square` buttons.
- Preserve **100%** of the `23ff01c` chat onboarding fix (separate missing-profile vs missing-project flows, inline `AddProjectForm`, visible error banners everywhere).

## 5. Verification Plan
- Add unit test for `thinking` coalescing + ordering in `apps/server/src/server.test.ts`.
- Run `pnpm -r build`, `pnpm -r typecheck`, and `pnpm test`.
- Restart live server + Vite console and inspect rendered DOM + screenshot check via headless Chrome (both dark mode and light mode sanity check).
