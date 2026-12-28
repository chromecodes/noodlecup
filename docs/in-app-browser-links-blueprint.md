# In-App Browser Links Blueprint

Status: **Implemented**

## 1. Goal & Scope
Clicking any `http://`, `https://`, or protocol-relative `//…` link inside the thread workspace (`Timeline`, `ParallelChatTab`, `SubagentsTab`) should open the link inside Noodlecup's Right Panel **Browser** tab instead of launching the external OS browser.

Modifier clicks (`Ctrl`/`Cmd`/`Shift`/`Alt` + click) and middle-clicks preserve normal external open behavior.

## 2. Architecture
1. **Pure URL helper (`apps/console/src/lib/browserUrl.ts`):**
   - Add `resolveInAppBrowserUrl(href: string | undefined): string | null` reusing `normalizePreviewUrl` (`@noodlecup/domain` `normalizeNavigationUrl` single source of truth).
   - Converts protocol-relative `//example.com/path` to `https://example.com/path` before normalizing.
   - Rejects non-`http(s)` schemes (`javascript:`, `data:`, `file:`, `mailto:`, etc.) by returning `null`.
2. **`BrowserOpenRequest` nonce pattern (`apps/console/src/components/panel/BrowserTab.tsx`):**
   - Export `BrowserOpenRequest = { url: string; nonce: number }` (matching `FilesTab`'s `FileOpenRequest`).
   - Forward `openUrlRequest?: BrowserOpenRequest | null` into all 3 browser implementations:
     - `NativeAgentBrowser` — calls `ensureView(url)` (which creates or navigates the warm native `WebContentsView`).
     - `LiveAgentBrowser` — calls `api.browserOpen(url, BROWSER_SESSION)` when no tab exists yet, or `api.browserNavigate({ session: BROWSER_SESSION, url })` when a tab is already live.
     - `SimplePreviewBrowser` — calls `navigate(url)`.
   - Each tracks `lastOpenNonceRef` so repeated clicks (including on the same URL or into an already-open Browser tab) always trigger navigation once per click, never on re-render.
3. **Markdown link interception (`apps/console/src/components/markdown/MarkdownRenderer.tsx`):**
   - Add optional `onOpenUrl?: (url: string) => void`.
   - For external `http(s)` / `//` links, when `onOpenUrl` is supplied:
     - Plain left-click (`button === 0`, no modifier keys) calls `e.preventDefault()` and invokes `onOpenUrl(resolvedUrl)`.
     - Modified clicks / middle-clicks pass through to `<a href target="_blank" rel="noopener noreferrer">`.
4. **Thread workspace wiring:**
   - Thread `onOpenUrl` through `Timeline.tsx`, `ParallelChatTab.tsx`, `SubagentsTab.tsx`, `RightPanel.tsx`, and `App.tsx`.
   - In `App.tsx`, `handleOpenUrlInBrowser(rawUrl)` validates the URL, ensures the Right Panel is open, reuses or creates a `"browser"` tab, sets `tab.url`, activates that tab, and bumps `browserOpenRequest` (cleared on thread switch alongside `fileOpenRequest`).

## 3. Non-Goals & Safety
- No changes to `packages/db/`, server routes, or the Git module (zero overlap with parallel Git Graph rework).
- No hardcoded colors, no native `<select>`, no new dependencies.
- Custom local schemes (`noodlecup-thread://`, `noodlecup-file://`, `file://`) keep their existing handlers untouched.
- Settings / Help / `GitDiffTab` PR links / `HtmlArtifactCard` explicit external-link icon remain external.

## 4. Verification Plan
- Unit tests in `apps/console/src/lib/browserUrl.test.ts` covering `resolveInAppBrowserUrl` (`http`, `https`, `//`, `mailto:`, `javascript:`, `file:`, control chars, empty).
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm vitest run apps/console/src/lib/browserUrl.test.ts`
- `pnpm --filter @noodlecup/console build`
