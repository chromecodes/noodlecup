# Noodlecup Remaining Integration Blueprint (Phase 4 + Bridge Mount + Coordinate Clicks + Live Rail Prefs)

**Status:** Plan ready for execution (no parallel agents active — full clean integration)
**Goal:** Finish every remaining item from the browser-agent & settings blueprints in one cohesive, clean pass:
1. **Browser Agent Phase 4:** reusable extraction UI (`RichTable` + `ChartBlock` + CSV/JSON/TSV/XLSX-safe export), fullscreen `ScreenshotLightbox`, saved per-project `browser_recipes` (DB + API + UI presets), and lightweight browser usage tracking in the existing `Usage` view.
2. **Coordinate-click forwarding** on Live Agent Browser screencast frames (`clickAt(x, y)` on `BrowserDriver` / `ManagedCdpDriver` / `ExtensionBridgeDriver` / `browser-service.ts`).
3. **Mount `/ws/browser-bridge`** for the already-built Phase 5 MV3 extension (`apps/extension/dist`), with one-time pairing token (`POST /api/browser/extension/pair`) and connection status + driver toggle inside `BrowserTab.tsx`.
4. **Live Settings → App rail prefs sync:** `CustomEvent("noodlecup:rail-prefs-changed")` dispatched by `writeRailPrefs()` and subscribed in `App.tsx` so `showBadges` / `startupModule` apply immediately without reload.

---

## 1. Architecture & Reuse Invariants

- **Zero duplication:** reuse `CopyButton`, `RichTable`, `ChartBlock`, `MarkdownRenderer` barrel, `PermissionSelector`, `ProviderIcon`, `validateBridgeHello`, `ExtensionBridgeDriver`, and strict 3-tone zinc OKLCH CSS vars.
- **Zero hardcoded hex colors** in any new/edited console files.
- **Zero SQL outside `packages/db/`** (`browser_recipes` follows the exact Drizzle schema + `migrations.ts` + `node:sqlite` repository split).
- **Zero cookie/credential exfiltration**; pairing tokens are CSPRNG (`crypto.randomBytes(24).toString("base64url")`), stored in-memory per server process, single-use or revocable, loopback-only, never logged or returned in list APIs.
- **No silent Chromium launches in tests** — inject fake drivers/transports in every unit and integration test.
- **Clean-room only:** zero AGPL-3.0 code copied from `badlogic/sitegeist`.
- **Do NOT touch `mobile` or `e4d1c47`.**

---

## 2. Deliverable 1 — Coordinate Clicks on Live Screencast

1. **`packages/browser/src/types.ts`**: add optional `clickAt?(x: number, y: number, opts?: { tabId?: string }): Promise<void>;` and `wheelAt?(x: number, y: number, deltaX: number, deltaY: number, opts?: { tabId?: string }): Promise<void>;` to `BrowserDriver` (optional keeps every existing fake driver compiling!).
2. **`packages/browser/src/managed-driver.ts`**: implement `clickAt(x, y)` via `page.mouse.click(x, y)` and `wheelAt(x, y, dx, dy)` via `page.mouse.move(x, y)` + `page.mouse.wheel(dx, dy)`. Clamp to finite non-negative coordinates.
3. **`packages/browser/src/extension-protocol.ts` + `extension-driver.ts` + `apps/extension/src/cdp-actions.ts`**: add `browser/clickAt` RPC cleanly (or return explicit unsupported error if older extension connects); update protocol tests.
4. **`apps/server/src/runtime/browser-service.ts`**: forward `{ kind: "click", x, y }` WS input to `driver.clickAt(x, y)` instead of returning an error! Track `lastFrameSize` (`{ width, height }`) or accept normalized/pixel coordinates cleanly in `BrowserTab.tsx` (scale click `(clientX - rect.left) * (naturalWidth / rect.width)` so clicks land accurately at any panel width!).

---

## 3. Deliverable 2 — Mount `/ws/browser-bridge` for Phase 5 MV3 Extension

1. **`apps/server/src/runtime/extension-bridge-hub.ts`** (+ `extension-bridge-hub.test.ts`):
   - Manages one-time pairing tokens (`createPairingToken()`, `revokePairingToken()`, `verifyAndConsume(token)` using `crypto.timingSafeEqual`).
   - Accepts an authenticated `bridge/hello` (validated via `validateBridgeHello()` from `@noodlecup/browser`) on WS `/ws/browser-bridge`, wraps the socket as a `BridgeTransport`, and exposes an active `ExtensionBridgeDriver` instance + connection state (`connected`, `connectedAt`, `extensionVersion`, `activeTabCount`, `paused`).
   - On disconnect/revoke: cleanly closes `ExtensionBridgeDriver`, clears pending RPCs, emits state update.
