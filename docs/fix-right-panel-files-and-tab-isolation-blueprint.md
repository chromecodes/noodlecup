# Fix Right Panel Files Tab & Native Tab Isolation Blueprint

**Status:** Executing
**Scope:**
- `apps/console/src/lib/projectFiles.{ts,test.ts}` (new pure normalizer + unit tests)
- `apps/console/src/api.ts` (normalize `api.projectFiles()` response)
- `apps/console/src/components/RightPanel.tsx` (isolate tabs with shared `BlockErrorBoundary` + pass `active` to `BrowserTab`)
- `apps/console/src/components/panel/BrowserTab.tsx` (hide native `WebContentsView` when `active === false`)

## 1. Root Causes
1. **Blank-page crash when opening Files tab (or `@file` composer autocomplete):**
   - `GET /api/projects/:id/files` (`apps/server/src/runtime/project-files.ts`) returns `{ files: string[], truncated: boolean }` (verified by `apps/server/src/track-a.test.ts`).
   - `api.projectFiles()` (`apps/console/src/api.ts`) typed that response as `ProjectFileEntry[]` without normalizing it.
   - `FilesTab.tsx` called `results.map(...)` on the `{ files, truncated }` object → uncaught `TypeError: results.map is not a function`.
   - With no error boundary around `RightPanel` tab bodies, React unmounted the entire workspace (blank page).
   - `Composer.tsx` `@file` mention autocomplete consumes the same `api.projectFiles()` method and suffered from the exact same contract mismatch.
2. **Native Electron `WebContentsView` overlap risk across tab switches:**
   - `RightPanel.tsx` keeps inactive tabs mounted with CSS `hidden` (`display: none`).
   - `BrowserTab` / `NativeAgentBrowser` relied solely on `ResizeObserver` shrinking `slotRef` to `0×0` instead of also receiving an explicit `active` flag to immediately call `bridge.browser.setVisible(viewId, false)` when switching to another tab (e.g. `Files`).

## 2. Systematic Design
1. **Pure helper (`apps/console/src/lib/projectFiles.ts`):**
   - `ProjectFileEntry` moved or mirrored cleanly and imported by `api.ts`.
   - `normalizeProjectFilesResponse(payload: unknown): ProjectFileEntry[]`
     - `{ files: string[] }` → maps each valid relative path to `{ path, name }` (basename after last `/` or `\`).
     - `ProjectFileEntry[]` → keeps valid `{ path, name, isDirectory? }` items.
     - `string[]` → maps each valid string path to `{ path, name }`.
     - Any other shape / null / invalid entry → safely ignored (`[]`), never throws.
2. **API layer (`apps/console/src/api.ts`):**
   - `api.projectFiles()` fetches `Optional<unknown>` and maps `ok` payloads through `normalizeProjectFilesResponse(...)`, fixing both `FilesTab` and `Composer` at the single source of truth.
3. **Tab isolation (`apps/console/src/components/RightPanel.tsx`):**
   - Wrap each tab body with the existing shared `BlockErrorBoundary` so a single tab error degrades cleanly inside that tab instead of blanking the shell.
   - Pass `active={tab.id === state.activeTabId}` to `BrowserTab`.
4. **Native browser visibility (`apps/console/src/components/panel/BrowserTab.tsx`):**
   - Add optional `active?: boolean` (default `true`) to `BrowserTab` and `NativeAgentBrowser`.
   - Factor `active` into `shouldShow = active && bounds !== null && !occluded` and trigger `syncBounds()` when `active` changes so switching away from Browser immediately hides the native `WebContentsView`.

## 3. Verification
- `pnpm vitest run apps/console/src/lib/projectFiles.test.ts`
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm vitest run apps/console`
- `pnpm --filter @noodlecup/console build`
- `pnpm --filter @noodlecup/desktop run pack`
- Static checks: zero hardcoded hex, zero native `<select>`.
