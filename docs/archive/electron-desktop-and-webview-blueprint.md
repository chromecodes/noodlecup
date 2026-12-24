# Noodlecup Desktop Shell & Zero-Latency Browser Engine Blueprint

**Status:** Plan ready for execution — **full impact audit complete**
**North-star rules:** **Zero latency** for human browsing & UI dev · **Zero wasted compute** (one Chromium engine, 0% idle streaming CPU, zero duplicate Playwright Chromium processes) · **Full Sitegeist+ capability** (live logins, Playwright, headless scraping, deep research, automations, UI inspection) · **Zero breakage** of fast Vite HMR dev loop and existing 652/652 tests.

---

## 1. Core Architecture: One Chromium Engine, Three Zero-Waste Modes

Instead of running Electron **plus** a separate Playwright Chromium **plus** a 200 ms `page.screenshot()` polling loop, Noodlecup Desktop runs **one single Chromium engine** inside Electron (`apps/desktop/`) and exposes it cleanly to every surface:

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    Electron Desktop App (apps/desktop/)                 │
│                                                                         │
│  Main Process                                                           │
│   ├── Single-instance lock + Node server host (127.0.0.1:4317)          │
│   ├── Chromium CDP endpoint (127.0.0.1:<ephemeral>, loopback-only)      │
│   ├── Persistent login partitions: session.fromPartition("persist:...") │
│   │                                                                     │
│   └── Unified BrowserHost (ONE engine, lazy per-tab, LRU eviction)      │
│        ├── 1. Desktop UI: Native WebContentsView (60 fps compositor,    │
│        │      0 ms extra latency, 0 encoding CPU, built-in DevTools)    │
│        ├── 2. Remote / Mobile LAN: On-demand CDP Page.startScreencast   │
│        │      over binary WS (push on paint; 0% CPU when 0 watchers!)   │
│        └── 3. Agents / Playwright / Headless Scraping / Deep Research:  │
│               • Direct webContents.debugger CDP for snapshots, clicks,  │
│                 console logs, network errors, CSS, screenshots          │
│               • chromium.connectOverCDP() for real Playwright scripts   │
│                 sharing the exact same logged-in cookies & sessions!    │
│               • Offscreen views (show: false) for background research   │
│                 & parallel scraping without stealing user focus         │
└─────────────────────────────────────────────────────────────────────────┘
         ▲                           ▲                         ▲
         │ IPC (preload bridge)      │ /api + /ws              │ MCP stdio
  apps/console (React + Vite HMR)   LAN / Mobile PWA    Pi / OpenCode / Antigravity