2. **`apps/server/src/app.ts`**:
   - Mount WebSocket route `/ws/browser-bridge` (rejects non-loopback `remoteAddress` when not explicitly allowed; closes with code `4001` on invalid/missing token).
   - Add HTTP endpoints:
     - `GET /api/browser/extension/status` → `{ connected, paused, extensionVersion, connectedAt, hasPendingToken }` (never returns the token!)
     - `POST /api/browser/extension/pair` → `{ token, wsUrl: "ws://127.0.0.1:4317/ws/browser-bridge", expiresInSec: 300 }` (loopback-only or same-origin guard; one-time 5-minute TTL)
     - `POST /api/browser/extension/disconnect` → revokes token & disconnects active extension cleanly.
   - Allow `BrowserTab.tsx` to switch browser driver source between **Managed Chromium** (default, zero extension) and **Chrome Extension** (when connected).

---

## 4. Deliverable 3 — Phase 4 Extraction UI, Screenshot Lightbox, Saved Recipes & Usage

1. **`packages/domain/src/schemas.ts`**: add `BrowserRecipeSchema`, `CreateBrowserRecipeSchema`, `UpdateBrowserRecipeSchema`, and `BrowserUsageSummarySchema`.
2. **`packages/db/`**: add `browser_recipes` table to `schema.ts` + idempotent migration in `migrations.ts` + `BrowserRecipesRepository` in `repositories.ts` (list by project/global, create, update, delete) + unit tests in `db.test.ts`.
3. **`apps/server/src/app.ts`**:
   - `GET /api/browser/recipes?projectId=...`
   - `POST /api/browser/recipes`
   - `PATCH /api/browser/recipes/:id`
   - `DELETE /api/browser/recipes/:id`
   - `GET /api/browser/usage` (lightweight counters tracked inside `BrowserService`: tool calls, frames/screenshots, open sessions, bytes transferred — reset honestly on server restart, clearly labeled as current session stats).
4. **Pure console libs (+ unit tests):**
   - `apps/console/src/lib/exportData.ts`: `toCsv()`, `toTsv()`, `toJsonPretty()`, `triggerDownload()` (safe RFC 4180 CSV escaping + formula-injection neutralization prefix option, zero DOM crash in node tests).
   - `apps/console/src/lib/browserRecipes.ts`: `DEFAULT_BROWSER_RECIPES` starter templates (e.g., "Research topic with sources", "Extract page table to CSV", "Check console & layout of staging URL") + filtering/prompt interpolation helpers.
   - `apps/console/src/lib/railPrefs.ts`: dispatch `CustomEvent("noodlecup:rail-prefs-changed")` from `writeRailPrefs()` + export `subscribeRailPrefs(cb)` helper.
5. **Reusable console components (strict OKLCH zinc vars, zero hex):**
   - `apps/console/src/components/browser/ScreenshotLightbox.tsx`: fullscreen zoomable image viewer (reuses Escape/zoom pattern from `MermaidBlock`) + `CopyButton`/download PNG.
   - `apps/console/src/components/browser/ExtractionResultCard.tsx`: renders `ExtractResult` tables via existing `<RichTable>` / markdown table + `<ChartBlock>` when numeric columns are present + CSV/TSV/JSON download buttons (`exportData.ts`).
   - `apps/console/src/components/browser/BrowserRecipesPanel.tsx`: lists starter + saved DB recipes, create/edit/delete, and "Run in chat" button that inserts prompt into the active thread composer or opens a draft.
   - `apps/console/src/components/browser/index.ts`: barrel export.
6. **Wire into existing views (minimal surgical edits):**
   - `apps/console/src/components/panel/BrowserTab.tsx`: add compact extension-pair popover (shows status, **Generate pairing token** with `<CopyButton>`, Disconnect, driver switch when connected), click-to-click coordinate forwarding on the screencast `<img>`, fullscreen screenshot button (`ScreenshotLightbox`), and Recipes drawer/tab toggle (`BrowserRecipesPanel`).
   - `apps/console/src/components/modules/UsageView.tsx`: add a compact "Browser Agent (this session)" stat strip consuming `GET /api/browser/usage`.
   - `apps/console/src/App.tsx`: subscribe to `subscribeRailPrefs()` so Settings changes to `showBadges` / `startupModule` apply immediately without reload.

---

## 5. Verification Required

1. `pnpm -r build && pnpm -r typecheck && pnpm test` (all 7 packages + full suite green)
2. Hex grep across all new/edited console files (`#[0-9a-fA-F]{3,8}\b`) — zero matches
3. `git status --short` clean; commit on worktree branch (do NOT push, do NOT merge into `main`).
