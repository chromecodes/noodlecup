# Noodlecup Phase 5 — Optional Chrome/Edge Extension Bridge Blueprint

**Status:** Plan ready for execution (zero overlap with `thr_zqpuujjh28` Right Panel work)
**License discipline:** Clean-room Manifest V3 implementation. Zero code copied from `badlogic/sitegeist` (AGPL-3.0).
**Goal:** Allow Noodlecup agents (Pi, OpenCode, Antigravity) to control tabs **already open and logged in** inside the user's personal Chrome/Edge browser via the exact same `BrowserDriver` interface merged in `19a668c` (`@noodlecup/browser`). Strictly opt-in — Phases 1–4 continue working with zero extension installed.

---

## 1. Architecture Overview

```
Noodlecup MCP / Server (Phase 3 wires HTTP/WS route)
         │
         ▼
ExtensionBridgeDriver (packages/browser/src/extension-driver.ts)
         │  implements BrowserDriver
         │  protocol: JSON-RPC 2.0 over localhost WebSocket (paired token)
         ▼
ws://127.0.0.1:4317/ws/browser-bridge   (server endpoint wired in Phase 3)
         ▲
         │  outbound WS client + one-time pairing token
apps/extension/  (Manifest V3 Chrome/Edge companion extension)
  ├── background.ts     (service worker: WS client, reconnect, pairing, RPC dispatch, debugger lifecycle)
  ├── cdp-actions.ts    (chrome.tabs + chrome.scripting + chrome.debugger actions matching BrowserDriver)
  ├── popup.html / .ts  (server URL, pairing token input, connect/disconnect, active tab toggle, kill-switch)
  ├── protocol.ts       (shared request/response/event types & validators — zero duplication)
  └── manifest.json     (MV3, minimal permissions, localhost host_permissions only)
```

---

## 2. Security & Safety Invariants

1. **Loopback-only by default:** manifest `host_permissions` restrict bridge WS connections to `http://127.0.0.1/*` and `http://localhost/*` (no wildcard remote server exfiltration).
2. **Explicit pairing token:** extension refuses to auto-connect without a user-entered pairing token (stored only in `chrome.storage.local`, never logged or echoed in errors).
3. **Explicit per-tab / global kill-switch:** popup exposes a clear **Disconnect / Pause** button and an active-tab allow toggle. Disconnecting immediately detaches `chrome.debugger` and cancels in-flight RPCs.
4. **Never copy cookies/credentials out of Chrome:** only execute `BrowserDriver` actions on user-authorized tabs. No bulk cookie dump RPC exists in the protocol.
5. **Never bypass CAPTCHAs/2FA:** `requestTakeover` surfaces a browser notification / popup badge so the human finishes the challenge right in their own Chrome tab.
6. **Zero duplication:** reuse `@noodlecup/browser`'s `BrowserDriver`, `BrowserTabInfo`, `SnapshotNode`, `ExtractResult`, `extractFromHtml` (or pure DOM table extraction), and `policy.ts` risk checks on the server/driver side.
7. **Strict 3-tone zinc theme** for the popup UI (CSS variables matching Noodlecup dark `950/900/850` + soft white ink — zero stray loud colors).

---

## 3. Wire Protocol (`packages/browser/src/extension-protocol.ts`)

Both `ExtensionBridgeDriver` and `apps/extension/` speak the exact same minimal JSON-RPC 2.0 envelope over WebSocket:

- **Handshake (extension → bridge):**
  `{ jsonrpc: "2.0", method: "bridge/hello", params: { protocolVersion: 1, token, extensionVersion, userAgent } }`
- **Bridge reply:**
  `{ jsonrpc: "2.0", id, result: { accepted: true, sessionId } }` or error `{ code: 4001, message: "invalid_token" }`
