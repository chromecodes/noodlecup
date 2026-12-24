# Research Note: How Noodlecup Built the Browser Before Native `WebContentsView`

> Date: 2026-12-24
> Purpose: Historical architecture reference documenting the pre-Electron browser stack (`a001fb8` → `95b0206` / `907aefe`) and why we migrated to native Electron `WebContentsView` (`af384c5`).

---

## 1. Timeline of Commits

| Stage | Commit / Merge | Core Mechanism |
|---|---|---|
| Simple Preview | `a001fb8` | Sandboxed `<iframe>` inside `BrowserTab.tsx` |
| Phases 1–2 (Core + MCP) | `19a668c` (`e735816`) | `@noodlecup/browser` (`playwright-core` `ManagedCdpDriver` + `chrome-detect.ts` + stdio MCP) |
| Phase 5 (Optional MV3) | `907aefe` (`dc6a0e2`) | `@noodlecup/extension` MV3 bridge over loopback WS (`chrome.tabs`/`scripting`/`debugger`) |
| Phase 3 (Live Tab) | `21eda76` (`a6c0691`) | `BrowserService` HTTP/WS + ref-counted `page.screenshot()` PNG polling (~2 fps) → `<img>` |
| Phase 4 (Integration) | `95b0206` (`ca5b29c`) | 5 fps JPEG q70 + `detectImageSize`, coordinate `clickAt`/`wheelAt`/`typeText`, `/ws/browser-bridge`, recipes |
| **Migration: Electron D1–D4** | `34ff264`, `2c51c16`, `9faaadf` (`af384c5`) | Native `WebContentsView` + persistent partitions + viewports + event-driven `Page.startScreencast` + ephemeral CDP |

---

## 2. How Each Pre-Electron Layer Worked

### 2.1 Simple Preview (`<iframe>`)
- Rendered `<iframe sandbox=... src={url} />` directly inside the React `BrowserTab`.
- **Pros:** zero backend process, instant inside web dev mode.
- **Cons:** blocked by `X-Frame-Options` and CSP headers on major sites (Google, GitHub, etc.), no agent DOM access, no login reuse, no programmatic clicking/typing.

### 2.2 Clean-Room Agent Core (`packages/browser`)
- Inspired conceptually by `badlogic/sitegeist` (clean-room only — zero AGPL-3.0 code copied).
- `chrome-detect.ts` located a local system browser binary (e.g., `/usr/bin/google-chrome`).
- `ManagedCdpDriver` (`packages/browser/src/managed-driver.ts`) launched a **separate persistent Chromium process** via `playwright-core`.
- `driver-registry.ts` abstracted drivers behind a swappable `BrowserDriver` interface.
- `policy.ts` enforced URL/domain allow & deny lists before every driver navigation call (plus `normalizeNavigationUrl` for bare domains like `google.com` → `https://google.com`).
- `mcp-server.ts` exposed browser tools over stdio (`web/search.ts`, `web/fetch.ts`, `extract.ts`, `html.ts` markdown/table extraction, snapshot/click/type/scroll/screenshot).

### 2.3 Streaming the Browser to the Web UI (`BrowserService` + `/ws`)
Because a web app in a browser tab cannot embed a real native Chromium surface directly, the UI faked an interactive browser via **remote-frame streaming**:

1. `BrowserService` (`apps/server/src/runtime/browser-service.ts`) held a ref-counted watcher list per session key.
2. While at least 1 `/ws` client was subscribed (`browser_subscribe`), a poll loop repeatedly called `driver.screenshot()`:
   - **Phase 3:** ~2 fps PNG frames pushed as base64 in `{ type: "browser_frame", seq, mimeType, data }`.
   - **Phase 4:** upgraded to **5 fps JPEG q70** (in-flight guarded, never persisted to disk) with `detectImageSize()` decoding PNG IHDR / JPEG SOF dimensions into `width`/`height` on `browser_frame`.
3. `BrowserTab.tsx` rendered those base64 frames inside a plain `<img>` element.
4. Mouse/keyboard input went backwards:
   - React captured clicks, wheel events, and keystrokes (with `browserPointer.ts` scaling coordinates for `object-contain` sizing at any panel width).
   - Sent `{ type: "browser_input", ... }` over `/ws`.
   - `BrowserService` forwarded them to Playwright (`clickAt`, `wheelAt`, `typeText`, keyboard combos) inside the separate Chromium process.
5. **Process isolation quirk:** the panel browser used profile key `"default"`, while the optional `NOODLECUP_BROWSER_MCP=1` stdio MCP server launched its **own separate Chromium process/profile** (to avoid Chrome profile-lock contention).

### 2.4 Optional Chrome/Edge MV3 Extension (`apps/extension`)
- Paired with `ExtensionBridgeHub` (`apps/server/src/runtime/extension-bridge-hub.ts`) on `/ws/browser-bridge` using a single-use CSPRNG pairing token (300s TTL, `timingSafeEqual` verification, loopback-only).
- Executed 19 RPC actions against the user's *existing* Chrome/Edge tabs via `chrome.tabs`, `chrome.scripting`, and `chrome.debugger` — with a pause kill-switch and zero cookie/credential RPCs.
- Limitation: single-key `keyDefinition` meant Ctrl-combos stayed bare keys on the extension path (full combos worked on Playwright).

---

## 3. Why We Replaced It With Native Electron `WebContentsView`

| Issue in Pre-Electron Stack | Root Cause | How `WebContentsView` Solved It |
|---|---|---|
| High latency & choppy feel | 2–5 fps screenshot polling → base64 → WS → `<img>` | Direct native Chromium compositor (zero serialization) |
| Heavy RAM / CPU | Separate Chromium process + Playwright + Electron/user browser | Single Chromium engine shared by shell and browser tabs |
| Split logins & profiles | Panel browser and MCP browser ran separate Chromium instances | Shared `persist:` partitions + loopback ephemeral CDP (`DevToolsActivePort` / `resolveDesktopCdpUrl()`) |
| Weak desktop UX | `<img>` loses native text selection, smooth scroll, autofill, DevTools | Real browser surface with Desktop, Mobile (`390×844`), Fullscreen (`Escape`), and real DevTools |
| Constant polling overhead | Timer-driven screenshots | Event-driven CDP `Page.startScreencast` (stops immediately at 0 watchers; polling kept only as fallback) |

---

## 4. What We Kept From the Pre-Electron Stack

The migration **did not throw away** the earlier engineering — all of these remain active underneath:
- `BrowserDriver` abstraction (`packages/browser/src/driver-registry.ts`)
- Domain policy guard + `normalizeNavigationUrl` (`policy.ts`, `packages/domain/src/urls.ts`)
- Extraction, HTML→Markdown, web search/fetch, and Playwright MCP tool server (`mcp-server.ts`)
- `BrowserService` HTTP/WS fallback & streaming path (for web-only/non-Electron clients)
- Optional MV3 Chrome/Edge extension bridge (`apps/extension`, `/ws/browser-bridge`)
- Saved `browser_recipes` and usage tracking
