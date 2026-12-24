# Noodlecup Browser Agent & Unified Web Search Blueprint

**Status:** Plan ready for execution — **Dispatch 1 scoped to Phases 1 & 2 (zero conflict with `thr_zqpuujjh28`)**
**License discipline:** Clean-room implementation. Zero code copied from `badlogic/sitegeist` (AGPL-3.0).
**Goal:** Bring full Sitegeist-style capabilities into Noodlecup — fast web search/fetch, real JS-rendered browser automation, screenshots & DOM snapshots, structured table/JSON/CSV extraction, human-in-the-loop takeover (2FA/CAPTCHAs), and optional personal-browser attachment — working **with zero browser extension required** (Phases 1–4) and across **all three harnesses** (Pi, OpenCode, Antigravity) through one shared MCP server.

---

## 1. Architecture Overview

```
Pi / OpenCode / Antigravity
          │  (stdio MCP — one shared server)
          ▼
  packages/browser-mcp  (noodlecup-browser MCP server)
          │
          ▼
  Permission & Domain Guard  (reuses Ask | Auto | Full + per-project allow/deny)
          │
          ▼
  BrowserDriver interface  (packages/browser)
     ├── ManagedCdpDriver      (Phases 2–3: playwright-core + system Chrome/Chromium, persistent profile dir)
     └── ExtensionBridgeDriver (Phase 5: optional MV3 Chrome/Edge companion paired over localhost WS)
          │
          ▼
  Right Panel → Browser Tab (Phase 3: live /ws screencast, click/type/scroll forwarding, Take Over button)
```

### Non-negotiable invariants
1. **Zero duplication:** one `packages/browser` core + one `noodlecup-browser` MCP binary serves all harnesses (`pi`, `opencode`, `antigravity`). Reuse Noodlecup's `RichTable` (CSV/MD export), `ChartBlock`, `MarkdownRenderer`, `CopyButton`, `PermissionSelector`, `Usage` module, and strict 3-tone zinc OKLCH tokens.
2. **Zero extension required (Phases 1–4):** works out-of-the-box with system Chromium/Chrome (`/usr/bin/google-chrome`, `/snap/bin/chromium`) or `playwright-core` browser install. Remote LAN/mobile viewers need nothing installed locally.
3. **Never copy raw credentials:** isolated profile seeding copies **only** non-secret preferences (`websearch:provider` for OpenCode, never `credential` or `auth.json`!).
4. **Never bypass anti-bot/CAPTCHA gates:** detect challenges or login walls and emit a human takeover request (`takeover_required`) so the user completes them directly in the live Browser tab.
5. **Security & SSRF hygiene:** block `file://`, `javascript:`, `chrome://`, and loopback/private metadata endpoints unless explicitly allowed by project config (e.g., `localhost` dev previews allowed per project, cloud metadata `169.254.169.254` always blocked). Never interpolate shell commands.
6. **Zero hardcoded hex colors** in any console UI (Phases 3–4).

---

## 2. Phase 1 — Unified Web Search & Isolated Profile Fix

### Root causes diagnosed (2026-12-22)
- **OpenCode (`Opencode782`):** `opencode.tool.websearch` failed in 12–24 ms with `"Unable to search the web for <query>"` because:
  1. Isolated `~/.noodlecup/profiles/<id>/xdg/data/opencode/opencode.db` has no `kv["websearch:provider"]` (global DB has `"random"`).
  2. When unset, OpenCode throws `WebSearch.ProviderRequired` and sends an interactive `ask()` request (`metadata.kind: "websearch.provider"`), which `packages/bridges/src/acp/client.ts` rejects with `unsupported method: ...`.
- **Pi (`PI782`):** Core Pi `1.11.0` only ships `read, bash, edit, write`; host `~/.pi/agent/settings.json` has `npm:pi-web-access`, which is not seeded into isolated `PI782`.

### Deliverables (Phase 1)
1. **`packages/browser/src/web/search.ts`** (+ unit tests)
   - Provider-agnostic `webSearch(query, opts)` returning `{ query, provider, results: Array<{ title, url, snippet, published? }> }`.
   - Clean ordered provider strategy via data table (no hardcoded hacks):
     - Configured API key providers when present (`BRAVE_API_KEY`, `EXA_API_KEY`, `TAVILY_API_KEY`, `SERPER_API_KEY`).
     - Keyless fallback via DuckDuckGo HTML / Wikipedia / GitHub search JSON API (honestly detects bot challenges and returns `{ error: "bot_challenge", retryable: false }` instead of garbage HTML).
   - Pure HTML/JSON parser helpers, strict 8s timeout (`AbortSignal.timeout(8000)`), bounded result count (default 8, max 20).
2. **`packages/browser/src/web/fetch.ts`** (+ unit tests)
   - Safe `webFetch(url, opts)`: validates scheme (`http:`/`https:` only), blocks cloud metadata IPs (`169.254.169.254`, etc.), caps response bytes (256 KB), strips `<script>/<style>/nav` into clean readable text/markdown, returns `{ url, finalUrl, status, contentType, title, text, truncated }`.
   - Never swallows HTTP 404/403/429 — returns exact status cleanly.