- **RPC methods (bridge → extension), 1:1 with `BrowserDriver`:**
  - `browser/tabs`
  - `browser/open` (`{ url, newTab? }`)
  - `browser/navigate` (`{ tabId?, url?, back?, forward?, reload? }`)
  - `browser/closeTab` (`{ tabId? }`)
  - `browser/snapshot` (`{ tabId?, maxNodes?, maxDepth? }`)
  - `browser/screenshot` (`{ tabId?, fullPage? }`)
  - `browser/readMarkdown` (`{ tabId? }`)
  - `browser/extractTable` (`{ tabId?, selector? }`)
  - `browser/click` (`{ refOrSelector, tabId? }`)
  - `browser/type` (`{ refOrSelector, text, tabId?, submit? }`)
  - `browser/select` (`{ refOrSelector, value, tabId? }`)
  - `browser/scroll` (`{ tabId?, refOrSelector?, deltaX?, deltaY? }`)
  - `browser/pressKey` (`{ key, tabId? }`)
  - `browser/wait` (`{ tabId?, selector?, text?, timeoutMs? }`)
  - `browser/evalJs` (`{ expression, tabId? }`)
  - `browser/requestTakeover` (`{ reason?, message?, tabId? }`)
- **Events (extension → bridge):**
  - `bridge/tab_updated` (`BrowserTabInfo`)
  - `bridge/paused` (`{ paused: boolean }`)
  - `bridge/ping` / keepalive

All pending RPCs time out cleanly (default `15_000 ms`, configurable), reject cleanly on disconnect, and never leak listeners.

---

## 4. Deliverables (This Dispatch)

### Allowed files ONLY (zero overlap with `thr_zqpuujjh28`)
- `packages/browser/src/extension-protocol.ts` (+ unit tests in `extension-protocol.test.ts`)
- `packages/browser/src/extension-driver.ts` (`ExtensionBridgeDriver` implementing `BrowserDriver` over an injectable `BridgeTransport`, + unit tests in `extension-driver.test.ts` with fake transport + timeout/disconnect/policy enforcement!)
- `packages/browser/src/index.ts` (additive re-export of `extension-protocol.js` + `extension-driver.js`)
- `apps/extension/**` (brand-new workspace package `@noodlecup/extension`):
  - `package.json` (`build`, `typecheck`, zero runtime dependencies; uses `esbuild` or `tsc` cleanly to output loadable `dist/`)
  - `tsconfig.json`
  - `manifest.json` (copied into `dist/` during build)
  - `src/background.ts`
  - `src/cdp-actions.ts`
  - `src/dom-helpers.ts` (+ colocated unit tests `dom-helpers.test.ts` testing pure snapshot/ref/markdown/table logic offline!)
  - `src/popup.html`, `src/popup.css` (strict 3-tone zinc tokens), `src/popup.ts`
  - `src/bridge-client.ts` (+ `bridge-client.test.ts` — reconnect backoff, auth rejection handling, pending RPC cancellation on disconnect, zero browser globals required!)
  - `README.md` (clear 3-step `chrome://extensions → Load unpacked → apps/extension/dist` instructions)
- `pnpm-lock.yaml` (only if workspace linking requires it; do NOT add heavy packages)

### Forbidden files (do NOT touch)
- `apps/server/**`, `apps/console/**`, `packages/domain/**`, `packages/db/**`, `packages/bridges/**`, `mobile` / `e4d1c47`.

### Phase 3 integration note
`apps/server/src/app.ts` will later mount `ws://127.0.0.1:4317/ws/browser-bridge` using the `ExtensionBridgeDriver` + `validateBridgeHello()` helper from `@noodlecup/browser` once `thr_zqpuujjh28` merges.

---

## 5. Verification Required
1. `pnpm -r build && pnpm -r typecheck`
2. `pnpm vitest run packages/browser apps/extension`
3. Verify `apps/extension/dist/` contains valid `manifest.json` + compiled `background.js` + `popup.html` + `popup.js` + `popup.css` ready for Chrome/Edge "Load unpacked".
4. `git status --short` clean; commit on worktree branch (do NOT push, do NOT merge into `main`).