```

### What gets retired vs. kept
- **Retired on desktop:** the 200 ms `page.screenshot()` polling loop and the duplicate Playwright Chromium launch when running inside Electron.
- **Kept 100% intact (zero waste):**
  - `@noodlecup/domain` (`normalizeNavigationUrl`, schemas), `@noodlecup/db` (`browser_recipes`, threads, events, sessions), `@noodlecup/bridges` (Pi, OpenCode, Antigravity + websearch/ask fixes).
  - `@noodlecup/browser` (`policy.ts` SSRF/domain guard, `web_search`, `web_fetch`, `extract.ts`, 18-tool `noodlecup-browser` MCP contract, optional `ExtensionBridgeDriver`).
  - `apps/extension` (optional MV3 bridge if user also wants to attach to external Chrome/Edge tabs).
  - `apps/console` (Settings, Fonts, shadcn Selects, Right Panel, xterm.js PTY Terminal, Markdown/Mermaid/Charts/Math, TTS, Recipes, ExtractionResultCard, ScreenshotLightbox).
  - Web/CI fallback: `ManagedCdpDriver` stays available only when running standalone without Electron — upgraded from 200 ms polling to event-driven `Page.startScreencast` + binary WS frames so even headless/server-only deployments drop idle CPU to ~0%.

---

## 2. Full Impact Audit — Existing Functions

| Existing module / file | Impact | Required change |
|---|---|---|
| `apps/server/src/main.ts` | Electron hosts the server on `127.0.0.1:4317` (reuses if already running in dev!). | Export `startServer()` helper; add clean `SIGTERM`/IPC shutdown; avoid crashing on `EADDRINUSE` when attaching to an existing dev server. |
| `apps/server/src/app.ts` | In Electron production mode, serve `apps/console/dist/` statically (SPA fallback) on `4317` so desktop + mobile share one origin. | Optional `staticDir` option (zero impact on existing tests; aligns directly with held `mobile` branch single-port serving!). |
| `apps/server/src/runtime/browser-service.ts` | Must stop running a 200 ms `setInterval` poll loop. | Accept an injectable **CDP Screencast / Desktop Bridge** driver: zero polling when 0 remote watchers; event-driven `Page.startScreencast` binary WS frames when ≥1 remote watcher connects. |
| `apps/console/src/components/panel/BrowserTab.tsx` | Primary upgrade target. | Detect `window.noodlecupDesktop?.browser`: when present, render a lightweight empty placeholder div + sync its DOM rect via `ResizeObserver` to the native **`WebContentsView`** (60 fps!). When absent (mobile/remote/browser), render the event-driven binary-WS screencast view. Keep URL bar, Back/Forward/Reload, DevTools toggle, tab strip, Recipes drawer, Extensions popover, and Login partition selector. |
| **Native `WebContentsView` z-index over modals/popovers (CRITICAL!)** | Native views paint **above** HTML DOM — `Dialog`, `Menu`, `Popover`, `SelectContent`, `ModelSelector`, `ScreenshotLightbox`, `LoopAnalysisDialog`, `CustomizeRailDialog` would render *behind* the browser! | Add a shared lightweight `useOverlayOcclusion()` hook (`MutationObserver` on `[role="dialog"], [role="menu"], [role="listbox"], [data-slot="popover"]` or overlapping rect check) that calls `noodlecupDesktop.browser.setVisible(false)` instantly while an overlay is open (or temporarily swaps to a cached still frame for zero visual flash!). Also auto-hide when Browser tab is inactive, Right Panel collapses (`Ctrl+J`), module changes, or thread switches. |
| `apps/console/src/lib/rightPanelPrefs.ts` | Already keyed per `threadId`! | Map each thread's Browser tab id → its `WebContentsView` id inside `BrowserHost`, with **lazy creation** and **LRU idle eviction** (e.g., max 6 live warm views; evicted tabs keep their URL & cookies and reopen instantaneously). |
| Global shortcuts (`Ctrl+B`, `Ctrl+J`, `Ctrl+1..5`) | Keyboard focus inside a native `WebContentsView` bypasses React `window` keydown listeners! | Intercept app shortcuts in Electron's `webContents.on("before-input-event")` and dispatch back to the renderer via IPC. |
| `apps/console/src/api.ts` | Uses relative `/api/...` and `wsUrl()`. | Works unchanged when served from `127.0.0.1:5173` (dev proxy) or `127.0.0.1:4317` (prod). |
| `window.open()` / external links (`HelpSection`, `WebLinksAddon`, `BrowserTab`) | Default Electron popups spawn ugly bare windows. | Main process `setWindowOpenHandler` routes `http(s)` links either to a new Right Panel Browser tab (inside-app choice) or `shell.openExternal()` (OS browser). |
| `apps/server/src/runtime/open-in-app.ts` | Still works identically on host OS. | No change needed. |
| `apps/server/src/runtime/terminal-manager.ts` (`pty-bridge.py`) | Runs inside the Node server host. | No change needed — full `xterm.js` PTY works identically in Electron. |
| `apps/console/src/lib/clipboard.ts` / `CopyButton` | Electron runs on a secure origin (`127.0.0.1`). | Native `navigator.clipboard` works directly (fallback remains safe). |
| `apps/console/src/state/useSpeechSynthesis.ts` / `TtsPlayer` | Linux Electron Chromium can expose fewer speech voices than Chrome. | Already has safe voice fallback; smoke-test during Phase D3. |
| `packages/db` (SQLite WAL + `SecretStore`) | Single-instance lock required so two Electron launches never fight over SQLite WAL or port `4317`. | Enforce `app.requestSingleInstanceLock()` + clean `db.close()` WAL checkpoint on `before-quit`. |
| `apps/console/src/lib/fontPrefs.ts` + `ui/select.tsx` + `theme.css` | Pure CSS/React. | Zero change needed — identical 3-tone zinc UI inside Electron. |
| **All 652 existing `vitest` tests** | Must stay fast (~9.7 s) with zero Electron requirement. | Feature-detect `window.noodlecupDesktop` cleanly; keep all unit tests pure Node/fake-driver. |

---

## 3. Full Impact Audit — Upcoming Features

| Upcoming feature | How Electron + Unified `BrowserHost` unlocks or affects it |
|---|---|
| **Zero-latency UI development reader** | Agents call `browser_snapshot` / `browser_console_logs` / `browser_network_errors` / `browser_computed_styles` / `browser_screenshot` directly against the live `WebContentsView` pointing at your `localhost:5173` app — instant DOM/CSS/error inspection with zero extra browser launch! |
| **Playwright execution (real scripts)** | Expose `browser_run_playwright` (permission-gated!) connecting `playwright-core` `chromium.connectOverCDP()` to Electron's loopback-only `--remote-debugging-port` — full Playwright API (locators, traces, PDFs, downloads, multi-tab flows) reusing your logged-in sessions! |
| **Web scraping & deep research (headless, parallel)** | Spawn lightweight offscreen `WebContentsView` / `BrowserWindow({ show: false })` worker tabs (capped concurrency, e.g., max 4 parallel, auto-destroyed on completion → 0 idle RAM) sharing your login partition + fast `web_search`/`web_fetch` for non-JS pages (cheapest compute first!). |
| **Browser logins & session profiles** | Named login partitions (`persist:noodlecup-default`, `persist:noodlecup-<projectId>`, or user-named accounts) with one-click partition switcher + clear-cookies button + **never** auto-copying external Chrome secrets. Optional Phase 5 MV3 extension still attaches to personal Chrome/Edge when desired. |
| **Automations & Scheduled recipes (`browser_recipes`)** | Existing `browser_recipes` table runs cleanly in **headless background mode** (offscreen tab) or **interactive foreground mode** (visible `WebContentsView` with live Take Over on 2FA/CAPTCHA). |
| **Mobile / LAN PWA (`mobile` / `e4d1c47`)** | Mobile app connects to the desktop host's `4317` server and watches the **exact same `WebContentsView`** via on-demand `Page.startScreencast` over binary WS — matching BB's mobile browser experience with 0% idle cost! |
| **Desktop Packaging & Updates (`Settings → Updates`)** | `electron-builder` outputs `.AppImage`/`.deb`/`.dmg`/`.exe`; `electron-updater` later plugs cleanly into the existing `UpdatesSection.tsx`. |
| **Multi-provider switching & handoffs (`m0-blueprint.md`)** | Unchanged and cleaner: browser tabs/partitions survive switching between Pi, OpenCode, and Antigravity inside the same thread! |

---

## 4. Security & Zero-Waste Performance Rules

1. **Loopback-only CDP port:** `--remote-debugging-address=127.0.0.1` + ephemeral port (never `0.0.0.0`), accessible only by Noodlecup's local main/server/MCP processes.
2. **Strict Electron sandboxing for untrusted pages:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` on **every** `WebContentsView` — untrusted websites can never touch Node, IPC, filesystem, or SecretStore.
3. **Minimal typed preload bridge:** `contextBridge.exposeInMainWorld("noodlecupDesktop", ...)` exposes only narrow allowlisted IPC calls (`browser.*`, `window.*`, `app.info`).
4. **Zero-waste lifecycle budgets:**
   - Idle `WebContentsView`s beyond LRU cap (`6`) are hibernated/destroyed (state/URL preserved).
   - Remote screencast **only** runs when `remoteWatcherCount > 0` (`Page.stopScreencast` immediately when count drops to `0`!).
   - Headless scraping tabs auto-close after task completion (or 60s idle).
   - Static non-JS fetches always route through lightweight HTTP `web_fetch` before spinning up a JS tab!
