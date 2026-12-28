# Browser Tab Cleanup Blueprint

Status: **Implemented**

## 1. Goal
Remove the redundant `Live Agent Browser | Simple Preview` mode switcher and dead sandboxed iframe preview from `apps/console/src/components/panel/BrowserTab.tsx`, leaving a single unified Browser tab with zero wasted header height and zero extra complexity.

## 2. Design
- **Desktop (`@noodlecupdesktop`):** renders `NativeAgentBrowser` (native Electron `WebContentsView`) directly.
- **Web & Mobile Connect (no `desktopBridge`):** renders `LiveAgentBrowser` (server-side Playwright/CDP screencast over `/ws`) directly so remote/mobile clients can preview and interact with the host browser (including `localhost` and sites that refuse framing).
- **Removed:** `ModeButton`, `ViewMode`, `MODE_STORAGE_KEY` (`noodlecup:browser-tab-mode`), `loadMode`/`saveMode`, `SimplePreviewBrowser`, and the mode-switcher toolbar row.
- **Preserved:** URL bar, `BrowserOpenRequest` link-click navigation, partitions, Desktop/Mobile/Fullscreen viewport presets, recipes drawer, Element Picker UI-context chips, Pause/Take Over, domain policy popover, and `normalizePreviewUrl`/`resolveInAppBrowserUrl` helpers (still used by thread link handling).

## 3. Verification
- `pnpm --filter @noodlecup/console typecheck`
- `pnpm vitest run apps/console/src/lib/browserUrl.test.ts apps/console/src/lib/browserPointer.test.ts`
- `pnpm --filter @noodlecup/console build && pnpm --filter @noodlecup/desktop run pack`
