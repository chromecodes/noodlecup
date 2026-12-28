# Mermaid Diagram Re-Render Fix Blueprint

Status: **Implemented**

## 1. Root Causes Found
1. **Component-map identity churn in `apps/console/src/components/markdown/MarkdownRenderer.tsx`:**
   - `MarkdownContent` memoized `react-markdown`'s `components` map on `[deferFence, deferMath, streaming, projectRootPath, onOpenFileInPanel, onOpenFileReference, onOpenThread, onOpenUrl]`.
   - Whenever any callback identity changed (e.g., polling/state refreshes or inline handlers in `ParallelChatTab`), `useMemo` returned a brand-new `components` object with new `pre`, `code`, `a`, `span`, and `div` function identities.
   - `react-markdown` treated the new `pre` component type as a different React element type, **unmounting and remounting every `<MermaidBlock>` (plus Chart/Math/RichCodeBlock)** — flashing `"Drawing diagram…"` and re-running `mermaid.render()` every few seconds.
2. **No SVG cache & repeated `mermaid.initialize()` in `apps/console/src/components/markdown/MermaidBlock.tsx`:**
   - `MermaidBlock` had no module-level cache, so any legitimate remount (switching tabs, lazy scroll) flashed `"Drawing diagram…"` and re-parsed/re-rendered the diagram from scratch.
   - `mermaid.initialize()` executed on every effect run even when the light/dark theme had not changed.

## 2. Systematic Fix
1. **Stable module-level `MARKDOWN_COMPONENTS` + `MarkdownRenderContext` (`MarkdownRenderer.tsx`):**
   - Provide live `{ deferFence, deferMath, streaming, projectRootPath, onOpenFileInPanel, onOpenFileReference, onOpenThread, onOpenUrl }` via `MarkdownRenderContext`.
   - Define `MARKDOWN_COMPONENTS` once at module scope (zero identity churn ever); `PreBlock`, `CodeSpan`, `AnchorLink`, `MathSpan`, `MathDiv` read live values with `useContext(MarkdownRenderContext)`.
   - Nested `callout-*` `<MarkdownContent>` also forwards `onOpenUrl` cleanly.
   - Result: React reconciles `<MermaidBlock>` in place across re-renders, polling ticks, and streaming frames — zero remounting.
2. **Bounded pure SVG cache (`apps/console/src/components/markdown/mermaidCache.ts` + `.test.ts`) + theme-once initialization (`MermaidBlock.tsx`):**
   - Pure LRU-evicting `Map` cache (`MAX_ENTRIES = 64`) keyed by `${theme}:${code}` (`theme` = `"dark" | "light"`).
   - `MermaidBlock` observes `document.documentElement` `class` changes (dark/light toggle) via `MutationObserver`, calls `mermaid.initialize()` only when `theme` changes, initializes state straight from the cache on hit (zero flash, zero redundant render), and skips the async effect completely on cache hit.

## 3. Verification Plan
- Unit tests in `apps/console/src/components/markdown/mermaidCache.test.ts` (hit/miss, theme separation, LRU eviction at cap, clearing).
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm vitest run apps/console/src/components/markdown/mermaidCache.test.ts apps/console/src/lib/browserUrl.test.ts`
- `pnpm --filter @noodlecup/console build`