5. **Fast Dev Loop Guaranteed:**
   - In dev (`NOODLECUP_DEV_URL=http://127.0.0.1:5173`), Electron loads Vite HMR directly — **UI edits update instantaneously with zero rebuilds**.
   - Only `apps/desktop/src/*.ts` rebuilds (`esbuild`, <100 ms) when IPC/main changes.
   - `vitest` never needs Electron running (~9.7 s total).

---

## 5. Phased Implementation Plan

### Phase D1 — Thin Electron Shell (`apps/desktop/`)
- New workspace package `@noodlecup/desktop` (`electron` devDep, `esbuild` main+preload build).
- Single-instance lock, clean lifecycle, starts/attaches `apps/server` on `127.0.0.1:4317`, loads Vite HMR in dev or `staticDir` in prod.
- Optional `staticDir` serving in `apps/server/src/app.ts` (for single-port prod + mobile alignment).
- Safe `setWindowOpenHandler`, global shortcut forwarding (`before-input-event`), and graceful `before-quit` teardown (closes server, PTYs, SQLite WAL).
- **Acceptance:** `pnpm --filter @noodlecup/desktop dev` opens native desktop window with live Vite HMR, real PTY terminal, Settings, Fonts, Select, and existing 652/652 tests green.

### Phase D2 — Native `WebContentsView` Browser Host, Viewport Modes & Overlay Occlusion
- `apps/desktop/src/browser-host.ts`: manages named `session.fromPartition("persist:...")` partitions, lazy per-tab `WebContentsView`s, LRU eviction (cap 6), `setBounds()` synced via `ResizeObserver`, DevTools toggle, external link policy, **viewport modes (`desktop`, `mobile`, `fullscreen`)**, and `setVisible(false)` on modal/popover/tab-switch occlusion.
- **Viewport Switcher (required in BOTH native Electron & web screencast modes):**
  - **Desktop:** fills the Right Panel slot cleanly (or `1280×800` scaled / desktop UA).
  - **Mobile:** `390×844` responsive mobile frame centered on canvas (CDP `Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true })` + touch emulation in Electron/CDP; visually framed mobile viewport in web mode).
  - **Fullscreen:** expands the Browser tab to fill the entire app viewport (`Escape` exits back to docked panel cleanly; updates `WebContentsView` bounds to full window content area).
