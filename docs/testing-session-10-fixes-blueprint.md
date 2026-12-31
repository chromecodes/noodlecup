# Testing Session 10 Fixes & UX Upgrades — Blueprint

**Status:** Implemented  
**Branch:** `t3/finish-10-testing-session-fixes`  
**Verification:** `pnpm -r build` (exit 0) · `pnpm -r typecheck` (exit 0) · `pnpm test` (`217` passed test files, `2355` passed tests)
**Scope:** 10 systematic fixes across `@noodlecup/browser`, `@noodlecup/bridges`, `@noodlecup/server`, and `@noodlecup/console` (no DB migrations, zero SQL outside `packages/db/`, zero hardcoded colors/hex/rgb/hsl, zero native `<select>`, zero `window.confirm`).

---

## Root-Cause Diagnosis

### Item 2 — Playwright MCP Opens a Separate Browser Window Instead of Side-Panel Browser
- `apps/server/src/runtime/mcp-presets.ts` defines the `playwright` preset as `npx -y @playwright/mcp@latest` with **no `--cdp-endpoint`** and **no `--headless`** flag. Launching `@playwright/mcp` without `--cdp-endpoint` always spawns a brand-new standalone browser window.
- `apps/desktop/src/main.ts` already starts Chromium with `--remote-debugging-address=127.0.0.1 --remote-debugging-port=0`, sets `process.env.NOODLECUP_CDP_URL`, and writes `$NOODLECUP_HOME/desktop-cdp.json`.
- `packages/browser/src/managed-driver.ts` exposes `resolveDesktopCdpUrl()` (which checks `LOOPBACK_CDP_RE`), **but** `ensureContext()` line 375 bypassed it when `process.env.NOODLECUP_CDP_URL` was set directly (allowing non-loopback values), and `McpGateway.buildSessionConfig()` never wired the loopback CDP endpoint into `@playwright/mcp` args.

### Item 5 — Notion MCP & ALL Attached MCP Servers Missing From Session Tool Catalog
**Verified empirically against live `opencode v2.6.7 acp`!**

1. **ACP stdio `env` schema violation (`packages/bridges/src/acp/client.ts:loadMcpServers`):**
   - `McpGateway.buildSessionConfig()` writes `{ mcpServers: { [name]: { command, args, env: { KEY: val } } } }`.
   - `loadMcpServers()` forwarded `env` as a **plain object** instead of the ACP spec `EnvVariable[]` (`[{ name, value }]`).
   - **Live probe result:** `opencode acp` with `env: { FOO: "bar" }` → **server NOT spawned (`NO`)**, zero error returned. With `env: [{ name: "FOO", value: "bar" }]` → **spawned (`bar`)**.
2. **ACP HTTP schema violation (`packages/bridges/src/acp/client.ts:loadMcpServers`):**
   - Forwarded `{ name, url, headers: { Authorization: ... } }` with **no `type: "http"` discriminator** and **object `headers`** instead of ACP spec `HttpHeader[]` (`[{ name, value }]`).
   - **Live probe result:** `opencode acp` sent **0 HTTP requests** for the old object shape, and **immediately connected with the exact `Authorization` header** for `{ type: "http", name, url, headers: [{ name, value }] }`.
3. **Unresolved `${VAR}` placeholders & missing internal bridge env in ACP:**
   - `loadMcpServers()` did not receive `opts.resolvedSecrets`, so `Obsidian` received literal `"${OBSIDIAN_API_KEY}"` and `Notion` received literal `"Bearer ${Authorization}"`.
   - Built-in stdio servers (`noodlecup-browser`, `noodlecup-devtools`, `noodlecup-orchestration`) rely on `NOODLECUP_SERVER_URL` and `NOODLECUP_INTERNAL_MCP_TOKEN` from memory; forwarding them into the ACP stdio `env` array guarantees they reach the internal bridge even when an ACP worker sanitizes its ambient environment. (Values are never written to disk.)