3. **`packages/bridges/src/acp/client.ts`** (+ unit tests in `packages/bridges/src/bridges.test.ts`)
   - Add tolerant, non-crashing handling for interactive ACP `ask` / elicitation requests (specifically detect `metadata.kind === "websearch.provider"` or generic `ask`/`elicitation` methods):
     - When `permissionMode === "auto"` (or configured policy allows), pick `allow` / `"random"` safely instead of throwing `unsupported method`.
     - Otherwise surface a structured event / clean cancellation error instead of a cryptic `unsupported method` crash.
   - Keep full backward compatibility with existing `AcpSession` tests and events.
4. **`packages/bridges/src/opencode/index.ts`** (+ unit tests)
   - Add `seedOpencodeWebSearchIfUnset(dbPath, defaultValue = "random")` — sets `kv["websearch:provider"] = '"random"'` **only** when the `kv` table exists and `websearch:provider` is missing. **Never** reads or copies `credential`, `account`, or `control_account`. Best-effort `try/catch` in `openSession()` (and/or `discover()`).

---

## 3. Phase 2 — `BrowserDriver` Core, Managed Chromium & MCP Server

Create a clean workspace package **`packages/browser/`** (discovered automatically by `pnpm-workspace.yaml` `"packages/*"`):

```
packages/browser/
  package.json          (@noodlecup/browser, dep: playwright-core, @modelcontextprotocol/sdk or clean JSON-RPC stdio, zod)
  tsconfig.json
  src/
    index.ts            (barrel export)
    types.ts            (BrowserDriver, BrowserTabInfo, SnapshotNode, StructuredTable, BrowserPolicy, TakeoverEvent)
    policy.ts           (URL scheme/SSRF guard, domain allow/deny matcher, action risk classifier: read | interact | eval)
    policy.test.ts
    chrome-detect.ts    (finds system Chrome/Chromium binary without hardcoding a single path)
    chrome-detect.test.ts
    web/
      search.ts         (webSearch + parsers)
      search.test.ts
      fetch.ts          (webFetch + HTML→text extractor)
      fetch.test.ts
    extract.ts          (pure table/list/link JSON extraction + CSV serializer)
    extract.test.ts
    managed-driver.ts   (ManagedCdpDriver via playwright-core persistent context under ~/.noodlecup/browser-profiles/<key>/)
    driver-registry.ts  (per-session lazy driver lifecycle, idle timeout cleanup, closeAll)
    mcp-server.ts       (stdio MCP server exposing all tools below to Pi, OpenCode, and Antigravity)
    mcp-server.test.ts  (protocol handshake + tool dispatch tests with fake BrowserDriver)
```

### MCP Tool Surface (`noodlecup-browser`)
| Tool | Risk tier | Description |
|---|---|---|
| `web_search` | read | Search the web (`query`, `limit?`) — works even with no browser open |
| `web_fetch` | read | Fetch & convert public web page to clean markdown/text |
| `browser_tabs_list` | read | List open tabs (`id`, `url`, `title`, `active`) |
| `browser_open` | read | Open a URL in a new or active tab (guarded by `policy.ts`) |
| `browser_navigate` | read | Navigate active tab (`url` or `back`/`forward`/`reload`) |
| `browser_close` | interact | Close a tab |
| `browser_snapshot` | read | Compact accessibility/DOM tree with stable element refs (`[e1]`, `[e2]`, …) — token-efficient |
| `browser_screenshot` | read | Capture PNG screenshot (base64 + saved scratch path) |
| `browser_read_markdown` | read | Extract main readable page content as Markdown |
| `browser_extract_table` | read | Extract HTML tables/lists into structured rows + CSV/JSON |
| `browser_click` | interact | Click element by ref or CSS selector |
| `browser_type` | interact | Type text into input/textarea (`submit?: boolean`) |
| `browser_select` | interact | Choose `<select>` option |
| `browser_scroll` | read | Scroll page or element |
| `browser_press_key` | interact | Press keyboard key (`Enter`, `Escape`, `Tab`, etc.) |
| `browser_wait` | read | Wait for selector, text, or timeout (bounded ≤15s) |
| `browser_eval_js` | **eval** | Run read/transform JS in page context (always permission-gated in `ask`/`auto` unless explicitly allowed) |
| `browser_request_takeover` | read | Pause agent and ask user to complete login / 2FA / CAPTCHA directly in the live Browser tab |

### Risk classification (`policy.ts`)
- **read:** auto-allowed in all modes (still checked against URL/SSRF guard).
- **interact:** allowed in `auto`/`full`, prompts user in `ask` (and flags payment/delete/auth-submit heuristics as confirm-required).
- **eval:** always gated unless user enabled script execution for the project or `permissionMode === "full"`.

