# Workbench Font Size Fix Blueprint

Status: **Implemented** (working tree, uncommitted)

Bug: moving Settings → Fonts → **Workbench** size knob does not resize thread-timeline
message content. Companion to `docs/app-font-size-fix-blueprint.md` (same mechanism,
app scope); that doc's §2 CSS exclusions are preserved verbatim.

## 1. Root Cause

`.nc-workbench-font` (Timeline.tsx timeline wrapper) and `.md-body` both bind
`font-size: var(--nc-workbench-font-size, 14px)`, so the *base* text follows the knob.
But nearly every visible element inside the timeline sets its **own** explicit
`font-size` via Tailwind utilities, which override the inherited size:

1. **Arbitrary px utilities** (`text-[10px]` … `text-[14px]`, incl. `10.5px`/`11.5px`)
   are literal `font-size: Npx` — no CSS var involved. The app-scope scaling rules in
   `index.css` explicitly exclude `.nc-workbench-font *` / `.md-body *`, and no
   workbench-side counterpart ever existed → these never follow the workbench knob.
   Instances in the timeline subtree: user bubble `text-[14px]` (Timeline.tsx),
   `ProcessLoopBlock` (`13/11/11.5px`), markdown cards — `RichCodeBlock`,
   `MermaidBlock`, `ChartBlock`, `CalloutBlock`, `BlockErrorBoundary`,
   `HtmlArtifactCard` (`11/12/13px`), `CopyButton` (`11px`), `ui/button`
   (`11/13px`, used by permission + retry buttons), raw Pi view (`10/10.5/11/11.5/12px`).
2. **Tailwind scale utilities** (`text-xs`, `text-sm`) read the `--text-*` theme vars.
   `applyFontPrefsToRoot()` only overrides those vars for the **app** scope; the
   workbench knob never touches them → `text-xs`/`text-sm` elements (permission card,
   compaction/handoff/notice rows, alerts, working loader, empty state, collapsible
   triggers, mermaid/chart fallbacks) ignore the workbench knob.

Markdown prose itself (`.md-body h1..h4`, `code`, `pre`, tables, KaTeX) is already
`em`-relative and fine; the leak is entirely in utility-sized chrome-inside-content.

## 2. Fix (mirror of the proven app-scope mechanism)

1. **`apps/console/src/lib/fontPrefs.ts`** — `applyFontPrefsToRoot()`: when
   `workbench.sizePx !== DEFAULT_FONT_SIZE_PX.workbench` (14), write
   `--nc-workbench-font-scale: (sizePx / 14).toFixed(4)` on the root; remove it on
   reset (same lifecycle as `--nc-app-font-scale`). Pure logic → covered by
   `fontPrefs.test.ts`.
2. **`apps/console/src/index.css`** — new block gated on
   `html[style*="--nc-workbench-font-scale"]` (inactive at the default knob, so
   default rendering is untouched):
   - **Re-anchor the Tailwind scale on the workbench scope:**
     `:is(.nc-workbench-font, .md-body)` sets `--text-xs`…`--text-3xl` to
     `calc(<Tailwind default rem> * var(--nc-workbench-font-scale, 1))`. Custom
     properties inherit, so every `text-xs`…`text-3xl` descendant follows the knob —
     one rule block, no per-utility enumeration, no new px hardcodes (rem units match
     Tailwind v4's own defaults). Inside this subtree the workbench knob wins even if
     the app knob also deviates (nearest-in-cascade var beats the `<html>` inline var).
   - **Scale arbitrary px utilities inside the scope:** `text-[10px]`,
     `text-[10.5px]`, `text-[11px]`, `text-[11.5px]`, `text-[12px]`, `text-[13px]`,
     `text-[14px]` (exactly the set used in the timeline subtree) get
     `font-size: calc(Npx * var(--nc-workbench-font-scale, 1))` — restating each
     utility's own literal, same pattern as the app-scope block. Dots escaped
     (`.text-\[10\.5px\]`).
   - `:is(.nc-workbench-font, .md-body)` also covers standalone `.md-body` users
     (VaultView, UiGuideView), consistent with `.md-body`'s existing var binding.
3. **Preserved:** app-scope rules and their `.nc-workbench-font`/`.md-body`
   exclusions unchanged; app knob still scales app chrome (incl. `text-xs` inside
   the timeline while the workbench knob sits at default — pre-existing behavior).

## 3. Intentionally left alone

- Composer, `TimelineSearchBar`, `TtsPlayer`, jump-to-bottom button,
  `LoopAnalysisDialog` (portal) — app chrome outside the `.nc-workbench-font` wrapper.
- Mermaid SVG internals (diagram graphics, not message text) and `h-*`/`w-*` icon
  sizing (graphics).
- `docs/agent-history/blueprints-index.md` entry deferred: the index records
  committed SHAs; this work is deliberately uncommitted.

## 4. Verification

- `apps/console/src/lib/fontPrefs.test.ts`: workbench override test extended
  (size+color+scale = 3 vars), new proportional write/remove test for
  `--nc-workbench-font-scale`, scale var added to the stale-removal `ALL_VARS` set.
- `npx vitest run apps/console/src/lib/fontPrefs.test.ts` and
  `pnpm --filter @noodlecup/console run typecheck` from the repo root.