4. **Double `Bearer Bearer <token>` bug in `McpGateway`:**
   - `buildSessionConfig()` emitted `headers.Authorization = "Bearer ${Authorization}"` while `resolveHeaderSecrets()` already returns `Authorization: "Bearer <token>"`. Expanding it yielded `"Bearer Bearer <token>"`.
5. **Header secret collision across multiple HTTP servers:**
   - `resolveEnvSecretsForThread()` merged multiple servers' resolved headers via `Object.assign(out, resolvedHeaders)`, so two HTTP servers using `Authorization` (e.g., GitHub + Notion) overwrote each other.
6. **Silent omission / missing diagnostics:**
   - Unauthenticated OAuth HTTP servers (`!oauthConnected` and no `Authorization` header) and skipped servers produced zero diagnostic warnings.

---

## Detailed Design (All 10 Items)

1. **Brainstorm Tab Inherits Thread Name & Project**
   - Pass `projectId`, `projectName`, and `threadTitle` from `RightPanel.tsx` into `BrainstormTab.tsx`.
   - Add pure helper `defaultBrainstormBoardTitle(threadTitle, templateLabel)` in `apps/console/src/lib/brainstormUi.ts` (with unit tests in `brainstormUi.test.ts`).
   - Quick-sketch creation passes `title: defaultBrainstormBoardTitle(threadTitle, label)`, `threadId`, `templateId`, and `projectId` (when present). Existing boards are loaded untouched (never renamed/overwritten).

2. **Playwright MCP ↔ Side-Panel Browser CDP Wiring**
   - Export pure helper `resolvePlaywrightMcpArgs(args, cdpEndpoint)` and `isPlaywrightMcpCommand(command, args)` from `@noodlecup/browser` (with tests in `managed-driver.test.ts`).
   - Tighten `ManagedCdpDriver.ensureContext()` to always validate `NOODLECUP_CDP_URL` through `resolveDesktopCdpUrl()` (loopback only, never `0.0.0.0`).
   - Add `getDesktopCdpUrl` option on `McpGateway` (defaulting to loopback `resolveDesktopCdpUrl()?.url ?? null`). In `buildSessionConfig()` and `testStdioServer()`, rewrite `@playwright/mcp` args to inject `--cdp-endpoint <url>` when desktop CDP is available (preferring `127.0.0.1`), or `--headless` when absent. Respect explicit user flags (`--cdp-endpoint`, `--headless`, `--headed`).
   - Keep `playwright-core` external packaging in `apps/desktop/scripts/build.mjs` intact.
   - Surface subtle live CDP-ready / active state indicator in `BrowserTab.tsx` (`NativeAgentBrowser`) via `bridge.app.info()`.

3. **Response Action Bar Icon Sequence & Custom Tooltips**
   - Create reusable `apps/console/src/components/ui/tooltip.tsx` (`role="tooltip"`, hover + `focus-visible`, viewport-safe positioning, strict OKLCH tokens, zero hex) using `@base-ui/react/tooltip` if available or a clean accessible React component.
   - Reorder `MessageActionBar.tsx` to exact sequence: **Copy → Rating → Text-to-Speech → Fork → Loop Analyse**.
   - Move `ratingSlot` (`TaskRatingControl`) inline into `MessageActionBar` between Copy and Text-to-Speech.
   - Replace native `title` attributes across these controls with `<Tooltip>`.

4. **Remove Archive Icon From Thread Navigation Panel**
   - Remove the inline archive/unarchive quick-action button from `ThreadRow` in `apps/console/src/components/Sidebar.tsx`. Archive/Unarchive remains available inside `ThreadMenu.tsx`.