### Clean-room MCP wire note
Prefer zero heavy extra dependency if straightforward — implement standard MCP stdio JSON-RPC 2.0 (`initialize`, `notifications/initialized`, `tools/list`, `tools/call`) directly or use `@modelcontextprotocol/sdk` if cleaner. Keep `mcp-server.ts` cleanly testable with a fake `BrowserDriver`.

### Persistent browser profiles
- Default dir: `~/.noodlecup/browser-profiles/<profileOrProjectId>/` (mode `0o700`, created lazily on first browser action).
- Never reads or copies the user's personal Chrome profile directory.
- Users can sign into any site once inside Noodlecup's browser view; cookies stay isolated to that profile.

---

## 4. Phase 3 — Server Wiring & Live Right Panel Browser Tab *(after `thr_zqpuujjh28` merges)*

Do **not** modify these files during Dispatch 1 (parallel agent `thr_zqpuujjh28` owns them):
- `packages/domain/src/schemas.ts`: add `BrowserTabInfo`, `BrowserSessionState`, `BrowserPolicy`, `BrowserRecipe` schemas.
- `apps/server/src/app.ts`:
  - Wire `BrowserDriverRegistry` lifecycle (clean `closeAll()` on server shutdown).
  - HTTP endpoints: `GET /api/browser/tabs`, `POST /api/browser/open`, `POST /api/browser/navigate`, `POST /api/browser/takeover/resume`, `GET/PUT /api/projects/:id/browser-policy`.
  - `/ws` streaming messages: `browser_frame` (JPEG/WebP screencast frame), `browser_input` (mouse/wheel/keyboard forwarding during Take Over), `browser_state` (URL/title/loading/paused).
- `apps/server/src/runtime/session-manager.ts` + harness bridges: auto-attach `noodlecup-browser` MCP config to Pi, OpenCode, and Antigravity sessions (gated by per-project/profile toggle).
- `apps/console/src/components/right-panel/BrowserTab.tsx`:
  - Replace static iframe with mode switcher: **Live Agent Browser** (canvas/img screencast + URL bar + back/forward/reload + tab strip + **Pause / Take Over** button + click/type forwarding) and **Simple Preview** (iframe for local dev servers).
  - Domain allow/deny popover + persistent profile reset button (with confirmation).

---

## 5. Phase 4 — Extraction UI, Research Artifacts & Reusable Recipes *(after Phase 3)*

- Render `browser_extract_table` results directly with existing `<RichTable>` (CSV/Markdown copy + add XLSX/JSON download helper in `apps/console/src/lib/exportData.ts`) and `<ChartBlock>` when numeric series exist.
- Render `browser_screenshot` inline in timeline + lightbox zoom (reusing existing fullscreen viewer pattern from `MermaidBlock`).
- **Browser Recipes** (`recipes` table in `packages/db`): saved per-project repeatable prompts/flows (e.g., "Research competitors", "Extract GitHub trending table", "Check staging UI").
- **Usage accounting:** emit `browser_tool_usage` metrics (tool calls, bytes, elapsed ms, screenshots) into existing `Usage` module + `ContextMeter`.

---

## 6. Phase 5 — Optional Chrome/Edge Extension Bridge *(optional follow-up)*

For users who want Noodlecup to control tabs **already open and logged in** inside their personal Chrome/Edge:
- Tiny clean-room Manifest V3 extension (`apps/extension/`) paired to `ws://127.0.0.1:4317/ws/browser-bridge` using Noodlecup's one-time pairing token.
- Implements the exact same `BrowserDriver` protocol via Chrome Debugger / Scripting APIs so MCP tools and Right Panel UI work identically across both drivers.
- Strictly opt-in: Phases 1–4 never depend on it.

---

## 7. Dispatch 1 Scope (Safe Parallel Execution Right Now)

To keep **zero file overlap** with `thr_zqpuujjh28` (`env_2fdruwsr2k`):

- **Allowed files (Dispatch 1):**
  - `packages/browser/**` (brand-new package: `package.json`, `tsconfig.json`, `src/*`, `src/*.test.ts`)
  - `packages/bridges/src/acp/client.ts` (tolerant `ask`/elicitation handling)
  - `packages/bridges/src/opencode/index.ts` (`seedOpencodeWebSearchIfUnset`)
  - `packages/bridges/src/bridges.test.ts` (tests for both bridge additions)
  - `pnpm-lock.yaml` (only if adding `playwright-core` / `zod` to `packages/browser`)
- **Forbidden files (Dispatch 1):**
  - `packages/domain/src/schemas.ts`, `apps/server/**`, `apps/console/**`, `packages/db/**`, `mobile` / `e4d1c47`, `SettingsView.tsx`.
- **Verification required:**
  1. `pnpm -r build && pnpm -r typecheck`
  2. `pnpm vitest run packages/browser packages/bridges`
  3. Confirm `packages/browser/src/chrome-detect.ts` finds system Chrome/Chromium (`/usr/bin/google-chrome` or `/snap/bin/chromium`) with **no** huge Chromium download.
  4. Commit cleanly on the worktree branch (do NOT push, do NOT merge into `main`).