- `apps/desktop/src/preload.ts`: minimal typed `window.noodlecupDesktop.browser` API (incl. `setViewportMode`, `setFullscreen`).
- `apps/console/src/components/panel/BrowserTab.tsx`: mounts native `WebContentsView` slot when inside Electron (60 fps zero latency!); adds **Viewport switcher** (`Desktop | Mobile | Fullscreen`), **DevTools** button, and **Login profile** switcher.
- `useOverlayOcclusion()` hook prevents any Radix/Base UI modal, popover, select, or menu from getting hidden behind the native view.
- **Acceptance:** opening `google.com`, `github.com`, YouTube, and `localhost:5173` inside desktop Noodlecup runs at full 60 fps native compositor speed with 0 ms input lag, persistent logins across restarts, working Mobile / Desktop / Fullscreen viewport switching, and clean popover/dialog layering.

### Phase D3 — Unified CDP / Playwright / Headless / Zero-Latency UI Inspection
- Enable loopback-only ephemeral CDP port in Electron main (`--remote-debugging-address=127.0.0.1`, `--remote-debugging-port=0` parsed from DevToolsActivePort).
- Wire local HTTP/IPC bridge so `noodlecup-browser` MCP tools + `apps/server` attach straight to the **exact same Electron Chromium**:
  - Zero-latency `browser_snapshot`, `browser_console_logs`, `browser_network_errors`, `browser_computed_styles`, `browser_screenshot` on the active UI tab.
  - Permission-gated `browser_run_playwright` via `chromium.connectOverCDP()` sharing live login cookies.
  - Parallel offscreen headless worker tabs (capped at 4 concurrent, auto-close on finish) for web scraping & deep research.
  - On-demand **event-driven CDP `Page.startScreencast` over binary WS** (both for remote/mobile viewers watching Electron's `WebContentsView` AND as the upgraded standalone web driver — retiring the 200 ms `page.screenshot()` poll loop permanently!).
- **Acceptance:** agents read console errors + DOM of `localhost:5173` instantaneously, run authenticated Playwright scraping in the background without stealing focus, mobile watches live tab on demand with 0% idle CPU when disconnected, and `pnpm test` stays green.

### Phase D4 — Packaging, Tray & Auto-Update Seam
- `electron-builder` config (`.AppImage` / `.deb` first on Linux, ready for `.dmg` / `.exe`), app icon, tray minimize/restore, optional desktop notification click-to-thread focus, and clean `UpdatesSection.tsx` hook seam.

---

## 6. Key Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Native `WebContentsView` covers HTML popovers/dialogs | Shared `useOverlayOcclusion()` hides native view (or swaps to cached frame) whenever any dialog/menu/popover/select overlaps its rect. |
| Linux Wayland/X11 GPU quirks or `--no-sandbox` | Detect environment cleanly; never blanket-disable sandbox unless required by container/AppImage flags, and document exact Linux launch args. |
| 20+ threads leaving 20+ warm browser views eating RAM | Lazy creation on first visit + LRU eviction (max 6 warm views; evicted tabs restore URL & cookies instantly from partition). |
| Untrusted page attacks Electron main process | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, minimal typed preload, `policy.ts` SSRF guard, loopback-only CDP port. |
| Slower dev/test cycles | Dev uses Vite HMR (`http://127.0.0.1:5173`); `vitest` stays 100% Node/fake-driver (~9.7 s). |
| Conflict with held `mobile` / `e4d1c47` branch | Zero edits to `mobile` or `e4d1c47`; optional `staticDir` in `app.ts` aligns cleanly with future mobile merge. |