5. **Fix Notion MCP & All Attached MCP Server Registration**
   - Add pure `expandEnvPlaceholders(value, env)` helper in `packages/bridges/src/util.ts` (never logs secret values).
   - Update `loadMcpServers(mcpConfigPath, resolvedSecrets?, opts?)` in `packages/bridges/src/acp/client.ts` to emit spec-compliant ACP `McpServerStdio` (`env: Array<{ name, value }>`, `args: string[]`) and `McpServerHttp` (`type: "http"`, `headers: Array<{ name, value }>`), expanding `${VAR}` strictly in memory and forwarding `NOODLECUP_SERVER_URL` / `NOODLECUP_INTERNAL_MCP_TOKEN` to built-in servers.
   - Fix `McpGateway`: remove double `Bearer ` prefix on OAuth `Authorization` placeholder, disambiguate colliding HTTP header names across servers using deterministic per-server keys, and return honest non-secret `warnings: string[]` from `buildSessionConfig()` (logged by `SessionManager`).
   - Add unit tests in `apps/server/src/runtime/mcp-gateway.test.ts` and `packages/bridges/src/bridges.test.ts`.

6. **Edit Notes UI → Inline Edit**
   - Replace popup `<NoteEditorDialog>` in `NotesView.tsx` with `InlineNoteEditor.tsx` rendered directly inside the note card area, matching `QuickCaptureComposer`'s visual language and controls (title, body/checklist, color, labels, pin, convert, copy, download `.md`, send to chat, archive, delete, honest save state, Save/Done/Close).
   - Keep `Escape`, outside-click, and `useFlushOnLeave` safe without losing edits. Delete confirmation remains a two-step `<Dialog>`.

7. **Prevent Saving Empty Notes (Zero HTTP 400)**
   - Add shared pure helper `isNoteEmpty({ title, body, items, kind })` in `apps/console/src/lib/notes.ts` (strips Keep color frontmatter before checking body whitespace) with unit tests in `notes.test.ts`.
   - Use `isNoteEmpty` in `QuickCaptureComposer.tsx` and `InlineNoteEditor.tsx` to skip `POST`/`PATCH` when empty (including blur, outside-click, flush-on-leave, Save/Close) and disable the Save button with clear empty-state feedback.

8. **Increase Height of New Note Input UI**
   - Expand `QuickCaptureComposer.tsx` textarea from `min-h-16` / `rows={3}` to `min-h-[140px] max-h-[50vh] resize-y` / `rows={6}` with comfortable padding.

9. **Expose `threadId` Visibly for Testing**
   - Display `thread.id` as an unobtrusive monospace chip with `<CopyButton>` in `apps/console/src/components/WorkspaceTopBar.tsx`, strict OKLCH tokens, safely truncated so narrow panes never crowd controls.

10. **Better Right Panel `+` Add-Tab Picker UI**
    - Add pure grouped catalog & filter helpers (`RIGHT_PANEL_TAB_GROUPS`, `filterRightPanelTabOptions`) in `apps/console/src/lib/rightPanelPrefs.ts` with unit tests in `rightPanelPrefs.test.ts`.
    - Replace the long ungrouped `<Menu>` on `+` in `apps/console/src/components/RightPanel.tsx` with a viewport-bounded, searchable `<Popover>` picker (`w-[340px] max-h-[min(70vh,28rem)] overflow-y-auto`), logical groups (`Workspace`, `Dev & Preview`, `Tools & Knowledge`), icons + concise labels/descriptions, open-tab indicator, and Escape to close.

---

## Verification Results
1. `pnpm -r build` — exit 0 (all 12 workspaces)
2. `pnpm -r typecheck` — exit 0 (all 12 workspaces)
3. `pnpm test` — `217 passed (217)` test files, `2355 passed (2355)` tests
4. Static grep audit on touched files — clean (zero hex/rgb/hsl, zero native `<select>`, zero `window.confirm`, zero SQL outside `packages/db/`, zero secrets)
5. Single clean commit on `t3/finish-10-testing-session-fixes` (not pushed or merged).
